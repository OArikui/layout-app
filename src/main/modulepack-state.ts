/**
 * Module pack enable/disable state (M2b).
 *
 * `modulepack.state.json` lives in the routed `modulepacks` category and only
 * stores disabled pack ids. Packs are enabled by default and no pack code is
 * imported or executed. A corrupt or unknown-version file is backed up to
 * `modulepack.state.bak.json` as raw text, all packs stay enabled, and one
 * warning is reported; the next successful write replaces the primary file.
 */
import {
  MAX_DISABLED_MODULE_PACKS,
  MODULEPACK_STATE_BACKUP_DATA_NAME,
  MODULEPACK_STATE_DATA_NAME,
  MODULEPACK_STATE_VERSION,
} from '../shared/modulepack-loader';
import type {
  ModulePackScanResult,
  ModulePackSetEnabledResult,
} from '../shared/modulepack-loader';
import { isValidPackId } from '../shared/modulepack';
import type { DataStore } from './data';
import { scanModulePacks } from './modulepacks';

export interface ModulePackState {
  readonly version: typeof MODULEPACK_STATE_VERSION;
  readonly disabled: string[];
}

export interface ModulePackStateParseResult {
  readonly state: ModulePackState;
  /** True when the raw text must be backed up and the primary left untouched. */
  readonly corrupt: boolean;
  /** One diagnostic for a corrupt/unknown-version state file. */
  readonly warning: string | null;
}

const EMPTY_STATE: ModulePackState = {
  version: MODULEPACK_STATE_VERSION,
  disabled: [],
};

function corruptState(reason: string): ModulePackStateParseResult {
  return {
    state: EMPTY_STATE,
    corrupt: true,
    warning: `${MODULEPACK_STATE_DATA_NAME}.json is invalid (${reason}); all module packs are enabled`,
  };
}

function sanitizeDisabled(items: readonly unknown[]): string[] {
  const disabled: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!isValidPackId(item)) continue;
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    disabled.push(item);
    if (disabled.length >= MAX_DISABLED_MODULE_PACKS) break;
  }
  return disabled;
}

export function parseModulePackState(text: string): ModulePackStateParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return corruptState('not valid JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return corruptState('must be an object');
  }
  const record = raw as Record<string, unknown>;
  if (record.version !== MODULEPACK_STATE_VERSION) {
    return corruptState('unsupported version');
  }
  if (!Array.isArray(record.disabled)) {
    return corruptState('disabled must be an array');
  }
  return {
    state: {
      version: MODULEPACK_STATE_VERSION,
      disabled: sanitizeDisabled(record.disabled),
    },
    corrupt: false,
    warning: null,
  };
}

export function serializeModulePackState(state: ModulePackState): string {
  return `${JSON.stringify({ version: MODULEPACK_STATE_VERSION, disabled: state.disabled }, null, 2)}\n`;
}

/**
 * Serializes module-pack operations. The state controller and the installer
 * share one queue (wired in main/index.ts) so import/uninstall can never race
 * a toggle or a list scan over the same folders and state file.
 */
export type ModulePackQueue = <T>(task: () => Promise<T>) => Promise<T>;

export function createModulePackQueue(): ModulePackQueue {
  let queue: Promise<unknown> = Promise.resolve();
  return function serialized<T>(task: () => Promise<T>): Promise<T> {
    const next = queue.then(task, task);
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
}

export interface ModulePackController {
  /** Scans packs with the saved enable/disable state and returns diagnostics. */
  list(): Promise<ModulePackScanResult>;
  /** Persists a toggle for an existing valid pack; effects apply after restart. */
  setEnabled(packId: string, enabled: boolean): Promise<ModulePackSetEnabledResult>;
  /** Removes a pack id from the disabled list (uninstall / fresh import). */
  removeDisabled(packId: string): Promise<ModulePackSetEnabledResult>;
  /**
   * Same as removeDisabled without taking the queue. Only for callers that
   * already hold the shared queue (the installer); calling it outside the
   * queue would reintroduce the race the queue exists to prevent.
   */
  removeDisabledWithinExclusive(packId: string): Promise<ModulePackSetEnabledResult>;
}

export interface ModulePackControllerOptions {
  readonly store: Pick<DataStore, 'load' | 'save'>;
  readonly packsDir: string;
  /** Shared queue; defaults to a private one. */
  readonly queue?: ModulePackQueue;
}

async function readState(
  store: Pick<DataStore, 'load' | 'save'>,
): Promise<{ readonly state: ModulePackState; readonly warning: string | null }> {
  let text: string | null;
  try {
    text = await store.load(MODULEPACK_STATE_DATA_NAME);
  } catch (error) {
    return {
      state: EMPTY_STATE,
      warning: `could not read ${MODULEPACK_STATE_DATA_NAME}.json (${error instanceof Error ? error.message : String(error)}); all module packs are enabled`,
    };
  }
  if (text === null) return { state: EMPTY_STATE, warning: null };

  const parsed = parseModulePackState(text);
  if (parsed.corrupt) {
    // Keep the corrupt bytes for diagnosis; never overwrite the primary here.
    await store.save(MODULEPACK_STATE_BACKUP_DATA_NAME, text).catch(() => undefined);
  }
  return { state: parsed.state, warning: parsed.warning };
}

export function createModulePackController(options: ModulePackControllerOptions): ModulePackController {
  const { store, packsDir } = options;
  const serialized = options.queue ?? createModulePackQueue();

  async function listUnlocked(): Promise<ModulePackScanResult> {
    const { state, warning } = await readState(store);
    const scan = await scanModulePacks(packsDir, { disabled: new Set(state.disabled) });
    return {
      packs: scan.packs,
      warnings: warning === null ? scan.warnings : [warning, ...scan.warnings],
    };
  }

  async function removeDisabledUnlocked(packId: string): Promise<ModulePackSetEnabledResult> {
    if (packId === 'builtin') return { ok: false, reason: 'builtin' };
    const key = packId.toLowerCase();
    const { state } = await readState(store);
    const disabled = state.disabled.filter((id) => id.toLowerCase() !== key);
    if (disabled.length === state.disabled.length) return { ok: true };
    try {
      await store.save(
        MODULEPACK_STATE_DATA_NAME,
        serializeModulePackState({ version: MODULEPACK_STATE_VERSION, disabled }),
      );
    } catch {
      return { ok: false, reason: 'write-failed' };
    }
    return { ok: true };
  }

  return {
    list: () => serialized(listUnlocked),
    setEnabled: (packId, enabled) =>
      serialized(async (): Promise<ModulePackSetEnabledResult> => {
        if (packId === 'builtin') return { ok: false, reason: 'builtin' };
        if (!isValidPackId(packId)) return { ok: false, reason: 'invalid-pack-id' };

        const { state } = await readState(store);
        const scan = await scanModulePacks(packsDir, { disabled: new Set(state.disabled) });
        const pack = scan.packs.find(
          (candidate) =>
            candidate.status === 'ok' &&
            candidate.manifest !== undefined &&
            candidate.manifest.id === packId,
        );
        if (pack === undefined) return { ok: false, reason: 'unknown-pack' };

        const key = packId.toLowerCase();
        const disabled = state.disabled.filter((id) => id.toLowerCase() !== key);
        if (!enabled) disabled.push(packId);
        if (disabled.length > MAX_DISABLED_MODULE_PACKS) {
          return { ok: false, reason: 'too-many' };
        }

        try {
          await store.save(
            MODULEPACK_STATE_DATA_NAME,
            serializeModulePackState({ version: MODULEPACK_STATE_VERSION, disabled }),
          );
        } catch {
          return { ok: false, reason: 'write-failed' };
        }
        return { ok: true };
      }),
    removeDisabled: (packId) => serialized(() => removeDisabledUnlocked(packId)),
    removeDisabledWithinExclusive: (packId) => removeDisabledUnlocked(packId),
  };
}
