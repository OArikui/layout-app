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
 * race import/uninstall/toggle/consent changes. Writes are write-through:
 * a `set`/`remove` resolves only after the data store's atomic write
 * (temp + rename) has landed, so there is no debounce window in which a
 * crash or kill loses an acknowledged write (v0.5.0; v0.4.0 debounced
 * 500 ms and flushed on quit). A failed write reports `write-failed` and
 * rolls the in-memory change back, so memory and disk never disagree
 * about what was acknowledged. Because every write rewrites the whole
 * pack file on the shared queue, writes are budgeted per pack per
 * trailing minute (`STORAGE_WRITE_RATE_PER_MINUTE` writes and
 * `STORAGE_WRITE_BYTES_PER_MINUTE` charged bytes, a write charged the
 * larger of its value bytes and the pack total after it): the budget
 * is reserved synchronously before queueing, so an over-budget write
 * is refused `rate-limited` at once and never sits in the shared
 * queue ahead of revoke/uninstall, and the reservation is settled
 * against the loaded pack size just before persisting. Operations
 * refused before any write attempt (permission, quota, invalid, a
 * no-op remove) refund their reservation; an attempted write stays
 * charged even when it fails. `flush`/`hasPendingFlush` remain for the
 * quit gate, which now simply finds nothing pending. A corrupt file is
 * backed up to `<name>.bak.json`, treated as empty, and warned about
 * once, mirroring `modulepack.state`.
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
  STORAGE_WRITE_BYTES_PER_MINUTE,
  STORAGE_WRITE_RATE_PER_MINUTE,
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
interface ParsedPackData {
  data: PackData;
  /** Sum of serialized value bytes (pack quota basis), computed once. */
  totalBytes: number;
  /** Per-module, per-key serialized value bytes for delta updates. */
  keyBytes: Map<string, Map<string, number>>;
}

function parseModulePackDataWithBytes(text: string): ParsedPackData | null {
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
  const keyBytes = new Map<string, Map<string, number>>();
  let totalBytes = 0;
  for (const [moduleId, rawModule] of Object.entries(raw.modules)) {
    if (!isValidModuleId(moduleId) || !isRecord(rawModule)) return null;
    const entries = Object.entries(rawModule);
    if (entries.length > STORAGE_MAX_KEYS_PER_MODULE) return null;
    const moduleData: ModuleData = {};
    const moduleKeyBytes = new Map<string, number>();
    for (const [key, value] of entries) {
      if (!isValidStorageKey(key)) return null;
      const bytes = storageValueBytes(value);
      if (bytes === null || bytes > STORAGE_MAX_VALUE_BYTES) return null;
      totalBytes += bytes;
      if (totalBytes > STORAGE_MAX_PACK_BYTES) return null;
      moduleKeyBytes.set(key, bytes);
      defineValue(moduleData, key, value);
    }
    keyBytes.set(moduleId, moduleKeyBytes);
    defineValue(modules, moduleId, moduleData);
  }
  return {
    data: { version: MODULEPACK_DATA_VERSION, modules },
    totalBytes,
    keyBytes,
  };
}

export function parseModulePackData(text: string): PackData | null {
  return parseModulePackDataWithBytes(text)?.data ?? null;
}

export function serializeModulePackData(data: PackData): string {
  return `${JSON.stringify(data, null, 2)}\n`;
}

export interface ModulePackStorageOptions {
  readonly store: Pick<DataStore, 'load' | 'save' | 'remove'>;
  /** Shared module-pack queue (same one as state controller + installer). */
  readonly queue: ModulePackQueue;
  /**
   * Live access check for module operations: served this launch, the
   * `storage` permission currently granted to the pack, and `storage`
   * declared by the calling module in the served snapshot (M4b). Checked
   * inside the queue at call time, so a revoke/disable queued ahead of
   * the operation wins.
   */
  readonly canAccess: (packId: string, moduleId: string) => boolean;
  readonly warn?: (message: string) => void;
  /** Injectable clock for deterministic write-budget tests. */
  readonly now?: () => number;
}

export interface ModulePackStorage {
  /** One module operation; permission and quotas enforced in main. */
  operate(
    packId: string,
    moduleId: string,
    request: ModulePackStorageRequest,
  ): Promise<ModulePackStorageResult>;
  /**
   * Private-storage usage in serialized value bytes, the same basis as the
   * pack quota (settings pane); 0 when none/corrupt/unreadable.
   */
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
  /**
   * Quit path: waits for queued operations to settle. Writes are
   * write-through, so there is normally nothing left to flush.
   */
  flush(): Promise<void>;
  /** True while a write has not reached disk yet (quit gate). */
  hasPendingFlush(): boolean;
}

interface PackCacheEntry {
  data: PackData;
  /**
   * Running sum of serialized value bytes, maintained by delta on
   * set/remove/load so a set never re-serializes every value to check the
   * pack quota (at the 5 MiB cap that was ~5 MB of stringify per set).
   */
  totalBytes: number;
  keyBytes: Map<string, Map<string, number>>;
  warnedCorrupt: boolean;
}

export function createModulePackStorage(options: ModulePackStorageOptions): ModulePackStorage {
  const { store, queue } = options;
  const warn = options.warn ?? ((message: string) => console.warn(message));
  const now = options.now ?? Date.now;
  const cache = new Map<string, PackCacheEntry>();

  const warnedLoadFailure = new Set<string>();

  /**
   * One budgeted write. Reserved synchronously in `operate` before the
   * operation joins the shared queue (estimated bytes), then settled
   * inside the queue just before persisting (actual charged bytes,
   * stamped at write time). An unsettled reservation whose operation
   * is refused before any write attempt is refunded by `operate`.
   */
  interface WriteReservation {
    at: number;
    bytes: number;
    settled: boolean;
  }
  /** Write reservations/attempts per pack inside the trailing minute. */
  const writeWindows = new Map<string, WriteReservation[]>();

  function writeWindow(packId: string): WriteReservation[] {
    const cutoff = now() - 60_000;
    const kept = (writeWindows.get(packId) ?? []).filter((entry) => entry.at > cutoff);
    if (kept.length === 0) writeWindows.delete(packId);
    else writeWindows.set(packId, kept);
    return kept;
  }

  /**
   * Admits one write against the pack budget or returns null. Runs
   * before queueing, so a refused write never occupies the shared
   * queue; admitted queued writes are bounded by the same budget.
   */
  function reserveWrite(packId: string, estimatedBytes: number): WriteReservation | null {
    const window = writeWindow(packId);
    if (window.length >= STORAGE_WRITE_RATE_PER_MINUTE) return null;
    const used = window.reduce((sum, entry) => sum + entry.bytes, 0);
    if (used + estimatedBytes > STORAGE_WRITE_BYTES_PER_MINUTE) return null;
    const reservation: WriteReservation = { at: now(), bytes: estimatedBytes, settled: false };
    window.push(reservation);
    writeWindows.set(packId, window);
    return reservation;
  }

  function refundWrite(packId: string, reservation: WriteReservation): void {
    const window = writeWindows.get(packId);
    if (window === undefined) return;
    const index = window.indexOf(reservation);
    if (index >= 0) window.splice(index, 1);
    if (window.length === 0) writeWindows.delete(packId);
  }

  /**
   * Settles a reservation to its actual charged bytes just before the
   * write is attempted. The estimate can understate the charge (the
   * pack file was not loaded yet when the write was admitted), so the
   * hard bound is re-checked against writes actually attempted inside
   * the trailing minute; over budget refuses without persisting.
   */
  function settleWrite(
    packId: string,
    reservation: WriteReservation,
    actualBytes: number,
  ): boolean {
    const window = writeWindow(packId);
    let settledCount = 0;
    let settledBytes = 0;
    for (const entry of window) {
      if (entry === reservation || !entry.settled) continue;
      settledCount += 1;
      settledBytes += entry.bytes;
    }
    if (
      settledCount >= STORAGE_WRITE_RATE_PER_MINUTE ||
      settledBytes + actualBytes > STORAGE_WRITE_BYTES_PER_MINUTE
    ) {
      refundWrite(packId, reservation);
      return false;
    }
    reservation.at = now();
    reservation.bytes = actualBytes;
    reservation.settled = true;
    if (!window.includes(reservation)) {
      window.push(reservation);
      writeWindows.set(packId, window);
    }
    return true;
  }

  /**
   * Loads and caches one pack. A missing file is empty storage; a corrupt
   * file is backed up and treated as empty. Any other read failure (the
   * store only throws for non-ENOENT errors) propagates WITHOUT caching:
   * caching an empty entry would let the next set overwrite a file we
   * merely failed to read. The next operation retries the load.
   */
  async function loadPack(packId: string): Promise<PackCacheEntry> {
    const cached = cache.get(packId);
    if (cached !== undefined) return cached;
    let text: string | null;
    try {
      text = await store.load(modulePackDataName(packId));
    } catch (error) {
      if (!warnedLoadFailure.has(packId)) {
        warnedLoadFailure.add(packId);
        warn(
          `modulepacks: could not read ${modulePackDataName(packId)}.json (${error instanceof Error ? error.message : String(error)}); storage operations will fail until it can be read`,
        );
      }
      throw error;
    }
    warnedLoadFailure.delete(packId);
    const entry: PackCacheEntry = {
      data: { version: MODULEPACK_DATA_VERSION, modules: {} },
      totalBytes: 0,
      keyBytes: new Map(),
      warnedCorrupt: false,
    };
    if (text !== null) {
      const parsed = parseModulePackDataWithBytes(text);
      if (parsed === null) {
        // Keep the corrupt bytes for diagnosis; never overwrite the primary
        // until the pack itself writes new data.
        await store.save(modulePackDataBackupName(packId), text).catch(() => undefined);
        entry.warnedCorrupt = true;
        warn(
          `modulepacks: ${modulePackDataName(packId)}.json is invalid; backed up and treating storage as empty`,
        );
      } else {
        entry.data = parsed.data;
        entry.totalBytes = parsed.totalBytes;
        entry.keyBytes = parsed.keyBytes;
      }
    }
    cache.set(packId, entry);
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
    return true;
  }

  /**
   * Write-through mutation: apply, persist, and roll back on failure so
   * an acknowledged write is always on disk and a failed one changes
   * nothing in memory either.
   */
  async function mutateAndPersist(
    packId: string,
    entry: PackCacheEntry,
    apply: () => void,
    rollback: () => void,
  ): Promise<boolean> {
    apply();
    if (await writePack(packId, entry)) return true;
    rollback();
    return false;
  }

  function fail(
    reason:
      | 'permission-denied'
      | 'quota-exceeded'
      | 'invalid-params'
      | 'write-failed'
      | 'rate-limited'
      | 'internal',
  ): ModulePackStorageResult {
    return { ok: false, reason };
  }

  async function operateUnlocked(
    packId: string,
    moduleId: string,
    request: ModulePackStorageRequest,
    reservation: WriteReservation | null,
  ): Promise<ModulePackStorageResult> {
    if (!isValidPackId(packId) || !isValidModuleId(moduleId)) return fail('invalid-params');
    if (!options.canAccess(packId, moduleId)) return fail('permission-denied');
    let entry: PackCacheEntry;
    try {
      entry = await loadPack(packId);
    } catch {
      // Unreadable existing data must not be treated as empty (the next set
      // would overwrite it); fail this operation and retry on the next.
      return fail('internal');
    }
    // Access may have been revoked while the file was loading only if a
    // revoke bypassed the queue; it cannot, but re-check cheaply anyway.
    if (!options.canAccess(packId, moduleId)) return fail('permission-denied');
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
        if (!Object.hasOwn(moduleData, request.key)) return { ok: true, value: null };
        const previousValue = moduleData[request.key];
        const previousBytes = entry.keyBytes.get(moduleId)?.get(request.key) ?? 0;
        const previousTotal = entry.totalBytes;
        // Charged like a set: the rewrite costs the pack total after
        // the removal (or the removed value, when that is larger).
        if (
          reservation === null ||
          !settleWrite(
            packId,
            reservation,
            Math.max(previousBytes, entry.totalBytes - previousBytes),
          )
        ) {
          return fail('rate-limited');
        }
        const persisted = await mutateAndPersist(
          packId,
          entry,
          () => {
            delete moduleData[request.key];
            const moduleKeyBytes = entry.keyBytes.get(moduleId);
            entry.totalBytes -= previousBytes;
            moduleKeyBytes?.delete(request.key);
            if (Object.keys(moduleData).length === 0) {
              delete modules[moduleId];
              entry.keyBytes.delete(moduleId);
            }
          },
          () => {
            defineValue(moduleData, request.key, previousValue);
            if (!Object.hasOwn(modules, moduleId)) defineValue(modules, moduleId, moduleData);
            let moduleKeyBytes = entry.keyBytes.get(moduleId);
            if (moduleKeyBytes === undefined) {
              moduleKeyBytes = new Map();
              entry.keyBytes.set(moduleId, moduleKeyBytes);
            }
            moduleKeyBytes.set(request.key, previousBytes);
            entry.totalBytes = previousTotal;
          },
        );
        return persisted ? { ok: true, value: null } : fail('write-failed');
      }
      case 'set': {
        if (!isValidStorageKey(request.key)) return fail('invalid-params');
        const valueBytes = storageValueBytes(request.value);
        if (valueBytes === null) return fail('invalid-params');
        if (valueBytes > STORAGE_MAX_VALUE_BYTES) return fail('quota-exceeded');
        const moduleExisted = Object.hasOwn(modules, moduleId);
        const isNewKey = !Object.hasOwn(moduleData, request.key);
        if (isNewKey && Object.keys(moduleData).length >= STORAGE_MAX_KEYS_PER_MODULE) {
          return fail('quota-exceeded');
        }
        const previousValue = moduleData[request.key];
        const previousBytes = entry.keyBytes.get(moduleId)?.get(request.key) ?? 0;
        const previousTotal = entry.totalBytes;
        const nextTotal = entry.totalBytes - previousBytes + valueBytes;
        if (nextTotal > STORAGE_MAX_PACK_BYTES) return fail('quota-exceeded');
        if (
          reservation === null ||
          !settleWrite(packId, reservation, Math.max(valueBytes, nextTotal))
        ) {
          return fail('rate-limited');
        }
        const persisted = await mutateAndPersist(
          packId,
          entry,
          () => {
            defineValue(moduleData, request.key, structuredClone(request.value));
            if (!moduleExisted) defineValue(modules, moduleId, moduleData);
            let moduleKeyBytes = entry.keyBytes.get(moduleId);
            if (moduleKeyBytes === undefined) {
              moduleKeyBytes = new Map();
              entry.keyBytes.set(moduleId, moduleKeyBytes);
            }
            moduleKeyBytes.set(request.key, valueBytes);
            entry.totalBytes = nextTotal;
          },
          () => {
            if (isNewKey) {
              delete moduleData[request.key];
              entry.keyBytes.get(moduleId)?.delete(request.key);
            } else {
              defineValue(moduleData, request.key, previousValue);
              entry.keyBytes.get(moduleId)?.set(request.key, previousBytes);
            }
            if (!moduleExisted) {
              delete modules[moduleId];
              entry.keyBytes.delete(moduleId);
            }
            entry.totalBytes = previousTotal;
          },
        );
        return persisted ? { ok: true, value: null } : fail('write-failed');
      }
      default:
        return fail('invalid-params');
    }
  }

  async function deleteUnlocked(packId: string): Promise<ModulePackDeleteDataResult> {
    if (packId === 'builtin') return { ok: false, reason: 'builtin' };
    if (!isValidPackId(packId)) return { ok: false, reason: 'invalid-pack-id' };
    cache.delete(packId);
    try {
      await store.remove(modulePackDataName(packId));
      await store.remove(modulePackDataBackupName(packId));
    } catch {
      return { ok: false, reason: 'write-failed' };
    }
    return { ok: true };
  }

  return {
    operate: (packId, moduleId, request) => {
      // Writes reserve their budget synchronously, before queueing:
      // an over-budget write is refused at once and never waits in
      // the shared queue ahead of revoke/uninstall. The estimate is
      // the value size or the cached pack total, whichever is larger;
      // it is settled against the loaded pack inside the queue.
      // Permission/validity are still judged inside the queue (a
      // revoke queued ahead wins); a refusal there refunds the
      // reservation, so only attempted writes consume the budget.
      let reservation: WriteReservation | null = null;
      if (request.op === 'set' || request.op === 'remove') {
        const valueBytes =
          request.op === 'set' ? (storageValueBytes(request.value) ?? 0) : 0;
        const estimatedBytes = Math.max(valueBytes, cache.get(packId)?.totalBytes ?? 0);
        reservation = reserveWrite(packId, estimatedBytes);
        if (reservation === null) return Promise.resolve(fail('rate-limited'));
      }
      return queue(() => operateUnlocked(packId, moduleId, request, reservation)).then(
        (result) => {
          if (reservation !== null && !reservation.settled) {
            refundWrite(packId, reservation);
          }
          return result;
        },
        (error: unknown) => {
          if (reservation !== null && !reservation.settled) {
            refundWrite(packId, reservation);
          }
          throw error;
        },
      );
    },
    usageBytes: (packId) =>
      queue(async () => {
        if (!isValidPackId(packId)) return 0;
        try {
          const entry = await loadPack(packId);
          // Same basis as the pack quota (serialized value bytes), so the
          // settings pane can show "usage / 5 MiB" honestly.
          return entry.totalBytes;
        } catch {
          // Unreadable file: report 0 rather than failing the whole pack
          // list; operations themselves fail with 'internal'.
          return 0;
        }
      }),
    deletePackData: (packId) => queue(() => deleteUnlocked(packId)),
    snapshotPackDataWithinExclusive: async (packId) => {
      if (!isValidPackId(packId)) return null;
      // Write-through: the file already holds every acknowledged write.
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
      cache.delete(packId);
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
    // Write-through writes leave nothing pending; flush only waits for
    // operations already on the shared queue (quit gate contract).
    flush: () => queue(async () => undefined),
    hasPendingFlush: () => false,
  };
}

