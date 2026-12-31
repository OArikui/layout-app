/**
 * Per-module private storage (M3c-2), owned by main.
 *
 * One routed data file per pack (`modulepack.data.<packId>.json` in the
 * `modulepacks` category), namespaced by module id inside:
 * `{ version: 1, modules: { <moduleId>: { <key>: <JSON value> } } }`.
 * packId is at most 64 chars of `[a-z0-9.-]`, so the flat data name is
 * always a valid data name (<= 120 chars, no `..`, no reserved base).
 *
 * Every operation runs on the shared module-pack queue, so storage can never
 * race import/uninstall/toggle/consent changes. Writes are debounced
 * (500 ms) and flushed on quit; the data store writes atomically
 * (temp + rename). A corrupt file is backed up to `<name>.bak.json`, treated
 * as empty, and warned about once, mirroring `modulepack.state`.
 *
 * Permission is checked here, never trusted from the renderer: the caller
 * supplies `canAccess`, which main wires to the live registry (served this
 * launch, so revoke/disable/uninstall/replace cut access immediately) plus
 * the currently granted permissions including `storage`.
 */
import {
  STORAGE_MAX_KEYS_PER_MODULE,
  STORAGE_MAX_PACK_BYTES,
  STORAGE_MAX_VALUE_BYTES,
  isValidStorageKey,
  storageValueBytes,
} from '../shared/modulepack-bridge';
import { isValidModuleId, isValidPackId } from '../shared/modulepack';
import type {
  ModulePackDeleteDataResult,
  ModulePackStorageRequest,
  ModulePackStorageResult,
} from '../shared/modulepack-loader';
import type { DataStore } from './data';
import type { ModulePackQueue } from './modulepack-state';

export const MODULEPACK_DATA_VERSION = 1;
export const MODULEPACK_STORAGE_DEBOUNCE_MS = 500;

export function modulePackDataName(packId: string): string {
  return `modulepack.data.${packId}`;
}

export function modulePackDataBackupName(packId: string): string {
  return `modulepack.data.${packId}.bak`;
}

type ModuleData = Record<string, unknown>;

interface PackData {
  version: typeof MODULEPACK_DATA_VERSION;
  modules: Record<string, ModuleData>;
}


function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function defineValue(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

/**
 * Strict parse: any malformed entry (unknown fields, bad module id, bad key,
 * oversized value, too many keys) makes the whole file corrupt, so a
 * tampered file can never smuggle values past the quotas.
 */
export function parseModulePackData(text: string): PackData | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  if (Object.keys(raw).sort().join(',') !== 'modules,version') return null;
  if (raw.version !== MODULEPACK_DATA_VERSION) return null;
  if (!isRecord(raw.modules)) return null;
  const modules: Record<string, ModuleData> = {};
  let totalBytes = 0;
  for (const [moduleId, rawModule] of Object.entries(raw.modules)) {
    if (!isValidModuleId(moduleId) || !isRecord(rawModule)) return null;
    const entries = Object.entries(rawModule);
    if (entries.length > STORAGE_MAX_KEYS_PER_MODULE) return null;
    const moduleData: ModuleData = {};
    for (const [key, value] of entries) {
      if (!isValidStorageKey(key)) return null;
      const bytes = storageValueBytes(value);
      if (bytes === null || bytes > STORAGE_MAX_VALUE_BYTES) return null;
      totalBytes += bytes;
      if (totalBytes > STORAGE_MAX_PACK_BYTES) return null;
      defineValue(moduleData, key, value);
    }
    defineValue(modules, moduleId, moduleData);
  }
  return { version: MODULEPACK_DATA_VERSION, modules };
}

export function serializeModulePackData(data: PackData): string {
  return `${JSON.stringify(data, null, 2)}\n`;
}

/** Sum of serialized value bytes across all modules (the pack quota basis). */
export function modulePackDataBytes(data: PackData): number {
  let total = 0;
  for (const moduleData of Object.values(data.modules)) {
    for (const value of Object.values(moduleData)) {
      total += storageValueBytes(value) ?? 0;
    }
  }
  return total;
}

export interface ModulePackStorageOptions {
  readonly store: Pick<DataStore, 'load' | 'save' | 'remove'>;
  /** Shared module-pack queue (same one as state controller + installer). */
  readonly queue: ModulePackQueue;
  /**
   * Live access check for module operations: served this launch and the
   * `storage` permission currently granted. Checked inside the queue at
   * call time, so a revoke/disable queued ahead of the operation wins.
   */
  readonly canAccess: (packId: string) => boolean;
  readonly debounceMs?: number;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
  readonly warn?: (message: string) => void;
}

export interface ModulePackStorage {
  /** One module operation; permission and quotas enforced in main. */
  operate(
    packId: string,
    moduleId: string,
    request: ModulePackStorageRequest,
  ): Promise<ModulePackStorageResult>;
  /** Bytes of private data on disk (settings pane); 0 when none/corrupt. */
  usageBytes(packId: string): Promise<number>;
  /** User-initiated deletion from settings; no pack consent required. */
  deletePackData(packId: string): Promise<ModulePackDeleteDataResult>;
  /** Raw snapshot for uninstall rollback (caller already holds the queue). */
  snapshotPackDataWithinExclusive(packId: string): Promise<string | null>;
  /** Deletes data during uninstall (caller already holds the queue). */
  deletePackDataWithinExclusive(packId: string): Promise<ModulePackDeleteDataResult>;
  /** Restores an exact snapshot after a failed uninstall step. */
  restorePackDataWithinExclusive(
    packId: string,
    text: string | null,
  ): Promise<ModulePackDeleteDataResult>;
  /** Writes every debounced pack now (quit path). */
  flush(): Promise<void>;
}

interface PackCacheEntry {
  data: PackData;
  /** Serialized form last known on disk, for usage reporting. */
  diskBytes: number;
  dirty: boolean;
  timer: unknown;
  warnedCorrupt: boolean;
}

export function createModulePackStorage(options: ModulePackStorageOptions): ModulePackStorage {
  const { store, queue } = options;
  const debounceMs = options.debounceMs ?? MODULEPACK_STORAGE_DEBOUNCE_MS;
  const setTimer =
    options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer =
    options.clearTimer ??
    ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const warn = options.warn ?? ((message: string) => console.warn(message));
  const cache = new Map<string, PackCacheEntry>();

  async function loadPack(packId: string): Promise<PackCacheEntry> {
    const cached = cache.get(packId);
    if (cached !== undefined) return cached;
    const entry: PackCacheEntry = {
      data: { version: MODULEPACK_DATA_VERSION, modules: {} },
      diskBytes: 0,
      dirty: false,
      timer: null,
      warnedCorrupt: false,
    };
    cache.set(packId, entry);
    let text: string | null;
    try {
      text = await store.load(modulePackDataName(packId));
    } catch (error) {
      if (!entry.warnedCorrupt) {
        entry.warnedCorrupt = true;
        warn(
          `modulepacks: could not read ${modulePackDataName(packId)}.json (${error instanceof Error ? error.message : String(error)}); treating storage as empty`,
        );
      }
      return entry;
    }
    if (text === null) return entry;
    const parsed = parseModulePackData(text);
    if (parsed === null) {
      // Keep the corrupt bytes for diagnosis; never overwrite the primary
      // until the pack itself writes new data.
      await store.save(modulePackDataBackupName(packId), text).catch(() => undefined);
      if (!entry.warnedCorrupt) {
        entry.warnedCorrupt = true;
        warn(
          `modulepacks: ${modulePackDataName(packId)}.json is invalid; backed up and treating storage as empty`,
        );
      }
      entry.diskBytes = new TextEncoder().encode(text).length;
      return entry;
    }
    entry.data = parsed;
    entry.diskBytes = new TextEncoder().encode(text).length;
    return entry;
  }

  async function writePack(packId: string, entry: PackCacheEntry): Promise<boolean> {
    const text = serializeModulePackData(entry.data);
    try {
      await store.save(modulePackDataName(packId), text);
    } catch (error) {
      warn(
        `modulepacks: could not write ${modulePackDataName(packId)}.json (${error instanceof Error ? error.message : String(error)})`,
      );
      return false;
    }
    entry.diskBytes = new TextEncoder().encode(text).length;
    entry.dirty = false;
    return true;
  }

  function scheduleWrite(packId: string, entry: PackCacheEntry): void {
    entry.dirty = true;
    if (entry.timer !== null) clearTimer(entry.timer);
    entry.timer = setTimer(() => {
      entry.timer = null;
      void queue(async () => {
        // The entry may have been dropped by a data deletion meanwhile;
        // writing it back would resurrect deleted data.
        if (entry.dirty && cache.get(packId) === entry) await writePack(packId, entry);
      }).catch(() => undefined);
    }, debounceMs);
  }

  async function flushPack(packId: string, entry: PackCacheEntry): Promise<boolean> {
    if (entry.timer !== null) {
      clearTimer(entry.timer);
      entry.timer = null;
    }
    if (!entry.dirty) return true;
    return writePack(packId, entry);
  }

  function fail(reason: 'permission-denied' | 'quota-exceeded' | 'invalid-params' | 'write-failed'): ModulePackStorageResult {
    return { ok: false, reason };
  }

  async function operateUnlocked(
    packId: string,
    moduleId: string,
    request: ModulePackStorageRequest,
  ): Promise<ModulePackStorageResult> {
    if (!isValidPackId(packId) || !isValidModuleId(moduleId)) return fail('invalid-params');
    if (!options.canAccess(packId)) return fail('permission-denied');
    const entry = await loadPack(packId);
    // Access may have been revoked while the file was loading only if a
    // revoke bypassed the queue; it cannot, but re-check cheaply anyway.
    if (!options.canAccess(packId)) return fail('permission-denied');
    const modules = entry.data.modules;
    const moduleData: ModuleData = Object.hasOwn(modules, moduleId) ? modules[moduleId]! : {};
    switch (request.op) {
      case 'get': {
        if (!isValidStorageKey(request.key)) return fail('invalid-params');
        if (!Object.hasOwn(moduleData, request.key)) return { ok: true, value: null };
        return { ok: true, value: structuredClone(moduleData[request.key]) };
      }
      case 'keys': {
        return { ok: true, value: Object.keys(moduleData).sort() };
      }
      case 'remove': {
        if (!isValidStorageKey(request.key)) return fail('invalid-params');
        if (Object.hasOwn(moduleData, request.key)) {
          delete moduleData[request.key];
          if (Object.keys(moduleData).length === 0) delete modules[moduleId];
          scheduleWrite(packId, entry);
        }
        return { ok: true, value: null };
      }
      case 'set': {
        if (!isValidStorageKey(request.key)) return fail('invalid-params');
        const valueBytes = storageValueBytes(request.value);
        if (valueBytes === null) return fail('invalid-params');
        if (valueBytes > STORAGE_MAX_VALUE_BYTES) return fail('quota-exceeded');
        const isNewKey = !Object.hasOwn(moduleData, request.key);
        if (isNewKey && Object.keys(moduleData).length >= STORAGE_MAX_KEYS_PER_MODULE) {
          return fail('quota-exceeded');
        }
        const previousBytes =
          Object.hasOwn(moduleData, request.key) ? (storageValueBytes(moduleData[request.key]) ?? 0) : 0;
        const nextTotal = modulePackDataBytes(entry.data) - previousBytes + valueBytes;
        if (nextTotal > STORAGE_MAX_PACK_BYTES) return fail('quota-exceeded');
        defineValue(moduleData, request.key, structuredClone(request.value));
        if (!Object.hasOwn(modules, moduleId)) defineValue(modules, moduleId, moduleData);
        scheduleWrite(packId, entry);
        return { ok: true, value: null };
      }
      default:
        return fail('invalid-params');
    }
  }

  async function deleteUnlocked(packId: string): Promise<ModulePackDeleteDataResult> {
    if (packId === 'builtin') return { ok: false, reason: 'builtin' };
    if (!isValidPackId(packId)) return { ok: false, reason: 'invalid-pack-id' };
    const entry = cache.get(packId);
    if (entry !== undefined) {
      if (entry.timer !== null) clearTimer(entry.timer);
      cache.delete(packId);
    }
    try {
      await store.remove(modulePackDataName(packId));
      await store.remove(modulePackDataBackupName(packId));
    } catch {
      return { ok: false, reason: 'write-failed' };
    }
    return { ok: true };
  }

  return {
    operate: (packId, moduleId, request) =>
      queue(() => operateUnlocked(packId, moduleId, request)),
    usageBytes: (packId) =>
      queue(async () => {
        if (!isValidPackId(packId)) return 0;
        const entry = await loadPack(packId);
        // Report what is (or will be) on disk: pending debounced writes
        // count at their serialized size.
        return entry.dirty
          ? new TextEncoder().encode(serializeModulePackData(entry.data)).length
          : entry.diskBytes;
      }),
    deletePackData: (packId) => queue(() => deleteUnlocked(packId)),
    snapshotPackDataWithinExclusive: async (packId) => {
      if (!isValidPackId(packId)) return null;
      const entry = await loadPack(packId);
      await flushPack(packId, entry);
      try {
        return await store.load(modulePackDataName(packId));
      } catch {
        return null;
      }
    },
    deletePackDataWithinExclusive: (packId) => deleteUnlocked(packId),
    restorePackDataWithinExclusive: async (packId, text) => {
      if (packId === 'builtin') return { ok: false, reason: 'builtin' };
      if (!isValidPackId(packId)) return { ok: false, reason: 'invalid-pack-id' };
      const entry = cache.get(packId);
      if (entry !== undefined) {
        if (entry.timer !== null) clearTimer(entry.timer);
        cache.delete(packId);
      }
      try {
        if (text === null) {
          await store.remove(modulePackDataName(packId));
        } else {
          await store.save(modulePackDataName(packId), text);
        }
      } catch {
        return { ok: false, reason: 'write-failed' };
      }
      return { ok: true };
    },
    flush: () =>
      queue(async () => {
        for (const [packId, entry] of cache) {
          await flushPack(packId, entry);
        }
      }),
  };
}

