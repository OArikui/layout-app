/**
 * Module pack loader result shapes shared by main, preload and renderer.
 * A manifest is declared metadata only: no pack code path, contents or entry
 * source is ever returned to the renderer.
 */
import type {
  LocalizedText,
  ModulePackErrorCode,
  ModulePackManifest,
  ModulePackSecretGrant,
  ModulePackValidationError,
  PackPermission,
} from './modulepack';
import type { ModulePackConsent, ModulePackGrant } from './modulepack-consent';

export type { ModulePackConsent, ModulePackGrant };

/** Hard cap for `modulepack.json` bytes, checked before the file is read/parsed. */
export const MAX_MODULE_PACK_MANIFEST_BYTES = 256 * 1024;
/** At most this many pack folders are scanned; lexicographic extras are ignored. */
export const MAX_MODULE_PACKS = 64;
/** Content walk limits (M2a only validates entries/integrity; no archive extraction). */
export const MAX_MODULE_PACK_ENTRIES = 1024;
export const MAX_MODULE_PACK_DEPTH = 16;
/** Archive/import limits checked before and during extraction. */
export const MAX_MODULE_PACK_ARCHIVE_BYTES = 64 * 1024 * 1024;
export const MAX_MODULE_PACK_FILE_BYTES = 32 * 1024 * 1024;
export const MAX_MODULE_PACK_TOTAL_BYTES = 128 * 1024 * 1024;
export const MAX_MODULE_PACK_COMPRESSION_RATIO = 100;
/** Staging and pending-import token rules (M2c). */
export const MODULEPACK_IMPORT_STAGING_PREFIX = '.staging-';
export const MODULEPACK_IMPORT_BACKUP_PREFIX = '.backup-';
export const MODULEPACK_IMPORT_TOKEN_TTL_MS = 10 * 60 * 1000;
/** At most this many staged imports may await confirmation at once. */
export const MODULEPACK_IMPORT_MAX_PENDING = 4;
/** At most this many disabled pack ids are kept in `modulepack.state`. */
export const MAX_DISABLED_MODULE_PACKS = 64;
/** Routed data names for the module-pack enable/disable state (M2b). */
export const MODULEPACK_STATE_DATA_NAME = 'modulepack.state';
export const MODULEPACK_STATE_BACKUP_DATA_NAME = 'modulepack.state.bak';
export const MODULEPACK_STATE_VERSION = 1;
/** Routed data names for execution consent grants (M3b-1). */
export const MAX_MODULE_PACK_GRANTS = 64;
export const MODULEPACK_GRANTS_DATA_NAME = 'modulepack.grants';
export const MODULEPACK_GRANTS_BACKUP_DATA_NAME = 'modulepack.grants.bak';
export const MODULEPACK_GRANTS_VERSION = 2;
/** v1 grants files (no per-module caps) migrate to v2 on read (D6). */
export const MODULEPACK_GRANTS_LEGACY_VERSION = 1;

export type ModulePackLoadErrorCode =
  | ModulePackErrorCode
  | 'duplicate-pack'
  | 'symlink'
  | 'special-file'
  | 'manifest-too-large'
  | 'missing-manifest'
  | 'invalid-encoding'
  | 'folder-mismatch'
  | 'missing-entry'
  | 'missing-asset'
  | 'asset-too-large'
  | 'assets-too-large'
  | 'missing-integrity-file'
  | 'integrity-mismatch'
  | 'pack-too-large'
  | 'fs-error';

export interface ModulePackLoadError {
  /** Manifest-relative dotted path, or a pack-relative path / `modulepack.json`. */
  path: string;
  code: ModulePackLoadErrorCode;
  message: string;
}

export interface ModulePackLoadResult {
  /** Folder name under the `modulepacks` category (also `dirName` in the IPC payload). */
  dirName: string;
  /** User enable/disable state from `modulepack.state` (independent of `status`). */
  enabled: boolean;
  /**
   * Recorded-grant metadata. Provisional (`'required'`) in raw scan results;
   * only the state controller fills in the real value from the grants file.
   */
  consent: ModulePackConsent;
  /**
   * True while `lmpack://` serves this pack in the current launch (M3c-2).
   * Provisional (`false`) in raw scan results; main fills in the real value
   * from the protocol registry, which only shrinks after startup. A valid,
   * enabled, consented pack that is not served (granted/enabled/replaced
   * after launch) must not execute until restart.
   */
  servedThisLaunch: boolean;
  /**
   * Private-storage usage in serialized value bytes (the pack-quota basis,
   * not the formatted file size); present only for `storage`-declaring packs.
   */
  storageBytes?: number;
  status: 'ok' | 'invalid';
  /** Present only when `status` is `ok`; colliding shortcuts are already removed. */
  manifest?: ModulePackManifest;
  /** Declared-only permissions metadata (empty for invalid packs or none declared). */
  permissions: PackPermission[];
  /**
   * User-set per-module permission caps from the recorded grant (D6),
   * filled in by the state controller like `consent`; absent in raw scan
   * results and when the user set no caps. A module with no entry
   * inherits the pack grant; an empty array means no permissions.
   */
  moduleGrants?: Record<string, PackPermission[]>;
  /** Number of declared assets only; asset paths and contents are never added here. */
  assetCount: number;
  errors: ModulePackLoadError[];
  warnings: string[];
}

/**
 * Result of one scan/list; `warnings` holds scan-level and state-file notes
 * (for example the pack cap or a corrupt `modulepack.state`).
 */
export interface ModulePackScanResult {
  packs: ModulePackLoadResult[];
  warnings: string[];
}

export type ModulePackSetEnabledErrorReason =
  | 'invalid-pack-id'
  | 'builtin'
  | 'unknown-pack'
  | 'too-many'
  | 'write-failed'
  | 'unsupported';

export type ModulePackSetEnabledResult =
  | { ok: true }
  | { ok: false; reason: ModulePackSetEnabledErrorReason };

/** What the consent dialog showed; main compares it with its own fresh scan. */
export interface ModulePackConsentExpected {
  version: string;
  permissions: PackPermission[];
  networkHosts: string[];
  /** Declared secrets as {id, hosts} exactly as the dialog showed (M4a-1). */
  secrets: ModulePackSecretGrant[];
}

export type ModulePackSetConsentErrorReason =
  | ModulePackSetEnabledErrorReason
  /** The pack changed between the consent dialog and the confirmation. */
  | 'changed';

export type ModulePackSetConsentResult =
  | { ok: true }
  | { ok: false; reason: ModulePackSetConsentErrorReason };

/**
 * Why setting a per-module permission cap (D6) was refused. A cap beyond
 * the pack grant is `permission-not-granted`, never silently truncated,
 * so the stored cap always matches what was asked for.
 */
export type ModulePackSetModulePermissionsErrorReason =
  | 'invalid-pack-id'
  | 'builtin'
  | 'unknown-pack'
  | 'invalid-module-id'
  | 'unknown-module'
  | 'invalid-permission'
  | 'permission-not-granted'
  /** No pack grant exists yet; caps live inside the grant. */
  | 'not-granted'
  | 'write-failed'
  | 'unsupported';

export type ModulePackSetModulePermissionsResult =
  | { ok: true }
  | { ok: false; reason: ModulePackSetModulePermissionsErrorReason };

export type ModulePackImportErrorReason =
  | 'cancelled'
  | 'unsupported'
  | 'invalid-source'
  | 'not-found'
  | 'invalid-target'
  | 'archive-too-large'
  | 'too-many-entries'
  | 'file-too-large'
  | 'total-too-large'
  | 'compression-ratio'
  | 'manifest-too-large'
  | 'unsafe-path'
  | 'path-too-deep'
  | 'path-conflict'
  | 'special-entry'
  | 'symlink'
  | 'duplicate-entry'
  | 'case-collision'
  | 'encrypted'
  | 'unsupported-compression'
  | 'missing-manifest'
  | 'nested-root-folder'
  | 'manifest-invalid'
  | 'missing-entry'
  | 'missing-asset'
  | 'missing-integrity-file'
  | 'unreferenced-file'
  | 'integrity-mismatch'
  | 'crc-mismatch'
  | 'size-mismatch'
  | 'invalid-archive'
  | 'invalid-encoding'
  | 'invalid-token'
  | 'expired-token'
  | 'unknown-token'
  | 'too-many-pending'
  | 'staging-changed'
  | 'target-changed'
  | 'commit-failed'
  | 'state-write-failed'
  | 'invalid-pack-id'
  | 'builtin'
  | 'unknown-pack'
  | 'outside-category'
  | 'invalid-pack'
  | 'fs-error';

export interface ModulePackImportFailure {
  ok: false;
  reason: ModulePackImportErrorReason;
  /** Safe diagnostic text (never file contents or a selected filesystem path). */
  detail?: string;
}

export interface ModulePackImportSummary {
  /** Single-use confirmation token kept only in main memory. */
  token: string;
  packId: string;
  name: { ja: string; en: string };
  version: string;
  author: string | null;
  moduleCount: number;
  /** Declared-only permissions shown in the import confirmation. */
  permissions: PackPermission[];
  /** Declared network hosts shown in the import confirmation (M3c-3). */
  networkHosts: string[];
  /** Declared secrets shown in the import confirmation (M4a-1; never values). */
  secrets: Array<{ id: string; label: LocalizedText; hosts: string[] }>;
  replacesExisting: boolean;
  existingVersion: string | null;
  /** Permissions of the replaced pack, when readable (M3b-1). */
  existingPermissions?: PackPermission[];
  /** Network hosts of the replaced pack, when readable (M3c-3). */
  existingNetworkHosts?: string[];
  /** Secret declarations of the replaced pack, when readable (M4a-1). */
  existingSecrets?: ModulePackSecretGrant[];
  downgrade: boolean;
}

export type ModulePackImportPrepareResult = { ok: true; summary: ModulePackImportSummary } | ModulePackImportFailure;

export type ModulePackImportConfirmResult =
  { ok: true; packId: string; replacesExisting: boolean } | ModulePackImportFailure;

export type ModulePackImportCancelResult = { ok: true } | ModulePackImportFailure;

export type ModulePackUninstallResult = { ok: true; packId: string } | ModulePackImportFailure;

/**
 * Why a running pack was stopped live (M3c-1). Removals act immediately so
 * side-effecting capabilities are usable only while granted; grants,
 * enables and imports also apply live since v0.5.0 (see apply event).
 */
export type ModulePackUnloadReason = 'revoked' | 'disabled' | 'uninstalled' | 'replaced';

/** Main -> renderer event: destroy every running instance of this pack now. */
export interface ModulePackUnloadEvent {
  packId: string;
  reason: ModulePackUnloadReason;
}

/**
 * Main -> renderer event (v0.5.0): a pack's live state was reconciled after
 * grant/enable/import/replace/uninstall. `pack` is the fresh scan result
 * with `servedThisLaunch` reflecting the live registry, or null when the
 * pack no longer exists. Renderers re-register its editors and remount
 * areas showing it, so changes apply without an app restart.
 */
export interface ModulePackApplyEvent {
  packId: string;
  pack: ModulePackLoadResult | null;
}

export type { ModulePackValidationError };

/** Per-module private storage operation (M3c-2), forwarded by the bridge. */
export type ModulePackStorageRequest =
  | { op: 'get'; key: string }
  | { op: 'set'; key: string; value: unknown }
  | { op: 'remove'; key: string }
  | { op: 'keys' };

export type ModulePackStorageErrorReason =
  | 'permission-denied'
  | 'quota-exceeded'
  | 'invalid-params'
  | 'write-failed'
  /** Per-pack write-through budget exceeded (count/bytes per minute). */
  | 'rate-limited'
  | 'internal'
  | 'unsupported';

export type ModulePackStorageResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: ModulePackStorageErrorReason };

/** Settings-pane data deletion (user action; no pack consent required). */
export type ModulePackDeleteDataResult =
  | { ok: true }
  | { ok: false; reason: 'invalid-pack-id' | 'builtin' | 'write-failed' | 'unsupported' };

/** One `network.fetch` request from a running module (M3c-4). */
export interface ModulePackNetworkFetchRequest {
  url: string;
  method?: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  /**
   * Secret injection (M4a-2): main decrypts the declared secret just before
   * sending and sets `header` to `prefix + value`, only for hosts in the
   * granted ∩ declared host set of that secret. The value never crosses
   * the bridge or IPC.
   */
  auth?: { secret: string; header: string; prefix?: string };
}

export interface ModulePackNetworkFetchResponse {
  status: number;
  statusText: string;
  /** Lowercase header names; `set-cookie` is never included. */
  headers: Record<string, string>;
  body: string;
  /** Final URL after redirects. */
  url: string;
}

export type ModulePackNetworkErrorReason =
  | 'host-not-allowed'
  /** Auth secret is unset, undecryptable, or OS encryption is unavailable. */
  | 'secret-unavailable'
  | 'network-error'
  | 'timeout'
  | 'permission-denied'
  | 'rate-limited'
  | 'invalid-params'
  | 'disposed'
  | 'unsupported';

export type ModulePackNetworkFetchResult =
  | { ok: true; value: ModulePackNetworkFetchResponse }
  | { ok: false; reason: ModulePackNetworkErrorReason; message: string };

/** One file-dialog filter a pack may suggest (M3c-5); main re-validates it. */
export interface ModulePackFileFilter {
  description: string;
  /** Extensions without the dot, lowercase alphanumeric (`txt`, `md`). */
  extensions: string[];
}

/**
 * One user-chosen-file operation (M3c-5). A pack never supplies a path:
 * `open`/`save` run the native dialog in main and return an opaque handle;
 * `dialogTitle` is built by the host renderer from the manifest name, never
 * by pack code.
 */
export type ModulePackFilesRequest =
  | { op: 'open'; accept?: ModulePackFileFilter[]; dialogTitle?: string }
  | {
      op: 'save';
      suggestedName?: string;
      accept?: ModulePackFileFilter[];
      dialogTitle?: string;
    }
  | { op: 'readText'; handle: string }
  | { op: 'writeText'; handle: string; text: string }
  | { op: 'release'; handle: string };

export type ModulePackFilesErrorReason =
  | 'permission-denied'
  | 'invalid-params'
  | 'invalid-handle'
  | 'path-denied'
  | 'file-error'
  | 'invalid-encoding'
  | 'quota-exceeded'
  | 'rate-limited'
  | 'disposed'
  | 'unsupported';

/**
 * `value` is `{ handle, name, size } | null` for open, `{ handle, name } |
 * null` for save, `{ text, size }` for readText, and `null` for
 * writeText/release. A filesystem path is never included.
 */
export type ModulePackFilesResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: ModulePackFilesErrorReason; message: string };

/** One entry of a folder listing (M4c); `size` is present for files only. */
export interface ModulePackFolderEntry {
  name: string;
  kind: 'file' | 'dir';
  size?: number;
}

/**
 * One user-chosen-folder operation (M4c, read-only). A pack never supplies
 * an absolute path: `open` runs the native directory dialog in main and
 * returns an opaque handle; `list`/`readText` then address entries by a
 * validated `/`-separated relative path inside that folder. `dialogTitle`
 * is built by the host renderer from the manifest name, never by pack code.
 */
export type ModulePackFoldersRequest =
  | { op: 'open'; dialogTitle?: string }
  | { op: 'list'; handle: string; path?: string }
  | { op: 'readText'; handle: string; path: string }
  | { op: 'release'; handle: string };

export type ModulePackFoldersErrorReason = ModulePackFilesErrorReason;

/**
 * `value` is `{ handle, name } | null` for open, `ModulePackFolderEntry[]`
 * for list, `{ text, size }` for readText, and `null` for release. A
 * filesystem path is never included.
 */
export type ModulePackFoldersResult =
  | { ok: true; value: unknown }
  | { ok: false; reason: ModulePackFoldersErrorReason; message: string };

/**
 * Host-renderer-only secret management (M4a-1). Values are write-only over
 * IPC: status reports presence only and no result ever carries a value.
 * `unavailable` means encryption cannot be used at all (app not ready, or
 * `safeStorage` reports no encryption); nothing is stored in that state.
 * A plaintext-equivalent backend (Linux `basic_text`/`unknown`, D5) is
 * allowed with a warning in Settings instead of refused.
 */
export type ModulePackSecretProtection =
  | 'os-protected'
  | 'plaintext-equivalent'
  | 'unavailable';
export type ModulePackSecretErrorReason =
  | 'invalid-pack-id'
  | 'builtin'
  | 'unknown-pack'
  | 'unknown-secret'
  | 'permission-denied'
  | 'invalid-params'
  | 'unavailable'
  | 'write-failed'
  | 'unsupported';

export interface ModulePackSecretStatusEntry {
  id: string;
  set: boolean;
  /**
   * True when an entry was stored but could not be decrypted (or no
   * longer validates): main deleted it during the status check, so it
   * reads as unset and the user is told it was broken. Absent/false for
   * a healthy or simply unset entry.
   */
  broken?: boolean;
}

export type ModulePackSecretStatusResult =
  | {
      ok: true;
      /** Protection level in effect; Settings warns on plaintext-equivalent. */
      protection?: ModulePackSecretProtection;
      /**
       * Main's `process.platform` (e.g. `win32`, `darwin`, `linux`), so
       * Settings can name the OS protection correctly instead of always
       * saying "Windows account".
       */
      platform?: string;
      secrets: ModulePackSecretStatusEntry[];
    }
  | { ok: false; reason: ModulePackSecretErrorReason; platform?: string };

export type ModulePackSecretWriteResult =
  | { ok: true; protection?: ModulePackSecretProtection; platform?: string }
  | { ok: false; reason: ModulePackSecretErrorReason; platform?: string };

/**
 * Pack-facing presence check (M4a-2, bridge `secrets.has`). `value` is true
 * only when a usable value is stored and encryption is usable (a broken
 * entry is deleted by main and reads as absent), so an injection would not
 * fail as `secret-unavailable` for storage reasons. An id the
 * pack does not declare is `invalid-params`; a module that does not declare
 * `secrets` (M4b) is `permission-denied`; authorized calls are rate limited
 * per pack (120/minute, `rate-limited`). No value is ever returned.
 */
export type ModulePackSecretHasResult =
  | { ok: true; value: boolean }
  | {
      ok: false;
      reason: 'permission-denied' | 'invalid-params' | 'rate-limited' | 'unsupported';
      message: string;
    };
