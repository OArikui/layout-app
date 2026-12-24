/**
 * Module pack loader result shapes shared by main, preload and renderer.
 * A manifest is declared metadata only: no pack code path, contents or entry
 * source is ever returned to the renderer.
 */
import type {
  ModulePackErrorCode,
  ModulePackManifest,
  ModulePackValidationError,
} from './modulepack';

/** Hard cap for `modulepack.json` bytes, checked before the file is read/parsed. */
export const MAX_MODULE_PACK_MANIFEST_BYTES = 256 * 1024;
/** At most this many pack folders are scanned; lexicographic extras are ignored. */
export const MAX_MODULE_PACKS = 64;
/** Content walk limits (M2a only validates entries/integrity; no archive extraction). */
export const MAX_MODULE_PACK_ENTRIES = 1024;
export const MAX_MODULE_PACK_DEPTH = 16;
/** At most this many disabled pack ids are kept in `modulepack.state`. */
export const MAX_DISABLED_MODULE_PACKS = 64;
/** Routed data names for the module-pack enable/disable state (M2b). */
export const MODULEPACK_STATE_DATA_NAME = 'modulepack.state';
export const MODULEPACK_STATE_BACKUP_DATA_NAME = 'modulepack.state.bak';
export const MODULEPACK_STATE_VERSION = 1;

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
  status: 'ok' | 'invalid';
  /** Present only when `status` is `ok`; colliding shortcuts are already removed. */
  manifest?: ModulePackManifest;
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

export type { ModulePackValidationError };
