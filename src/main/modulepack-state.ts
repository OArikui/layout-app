/**
 * Module pack enable/disable state and execution consent grants.
 *
 * `modulepack.state.json` stores disabled pack ids; `modulepack.grants.json`
 * stores explicit execution consent with the granted permissions, pack
 * version and optional user-set per-module permission caps (D6, grants
 * v2; v1 files migrate on read). The grants file doubles as a hand-editable
 * host config: edits are picked up by the next list()/restart. Both live
 * in the routed `modulepacks` category and no pack code is
 * imported or executed. A corrupt or unknown-version file is backed up to
 * `<name>.bak.json` as raw text, conservative defaults apply (all packs
 * enabled, all packs unconsented), and one warning is reported.
 */
import {
  MAX_DISABLED_MODULE_PACKS,
  MAX_MODULE_PACK_GRANTS,
  MODULEPACK_GRANTS_BACKUP_DATA_NAME,
  MODULEPACK_GRANTS_DATA_NAME,
  MODULEPACK_GRANTS_LEGACY_VERSION,
  MODULEPACK_GRANTS_VERSION,
  MODULEPACK_STATE_BACKUP_DATA_NAME,
  MODULEPACK_STATE_DATA_NAME,
  MODULEPACK_STATE_VERSION,
} from '../shared/modulepack-loader';
import type {
  ModulePackConsentExpected,
  ModulePackGrant,
  ModulePackScanResult,
  ModulePackSecretStatusResult,
  ModulePackSecretWriteResult,
  ModulePackSetConsentResult,
  ModulePackSetEnabledResult,
  ModulePackSetModulePermissionsResult,
  ModulePackUnloadEvent,
} from '../shared/modulepack-loader';
import {
  declaredSecretGrants,
  isValidModuleId,
  isValidPackId,
  isValidSemver,
  MAX_PACK_MODULES,
  normalizeSecretGrants,
  PACK_PERMISSIONS,
  secretGrantsEqual,
  secretIdsToKeep,
} from '../shared/modulepack';
import type { ModulePackSecretGrant, PackPermission } from '../shared/modulepack';
import { modulePackConsentFor } from '../shared/modulepack-consent';
import { normalizeNetworkHosts } from '../shared/network-host';
import type { DataStore } from './data';
import { scanModulePacks } from './modulepacks';
import type { ModulePackSecrets } from './modulepack-secrets';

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

export interface ModulePackGrantsState {
  readonly version: typeof MODULEPACK_GRANTS_VERSION;
  readonly grants: Record<string, ModulePackGrant>;
}

export interface ModulePackGrantsParseResult {
  readonly state: ModulePackGrantsState;
  readonly corrupt: boolean;
  readonly warning: string | null;
}

const EMPTY_STATE: ModulePackState = {
  version: MODULEPACK_STATE_VERSION,
  disabled: [],
};

const EMPTY_GRANTS: ModulePackGrantsState = {
  version: MODULEPACK_GRANTS_VERSION,
  grants: {},
};

function corruptState(reason: string): ModulePackStateParseResult {
  return {
    state: EMPTY_STATE,
    corrupt: true,
    warning: `${MODULEPACK_STATE_DATA_NAME}.json is invalid (${reason}); all module packs are enabled`,
  };
}

function corruptGrants(reason: string): ModulePackGrantsParseResult {
  return {
    state: EMPTY_GRANTS,
    corrupt: true,
    warning: `${MODULEPACK_GRANTS_DATA_NAME}.json is invalid (${reason}); all module packs require consent`,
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

function parseGrant(value: unknown, fileVersion: number): ModulePackGrant | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = new Set(Object.keys(record));
  // `modules` (per-module caps, D6) exists only in grants v2; a v1 grant
  // carrying it is malformed, not a migration candidate.
  const allowed = new Set(['grantedAt', 'permissions', 'version', 'hosts', 'secrets']);
  if (fileVersion === MODULEPACK_GRANTS_VERSION) allowed.add('modules');
  if (
    ![...keys].every((key) => allowed.has(key)) ||
    !keys.has('grantedAt') ||
    !keys.has('permissions') ||
    !keys.has('version')
  ) {
    return null;
  }
  if (typeof record.version !== 'string' || !isValidSemver(record.version)) return null;
  if (typeof record.grantedAt !== 'string' || record.grantedAt.length === 0) return null;
  if (record.grantedAt.length > 80) return null;
  if (!Array.isArray(record.permissions)) return null;
  const permissions: PackPermission[] = [];
  const seen = new Set<string>();
  for (const item of record.permissions) {
    if (
      typeof item !== 'string' ||
      !(PACK_PERMISSIONS as readonly string[]).includes(item) ||
      seen.has(item)
    ) {
      return null;
    }
    seen.add(item);
    permissions.push(item as PackPermission);
  }
  // Hosts are part of the consent itself (M3c-3): present exactly when the
  // network permission is granted, stored sorted and unique. Any mismatch
  // makes the whole grants file corrupt (see sanitizeGrants).
  let hosts: string[] | undefined;
  if (permissions.includes('network')) {
    const normalized = normalizeNetworkHosts(record.hosts);
    if (normalized === null) return null;
    const stored = record.hosts as string[];
    if (stored.length !== normalized.length || stored.some((host, i) => host !== normalized[i])) {
      return null;
    }
    hosts = normalized;
  } else if ('hosts' in record) {
    return null;
  }
  // Secrets follow the hosts rule (M4a-1): present exactly when the
  // `secrets` permission is granted (which also requires `network`), ids
  // ascending with sorted unique hosts, each host within the granted
  // network hosts. Any mismatch corrupts the whole grants file.
  let secrets: ModulePackSecretGrant[] | undefined;
  if (permissions.includes('secrets')) {
    if (!permissions.includes('network') || hosts === undefined) return null;
    const normalized = normalizeSecretGrants(record.secrets, true);
    if (normalized === null) return null;
    if (!normalized.every((entry) => entry.hosts.every((host) => hosts.includes(host)))) {
      return null;
    }
    secrets = normalized;
  } else if ('secrets' in record) {
    return null;
  }
  // Per-module caps (D6): a non-empty object of module id -> permission
  // subset of the pack grant. An empty object is malformed (omit the
  // field for "no caps"), as is any cap reaching past the pack grant:
  // the file is hand-editable, so a typo must fail loudly (whole file
  // corrupt, consent required) instead of silently widening or narrowing.
  // Entry order is not significant; the result is normalized to module
  // ids ascending with permissions in canonical order. Unknown module
  // ids are kept (the module may return in a later pack version; until
  // then the cap simply never applies).
  let modules: Record<string, PackPermission[]> | undefined;
  if ('modules' in record) {
    const rawModules = record.modules;
    if (typeof rawModules !== 'object' || rawModules === null || Array.isArray(rawModules)) {
      return null;
    }
    const entries = Object.entries(rawModules as Record<string, unknown>);
    if (entries.length === 0 || entries.length > MAX_PACK_MODULES) return null;
    modules = {};
    for (const [moduleId, rawCap] of entries.sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (!isValidModuleId(moduleId) || !Array.isArray(rawCap)) return null;
      if (rawCap.length > PACK_PERMISSIONS.length) return null;
      const capSeen = new Set<string>();
      for (const item of rawCap) {
        if (
          typeof item !== 'string' ||
          !(PACK_PERMISSIONS as readonly string[]).includes(item) ||
          capSeen.has(item) ||
          !permissions.includes(item as PackPermission)
        ) {
          return null;
        }
        capSeen.add(item);
      }
      Object.defineProperty(modules, moduleId, {
        value: PACK_PERMISSIONS.filter((permission) => capSeen.has(permission)),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
  }
  return {
    permissions,
    ...(hosts === undefined ? {} : { hosts }),
    ...(secrets === undefined ? {} : { secrets }),
    ...(modules === undefined ? {} : { modules }),
    version: record.version,
    grantedAt: record.grantedAt,
  };
}

/** Deep copy of a grant's per-module caps (D6). */
function copyModules(modules: Record<string, PackPermission[]>): Record<string, PackPermission[]> {
  const copy: Record<string, PackPermission[]> = {};
  for (const [moduleId, cap] of Object.entries(modules)) {
    Object.defineProperty(copy, moduleId, {
      value: [...cap],
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return copy;
}

/**
 * Caps carried across a (re-)grant, pruned to the new pack permissions.
 * Entries are kept even when pruning empties them: dropping the entry
 * would silently turn "restricted" back into "inherits everything".
 */
function prunedModules(
  modules: Record<string, PackPermission[]> | undefined,
  permissions: readonly PackPermission[],
): Record<string, PackPermission[]> | undefined {
  if (modules === undefined) return undefined;
  const pruned: Record<string, PackPermission[]> = {};
  for (const [moduleId, cap] of Object.entries(modules)) {
    Object.defineProperty(pruned, moduleId, {
      value: cap.filter((permission) => permissions.includes(permission)),
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return pruned;
}

/**
 * Strict on purpose: any malformed entry makes the whole file corrupt, so a
 * tampered or half-written grants file can never keep a subset of consents.
 */
function sanitizeGrants(
  value: Record<string, unknown>,
  fileVersion: number,
): Record<string, ModulePackGrant> | null {
  const entries = Object.entries(value);
  if (entries.length > MAX_MODULE_PACK_GRANTS) return null;
  const grants: Record<string, ModulePackGrant> = {};
  for (const [packId, rawGrant] of entries) {
    if (!isValidPackId(packId)) return null;
    const grant = parseGrant(rawGrant, fileVersion);
    if (grant === null) return null;
    Object.defineProperty(grants, packId, {
      value: grant,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return grants;
}

export function parseModulePackGrants(text: string): ModulePackGrantsParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return corruptGrants('not valid JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return corruptGrants('must be an object');
  }
  const record = raw as Record<string, unknown>;
  if (Object.keys(record).sort().join(',') !== 'grants,version') {
    return corruptGrants('unexpected fields');
  }
  // v1 files migrate in memory (no caps); the next write stores v2. The
  // primary file is never rewritten by a read.
  if (
    record.version !== MODULEPACK_GRANTS_VERSION &&
    record.version !== MODULEPACK_GRANTS_LEGACY_VERSION
  ) {
    return corruptGrants('unsupported version');
  }
  if (typeof record.grants !== 'object' || record.grants === null || Array.isArray(record.grants)) {
    return corruptGrants('grants must be an object');
  }
  const grants = sanitizeGrants(record.grants as Record<string, unknown>, record.version as number);
  if (grants === null) return corruptGrants('invalid grant entry');
  return {
    state: { version: MODULEPACK_GRANTS_VERSION, grants },
    corrupt: false,
    warning: null,
  };
}

export function serializeModulePackGrants(state: ModulePackGrantsState): string {
  return `${JSON.stringify({ version: MODULEPACK_GRANTS_VERSION, grants: state.grants }, null, 2)}\n`;
}

/**
 * Serializes module-pack operations. The state controller and the installer
 * share one queue (wired in main/index.ts) so import/uninstall can never race
 * a toggle, consent change, or list scan over the same folders and state files.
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
  /** Scans packs with saved enable/disable state and consent metadata. */
  list(): Promise<ModulePackScanResult>;
  /**
   * Persists a toggle for an existing valid pack. Disabling stops running
   * instances immediately (M3c-1); enabling applies after restart.
   */
  setEnabled(packId: string, enabled: boolean): Promise<ModulePackSetEnabledResult>;
  /**
   * Persists execution consent for an existing valid pack. Revoking stops
   * running instances immediately (M3c-1); granting applies after restart.
   */
  setConsent(
    packId: string,
    granted: boolean,
    expected?: ModulePackConsentExpected,
  ): Promise<ModulePackSetConsentResult>;
  /**
   * Permissions currently granted to a pack, from the latest grants state
   * this controller has read or written. Synchronous and queue-free so
   * future side-effecting capabilities (files/network/storage) can check
   * at call time; empty after consent is revoked. Never trust permissions
   * supplied by the renderer instead of this.
   */
  currentGrantedPermissions(packId: string): readonly PackPermission[];
  /**
   * Network hosts currently granted to a pack (M3c-3), from the same cache
   * as currentGrantedPermissions. Future network.fetch must check the
   * destination against these granted hosts, never the manifest's declared
   * hosts; empty after consent is revoked.
   */
  currentGrantedHosts(packId: string): readonly string[];
  /**
   * Secret declarations currently granted to a pack (M4a-1), from the same
   * cache. M4a-2 injection requires the destination host in these granted
   * hosts and in the served declaration's hosts (intersection); empty
   * after consent is revoked. Values are never exposed here.
   */
  currentGrantedSecrets(packId: string): readonly ModulePackSecretGrant[];
  /**
   * Sets or clears (`null`) the user's per-module permission cap (D6)
   * inside the existing pack grant. The module must exist in a fresh
   * scan; a cap beyond the pack grant is refused
   * (`permission-not-granted`), never truncated, so the stored cap always
   * matches the request and a stale UI cannot silently widen/narrow.
   * Without a pack grant there is nowhere to store a cap
   * (`not-granted`); clearing without a grant is an idempotent no-op.
   * An empty array means the module runs with no permissions. Persisting
   * updates the grants cache immediately, and main's permission checks
   * intersect the registry snapshot with that cache (R1), so narrowing
   * applies at once even if the caller's reconcile (re-snapshot + apply
   * event) fails; widening still needs the re-snapshot.
   */
  setModulePermissions(
    packId: string,
    moduleId: string,
    permissions: readonly PackPermission[] | null,
  ): Promise<ModulePackSetModulePermissionsResult>;
  /**
   * Permission ceiling currently granted to one module (D6), from the
   * same cache as currentGrantedPermissions: the module's cap when set,
   * otherwise the whole pack grant; empty when there is no grant or the
   * cap is empty (use list()'s `moduleGrants` to tell those apart).
   * Synchronous and queue-free; module existence is not checked here
   * (the registry snapshot is the authority for known modules).
   */
  currentModuleGrantedPermissions(packId: string, moduleId: string): readonly PackPermission[];
  /**
   * Settings-pane secret presence (M4a-1). Main re-scans inside the queue
   * and requires a valid, enabled pack whose current declaration is fully
   * granted including `secrets`; values are never returned.
   */
  secretStatus(packId: string): Promise<ModulePackSecretStatusResult>;
  /** Stores one secret from the settings input (same authorization). */
  secretSet(packId: string, secretId: string, value: string): Promise<ModulePackSecretWriteResult>;
  /**
   * Deletes one stored secret. Deletion only requires a valid pack that
   * declares the id (no enable/consent needed, works when encryption is
   * unavailable), so a stored value can always be removed.
   */
  secretClear(packId: string, secretId: string): Promise<ModulePackSecretWriteResult>;
  /** Removes a pack id from the disabled list (uninstall / fresh import). */
  removeDisabled(packId: string): Promise<ModulePackSetEnabledResult>;
  /**
   * Same as removeDisabled without taking the queue. Only for callers that
   * already hold the shared queue (the installer); calling it outside the
   * queue would reintroduce the race the queue exists to prevent.
   */
  removeDisabledWithinExclusive(packId: string): Promise<ModulePackSetEnabledResult>;
  /** Records a grant from the installer while it already holds the queue. */
  recordGrantWithinExclusive(
    packId: string,
    permissions: readonly PackPermission[],
    version: string,
    hosts: readonly string[],
    secrets: readonly ModulePackSecretGrant[],
  ): Promise<ModulePackSetEnabledResult>;
  /** Removes a grant from the installer while it already holds the queue. */
  clearGrantWithinExclusive(packId: string): Promise<ModulePackSetEnabledResult>;
  /** Exact grant snapshot for installer rollback (queue already held). */
  snapshotGrantWithinExclusive(packId: string): Promise<ModulePackGrant | null>;
  /** Restores an exact snapshot (or absence) after a failed installer step. */
  restoreGrantWithinExclusive(
    packId: string,
    grant: ModulePackGrant | null,
  ): Promise<ModulePackSetEnabledResult>;
  /** list() without taking the queue; caller must already hold it (v0.5.0). */
  listWithinExclusive(): Promise<ModulePackScanResult>;
}

export interface ModulePackControllerOptions {
  readonly store: Pick<DataStore, 'load' | 'save'>;
  readonly packsDir: string;
  /** Shared queue; defaults to a private one. */
  readonly queue?: ModulePackQueue;
  /** Injectable clock for deterministic grant timestamps. */
  readonly now?: () => number;
  /**
   * Called inside the queue after a disable/revoke has been persisted, so
   * the caller can stop serving and unload running instances live (M3c-1).
   * Never called for a failed/rolled-back change, a grant, or an enable.
   */
  readonly onUnload?: (event: ModulePackUnloadEvent) => void;
  /**
   * Secret store (M4a-1). Consent revocation deletes the pack's secrets
   * before the grant is cleared, granting prunes entries the new
   * declaration no longer covers, and the settings secret operations are
   * authorized here against the fresh scan + grant.
   */
  readonly secrets?: ModulePackSecrets;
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

async function readGrants(
  store: Pick<DataStore, 'load' | 'save'>,
): Promise<{
  readonly state: ModulePackGrantsState;
  readonly warning: string | null;
  /** True when the file could not be trusted; stale-grant cleanup is skipped. */
  readonly corrupt: boolean;
}> {
  let text: string | null;
  try {
    text = await store.load(MODULEPACK_GRANTS_DATA_NAME);
  } catch (error) {
    return {
      state: EMPTY_GRANTS,
      warning: `could not read ${MODULEPACK_GRANTS_DATA_NAME}.json (${error instanceof Error ? error.message : String(error)}); all module packs require consent`,
      corrupt: true,
    };
  }
  if (text === null) return { state: EMPTY_GRANTS, warning: null, corrupt: false };

  const parsed = parseModulePackGrants(text);
  if (parsed.corrupt) {
    await store.save(MODULEPACK_GRANTS_BACKUP_DATA_NAME, text).catch(() => undefined);
  }
  return { state: parsed.state, warning: parsed.warning, corrupt: parsed.corrupt };
}

function copyGrantMap(grants: Record<string, ModulePackGrant>): Record<string, ModulePackGrant> {
  const copy: Record<string, ModulePackGrant> = {};
  for (const [id, grant] of Object.entries(grants)) {
    Object.defineProperty(copy, id, {
      value: grant,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return copy;
}

function normalizedPermissions(permissions: readonly PackPermission[]): PackPermission[] {
  const result: PackPermission[] = [];
  for (const permission of permissions) {
    if (!(PACK_PERMISSIONS as readonly string[]).includes(permission)) continue;
    if (!result.includes(permission)) result.push(permission);
  }
  return result;
}

export function createModulePackController(options: ModulePackControllerOptions): ModulePackController {
  const { store, packsDir } = options;
  const serialized = options.queue ?? createModulePackQueue();
  const now = options.now ?? (() => Date.now());
  // Latest grants this controller has read or successfully written, for
  // synchronous currentGrantedPermissions checks outside the queue. The
  // startup list() populates it before any window exists.
  let grantsCache: Record<string, ModulePackGrant> = {};

  async function readGrantsCached(): Promise<Awaited<ReturnType<typeof readGrants>>> {
    const result = await readGrants(store);
    grantsCache = copyGrantMap(result.state.grants);
    return result;
  }

  async function writeGrants(grants: Record<string, ModulePackGrant>): Promise<ModulePackSetEnabledResult> {
    try {
      await store.save(
        MODULEPACK_GRANTS_DATA_NAME,
        serializeModulePackGrants({ version: MODULEPACK_GRANTS_VERSION, grants }),
      );
      grantsCache = copyGrantMap(grants);
      return { ok: true };
    } catch {
      return { ok: false, reason: 'write-failed' };
    }
  }

  async function listUnlocked(): Promise<ModulePackScanResult> {
    const { state, warning: stateWarning } = await readState(store);
    const grantsRead = await readGrantsCached();
    const scan = await scanModulePacks(packsDir, { disabled: new Set(state.disabled) });
    const warnings: string[] = [];
    if (stateWarning !== null) warnings.push(stateWarning);
    if (grantsRead.warning !== null) warnings.push(grantsRead.warning);
    warnings.push(...scan.warnings);

    // Drop grants whose pack folder no longer exists (hand-deleted folder or
    // a crash mid-uninstall), so a later hand-placed pack with the same id
    // cannot inherit consent. Never clean up when the grants file is
    // untrusted or the scan was truncated (cap exceeded / folder unreadable):
    // an unscanned pack must not lose its grant. Invalid packs still count
    // as present by folder name.
    let grants = grantsRead.state.grants;
    if (!grantsRead.corrupt && scan.warnings.length === 0) {
      const present = new Set(scan.packs.map((pack) => pack.dirName.toLowerCase()));
      const stale = Object.keys(grants).filter(
        (packId) => packId !== 'builtin' && !present.has(packId.toLowerCase()),
      );
      if (stale.length > 0) {
        // Delete each stale pack's stored secrets first and only drop the
        // grant once its secrets are gone: the pack folder is gone, so a
        // later hand-placed pack must not resurrect either. A pack whose
        // secret deletion fails keeps its grant, so the next scan sees it
        // as stale again and retries the deletion.
        const cleaned = copyGrantMap(grants);
        const removable: string[] = [];
        let secretRemovalFailed = false;
        for (const packId of stale) {
          if (options.secrets !== undefined) {
            const removed = await options.secrets.deletePackSecretsWithinExclusive(packId);
            if (!removed.ok) {
              secretRemovalFailed = true;
              continue;
            }
          }
          removable.push(packId);
          delete cleaned[packId];
        }
        if (secretRemovalFailed) {
          warnings.push(
            'could not remove stored secrets for a removed module pack; it will be retried on the next scan',
          );
        }
        if (removable.length > 0) {
          const saved = await writeGrants(cleaned);
          if (saved.ok) {
            grants = cleaned;
          } else {
            warnings.push(
              `could not remove stale execution consent for ${removable.join(', ')}; it will be retried on the next scan`,
            );
          }
        }
      }
    }

    return {
      packs: scan.packs.map((pack) => {
        const grant = pack.manifest !== undefined ? grants[pack.manifest.id] : undefined;
        const moduleGrants = grant?.modules === undefined ? undefined : copyModules(grant.modules);
        return {
          ...pack,
          consent: modulePackConsentFor(pack, grant),
          ...(moduleGrants === undefined ? {} : { moduleGrants }),
        };
      }),
      warnings,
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

  async function recordGrantUnlocked(
    packId: string,
    permissions: readonly PackPermission[],
    version: string,
    hosts: readonly string[],
    secrets: readonly ModulePackSecretGrant[],
  ): Promise<ModulePackSetEnabledResult> {
    if (packId === 'builtin') return { ok: false, reason: 'builtin' };
    if (!isValidPackId(packId)) return { ok: false, reason: 'invalid-pack-id' };
    // Hosts come from main's own scan of the manifest, never the renderer.
    // A network grant without valid hosts must not be recorded at all.
    const normalized = normalizedPermissions(permissions);
    let grantedHosts: string[] | undefined;
    if (normalized.includes('network')) {
      const valid = normalizeNetworkHosts([...hosts]);
      if (valid === null) return { ok: false, reason: 'write-failed' };
      grantedHosts = valid;
    }
    let grantedSecrets: ModulePackSecretGrant[] | undefined;
    if (normalized.includes('secrets')) {
      if (grantedHosts === undefined) return { ok: false, reason: 'write-failed' };
      const valid = normalizeSecretGrants(secrets);
      if (valid === null) return { ok: false, reason: 'write-failed' };
      if (!valid.every((entry) => entry.hosts.every((host) => grantedHosts.includes(host)))) {
        return { ok: false, reason: 'write-failed' };
      }
      grantedSecrets = valid;
    } else if (secrets.length > 0) {
      return { ok: false, reason: 'write-failed' };
    }
    const { state } = await readGrantsCached();
    const grants = copyGrantMap(state.grants);
    if (!(packId in grants) && Object.keys(grants).length >= MAX_MODULE_PACK_GRANTS) {
      return { ok: false, reason: 'too-many' };
    }
    // User caps survive a (re-)grant or replacement, pruned to the new
    // pack permissions (D6): re-consenting must not silently un-restrict
    // a module the user capped.
    const modules = prunedModules(grants[packId]?.modules, normalized);
    Object.defineProperty(grants, packId, {
      value: {
        permissions: normalized,
        ...(grantedHosts === undefined ? {} : { hosts: grantedHosts }),
        ...(grantedSecrets === undefined ? {} : { secrets: grantedSecrets }),
        ...(modules === undefined ? {} : { modules }),
        version,
        grantedAt: new Date(now()).toISOString(),
      },
      enumerable: true,
      configurable: true,
      writable: true,
    });
    return writeGrants(grants);
  }

  async function snapshotGrantUnlocked(packId: string): Promise<ModulePackGrant | null> {
    if (!isValidPackId(packId)) return null;
    const { state } = await readGrantsCached();
    const grant = state.grants[packId];
    return grant === undefined
      ? null
      : {
          permissions: [...grant.permissions],
          ...(grant.hosts === undefined ? {} : { hosts: [...grant.hosts] }),
          ...(grant.secrets === undefined
            ? {}
            : {
                secrets: grant.secrets.map((entry) => ({
                  id: entry.id,
                  hosts: [...entry.hosts],
                })),
              }),
          ...(grant.modules === undefined ? {} : { modules: copyModules(grant.modules) }),
          version: grant.version,
          grantedAt: grant.grantedAt,
        };
  }

  async function restoreGrantUnlocked(
    packId: string,
    grant: ModulePackGrant | null,
  ): Promise<ModulePackSetEnabledResult> {
    if (packId === 'builtin') return { ok: false, reason: 'builtin' };
    if (!isValidPackId(packId)) return { ok: false, reason: 'invalid-pack-id' };
    if (grant !== null && parseGrant(grant, MODULEPACK_GRANTS_VERSION) === null) {
      return { ok: false, reason: 'invalid-pack-id' };
    }
    const { state } = await readGrantsCached();
    const grants = copyGrantMap(state.grants);
    if (grant === null) {
      if (!(packId in grants)) return { ok: true };
      delete grants[packId];
    } else {
      if (!(packId in grants) && Object.keys(grants).length >= MAX_MODULE_PACK_GRANTS) {
        return { ok: false, reason: 'too-many' };
      }
      Object.defineProperty(grants, packId, {
        value: {
          permissions: [...grant.permissions],
          ...(grant.hosts === undefined ? {} : { hosts: [...grant.hosts] }),
          ...(grant.secrets === undefined
            ? {}
            : {
                secrets: grant.secrets.map((entry) => ({
                  id: entry.id,
                  hosts: [...entry.hosts],
                })),
              }),
          ...(grant.modules === undefined ? {} : { modules: copyModules(grant.modules) }),
          version: grant.version,
          grantedAt: grant.grantedAt,
        },
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    return writeGrants(grants);
  }

  async function clearGrantUnlocked(packId: string): Promise<ModulePackSetEnabledResult> {
    if (packId === 'builtin') return { ok: false, reason: 'builtin' };
    if (!isValidPackId(packId)) return { ok: false, reason: 'invalid-pack-id' };
    const { state } = await readGrantsCached();
    if (!(packId in state.grants)) return { ok: true };
    const grants = copyGrantMap(state.grants);
    delete grants[packId];
    return writeGrants(grants);
  }

  type SecretAuthorization =
    | { ok: true; declaredIds: string[] }
    | { ok: false; reason: 'unknown-pack' | 'permission-denied' | 'unsupported' };

  /**
   * Authorizes a settings secret operation from main's own fresh scan and
   * grant (queue already held): the pack must be valid, enabled, declare
   * `secrets`, and its current declaration must be fully granted. With
   * `forClear`, only a valid pack is required (the caller then checks the
   * declared id): deleting a stored value must stay possible while the
   * pack is disabled or unconsented. Nothing about permissions is taken
   * from the renderer.
   */
  async function authorizeSecretsUnlocked(
    packId: string,
    forClear = false,
  ): Promise<SecretAuthorization> {
    if (options.secrets === undefined) return { ok: false, reason: 'unsupported' };
    const { state } = await readState(store);
    const scan = await scanModulePacks(packsDir, { disabled: new Set(state.disabled) });
    const pack = scan.packs.find(
      (candidate) =>
        candidate.status === 'ok' &&
        candidate.manifest !== undefined &&
        candidate.manifest.id === packId,
    );
    if (pack === undefined || pack.manifest === undefined) {
      return { ok: false, reason: 'unknown-pack' };
    }
    const { state: grantsState } = await readGrantsCached();
    const grant = grantsState.grants[packId];
    if (
      !forClear &&
      (!pack.enabled ||
        !pack.permissions.includes('secrets') ||
        modulePackConsentFor(pack, grant) !== 'granted')
    ) {
      return { ok: false, reason: 'permission-denied' };
    }
    return {
      ok: true,
      declaredIds: (pack.manifest.secrets ?? []).map((secret) => secret.id),
    };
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
        // Persisted: stop running instances now (M3c-1). Enabling stays a
        // next-launch change because module registration happens at boot.
        if (!enabled) options.onUnload?.({ packId, reason: 'disabled' });
        return { ok: true };
      }),
    setConsent: (packId, granted, expected) =>
      serialized(async (): Promise<ModulePackSetConsentResult> => {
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
        if (pack === undefined || pack.manifest === undefined) {
          return { ok: false, reason: 'unknown-pack' };
        }
        if (!granted) {
          // Stored secrets are deleted before the grant is cleared: if the
          // deletion fails the revoke aborts with consent intact (retryable),
          // and if clearing then fails the values are already gone, which is
          // the safe direction.
          if (options.secrets !== undefined) {
            const removed = await options.secrets.deletePackSecretsWithinExclusive(packId);
            if (!removed.ok) return { ok: false, reason: 'write-failed' };
          }
          const result = await clearGrantUnlocked(packId);
          // Persisted: stop running instances now (M3c-1). Granting stays a
          // next-launch change because module registration happens at boot.
          if (result.ok) options.onUnload?.({ packId, reason: 'revoked' });
          return result;
        }
        // The dialog showed one manifest; record only if the fresh scan
        // still matches it exactly, so a hand-edit between display and
        // confirmation cannot widen what was consented to (M3c-4 A0). The
        // recorded values always come from this scan, never the renderer.
        const scannedHosts = [...(pack.manifest.network?.hosts ?? [])].sort();
        const scannedSecrets = declaredSecretGrants(pack.manifest.secrets);
        const matches =
          expected !== undefined &&
          expected.version === pack.manifest.version &&
          [...expected.permissions].sort().join(',') ===
            [...pack.permissions].sort().join(',') &&
          [...expected.networkHosts].sort().join(',') === scannedHosts.join(',') &&
          secretGrantsEqual(expected.secrets, scannedSecrets);
        if (!matches) return { ok: false, reason: 'changed' };
        if (options.secrets !== undefined) {
          const previous = await snapshotGrantUnlocked(packId);
          const pruned = await options.secrets.pruneWithinExclusive(
            packId,
            secretIdsToKeep(previous?.secrets, scannedSecrets),
          );
          if (!pruned.ok) return { ok: false, reason: 'write-failed' };
        }
        return recordGrantUnlocked(
          packId,
          pack.permissions,
          pack.manifest.version,
          scannedHosts,
          scannedSecrets,
        );
      }),
    currentGrantedPermissions: (packId) => {
      if (!isValidPackId(packId)) return [];
      const grant = grantsCache[packId];
      return grant === undefined ? [] : [...grant.permissions];
    },
    currentGrantedHosts: (packId) => {
      if (!isValidPackId(packId)) return [];
      const grant = grantsCache[packId];
      return grant?.hosts === undefined ? [] : [...grant.hosts];
    },
    currentGrantedSecrets: (packId) => {
      if (!isValidPackId(packId)) return [];
      const grant = grantsCache[packId];
      if (grant?.secrets === undefined) return [];
      return grant.secrets.map((entry) => ({ id: entry.id, hosts: [...entry.hosts] }));
    },
    setModulePermissions: (packId, moduleId, permissions) =>
      serialized(async (): Promise<ModulePackSetModulePermissionsResult> => {
        if (packId === 'builtin') return { ok: false, reason: 'builtin' };
        if (!isValidPackId(packId)) return { ok: false, reason: 'invalid-pack-id' };
        if (!isValidModuleId(moduleId)) return { ok: false, reason: 'invalid-module-id' };
        if (permissions !== null) {
          const seen = new Set<string>();
          for (const permission of permissions) {
            if (
              !(PACK_PERMISSIONS as readonly string[]).includes(permission) ||
              seen.has(permission)
            ) {
              return { ok: false, reason: 'invalid-permission' };
            }
            seen.add(permission);
          }
        }
        // The module must exist in main's own fresh scan; caps for
        // unknown ids are only ever kept from the hand-edited file.
        const { state } = await readState(store);
        const scan = await scanModulePacks(packsDir, { disabled: new Set(state.disabled) });
        const pack = scan.packs.find(
          (candidate) =>
            candidate.status === 'ok' &&
            candidate.manifest !== undefined &&
            candidate.manifest.id === packId,
        );
        if (pack === undefined || pack.manifest === undefined) {
          return { ok: false, reason: 'unknown-pack' };
        }
        if (!pack.manifest.modules.some((mod) => mod.id === moduleId)) {
          return { ok: false, reason: 'unknown-module' };
        }
        const { state: grantsState } = await readGrantsCached();
        const grant = grantsState.grants[packId];
        if (grant === undefined) {
          // Clearing is idempotent; setting needs a grant to live in.
          return permissions === null ? { ok: true } : { ok: false, reason: 'not-granted' };
        }
        if (
          permissions !== null &&
          !permissions.every((permission) => grant.permissions.includes(permission))
        ) {
          return { ok: false, reason: 'permission-not-granted' };
        }
        const modules = grant.modules === undefined ? {} : copyModules(grant.modules);
        if (permissions === null) {
          if (!(moduleId in modules)) return { ok: true };
          delete modules[moduleId];
        } else {
          Object.defineProperty(modules, moduleId, {
            value: PACK_PERMISSIONS.filter((permission) => permissions.includes(permission)),
            enumerable: true,
            configurable: true,
            writable: true,
          });
        }
        const grants = copyGrantMap(grantsState.grants);
        const nextGrant: ModulePackGrant = {
          permissions: [...grant.permissions],
          ...(grant.hosts === undefined ? {} : { hosts: [...grant.hosts] }),
          ...(grant.secrets === undefined
            ? {}
            : {
                secrets: grant.secrets.map((entry) => ({
                  id: entry.id,
                  hosts: [...entry.hosts],
                })),
              }),
          // Removing the last cap omits the field (canonical form).
          ...(Object.keys(modules).length === 0 ? {} : { modules }),
          version: grant.version,
          grantedAt: grant.grantedAt,
        };
        Object.defineProperty(grants, packId, {
          value: nextGrant,
          enumerable: true,
          configurable: true,
          writable: true,
        });
        const written = await writeGrants(grants);
        return written.ok ? written : { ok: false, reason: 'write-failed' };
      }),
    currentModuleGrantedPermissions: (packId, moduleId) => {
      if (!isValidPackId(packId) || !isValidModuleId(moduleId)) return [];
      const grant = grantsCache[packId];
      if (grant === undefined) return [];
      const cap = grant.modules?.[moduleId];
      return cap === undefined ? [...grant.permissions] : [...cap];
    },
    secretStatus: (packId) =>
      serialized(async (): Promise<ModulePackSecretStatusResult> => {
        if (packId === 'builtin') return { ok: false, reason: 'builtin' };
        if (!isValidPackId(packId)) return { ok: false, reason: 'invalid-pack-id' };
        const authorized = await authorizeSecretsUnlocked(packId);
        if (!authorized.ok) return authorized;
        // authorizeSecretsUnlocked already required the store to exist.
        const secrets = options.secrets;
        if (secrets === undefined) return { ok: false, reason: 'unsupported' };
        return secrets.statusWithinExclusive(packId, authorized.declaredIds);
      }),
    secretSet: (packId, secretId, value) =>
      serialized(async (): Promise<ModulePackSecretWriteResult> => {
        if (packId === 'builtin') return { ok: false, reason: 'builtin' };
        if (!isValidPackId(packId)) return { ok: false, reason: 'invalid-pack-id' };
        const authorized = await authorizeSecretsUnlocked(packId);
        if (!authorized.ok) return authorized;
        if (!authorized.declaredIds.includes(secretId)) {
          return { ok: false, reason: 'unknown-secret' };
        }
        const secrets = options.secrets;
        if (secrets === undefined) return { ok: false, reason: 'unsupported' };
        // Drop entries for ids no longer declared before writing, so stale
        // ciphertext cannot linger past a declaration change.
        const pruned = await secrets.pruneWithinExclusive(packId, new Set(authorized.declaredIds));
        if (!pruned.ok) return pruned;
        return secrets.setWithinExclusive(packId, secretId, value);
      }),
    secretClear: (packId, secretId) =>
      serialized(async (): Promise<ModulePackSecretWriteResult> => {
        if (packId === 'builtin') return { ok: false, reason: 'builtin' };
        if (!isValidPackId(packId)) return { ok: false, reason: 'invalid-pack-id' };
        const authorized = await authorizeSecretsUnlocked(packId, true);
        if (!authorized.ok) return authorized;
        if (!authorized.declaredIds.includes(secretId)) {
          return { ok: false, reason: 'unknown-secret' };
        }
        const secrets = options.secrets;
        if (secrets === undefined) return { ok: false, reason: 'unsupported' };
        return secrets.clearWithinExclusive(packId, secretId);
      }),
    removeDisabled: (packId) => serialized(() => removeDisabledUnlocked(packId)),
    removeDisabledWithinExclusive: (packId) => removeDisabledUnlocked(packId),
    recordGrantWithinExclusive: (packId, permissions, version, hosts, secrets) =>
      recordGrantUnlocked(packId, permissions, version, hosts, secrets),
    clearGrantWithinExclusive: (packId) => clearGrantUnlocked(packId),
    snapshotGrantWithinExclusive: (packId) => snapshotGrantUnlocked(packId),
    restoreGrantWithinExclusive: (packId, grant) => restoreGrantUnlocked(packId, grant),
    listWithinExclusive: () => listUnlocked(),
  };
}
