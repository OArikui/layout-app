/**
 * OS-protected secret storage for module packs (M4a-1), owned by main.
 *
 * One routed data file per pack (`modulepack.secrets.<packId>.json` in the
 * `modulepacks` category): `{ version: 1, entries: { <id>: <base64 of
 * safeStorage.encryptString(value)> } }`. Plaintext exists only transiently
 * in main: on the settings-input path (encrypt immediately) and at injection
 * time (`resolve`, M4a-2), never cached and never returned over IPC or to
 * pack code. Writes go through the data store (temp file + rename) and are
 * immediate, never debounced, so a reported save is on disk.
 *
 * Protection is reported in three states (D5, 2027-01-02): OS-backed,
 * plaintext-equivalent (Linux `basic_text` / `unknown` backend — allowed
 * with an abstract risk warning in Settings, where v0.4.0 refused), and
 * unavailable (app not ready, `safeStorage` reports no encryption, or the
 * Linux backend cannot be identified at all). Only the unavailable state
 * refuses storing/resolving with `unavailable` and writes nothing.
 * Deletion deliberately does not require encryption, so
 * revoke/uninstall/data-deletion can always remove stored ciphertext even
 * if the backend later becomes unavailable.
 *
 * Status and `has` decrypt in main (transiently, values never returned)
 * so a broken entry — decrypt failure or a value that no longer
 * validates — is deleted and reported as unset (`broken: true` in
 * status) instead of reading as present until injection fails.
 *
 * Authorization (live grant, declared ids) is the caller's job: the state
 * controller checks its own scan and grant inside the shared queue before
 * calling the `WithinExclusive` methods here. Renderer-supplied permission
 * information is never accepted.
 */
import { isValidPackId, isValidSecretId, MAX_PACK_SECRETS } from '../shared/modulepack';
import type { ModulePackSecretProtection } from '../shared/modulepack-loader';
import type { DataStore } from './data';
import type { ModulePackQueue } from './modulepack-state';

export type { ModulePackSecretProtection };

export const MODULEPACK_SECRETS_VERSION = 1;
export const MAX_SECRET_VALUE_LENGTH = 4096;
/** Base64 cap for one encrypted entry (4096 chars of UTF-8 plus overhead). */
const MAX_SECRET_ENTRY_BASE64_LENGTH = 32768;

export function modulePackSecretsName(packId: string): string {
  return `modulepack.secrets.${packId}`;
}

/** The slice of Electron `safeStorage` this store uses; injected for tests. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  /** Linux only; absent elsewhere. */
  getSelectedStorageBackend?: () => string;
  encryptString(value: string): Uint8Array;
  decryptString(encrypted: Uint8Array): string;
}

export type ModulePackSecretStoreResult =
  | { ok: true; protection?: ModulePackSecretProtection; platform?: string }
  | {
      ok: false;
      reason: 'invalid-params' | 'unavailable' | 'write-failed';
      platform?: string;
    };

export type ModulePackSecretStoreStatusResult =
  | {
      ok: true;
      protection: ModulePackSecretProtection;
      /** `process.platform`, for the Settings protection note wording. */
      platform: string;
      secrets: Array<{ id: string; set: boolean; broken: boolean }>;
    }
  | {
      ok: false;
      reason: 'invalid-params' | 'unavailable' | 'write-failed';
      platform?: string;
    };

/**
 * Value rules enforced in main (the settings UI trims before sending):
 * 1-4096 characters, printable ASCII only (0x20-0x7E), no surrounding
 * whitespace. A value is only ever sent as an HTTP header (M4a-2), so
 * anything that cannot be a header byte string is refused at rest instead
 * of failing as `secret-unavailable` at injection time (M4b). Entries
 * stored before this rule that no longer validate are deleted by
 * `resolve`, exactly like undecryptable ones.
 */
export function isValidSecretValue(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= MAX_SECRET_VALUE_LENGTH &&
    value === value.trim() &&
    /^[\x20-\x7e]+$/.test(value)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCanonicalBase64(value: string): boolean {
  if (value.length === 0 || value.length > MAX_SECRET_ENTRY_BASE64_LENGTH) return false;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) return false;
  return Buffer.from(value, 'base64').toString('base64') === value;
}

/**
 * Strict parse: unknown fields, bad ids, non-canonical base64 or too many
 * entries make the whole file corrupt. Callers treat a corrupt file as
 * "nothing set" and remove it rather than backing it up: retaining a copy
 * of ciphertext past deletion would defeat the lifecycle rules.
 */
export function parseModulePackSecrets(text: string): Record<string, string> | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  if (Object.keys(raw).sort().join(',') !== 'entries,version') return null;
  if (raw.version !== MODULEPACK_SECRETS_VERSION) return null;
  if (!isRecord(raw.entries)) return null;
  const items = Object.entries(raw.entries);
  if (items.length > MAX_PACK_SECRETS) return null;
  const entries: Record<string, string> = {};
  for (const [id, value] of items) {
    if (!isValidSecretId(id)) return null;
    if (typeof value !== 'string' || !isCanonicalBase64(value)) return null;
    Object.defineProperty(entries, id, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return entries;
}

export function serializeModulePackSecrets(entries: Record<string, string>): string {
  const sorted: Record<string, string> = {};
  for (const id of Object.keys(entries).sort()) {
    Object.defineProperty(sorted, id, {
      value: entries[id],
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return `${JSON.stringify({ version: MODULEPACK_SECRETS_VERSION, entries: sorted }, null, 2)}\n`;
}

export interface ModulePackSecretsOptions {
  readonly store: Pick<DataStore, 'load' | 'save' | 'remove'>;
  /** Shared module-pack queue (same one as state controller + installer). */
  readonly queue: ModulePackQueue;
  readonly safeStorage: SafeStorageLike;
  /**
   * True only after Electron `app` ready. `safeStorage` must not be touched
   * before that (on Linux the backend reports `unknown` and encryption is
   * unavailable), so availability is false until this returns true.
   */
  readonly isAppReady: () => boolean;
  readonly platform?: string;
  readonly warn?: (message: string) => void;
}

export interface ModulePackSecrets {
  /** True when secrets can be stored/resolved right now (D5 states). */
  isAvailable(): boolean;
  /** Current protection state; Settings warns on plaintext-equivalent. */
  protection(): ModulePackSecretProtection;
  /**
   * Presence for the declared ids; decrypts in main only to detect and
   * delete broken entries, never returns values.
   */
  statusWithinExclusive(
    packId: string,
    declaredIds: readonly string[],
  ): Promise<ModulePackSecretStoreStatusResult>;
  /** Encrypts and writes one value immediately (caller authorized it). */
  setWithinExclusive(
    packId: string,
    secretId: string,
    value: string,
  ): Promise<ModulePackSecretStoreResult>;
  /** Deletes one entry; works even when encryption is unavailable. */
  clearWithinExclusive(packId: string, secretId: string): Promise<ModulePackSecretStoreResult>;
  /** Deletes every entry for a pack (revoke / uninstall / data deletion). */
  deletePackSecretsWithinExclusive(packId: string): Promise<ModulePackSecretStoreResult>;
  /** Deletes entries whose id is not in `keepIds` (declaration shrank). */
  pruneWithinExclusive(
    packId: string,
    keepIds: ReadonlySet<string>,
  ): Promise<ModulePackSecretStoreResult>;
  /** Raw ciphertext snapshot for installer rollback (caller holds the queue). */
  snapshotWithinExclusive(packId: string): Promise<string | null>;
  /** Restores an exact snapshot (or absence) after a failed installer step. */
  restoreWithinExclusive(packId: string, text: string | null): Promise<ModulePackSecretStoreResult>;
  /**
   * Decrypts one value for injection (M4a-2). Main-internal only: the caller
   * must have checked the live grant and the destination host first, and
   * must re-check after this resolves. Nothing is cached; a decrypt failure
   * (corrupt entry, different OS user) deletes the entry and returns null,
   * exactly like an unset secret.
   */
  resolve(packId: string, secretId: string): Promise<string | null>;
  /**
   * Presence for the pack-facing `secrets.has` (M4a-2): true only when a
   * usable entry is stored and encryption is usable right now. A broken
   * entry is deleted and reads as absent, matching `status`. Decryption
   * happens in main only; no value is returned. Authorization (live
   * grant, declared id) is the caller's job, as with `resolve`.
   */
  has(packId: string, secretId: string): Promise<boolean>;
}

export function createModulePackSecrets(options: ModulePackSecretsOptions): ModulePackSecrets {
  const { store, queue, safeStorage } = options;
  const platform = options.platform ?? process.platform;
  const warn = options.warn ?? ((message: string) => console.warn(message));
  const warnedCorrupt = new Set<string>();

  function protection(): ModulePackSecretProtection {
    try {
      // safeStorage must not be touched before app-ready (see options).
      if (!options.isAppReady()) return 'unavailable';
      if (!safeStorage.isEncryptionAvailable()) return 'unavailable';
      if (platform === 'linux') {
        const backend = safeStorage.getSelectedStorageBackend?.();
        if (backend === undefined) return 'unavailable';
        if (backend === 'basic_text' || backend === 'unknown') {
          return 'plaintext-equivalent';
        }
      }
      return 'os-protected';
    } catch {
      return 'unavailable';
    }
  }

  function isAvailable(): boolean {
    return protection() !== 'unavailable';
  }

  /** True when the stored entry decrypts to a currently valid value. */
  function entryIsUsable(encoded: string): boolean {
    try {
      return isValidSecretValue(safeStorage.decryptString(Buffer.from(encoded, 'base64')));
    } catch {
      return false;
    }
  }

  type LoadResult =
    { kind: 'ok'; entries: Record<string, string> } | { kind: 'corrupt' } | { kind: 'error' };

  async function loadEntries(packId: string): Promise<LoadResult> {
    let text: string | null;
    try {
      text = await store.load(modulePackSecretsName(packId));
    } catch {
      return { kind: 'error' };
    }
    if (text === null) return { kind: 'ok', entries: {} };
    const entries = parseModulePackSecrets(text);
    if (entries === null) {
      if (!warnedCorrupt.has(packId)) {
        warnedCorrupt.add(packId);
        // No path, file name or value in the log (M4a-1 constraint).
        warn('modulepacks: stored secrets are unreadable and will be treated as unset');
      }
      return { kind: 'corrupt' };
    }
    warnedCorrupt.delete(packId);
    return { kind: 'ok', entries };
  }

  async function writeEntries(
    packId: string,
    entries: Record<string, string>,
  ): Promise<ModulePackSecretStoreResult> {
    try {
      if (Object.keys(entries).length === 0) {
        await store.remove(modulePackSecretsName(packId));
      } else {
        await store.save(modulePackSecretsName(packId), serializeModulePackSecrets(entries));
      }
    } catch {
      return { ok: false, reason: 'write-failed' };
    }
    return { ok: true };
  }

  async function deleteAll(packId: string): Promise<ModulePackSecretStoreResult> {
    if (!isValidPackId(packId)) return { ok: false, reason: 'invalid-params' };
    try {
      await store.remove(modulePackSecretsName(packId));
    } catch {
      return { ok: false, reason: 'write-failed' };
    }
    warnedCorrupt.delete(packId);
    return { ok: true };
  }

  async function prune(
    packId: string,
    keepIds: ReadonlySet<string>,
  ): Promise<ModulePackSecretStoreResult> {
    if (!isValidPackId(packId)) return { ok: false, reason: 'invalid-params' };
    const loaded = await loadEntries(packId);
    if (loaded.kind === 'error') return { ok: false, reason: 'write-failed' };
    if (loaded.kind === 'corrupt') return deleteAll(packId);
    const kept: Record<string, string> = {};
    let changed = false;
    for (const [id, value] of Object.entries(loaded.entries)) {
      if (keepIds.has(id)) {
        Object.defineProperty(kept, id, {
          value,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      } else {
        changed = true;
      }
    }
    if (!changed) return { ok: true };
    return writeEntries(packId, kept);
  }

  return {
    isAvailable,
    protection,

    statusWithinExclusive: async (packId, declaredIds) => {
      if (!isValidPackId(packId) || !declaredIds.every((id) => isValidSecretId(id))) {
        return { ok: false, reason: 'invalid-params' };
      }
      const level = protection();
      if (level === 'unavailable') return { ok: false, reason: 'unavailable', platform };
      const loaded = await loadEntries(packId);
      if (loaded.kind === 'error') return { ok: false, reason: 'write-failed' };
      if (loaded.kind === 'corrupt') {
        const removed = await deleteAll(packId);
        if (!removed.ok) return removed;
        // The whole file was unreadable: every declared secret is unset
        // now, and broken says so instead of a plain "not set".
        return {
          ok: true,
          protection: level,
          platform,
          secrets: declaredIds.map((id) => ({ id, set: false, broken: true })),
        };
      }
      const entries = { ...loaded.entries };
      let removedBroken = false;
      const secrets = declaredIds.map((id) => {
        const encoded = entries[id];
        if (encoded === undefined) return { id, set: false, broken: false };
        if (entryIsUsable(encoded)) return { id, set: true, broken: false };
        delete entries[id];
        removedBroken = true;
        return { id, set: false, broken: true };
      });
      if (removedBroken) {
        const written = await writeEntries(packId, entries);
        if (!written.ok) return written;
      }
      return { ok: true, protection: level, platform, secrets };
    },

    setWithinExclusive: async (packId, secretId, value) => {
      if (!isValidPackId(packId) || !isValidSecretId(secretId) || !isValidSecretValue(value)) {
        return { ok: false, reason: 'invalid-params' };
      }
      const level = protection();
      if (level === 'unavailable') return { ok: false, reason: 'unavailable', platform };
      const loaded = await loadEntries(packId);
      if (loaded.kind === 'error') return { ok: false, reason: 'write-failed' };
      const entries = loaded.kind === 'corrupt' ? {} : { ...loaded.entries };
      if (!Object.hasOwn(entries, secretId) && Object.keys(entries).length >= MAX_PACK_SECRETS) {
        return { ok: false, reason: 'invalid-params' };
      }
      let encrypted: Uint8Array;
      try {
        encrypted = safeStorage.encryptString(value);
      } catch {
        return { ok: false, reason: 'write-failed' };
      }
      Object.defineProperty(entries, secretId, {
        value: Buffer.from(encrypted).toString('base64'),
        enumerable: true,
        configurable: true,
        writable: true,
      });
      const written = await writeEntries(packId, entries);
      return written.ok ? { ok: true, protection: level, platform } : written;
    },

    clearWithinExclusive: async (packId, secretId) => {
      if (!isValidPackId(packId) || !isValidSecretId(secretId)) {
        return { ok: false, reason: 'invalid-params' };
      }
      const loaded = await loadEntries(packId);
      if (loaded.kind === 'error') return { ok: false, reason: 'write-failed' };
      if (loaded.kind === 'corrupt') return deleteAll(packId);
      if (!Object.hasOwn(loaded.entries, secretId)) return { ok: true };
      const entries = { ...loaded.entries };
      delete entries[secretId];
      return writeEntries(packId, entries);
    },

    deletePackSecretsWithinExclusive: (packId) => deleteAll(packId),
    pruneWithinExclusive: (packId, keepIds) => prune(packId, keepIds),

    snapshotWithinExclusive: async (packId) => {
      if (!isValidPackId(packId)) return null;
      // Throws on read failure: the installer must abort rather than treat
      // an unreadable file as absent and lose it on rollback.
      return store.load(modulePackSecretsName(packId));
    },

    restoreWithinExclusive: async (packId, text) => {
      if (!isValidPackId(packId)) return { ok: false, reason: 'invalid-params' };
      try {
        if (text === null) {
          await store.remove(modulePackSecretsName(packId));
        } else {
          await store.save(modulePackSecretsName(packId), text);
        }
      } catch {
        return { ok: false, reason: 'write-failed' };
      }
      return { ok: true };
    },

    resolve: (packId, secretId) =>
      queue(async (): Promise<string | null> => {
        if (!isValidPackId(packId) || !isValidSecretId(secretId)) return null;
        if (!isAvailable()) return null;
        const loaded = await loadEntries(packId);
        if (loaded.kind === 'error') return null;
        if (loaded.kind === 'corrupt') {
          await deleteAll(packId);
          return null;
        }
        const encoded = loaded.entries[secretId];
        if (encoded === undefined) return null;
        let value: string;
        try {
          value = safeStorage.decryptString(Buffer.from(encoded, 'base64'));
        } catch {
          const entries = { ...loaded.entries };
          delete entries[secretId];
          await writeEntries(packId, entries);
          return null;
        }
        if (!isValidSecretValue(value)) {
          const entries = { ...loaded.entries };
          delete entries[secretId];
          await writeEntries(packId, entries);
          return null;
        }
        return value;
      }),

    has: (packId, secretId) =>
      queue(async (): Promise<boolean> => {
        if (!isValidPackId(packId) || !isValidSecretId(secretId)) return false;
        if (!isAvailable()) return false;
        const loaded = await loadEntries(packId);
        if (loaded.kind === 'error') return false;
        if (loaded.kind === 'corrupt') {
          await deleteAll(packId);
          return false;
        }
        const encoded = loaded.entries[secretId];
        if (encoded === undefined) return false;
        if (entryIsUsable(encoded)) return true;
        const entries = { ...loaded.entries };
        delete entries[secretId];
        await writeEntries(packId, entries);
        return false;
      }),
  };
}
