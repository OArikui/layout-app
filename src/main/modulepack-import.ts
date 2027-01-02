/**
 * Module pack import/uninstall (M2c).
 *
 * Pack contents are copied/extracted into a hidden staging folder below the
 * routed `modulepacks` category, validated with the M2a loader rules, and only
 * committed after a single-use token confirmation from the renderer. Pack code
 * is never imported, evaluated or executed; only manifest metadata is returned.
 */
import { randomBytes as nodeRandomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { Transform } from 'node:stream';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32 } from 'node:zlib';
import * as yauzl from 'yauzl';
import type { Entry, ZipFile } from 'yauzl';
import {
  MAX_MODULE_PACK_ARCHIVE_BYTES,
  MAX_MODULE_PACK_COMPRESSION_RATIO,
  MAX_MODULE_PACK_DEPTH,
  MAX_MODULE_PACK_ENTRIES,
  MAX_MODULE_PACK_FILE_BYTES,
  MAX_MODULE_PACK_MANIFEST_BYTES,
  MAX_MODULE_PACK_TOTAL_BYTES,
  MODULEPACK_IMPORT_BACKUP_PREFIX,
  MODULEPACK_IMPORT_MAX_PENDING,
  MODULEPACK_IMPORT_STAGING_PREFIX,
  MODULEPACK_IMPORT_TOKEN_TTL_MS,
} from '../shared/modulepack-loader';
import type {
  ModulePackImportCancelResult,
  ModulePackImportConfirmResult,
  ModulePackImportErrorReason,
  ModulePackImportFailure,
  ModulePackImportPrepareResult,
  ModulePackDeleteDataResult,
  ModulePackImportSummary,
  ModulePackSecretWriteResult,
  ModulePackSetEnabledResult,
  ModulePackUninstallResult,
  ModulePackUnloadEvent,
} from '../shared/modulepack-loader';
import {
  compareSemver,
  declaredSecretGrants,
  isSafePackPath,
  MODULE_PACK_MANIFEST_FILE,
  parseModulePack,
  secretIdsToKeep,
} from '../shared/modulepack';
import type {
  ModulePackManifest,
  ModulePackSecretGrant,
  PackPermission,
} from '../shared/modulepack';
import type { ModulePackGrant } from '../shared/modulepack-consent';
import { readModulePackManifestFromDir, scanModulePacks } from './modulepacks';
import { createModulePackQueue } from './modulepack-state';
import type { ModulePackQueue } from './modulepack-state';
import type { ModulePackLoadError } from '../shared/modulepack-loader';

class ModulePackImportError extends Error {
  readonly reason: ModulePackImportErrorReason;
  readonly detail: string | undefined;

  constructor(reason: ModulePackImportErrorReason, detail?: string) {
    super(detail ?? reason);
    this.name = 'ModulePackImportError';
    this.reason = reason;
    this.detail = detail;
  }
}

function failure(reason: ModulePackImportErrorReason, detail?: string): ModulePackImportFailure {
  return detail === undefined ? { ok: false, reason } : { ok: false, reason, detail };
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isNotFound(error: unknown): boolean {
  return errorCode(error) === 'ENOENT';
}

function safeDetail(error: unknown): ModulePackImportFailure {
  if (error instanceof ModulePackImportError) {
    return failure(error.reason, error.detail);
  }
  const message = errorMessage(error);
  if (/too many bytes|not enough bytes|size mismatch|uncompressed size/i.test(message)) {
    return failure('size-mismatch');
  }
  if (/unsupported compression method/i.test(message)) {
    return failure('unsupported-compression');
  }
  if (/strong encryption|encrypted/i.test(message)) return failure('encrypted');
  if (/invalid characters in fileName|absolute path|invalid relative path/i.test(message)) {
    return failure('unsafe-path');
  }
  if (/zip|central directory|local file header|end of central directory/i.test(message)) {
    return failure('invalid-archive');
  }
  return failure('fs-error');
}

function mapLoaderErrors(errors: readonly ModulePackLoadError[]): ModulePackImportFailure {
  const first = errors[0];
  if (!first) return failure('fs-error');
  let reason: ModulePackImportErrorReason;
  switch (first.code) {
    case 'missing-manifest':
      reason = 'missing-manifest';
      break;
    case 'manifest-too-large':
      reason = 'manifest-too-large';
      break;
    case 'invalid-encoding':
      reason = 'invalid-encoding';
      break;
    case 'missing-entry':
      reason = 'missing-entry';
      break;
    case 'missing-asset':
      reason = 'missing-asset';
      break;
    case 'asset-too-large':
      reason = 'file-too-large';
      break;
    case 'assets-too-large':
      reason = 'total-too-large';
      break;
    case 'missing-integrity-file':
      reason = 'missing-integrity-file';
      break;
    case 'integrity-mismatch':
      reason = 'integrity-mismatch';
      break;
    case 'symlink':
      reason = 'symlink';
      break;
    case 'special-file':
      reason = 'special-entry';
      break;
    case 'folder-mismatch':
      reason = 'manifest-invalid';
      break;
    case 'pack-too-large':
      reason = /nest folders/i.test(first.message) ? 'path-too-deep' : 'too-many-entries';
      break;
    case 'fs-error':
      reason = 'fs-error';
      break;
    default:
      reason = 'manifest-invalid';
      break;
  }
  if (reason === 'fs-error') return failure(reason);
  const where = first.path.length > 0 ? `${first.path}: ` : '';
  return failure(reason, `${where}${first.code}`);
}

function manifestFailure(
  errors: readonly { path: string; code: string; message: string }[],
): ModulePackImportFailure {
  const first = errors[0];
  if (!first) return failure('manifest-invalid');
  const where = first.path.length > 0 ? `${first.path}: ` : '';
  return failure('manifest-invalid', `${where}${first.code}`);
}

function resolveInside(root: string, relative: string): string {
  const abs = resolve(root, ...relative.split('/'));
  if (abs !== root && !abs.startsWith(root + sep)) {
    throw new ModulePackImportError('unsafe-path', relative);
  }
  return abs;
}

function referencedFiles(manifest: ModulePackManifest): {
  readonly all: Set<string>;
  readonly entries: string[];
  readonly assets: string[];
  readonly integrity: string[];
} {
  const entries = manifest.modules.map((mod) => mod.entry);
  const assets = manifest.assets ?? [];
  const integrity = manifest.integrity ? Object.keys(manifest.integrity.files) : [];
  return {
    all: new Set([MODULE_PACK_MANIFEST_FILE, ...entries, ...assets, ...integrity]),
    entries,
    assets,
    integrity,
  };
}

function isSafeImportFolderName(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200) return false;
  if (value.startsWith('.') || value.includes('/') || value.includes('\\') || value.includes(':')) {
    return false;
  }
  if (/\p{Cc}/u.test(value)) return false;
  if (value.endsWith('.') || value.endsWith(' ')) return false;
  return true;
}

function isSafeUninstallFolderName(value: unknown): value is string {
  return isSafeImportFolderName(value);
}

export interface ModulePackImportHooks {
  /** Test-only injection point to force a failure after the old folder was moved aside. */
  readonly afterBackup?: (targetPath: string, backupPath: string) => Promise<void> | void;
  /** Test-only injection point to force the uninstall rename-to-backup to fail. */
  readonly beforeUninstallBackup?: (targetPath: string, backupPath: string) => Promise<void> | void;
  /** Test-only injection point to force deletion of the uninstall backup to fail. */
  readonly beforeRemoveUninstallBackup?: (backupPath: string) => Promise<void> | void;
}

export interface ModulePackInstallerOptions {
  readonly packsDir: string;
  readonly removeDisabled: (packId: string) => Promise<ModulePackSetEnabledResult>;
  /** Records execution consent for a confirmed import (caller holds the queue). */
  readonly recordGrant: (
    packId: string,
    permissions: readonly PackPermission[],
    version: string,
    hosts: readonly string[],
    secrets: readonly ModulePackSecretGrant[],
  ) => Promise<ModulePackSetEnabledResult>;
  /** Removes execution consent for an uninstalled pack (caller holds the queue). */
  readonly clearGrant: (packId: string) => Promise<ModulePackSetEnabledResult>;
  /** Exact grant snapshot so rollback never invents or drops consent. */
  readonly snapshotGrant: (packId: string) => Promise<ModulePackGrant | null>;
  readonly restoreGrant: (
    packId: string,
    grant: ModulePackGrant | null,
  ) => Promise<ModulePackSetEnabledResult>;
  /** Private-storage snapshot so a rolled-back uninstall keeps its data. */
  readonly snapshotPackData?: (packId: string) => Promise<string | null>;
  /** Deletes private storage data on uninstall (caller holds the queue). */
  readonly deletePackData?: (
    packId: string,
  ) => Promise<ModulePackDeleteDataResult>;
  readonly restorePackData?: (
    packId: string,
    text: string | null,
  ) => Promise<ModulePackDeleteDataResult>;
  /** Stored-secrets snapshot so a rolled-back import/uninstall keeps them (M4a-1). */
  readonly snapshotSecrets?: (packId: string) => Promise<string | null>;
  /**
   * Deletes stored secrets whose id is not kept: every entry on a fresh
   * import (no consent continuity), and removed/narrowed ids on replacement.
   * Caller holds the queue.
   */
  readonly pruneSecrets?: (
    packId: string,
    keepIds: ReadonlySet<string>,
  ) => Promise<ModulePackSecretWriteResult>;
  /** Deletes all stored secrets on uninstall (caller holds the queue). */
  readonly deleteSecrets?: (packId: string) => Promise<ModulePackSecretWriteResult>;
  readonly restoreSecrets?: (
    packId: string,
    text: string | null,
  ) => Promise<ModulePackSecretWriteResult>;
  /**
   * Called inside the queue BEFORE any folder moves (v0.5.0): stop serving
   * and unload running instances first, so the old iframe can never fetch
   * new files or use a new grant during the swap. The caller reconciles
   * live state after the operation (success or rollback) to restart
   * whatever version is in place.
   */
  readonly onUnload?: (event: ModulePackUnloadEvent) => void;
  /**
   * Called inside the queue after confirm/uninstall finishes, success or
   * rollback, so the caller reconciles live serving state (v0.5.0).
   */
  readonly onReconcile?: (packId: string) => Promise<void> | void;
  readonly now?: () => number;
  readonly randomBytes?: (size: number) => Buffer;
  readonly tokenTtlMs?: number;
  /**
   * Shared queue with the state controller. When set, `removeDisabled` must be
   * the controller's within-exclusive variant, or it would deadlock/race.
   */
  readonly runExclusive?: ModulePackQueue;
  /** Test-only failure injection; never set by production wiring. */
  readonly hooks?: ModulePackImportHooks;
}

export interface ModulePackCleanupSummary {
  readonly stagingRemoved: number;
  readonly backupsRestored: number;
  readonly backupsRemoved: number;
}

export interface ModulePackInstaller {
  /** Validates a selected folder or `.lmpack` archive and stages it for confirmation. */
  prepare(sourcePath: string): Promise<ModulePackImportPrepareResult>;
  /** Atomically installs the staged pack using a single-use token. */
  confirm(token: string): Promise<ModulePackImportConfirmResult>;
  /** Removes staging for a pending token. */
  cancel(token: string): Promise<ModulePackImportCancelResult>;
  /** Deletes an installed pack folder and removes its disabled-state entry. */
  uninstall(packId: string): Promise<ModulePackUninstallResult>;
  /**
   * Startup recovery for `.staging-*` / `.backup-*` leftovers from a crash.
   * Staging is deleted; a replacement backup is restored when its pack folder
   * is missing and deleted when it is present; an uninstall backup is always
   * deleted (the uninstall already committed when it was created).
   */
  cleanupLeftovers(): Promise<ModulePackCleanupSummary>;
}

interface PendingImport {
  readonly token: string;
  readonly packId: string;
  readonly stagingRoot: string;
  readonly stagingPackDir: string;
  readonly expiresAt: number;
  readonly summary: ModulePackImportSummary;
  readonly replacesExisting: boolean;
}

interface PlannedArchiveFile {
  readonly entry: Entry;
  readonly name: string;
  readonly isDir: boolean;
}

function compareDirNamesCaseInsensitive(names: readonly string[], packId: string): string | null {
  if (names.includes(packId)) return packId;
  if (process.platform === 'win32' || process.platform === 'darwin') {
    const lower = packId.toLowerCase();
    return names.find((name) => name.toLowerCase() === lower) ?? null;
  }
  return null;
}

async function readReaddir(path: string): Promise<string[]> {
  try {
    return await readdir(path);
  } catch (error) {
    if (isNotFound(error)) return [];
    throw error;
  }
}

async function cleanupStaging(stagingRoot: string): Promise<void> {
  await rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);
}

function fileTypeOf(entry: Entry): number {
  return (entry.externalFileAttributes >>> 16) & 0xffff & 0o170000;
}

function isDosDirectory(entry: Entry): boolean {
  return entry.versionMadeBy >>> 8 === 0 && (entry.externalFileAttributes & 0x10) !== 0;
}

function pathConflict(names: ReadonlyMap<string, PlannedArchiveFile>): string | null {
  for (const [key, planned] of names) {
    const segments = key.split('/');
    for (let i = 1; i < segments.length; i += 1) {
      const parent = names.get(segments.slice(0, i).join('/'));
      if (parent && !parent.isDir) return parent.name;
    }
    if (planned.name.length === 0) return planned.name;
  }
  return null;
}

function depthOf(name: string, isDir: boolean): number {
  const segments = name.split('/');
  return isDir ? segments.length : segments.length - 1;
}

async function readZipStream(
  zip: ZipFile,
  entry: Entry,
  capBytes: number,
  capReason: ModulePackImportErrorReason,
): Promise<Buffer> {
  let stream: Readable;
  try {
    stream = await zip.openReadStreamPromise(entry);
  } catch (error) {
    throw new ModulePackImportError(safeDetail(error).reason);
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  let crc = 0;
  try {
    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      bytes += buf.length;
      if (bytes > capBytes) throw new ModulePackImportError(capReason, entry.fileName);
      if (bytes > entry.uncompressedSize) {
        throw new ModulePackImportError('size-mismatch', entry.fileName);
      }
      crc = crc32(buf, crc);
      chunks.push(buf);
    }
  } catch (error) {
    if (error instanceof ModulePackImportError) throw error;
    const mapped = safeDetail(error);
    throw new ModulePackImportError(mapped.reason, mapped.detail);
  }
  if (bytes !== entry.uncompressedSize) {
    throw new ModulePackImportError('size-mismatch', entry.fileName);
  }
  if (crc >>> 0 !== entry.crc32 >>> 0) {
    throw new ModulePackImportError('crc-mismatch', entry.fileName);
  }
  return Buffer.concat(chunks);
}

async function writeArchiveEntry(
  zip: ZipFile,
  planned: PlannedArchiveFile,
  stagingPackDir: string,
  total: { bytes: number },
): Promise<void> {
  const dest = resolveInside(stagingPackDir, planned.name);
  await mkdir(dirname(dest), { recursive: true });
  let stream: Readable;
  try {
    stream = await zip.openReadStreamPromise(planned.entry);
  } catch (error) {
    throw new ModulePackImportError(safeDetail(error).reason);
  }
  let fileBytes = 0;
  let crc = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      fileBytes += buf.length;
      total.bytes += buf.length;
      if (fileBytes > MAX_MODULE_PACK_FILE_BYTES) {
        callback(new ModulePackImportError('file-too-large', planned.name));
        return;
      }
      if (total.bytes > MAX_MODULE_PACK_TOTAL_BYTES) {
        callback(new ModulePackImportError('total-too-large'));
        return;
      }
      if (fileBytes > planned.entry.uncompressedSize) {
        callback(new ModulePackImportError('size-mismatch', planned.name));
        return;
      }
      crc = crc32(buf, crc);
      callback(null, buf);
    },
    flush(callback) {
      if (fileBytes !== planned.entry.uncompressedSize) {
        callback(new ModulePackImportError('size-mismatch', planned.name));
        return;
      }
      if (crc >>> 0 !== planned.entry.crc32 >>> 0) {
        callback(new ModulePackImportError('crc-mismatch', planned.name));
        return;
      }
      callback();
    },
  });
  try {
    await pipeline(stream, meter, createWriteStream(dest, { flags: 'wx', mode: 0o600 }));
  } catch (error) {
    const mapped = safeDetail(error);
    throw new ModulePackImportError(mapped.reason, mapped.detail);
  }
}

async function extractArchive(
  archivePath: string,
  stagingRoot: string,
): Promise<ModulePackManifest> {
  let archiveStats;
  try {
    archiveStats = await stat(archivePath);
  } catch (error) {
    throw new ModulePackImportError(isNotFound(error) ? 'not-found' : 'fs-error');
  }
  if (!archiveStats.isFile()) throw new ModulePackImportError('invalid-source');
  if (archiveStats.size > MAX_MODULE_PACK_ARCHIVE_BYTES) {
    throw new ModulePackImportError('archive-too-large');
  }

  let zip: ZipFile | null = null;
  try {
    try {
      zip = await yauzl.openPromise(archivePath, {
        lazyEntries: true,
        autoClose: false,
        decodeStrings: true,
        validateEntrySizes: true,
        strictFileNames: true,
      });
    } catch (error) {
      throw new ModulePackImportError(safeDetail(error).reason, safeDetail(error).detail);
    }
    if (zip.entryCount > MAX_MODULE_PACK_ENTRIES + 1) {
      throw new ModulePackImportError('too-many-entries');
    }

    const rawEntries: PlannedArchiveFile[] = [];
    let entries = 0;

    try {
      for await (const entry of zip.eachEntry()) {
        entries += 1;
        if (entries > MAX_MODULE_PACK_ENTRIES + 1) {
          throw new ModulePackImportError('too-many-entries');
        }
        if (entry.isEncrypted() || (entry.generalPurposeBitFlag & 0x40) !== 0) {
          throw new ModulePackImportError('encrypted', entry.fileName);
        }
        // Entry names are UTF-8 (ADR-0010). ASCII names are valid UTF-8 with
        // or without the flag, but a non-ASCII name must declare UTF-8
        // (general purpose bit 11); without it yauzl decodes as CP437 and the
        // name on disk would not be the name the author wrote.
        if (
          (entry.generalPurposeBitFlag & 0x800) === 0 &&
          [...entry.fileName].some((ch) => (ch.codePointAt(0) ?? 0) > 0x7f)
        ) {
          throw new ModulePackImportError('invalid-encoding', entry.fileName);
        }
        const rawName = entry.fileName;
        const hasTrailingSlash = rawName.endsWith('/');
        const name = hasTrailingSlash ? rawName.slice(0, -1) : rawName;
        if (name.length === 0 || !isSafePackPath(name)) {
          throw new ModulePackImportError('unsafe-path', rawName);
        }
        const type = fileTypeOf(entry);
        if (type === 0o120000) {
          throw new ModulePackImportError('symlink', name);
        }
        const isDir = hasTrailingSlash || type === 0o040000 || isDosDirectory(entry);
        if (type !== 0 && type !== 0o100000 && type !== 0o040000) {
          throw new ModulePackImportError('special-entry', name);
        }
        if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
          throw new ModulePackImportError('unsupported-compression', name);
        }
        if (
          !Number.isSafeInteger(entry.uncompressedSize) ||
          !Number.isSafeInteger(entry.compressedSize)
        ) {
          throw new ModulePackImportError('invalid-archive', name);
        }
        if (entry.uncompressedSize < 0 || entry.compressedSize < 0) {
          throw new ModulePackImportError('invalid-archive', name);
        }
        if (isDir && (entry.uncompressedSize !== 0 || entry.compressedSize !== 0)) {
          throw new ModulePackImportError('invalid-archive', name);
        }
        rawEntries.push({ entry, name, isDir });
      }
    } catch (error) {
      if (error instanceof ModulePackImportError) throw error;
      const mapped = safeDetail(error);
      throw new ModulePackImportError(mapped.reason, mapped.detail);
    }

    // Validate the raw names (including any wrapper folder) before deciding
    // whether to unwrap a single top-level folder.
    const rawByKey = new Map<string, PlannedArchiveFile>();
    for (const file of rawEntries) {
      const key = file.name.toLowerCase();
      const duplicate = rawByKey.get(key);
      if (duplicate) {
        throw new ModulePackImportError(
          duplicate.name === file.name ? 'duplicate-entry' : 'case-collision',
          file.name,
        );
      }
      rawByKey.set(key, file);
    }
    const rawConflict = pathConflict(rawByKey);
    if (rawConflict !== null) throw new ModulePackImportError('path-conflict', rawConflict);

    // Archives made by zipping the pack folder itself have one top-level
    // folder with modulepack.json directly inside. Strip only that folder;
    // every other nesting still fails as nested-root-folder.
    let prefix = '';
    const hasRootManifest = rawEntries.some(
      (file) => !file.isDir && file.name === MODULE_PACK_MANIFEST_FILE,
    );
    if (!hasRootManifest) {
      const roots = new Set(rawEntries.map((file) => file.name.split('/')[0] ?? ''));
      const root = roots.size === 1 ? ([...roots][0] ?? null) : null;
      if (root !== null && root.length > 0) {
        const rootEntry = rawByKey.get(root.toLowerCase());
        const rootIsDir = rootEntry === undefined || (rootEntry.isDir && rootEntry.name === root);
        const directManifest = rawByKey.get(
          `${root.toLowerCase()}/${MODULE_PACK_MANIFEST_FILE}`,
        );
        if (
          rootIsDir &&
          directManifest !== undefined &&
          !directManifest.isDir &&
          directManifest.name === `${root}/${MODULE_PACK_MANIFEST_FILE}`
        ) {
          prefix = `${root}/`;
        }
      }
      if (prefix.length === 0) {
        const nested = rawEntries.some(
          (file) => !file.isDir && file.name.endsWith(`/${MODULE_PACK_MANIFEST_FILE}`),
        );
        throw new ModulePackImportError(nested ? 'nested-root-folder' : 'missing-manifest');
      }
    }

    const rootName = prefix.length > 0 ? prefix.slice(0, -1) : null;
    const normalizedEntries: PlannedArchiveFile[] =
      rootName === null
        ? rawEntries
        : rawEntries
            .filter((file) => !(file.isDir && file.name === rootName))
            .map((file) => ({ ...file, name: file.name.slice(prefix.length) }));
    if (normalizedEntries.length > MAX_MODULE_PACK_ENTRIES) {
      throw new ModulePackImportError('too-many-entries');
    }

    const planned = new Map<string, PlannedArchiveFile>();
    let manifestEntry: Entry | null = null;
    let totalDeclared = 0;
    for (const file of normalizedEntries) {
      const { entry, name, isDir } = file;
      if (name.length === 0 || !isSafePackPath(name)) {
        throw new ModulePackImportError('unsafe-path', name);
      }
      if (depthOf(name, isDir) > MAX_MODULE_PACK_DEPTH) {
        throw new ModulePackImportError('path-too-deep', name);
      }
      if (!isDir) {
        if (entry.compressedSize === 0) {
          if (entry.uncompressedSize !== 0) {
            throw new ModulePackImportError('compression-ratio', name);
          }
        } else if (
          entry.uncompressedSize >
          entry.compressedSize * MAX_MODULE_PACK_COMPRESSION_RATIO
        ) {
          throw new ModulePackImportError('compression-ratio', name);
        }
        if (entry.uncompressedSize > MAX_MODULE_PACK_FILE_BYTES) {
          throw new ModulePackImportError('file-too-large', name);
        }
        if (name === MODULE_PACK_MANIFEST_FILE) {
          if (entry.uncompressedSize > MAX_MODULE_PACK_MANIFEST_BYTES) {
            throw new ModulePackImportError('manifest-too-large', name);
          }
        }
        totalDeclared += entry.uncompressedSize;
        if (totalDeclared > MAX_MODULE_PACK_TOTAL_BYTES) {
          throw new ModulePackImportError('total-too-large');
        }
      }
      const key = name.toLowerCase();
      const duplicate = planned.get(key);
      if (duplicate) {
        throw new ModulePackImportError(
          duplicate.name === name ? 'duplicate-entry' : 'case-collision',
          name,
        );
      }
      if (!isDir && name === MODULE_PACK_MANIFEST_FILE) manifestEntry = entry;
      planned.set(key, file);
    }

    const conflict = pathConflict(planned);
    if (conflict !== null) throw new ModulePackImportError('path-conflict', conflict);
    if (manifestEntry === null) throw new ModulePackImportError('missing-manifest');

    const manifestBytes = await readZipStream(
      zip,
      manifestEntry,
      MAX_MODULE_PACK_MANIFEST_BYTES,
      'manifest-too-large',
    );
    let manifestText: string;
    try {
      manifestText = new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes);
    } catch {
      throw new ModulePackImportError('invalid-encoding', MODULE_PACK_MANIFEST_FILE);
    }
    const parsed = parseModulePack(manifestText);
    if (!parsed.ok)
      throw new ModulePackImportError('manifest-invalid', manifestFailure(parsed.errors).detail);
    const manifest = parsed.manifest;

    const refs = referencedFiles(manifest);
    for (const file of planned.values()) {
      if (file.isDir) continue;
      if (!refs.all.has(file.name)) {
        throw new ModulePackImportError('unreferenced-file', file.name);
      }
    }
    for (const entry of refs.entries) {
      const plannedEntry = planned.get(entry.toLowerCase());
      if (!plannedEntry || plannedEntry.isDir || plannedEntry.name !== entry) {
        throw new ModulePackImportError('missing-entry', entry);
      }
    }
    for (const asset of refs.assets) {
      const plannedAsset = planned.get(asset.toLowerCase());
      if (!plannedAsset || plannedAsset.isDir || plannedAsset.name !== asset) {
        throw new ModulePackImportError('missing-asset', asset);
      }
    }
    for (const file of refs.integrity) {
      const plannedEntry = planned.get(file.toLowerCase());
      if (!plannedEntry || plannedEntry.isDir || plannedEntry.name !== file) {
        throw new ModulePackImportError('missing-integrity-file', file);
      }
    }

    const stagingPackDir = resolveInside(stagingRoot, manifest.id);
    await mkdir(stagingPackDir, { recursive: true, mode: 0o700 });

    for (const file of planned.values()) {
      if (!file.isDir) continue;
      await mkdir(resolveInside(stagingPackDir, file.name), { recursive: true, mode: 0o700 });
    }

    const manifestDest = resolveInside(stagingPackDir, MODULE_PACK_MANIFEST_FILE);
    try {
      await writeFile(manifestDest, manifestBytes, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (errorCode(error) === 'EEXIST') {
        throw new ModulePackImportError('duplicate-entry', MODULE_PACK_MANIFEST_FILE);
      }
      throw new ModulePackImportError('fs-error');
    }
    const total = { bytes: manifestBytes.length };

    for (const file of planned.values()) {
      if (file.isDir || file.name === MODULE_PACK_MANIFEST_FILE) continue;
      await writeArchiveEntry(zip, file, stagingPackDir, total);
    }
    return manifest;
  } finally {
    zip?.close();
  }
}

interface FolderPlanFile {
  readonly rel: string;
  readonly abs: string;
  readonly size: number;
}

async function planFolder(
  folder: string,
  manifest: ModulePackManifest,
): Promise<{ files: Map<string, FolderPlanFile>; dirs: string[] }> {
  const refs = referencedFiles(manifest);
  const names = new Map<string, { rel: string; isDir: boolean }>();
  const files = new Map<string, FolderPlanFile>();
  const dirs: string[] = [];
  interface WalkDir {
    readonly abs: string;
    readonly rel: string;
    readonly depth: number;
  }
  const stack: WalkDir[] = [{ abs: folder, rel: '', depth: 0 }];
  let entries = 0;
  let total = 0;

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) break;
    let childNames: string[];
    try {
      childNames = (await readdir(current.abs)).sort();
    } catch (error) {
      throw new ModulePackImportError(isNotFound(error) ? 'not-found' : 'fs-error');
    }
    for (const childName of childNames) {
      entries += 1;
      if (entries > MAX_MODULE_PACK_ENTRIES) {
        throw new ModulePackImportError('too-many-entries');
      }
      const rel = current.rel ? `${current.rel}/${childName}` : childName;
      if (!isSafePackPath(rel)) throw new ModulePackImportError('unsafe-path', rel);
      const abs = join(current.abs, childName);
      let stats;
      try {
        stats = await lstat(abs);
      } catch (error) {
        throw new ModulePackImportError(isNotFound(error) ? 'not-found' : 'fs-error');
      }
      if (stats.isSymbolicLink()) throw new ModulePackImportError('symlink', rel);
      if (!stats.isDirectory() && !stats.isFile()) {
        throw new ModulePackImportError('special-entry', rel);
      }
      const key = rel.toLowerCase();
      const duplicate = names.get(key);
      if (duplicate) {
        throw new ModulePackImportError(
          duplicate.rel === rel ? 'duplicate-entry' : 'case-collision',
          rel,
        );
      }
      if (stats.isDirectory()) {
        if (current.depth + 1 > MAX_MODULE_PACK_DEPTH) {
          throw new ModulePackImportError('path-too-deep', rel);
        }
        names.set(key, { rel, isDir: true });
        dirs.push(rel);
        stack.push({ abs, rel, depth: current.depth + 1 });
      } else {
        if (!Number.isSafeInteger(stats.size) || stats.size < 0) {
          throw new ModulePackImportError('invalid-source', rel);
        }
        if (stats.size > MAX_MODULE_PACK_FILE_BYTES) {
          throw new ModulePackImportError('file-too-large', rel);
        }
        total += stats.size;
        if (total > MAX_MODULE_PACK_TOTAL_BYTES) {
          throw new ModulePackImportError('total-too-large');
        }
        names.set(key, { rel, isDir: false });
        files.set(rel, { rel, abs, size: stats.size });
      }
    }
  }

  for (const [key, item] of names) {
    const segments = key.split('/');
    for (let i = 1; i < segments.length; i += 1) {
      const parent = names.get(segments.slice(0, i).join('/'));
      if (parent && !parent.isDir) throw new ModulePackImportError('path-conflict', item.rel);
    }
  }
  for (const file of files.keys()) {
    if (!refs.all.has(file)) throw new ModulePackImportError('unreferenced-file', file);
  }
  for (const entry of refs.entries) {
    if (!files.has(entry)) throw new ModulePackImportError('missing-entry', entry);
  }
  for (const asset of refs.assets) {
    if (!files.has(asset)) throw new ModulePackImportError('missing-asset', asset);
  }
  for (const file of refs.integrity) {
    if (!files.has(file)) throw new ModulePackImportError('missing-integrity-file', file);
  }
  return { files, dirs };
}

async function copyFolder(
  sourceDir: string,
  stagingRoot: string,
  manifest: ModulePackManifest,
): Promise<void> {
  const plan = await planFolder(sourceDir, manifest);
  const stagingPackDir = resolveInside(stagingRoot, manifest.id);
  await mkdir(stagingPackDir, { recursive: true, mode: 0o700 });
  for (const dir of plan.dirs) {
    await mkdir(resolveInside(stagingPackDir, dir), { recursive: true, mode: 0o700 });
  }
  const total = { bytes: 0 };
  for (const file of plan.files.values()) {
    const dest = resolveInside(stagingPackDir, file.rel);
    await mkdir(dirname(dest), { recursive: true });
    let currentStats;
    try {
      currentStats = await lstat(file.abs);
    } catch (error) {
      throw new ModulePackImportError(isNotFound(error) ? 'not-found' : 'fs-error');
    }
    if (currentStats.isSymbolicLink()) throw new ModulePackImportError('symlink', file.rel);
    if (!currentStats.isFile()) throw new ModulePackImportError('special-entry', file.rel);
    let fileBytes = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
        fileBytes += buf.length;
        total.bytes += buf.length;
        if (fileBytes > MAX_MODULE_PACK_FILE_BYTES) {
          callback(new ModulePackImportError('file-too-large', file.rel));
          return;
        }
        if (fileBytes > file.size) {
          callback(new ModulePackImportError('size-mismatch', file.rel));
          return;
        }
        if (total.bytes > MAX_MODULE_PACK_TOTAL_BYTES) {
          callback(new ModulePackImportError('total-too-large'));
          return;
        }
        callback(null, buf);
      },
      flush(callback) {
        if (fileBytes !== file.size) {
          callback(new ModulePackImportError('size-mismatch', file.rel));
          return;
        }
        callback();
      },
    });
    try {
      await pipeline(
        createReadStream(file.abs),
        meter,
        createWriteStream(dest, { flags: 'wx', mode: 0o600 }),
      );
    } catch (error) {
      if (error instanceof ModulePackImportError) throw error;
      throw new ModulePackImportError('fs-error');
    }
  }
}

async function validateStaging(
  stagingRoot: string,
  packId: string,
  expectedVersion?: string,
): Promise<ModulePackManifest> {
  const scan = await scanModulePacks(stagingRoot);
  const pack = scan.packs.find((candidate) => candidate.dirName === packId);
  if (!pack) throw new ModulePackImportError('staging-changed');
  if (pack.status !== 'ok' || !pack.manifest) {
    const mapped = mapLoaderErrors(pack.errors);
    throw new ModulePackImportError(mapped.reason, mapped.detail);
  }
  if (expectedVersion !== undefined && pack.manifest.version !== expectedVersion) {
    throw new ModulePackImportError('staging-changed');
  }
  return pack.manifest;
}

export function createModulePackInstaller(
  options: ModulePackInstallerOptions,
): ModulePackInstaller {
  const packsDir = resolve(options.packsDir);
  const now = options.now ?? (() => Date.now());
  const randomBytes = options.randomBytes ?? ((size: number) => nodeRandomBytes(size));
  const tokenTtlMs = options.tokenTtlMs ?? MODULEPACK_IMPORT_TOKEN_TTL_MS;
  const pending = new Map<string, PendingImport>();
  const serialized = options.runExclusive ?? createModulePackQueue();

  /**
   * Rollback grant restore. A failure here can leave a grant for a folder
   * that was rolled back; stale-grant cleanup on the next list removes it,
   * but never fail silently.
   */
  async function restoreGrantWithWarning(
    packId: string,
    grant: ModulePackGrant | null,
  ): Promise<void> {
    try {
      const result = await options.restoreGrant(packId, grant);
      if (!result.ok) {
        console.warn(
          `could not restore execution consent snapshot for ${packId} (${result.reason})`,
        );
      }
    } catch (error) {
      console.warn(`could not restore execution consent snapshot for ${packId}`, error);
    }
  }

  async function restoreSecretsWithWarning(packId: string, text: string | null): Promise<void> {
    try {
      const result = await options.restoreSecrets?.(packId, text);
      if (result !== undefined && !result.ok) {
        console.warn('could not restore stored secrets snapshot');
      }
    } catch {
      console.warn('could not restore stored secrets snapshot');
    }
  }

  function backupPath(kind: 'r' | 'u', folderName: string): string {
    // The kind letter lets startup cleanup tell a replacement backup (restore
    // if the pack folder is gone) from an uninstall backup (always delete).
    const suffix = randomBytes(12).toString('hex');
    const name = `${MODULEPACK_IMPORT_BACKUP_PREFIX}${kind}-${folderName}-${suffix}`;
    return join(packsDir, name);
  }

  async function pruneExpired(): Promise<void> {
    const t = now();
    for (const [token, item] of [...pending]) {
      if (item.expiresAt <= t) {
        pending.delete(token);
        await cleanupStaging(item.stagingRoot);
      }
    }
  }

  async function makeStagingRoot(): Promise<string> {
    await mkdir(packsDir, { recursive: true });
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const name = `${MODULEPACK_IMPORT_STAGING_PREFIX}${randomBytes(12).toString('hex')}`;
      const stagingRoot = join(packsDir, name);
      try {
        await mkdir(stagingRoot, { mode: 0o700 });
        return stagingRoot;
      } catch (error) {
        if (errorCode(error) === 'EEXIST') continue;
        throw error;
      }
    }
    throw new ModulePackImportError('fs-error');
  }

  function makeToken(): string {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const token = randomBytes(32).toString('base64url');
      if (!pending.has(token)) return token;
    }
    throw new ModulePackImportError('fs-error');
  }

  async function prepareUnlocked(sourcePath: string): Promise<ModulePackImportPrepareResult> {
    await pruneExpired();
    if (pending.size >= MODULEPACK_IMPORT_MAX_PENDING) {
      // Refuse rather than evict: an evicted token would break a confirmation
      // dialog the user may still be looking at.
      return failure('too-many-pending');
    }
    if (typeof sourcePath !== 'string' || sourcePath.length === 0) {
      return failure('invalid-source');
    }
    let sourceStats;
    try {
      sourceStats = await lstat(sourcePath);
    } catch (error) {
      return failure(isNotFound(error) ? 'not-found' : 'fs-error');
    }
    if (sourceStats.isSymbolicLink()) return failure('symlink');
    const isFolder = sourceStats.isDirectory();
    if (!isFolder && !sourceStats.isFile()) return failure('invalid-source');

    let stagingRoot: string | null = null;
    try {
      stagingRoot = await makeStagingRoot();
      let manifest: ModulePackManifest;
      if (isFolder) {
        const manifestResult = await readModulePackManifestFromDir(sourcePath);
        if (!manifestResult.ok) {
          const mapped = mapLoaderErrors(manifestResult.errors);
          throw new ModulePackImportError(mapped.reason, mapped.detail);
        }
        manifest = manifestResult.manifest;
        await copyFolder(sourcePath, stagingRoot, manifest);
      } else {
        manifest = await extractArchive(sourcePath, stagingRoot);
      }
      await validateStaging(stagingRoot, manifest.id);

      const folderNames = await readReaddir(packsDir).catch(() => {
        throw new ModulePackImportError('fs-error');
      });
      const existingDirName = compareDirNamesCaseInsensitive(folderNames, manifest.id);
      let replacesExisting = false;
      let existingVersion: string | null = null;
      let existingPermissions: PackPermission[] = [];
      let existingNetworkHosts: string[] = [];
      let existingSecrets: ModulePackSecretGrant[] = [];
      if (existingDirName !== null) {
        const targetPath = join(packsDir, existingDirName);
        let targetStats;
        try {
          targetStats = await lstat(targetPath);
        } catch (error) {
          throw new ModulePackImportError(isNotFound(error) ? 'invalid-target' : 'fs-error');
        }
        if (targetStats.isSymbolicLink()) throw new ModulePackImportError('symlink');
        if (!targetStats.isDirectory()) throw new ModulePackImportError('invalid-target');
        replacesExisting = true;
        // Read the manifest directly, exactly as confirm does. A scan would
        // report no manifest for an invalid pack (e.g. a missing entry file),
        // so prepare and confirm would disagree on the existing version and
        // every replacement of an invalid pack would fail as target-changed.
        const existingManifest = await readModulePackManifestFromDir(targetPath);
        existingVersion = existingManifest.ok ? existingManifest.manifest.version : null;
        existingPermissions = existingManifest.ok ? (existingManifest.manifest.permissions ?? []) : [];
        existingNetworkHosts = existingManifest.ok
          ? [...(existingManifest.manifest.network?.hosts ?? [])].sort()
          : [];
        existingSecrets = existingManifest.ok
          ? declaredSecretGrants(existingManifest.manifest.secrets)
          : [];
      }
      const downgrade =
        existingVersion !== null && compareSemver(manifest.version, existingVersion) < 0;

      const token = makeToken();
      const summary: ModulePackImportSummary = {
        token,
        packId: manifest.id,
        name: { ja: manifest.name.ja, en: manifest.name.en },
        version: manifest.version,
        author: manifest.author ?? null,
        moduleCount: manifest.modules.length,
        permissions: manifest.permissions ?? [],
        networkHosts: [...(manifest.network?.hosts ?? [])].sort(),
        secrets: (manifest.secrets ?? []).map((secret) => ({
          id: secret.id,
          label: { ja: secret.label.ja, en: secret.label.en },
          hosts: [...secret.hosts].sort(),
        })),
        replacesExisting,
        existingVersion,
        existingPermissions,
        existingNetworkHosts,
        existingSecrets,
        downgrade,
      };
      const stagingPackDir = resolveInside(stagingRoot, manifest.id);
      pending.set(token, {
        token,
        packId: manifest.id,
        stagingRoot,
        stagingPackDir,
        expiresAt: now() + tokenTtlMs,
        summary,
        replacesExisting,
      });
      stagingRoot = null;
      return { ok: true, summary };
    } catch (error) {
      if (stagingRoot !== null) await cleanupStaging(stagingRoot);
      return safeDetail(error);
    }
  }

  async function takeToken(
    token: string,
  ): Promise<{ ok: true; item: PendingImport } | ModulePackImportFailure> {
    if (typeof token !== 'string' || token.length === 0) return failure('invalid-token');
    const item = pending.get(token);
    if (!item) {
      await pruneExpired();
      return failure('unknown-token');
    }
    if (item.expiresAt <= now()) {
      pending.delete(token);
      await cleanupStaging(item.stagingRoot);
      await pruneExpired();
      return failure('expired-token');
    }
    pending.delete(token);
    await pruneExpired();
    return { ok: true, item };
  }

  async function confirm(token: string): Promise<ModulePackImportConfirmResult> {
    const taken = await takeToken(token);
    if (!taken.ok) return taken;
    const item = taken.item;
    let moved = false;
    try {
      try {
        await validateStaging(item.stagingRoot, item.packId, item.summary.version);
      } catch {
        throw new ModulePackImportError('staging-changed');
      }

      const folderNames = await readReaddir(packsDir);
      const existingDirName = compareDirNamesCaseInsensitive(folderNames, item.packId);
      // The target snapshot is the existing manifest version read at prepare
      // time; a folder appearing or vanishing since then is a change, as is a
      // version change (checked below for the replacement path).
      if ((existingDirName !== null) !== item.replacesExisting) {
        throw new ModulePackImportError('target-changed');
      }

      const target = resolveInside(packsDir, item.packId);
      const replacing = existingDirName !== null;

      if (!replacing) {
        // A stale registry entry for this id (folder hand-deleted while
        // served) must stop before the new folder lands at the same path.
        options.onUnload?.({ packId: item.packId, reason: 'replaced' });
        try {
          await rename(item.stagingPackDir, target);
        } catch {
          throw new ModulePackImportError('commit-failed');
        }
        moved = true;
        // Record consent and clear any stale disabled entry only after the
        // folder is in place: writing first would silently enable a pack
        // whose install then failed. If either write fails, roll the folder
        // back to staging.
        const rollbackFresh = async (): Promise<boolean> => {
          try {
            await rename(target, item.stagingPackDir);
            moved = false;
            return true;
          } catch {
            return false;
          }
        };
        const previousGrant = await options.snapshotGrant(item.packId);
        // A fresh import has no consent continuity: any stored secrets for
        // this id are orphans from a removed pack and are deleted, never
        // resurrected under the new consent. Snapshot first so a failed
        // install restores the exact prior state.
        let previousSecrets: string | null = null;
        try {
          previousSecrets = (await options.snapshotSecrets?.(item.packId)) ?? null;
        } catch {
          if (!(await rollbackFresh())) {
            throw new ModulePackImportError(
              'commit-failed',
              'pack was installed but its consent could not be recorded',
            );
          }
          throw new ModulePackImportError('state-write-failed');
        }
        const pruneResult = await options.pruneSecrets?.(item.packId, new Set());
        if (pruneResult !== undefined && !pruneResult.ok) {
          await restoreSecretsWithWarning(item.packId, previousSecrets);
          if (!(await rollbackFresh())) {
            throw new ModulePackImportError(
              'commit-failed',
              'pack was installed but its consent could not be recorded',
            );
          }
          throw new ModulePackImportError('state-write-failed');
        }
        const grantResult = await options.recordGrant(
          item.packId,
          item.summary.permissions,
          item.summary.version,
          item.summary.networkHosts,
          item.summary.secrets.map((secret) => ({ id: secret.id, hosts: secret.hosts })),
        );
        if (!grantResult.ok) {
          await restoreSecretsWithWarning(item.packId, previousSecrets);
          if (!(await rollbackFresh())) {
            throw new ModulePackImportError(
              'commit-failed',
              'pack was installed but its consent could not be recorded',
            );
          }
          throw new ModulePackImportError('state-write-failed');
        }
        const stateResult = await options.removeDisabled(item.packId);
        if (!stateResult.ok) {
          await restoreGrantWithWarning(item.packId, previousGrant);
          await restoreSecretsWithWarning(item.packId, previousSecrets);
          if (!(await rollbackFresh())) {
            throw new ModulePackImportError(
              'commit-failed',
              'pack was installed but its disabled state could not be cleared',
            );
          }
          throw new ModulePackImportError('state-write-failed');
        }
        await cleanupStaging(item.stagingRoot);
        await options.onReconcile?.(item.packId);
        return { ok: true, packId: item.packId, replacesExisting: false };
      }

      const oldPath = join(packsDir, existingDirName);
      const oldStats = await lstat(oldPath);
      if (oldStats.isSymbolicLink()) throw new ModulePackImportError('symlink');
      if (!oldStats.isDirectory()) throw new ModulePackImportError('invalid-target');
      const existingManifest = await readModulePackManifestFromDir(oldPath);
      const currentVersion = existingManifest.ok ? existingManifest.manifest.version : null;
      if (currentVersion !== item.summary.existingVersion) {
        throw new ModulePackImportError('target-changed');
      }
      // Snapshot grant + stored secrets before anything moves, so pruning
      // (removed/narrowed secret ids) can roll back exactly.
      const previousGrant = await options.snapshotGrant(item.packId);
      let previousSecrets: string | null = null;
      try {
        previousSecrets = (await options.snapshotSecrets?.(item.packId)) ?? null;
      } catch {
        throw new ModulePackImportError('state-write-failed');
      }
      const backup = backupPath('r', existingDirName);
      // Stop -> swap -> restart (v0.5.0): unload before anything moves.
      options.onUnload?.({ packId: item.packId, reason: 'replaced' });
      try {
        await rename(oldPath, backup);
      } catch {
        throw new ModulePackImportError('commit-failed');
      }
      try {
        await options.hooks?.afterBackup?.(oldPath, backup);
        await rename(item.stagingPackDir, target);
        moved = true;
      } catch {
        let restored = false;
        try {
          await rename(backup, oldPath);
          restored = true;
        } catch {
          restored = false;
        }
        throw new ModulePackImportError(
          'commit-failed',
          restored ? 'old pack folder was restored' : 'old pack folder remains in backup staging',
        );
      }
      // Prune stored secrets the new declaration no longer covers (removed
      // id, narrowed/swapped hosts, or no previous secrets grant), then
      // replace the old grant with one for the new manifest before deleting
      // the old folder. On failure the old folder and the exact secrets
      // snapshot are restored.
      const declaredSecrets = item.summary.secrets.map((secret) => ({
        id: secret.id,
        hosts: secret.hosts,
      }));
      const pruneResult = await options.pruneSecrets?.(
        item.packId,
        secretIdsToKeep(previousGrant?.secrets, declaredSecrets),
      );
      const grantResult =
        pruneResult !== undefined && !pruneResult.ok
          ? { ok: false as const, reason: 'write-failed' as const }
          : await options.recordGrant(
              item.packId,
              item.summary.permissions,
              item.summary.version,
              item.summary.networkHosts,
              declaredSecrets,
            );
      if (!grantResult.ok) {
        await restoreSecretsWithWarning(item.packId, previousSecrets);
        let rolledBack = false;
        try {
          await rename(target, item.stagingPackDir);
          moved = false;
          await rename(backup, oldPath);
          rolledBack = true;
        } catch (error) {
          console.warn('could not roll back replacement after consent failure', error);
        }
        throw new ModulePackImportError(
          'state-write-failed',
          rolledBack ? 'old pack folder was restored; previous grant untouched' : 'new pack folder was moved back to staging',
        );
      }
      await rm(backup, { recursive: true, force: true }).catch((error: unknown) => {
        console.warn('could not remove old module pack backup', error);
      });
      await cleanupStaging(item.stagingRoot);
      await options.onReconcile?.(item.packId);
      return { ok: true, packId: item.packId, replacesExisting: true };
    } catch (error) {
      if (!moved) await cleanupStaging(item.stagingRoot);
      // Restart whatever version rollback left in place (v0.5.0).
      await options.onReconcile?.(item.packId);
      return safeDetail(error);
    }
  }

  async function cancel(token: string): Promise<ModulePackImportCancelResult> {
    const taken = await takeToken(token);
    if (!taken.ok) {
      if (taken.reason === 'expired-token' || taken.reason === 'unknown-token') {
        // takeToken already removed known expired staging; unknown has none.
        return { ok: false, reason: taken.reason };
      }
      return taken;
    }
    await cleanupStaging(taken.item.stagingRoot);
    return { ok: true };
  }

  async function uninstallInner(packId: string): Promise<ModulePackUninstallResult> {
    if (typeof packId !== 'string') return failure('invalid-pack-id');
    if (packId === 'builtin') return failure('builtin');
    if (!isSafeUninstallFolderName(packId)) return failure('invalid-pack-id');

    const target = resolve(packsDir, packId);
    if (dirname(target) !== packsDir) return failure('invalid-pack-id');
    let targetStats;
    try {
      targetStats = await lstat(target);
    } catch (error) {
      return failure(isNotFound(error) ? 'unknown-pack' : 'fs-error');
    }
    if (targetStats.isSymbolicLink()) return failure('symlink');
    if (!targetStats.isDirectory()) return failure('invalid-pack');

    let realRoot: string;
    let realTarget: string;
    try {
      realRoot = await realpath(packsDir);
      realTarget = await realpath(target);
    } catch (error) {
      return failure(isNotFound(error) ? 'unknown-pack' : 'fs-error');
    }
    const parent = dirname(realTarget);
    const sameParent =
      process.platform === 'win32' || process.platform === 'darwin'
        ? parent.toLowerCase() === realRoot.toLowerCase()
        : parent === realRoot;
    if (!sameParent) return failure('outside-category');

    // Move the folder aside first, then clear the disabled entry, then
    // delete. Clearing state before the folder is gone would silently enable
    // a pack whose deletion then failed; with this order a state failure
    // restores the folder, and a backup-deletion failure leaves only a
    // hidden leftover that startup cleanup removes.
    const previousGrant = await options.snapshotGrant(packId);
    const previousData = (await options.snapshotPackData?.(packId)) ?? null;
    let previousSecrets: string | null;
    try {
      previousSecrets = (await options.snapshotSecrets?.(packId)) ?? null;
    } catch {
      return failure('state-write-failed');
    }
    const backup = backupPath('u', packId);
    // Stop serving before the folder moves (v0.5.0); rollback reconciles.
    options.onUnload?.({ packId, reason: 'uninstalled' });
    try {
      await options.hooks?.beforeUninstallBackup?.(target, backup);
      await rename(target, backup);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return failure('unknown-pack');
      return failure('fs-error');
    }
    const grantResult = await options.clearGrant(packId);
    if (!grantResult.ok) {
      try {
        await rename(backup, target);
      } catch (error) {
        console.warn('could not restore module pack after consent removal failure', error);
        return failure('fs-error');
      }
      return failure('state-write-failed');
    }
    // Delete private storage data before the disabled entry: a failure here
    // still rolls back folder + grant with disabled state untouched, and a
    // later state failure restores the data snapshot below (M3c-2).
    const dataResult = await options.deletePackData?.(packId);
    if (dataResult !== undefined && !dataResult.ok) {
      try {
        await rename(backup, target);
      } catch (error) {
        console.warn('could not restore module pack after data deletion failure', error);
        return failure('fs-error');
      }
      await restoreGrantWithWarning(packId, previousGrant);
      return failure('state-write-failed');
    }
    // Stored secrets are deleted with the pack (M4a-1), before the disabled
    // entry so a failure still rolls back folder + grant + data + secrets.
    const secretsResult = await options.deleteSecrets?.(packId);
    if (secretsResult !== undefined && !secretsResult.ok) {
      try {
        await rename(backup, target);
      } catch (error) {
        console.warn('could not restore module pack after secrets deletion failure', error);
        return failure('fs-error');
      }
      await restoreGrantWithWarning(packId, previousGrant);
      const restoredData = await options.restorePackData?.(packId, previousData);
      if (restoredData !== undefined && !restoredData.ok) {
        console.warn(`could not restore module pack data for ${packId} (${restoredData.reason})`);
      }
      return failure('state-write-failed');
    }
    const stateResult = await options.removeDisabled(packId);
    if (!stateResult.ok) {
      try {
        await rename(backup, target);
      } catch (error) {
        console.warn('could not restore module pack after state write failure', error);
        return failure('fs-error');
      }
      await restoreGrantWithWarning(packId, previousGrant);
      const restored = await options.restorePackData?.(packId, previousData);
      if (restored !== undefined && !restored.ok) {
        console.warn(`could not restore module pack data for ${packId} (${restored.reason})`);
      }
      await restoreSecretsWithWarning(packId, previousSecrets);
      return failure('state-write-failed');
    }
    try {
      await options.hooks?.beforeRemoveUninstallBackup?.(backup);
      await rm(backup, { recursive: true, force: false });
    } catch (error) {
      // The pack is uninstalled; only the hidden backup remains.
      console.warn('could not remove uninstalled module pack backup', error);
    }
    return { ok: true, packId };
  }

  async function uninstallUnlocked(packId: string): Promise<ModulePackUninstallResult> {
    const result = await uninstallInner(packId);
    await options.onReconcile?.(packId);
    return result;
  }

  async function removeLeftover(path: string): Promise<boolean> {
    try {
      const stats = await lstat(path);
      if (stats.isSymbolicLink() || !stats.isDirectory()) {
        await rm(path, { force: true });
      } else {
        await rm(path, { recursive: true, force: true });
      }
      return true;
    } catch (error) {
      console.warn('could not remove module pack leftover', path, error);
      return false;
    }
  }

  async function cleanupLeftoversUnlocked(): Promise<ModulePackCleanupSummary> {
    const summary = { stagingRemoved: 0, backupsRestored: 0, backupsRemoved: 0 };
    let names: string[];
    try {
      names = (await readdir(packsDir)).sort();
    } catch (error) {
      if (isNotFound(error)) return summary;
      throw error;
    }
    const present = new Set(names.map((name) => name.toLowerCase()));
    for (const name of names) {
      const path = join(packsDir, name);
      if (name.startsWith(MODULEPACK_IMPORT_STAGING_PREFIX)) {
        if (await removeLeftover(path)) summary.stagingRemoved += 1;
        continue;
      }
      if (!name.startsWith(MODULEPACK_IMPORT_BACKUP_PREFIX)) continue;
      const rest = name.slice(MODULEPACK_IMPORT_BACKUP_PREFIX.length);
      let kind: 'r' | 'u' | null = null;
      let targetName: string | null = null;
      const tagged = /^([ru])-(.+)-[0-9a-f]{24}$/.exec(rest);
      if (tagged) {
        kind = tagged[1] as 'r' | 'u';
        targetName = tagged[2] ?? null;
      } else if (/^[0-9a-f]{24}$/.test(rest)) {
        // Legacy replacement backup (no pack id in the name): the manifest
        // inside is the only record of which pack it was.
        kind = 'r';
        const manifest = await readModulePackManifestFromDir(path);
        targetName = manifest.ok ? manifest.manifest.id : null;
      }
      if (kind === null || targetName === null || !isSafeImportFolderName(targetName)) {
        if (await removeLeftover(path)) summary.backupsRemoved += 1;
        continue;
      }
      if (kind === 'u' || present.has(targetName.toLowerCase())) {
        if (await removeLeftover(path)) summary.backupsRemoved += 1;
        continue;
      }
      // Replacement backup whose pack folder is gone: the crash happened
      // between moving the old folder aside and renaming the new one in.
      let stats;
      try {
        stats = await lstat(path);
      } catch {
        continue;
      }
      if (stats.isSymbolicLink() || !stats.isDirectory()) {
        if (await removeLeftover(path)) summary.backupsRemoved += 1;
        continue;
      }
      try {
        await rename(path, join(packsDir, targetName));
        present.add(targetName.toLowerCase());
        summary.backupsRestored += 1;
      } catch (error) {
        console.warn('could not restore module pack backup', path, error);
      }
    }
    return summary;
  }

  return {
    prepare: (sourcePath) => serialized(() => prepareUnlocked(sourcePath)),
    confirm: (token) => serialized(() => confirm(token)),
    cancel: (token) => serialized(() => cancel(token)),
    uninstall: (packId) => serialized(() => uninstallUnlocked(packId)),
    cleanupLeftovers: () => serialized(cleanupLeftoversUnlocked),
  };
}
