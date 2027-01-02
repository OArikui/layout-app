/**
 * User-chosen folder access for module packs (M4c), behind the `folders`
 * permission. Read-only: a pack never names an absolute path. `open`
 * runs the native directory dialog in main and hands back an opaque
 * handle for that one folder, valid only for this launch; `list` and
 * `readText` then address entries by a validated relative path.
 *
 * Every operation re-verifies in main: the live grant plus the module's
 * declared permissions (M4b), that `realpath(join(root, rel))` still
 * equals the lexical join (no symlink/junction anywhere in the route,
 * including a swapped root), that the target stays inside the chosen
 * root, and — for `readText` — that no path segment hits the credential
 * denylist. Choosing a broad folder (drive root, the home directory
 * itself, a protected root or an ancestor of one) is allowed only after
 * a main-side native warning + user confirmation (D10, 2027-01-02;
 * v0.4.0 refused outright); declining, or no confirmation being wired,
 * keeps the refusal. The confirmation is per handle and per launch, is
 * never supplied by pack code, and does not lift the denylist or the
 * symlink rules. Errors and logs never carry a path or a file name
 * (the confirmation dialog itself shows the user their chosen path).
 *
 * Dialogs and the filesystem are injected so unit tests use neither
 * real dialogs nor real files; production wires Electron's `dialog`
 * and `node:fs/promises` (see index.ts). The dialog guard is shared
 * with `files`, so both spend one dialog budget.
 */
import { randomBytes as cryptoRandomBytes } from 'node:crypto';
import { realpath as fsRealpath } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { promisify } from 'node:util';
import {
  FOLDERS_MAX_HANDLES_PER_PACK,
  FOLDERS_MAX_LIST_ENTRIES,
  FOLDERS_MAX_TEXT_BYTES,
  FOLDERS_READ_BYTES_PER_MINUTE,
  validateFoldersRequest,
} from '../shared/modulepack-bridge';
import type {
  ModulePackFolderEntry,
  ModulePackFoldersErrorReason,
  ModulePackFoldersRequest,
  ModulePackFoldersResult,
} from '../shared/modulepack-loader';
import type { PackPermission } from '../shared/modulepack';
import {
  createModulePackDialogGuard,
  sanitizeDialogTitle,
  ModulePackDialogFailure,
} from './modulepack-dialog-guard';
import type {
  ModulePackDialogGuard,
  ModulePackDialogOptions,
  ModulePackOpenDialogResult,
} from './modulepack-dialog-guard';
import type { ModulePackFileHandle } from './modulepack-files';
import { createModulePackPathComparator, resolveProtectedRoots } from './modulepack-paths';

export interface ModulePackFolderStat {
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
  size: number;
}

/**
 * The slice of `node:fs/promises` this controller uses (injectable).
 * Contract: `realpath` is `fs.realpath.native`-equivalent (production
 * promisifies `node:fs` `realpath.native`, since `fs/promises` has no
 * `.native`), so Windows 8.3 short names and junctions resolve to the
 * same canonical form the lexical-join comparison expects. An injected
 * implementation must uphold that equivalence.
 */
export interface ModulePackFoldersFs {
  realpath(path: string): Promise<string>;
  lstat(path: string): Promise<ModulePackFolderStat>;
  readdir(path: string): Promise<string[]>;
  open(path: string, flags: string): Promise<ModulePackFileHandle>;
}

export interface ModulePackFoldersLogEntry {
  readonly packId: string;
  readonly op: string;
  /** First 6 characters of the handle id, when one is involved. */
  readonly handlePrefix?: string;
  readonly bytes: number;
}

export interface ModulePackFoldersOptions {
  /** True while `lmpack://` serves the pack in this launch (registry). */
  readonly isServed: (packId: string) => boolean;
  readonly grantedPermissions: (packId: string) => readonly PackPermission[];
  /**
   * Declared permissions of the calling module from the served snapshot
   * (M4b); null when the pack is not served or the module is unknown.
   * `folders` must be declared here on top of the pack grant.
   */
  readonly modulePermissions: (
    packId: string,
    moduleId: string,
  ) => readonly PackPermission[] | null;
  /**
   * Native directory dialog. `parent` is the IPC sender's window
   * (opaque here so this module stays Electron-free); production
   * resolves it in ipc.ts.
   */
  readonly showOpenDialog: (
    options: ModulePackDialogOptions,
    parent?: unknown,
  ) => Promise<ModulePackOpenDialogResult>;
  readonly fs?: ModulePackFoldersFs;
  /**
   * Shared dialog guard: production passes the same instance as
   * `files`, so dialog rate/cancel budgets are spent together.
   * Defaults to a private guard with this controller's clock.
   */
  readonly dialogGuard?: ModulePackDialogGuard;
  /**
   * Protected roots: the data directory, the app install and executable
   * directories, `process.resourcesPath` and Electron `userData`
   * (wired in index.ts, same list as `files`). Choosing one, a folder
   * inside one, or an ancestor of one needs user confirmation (D10);
   * without it the pack may not list or read inside them.
   */
  readonly protectedRoots: readonly string[];
  /** Home directory; choosing it itself needs confirmation (D10). */
  readonly homeDir?: string;
  /**
   * Native warning + confirmation for a broad folder choice (D10),
   * shown by main only. Resolves true only when the user explicitly
   * allows it. Absent means broad folders stay refused (fail closed).
   * `parent` is the IPC sender's window, as with `showOpenDialog`.
   */
  readonly confirmBroadFolder?: (
    info: ModulePackBroadFolderConfirmInfo,
    parent?: unknown,
  ) => Promise<boolean>;
  readonly now?: () => number;
  readonly randomBytes?: (size: number) => Uint8Array;
  readonly log?: (entry: ModulePackFoldersLogEntry) => void;
  /** Injectable for Windows-path and case-insensitive comparison tests. */
  readonly platform?: NodeJS.Platform;
}

/** Why a chosen folder counts as broad and needs confirmation (D10). */
export type ModulePackBroadFolderReason = 'drive-root' | 'protected' | 'home';

export interface ModulePackBroadFolderConfirmInfo {
  readonly packId: string;
  readonly reason: ModulePackBroadFolderReason;
  /** The user's chosen real path; shown only in the native dialog. */
  readonly path: string;
}

/**
 * Abstract-risk warning text for the native confirmation. The risk is
 * stated generally (a wide folder can contain many kinds of data), not
 * as an exhaustive list, matching the data-placement warning style.
 */
export function broadFolderConfirmText(
  lang: 'ja' | 'en',
  info: ModulePackBroadFolderConfirmInfo,
): { title: string; message: string; detail: string; cancel: string; allow: string } {
  if (lang === 'ja') {
    return {
      title: '広い範囲のフォルダへのアクセス',
      message: 'このフォルダへのアクセスを許可しますか？',
      detail:
        `モジュールパック「${info.packId}」が、次のフォルダ内の一覧表示とテキスト読み取りを` +
        `行えるようになります。

${info.path}

` +
        'このフォルダは範囲が広く、アプリのデータや個人的なファイルなど、' +
        'さまざまな情報が含まれる可能性があります。許可はこの起動中のみ有効です。' +
        '心当たりがない場合はキャンセルしてください。',
      cancel: 'キャンセル',
      allow: '許可する',
    };
  }
  return {
    title: 'Access to a broad folder',
    message: 'Allow access to this folder?',
    detail:
      `The module pack "${info.packId}" will be able to list and read text inside ` +
      `this folder:

${info.path}

` +
      'This folder covers a wide area and may contain many kinds of information, ' +
      'including app data and personal files. The allowance lasts only for this ' +
      'launch. Cancel if you did not expect this.',
    cancel: 'Cancel',
    allow: 'Allow',
  };
}

export interface ModulePackFoldersController {
  operate(
    packId: string,
    moduleId: string,
    request: unknown,
    parent?: unknown,
  ): Promise<ModulePackFoldersResult>;
  /** Revokes every handle of a pack (revoke/disable/uninstall/replace). */
  abortPack(packId: string): void;
}

class FoldersFailure extends Error {
  readonly reason: ModulePackFoldersErrorReason;
  constructor(reason: ModulePackFoldersErrorReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

function fail(reason: ModulePackFoldersErrorReason, message: string): never {
  throw new FoldersFailure(reason, message);
}

/** Filesystem failures report only the errno code, never the path. */
function fileError(error: unknown): never {
  const code = (error as { code?: unknown } | null)?.code;
  const safe = typeof code === 'string' && /^[A-Z][A-Z0-9]*$/.test(code) ? code : 'UNKNOWN';
  return fail('file-error', `file operation failed: ${safe}`);
}

const realpathNative = promisify(fsRealpath.native);

const productionFs: ModulePackFoldersFs = {
  realpath: (path) => realpathNative(path),
  lstat: (path) => fsPromises.lstat(path),
  readdir: (path) => fsPromises.readdir(path),
  open: async (path, flags) => {
    const handle = await fsPromises.open(path, flags);
    return {
      read: async (buffer, offset, length, position) => {
        const { bytesRead } = await handle.read(buffer, offset, length, position);
        return { bytesRead };
      },
      close: () => handle.close(),
    };
  },
};

/**
 * Credential locations a pack may never read, matched case-insensitively
 * against every segment of the relative path (so `.ssh/config` and
 * `sub/.env` are both refused). Listing a parent still shows the entry
 * and its kind — existence is not hidden — but descending into a
 * denylisted directory with `list` is refused the same way. The app's
 * own secret files (`modulepack.secrets.<packId>.json`, plus their
 * atomic-write temp siblings) are always on the list: a user-confirmed
 * broad folder (D10) that reaches the data directory must still never
 * hand a pack the stored ciphertext.
 */
const DENYLISTED_SEGMENTS: ReadonlySet<string> = new Set([
  '.ssh',
  '.gnupg',
  '.aws',
  '.azure',
  '.kube',
]);
const DENYLISTED_EXTENSIONS: readonly string[] = ['.pem', '.key', '.pfx', '.kdbx'];

function isDenylistedSegment(segment: string): boolean {
  const lower = segment.toLowerCase();
  if (DENYLISTED_SEGMENTS.has(lower)) return true;
  // `.env*`: `.env`, `.env.local`, and also `.envrc` (direnv files can
  // carry secrets) — the whole prefix is refused, not just `.env.*`.
  if (lower.startsWith('.env')) return true;
  if (lower.startsWith('id_rsa')) return true;
  if (lower.startsWith('modulepack.secrets.')) return true;
  return DENYLISTED_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

interface HandleRecord {
  packId: string;
  moduleId: string;
  /** Verified real path of the chosen folder; never leaves main. */
  rootRealPath: string;
  name: string;
  lastUsedAt: number;
  /**
   * The user confirmed a broad folder for this handle (D10), so targets
   * inside protected roots are allowed through it. The denylist and
   * symlink rules still apply.
   */
  allowProtected: boolean;
}

export function createModulePackFolders(
  options: ModulePackFoldersOptions,
): ModulePackFoldersController {
  const fs = options.fs ?? productionFs;
  const now = options.now ?? Date.now;
  const randomBytes = options.randomBytes ?? ((size: number) => cryptoRandomBytes(size));
  const platform = options.platform ?? process.platform;
  const comparator = createModulePackPathComparator(platform);
  const pathImpl = comparator.path;
  const dialogGuard = options.dialogGuard ?? createModulePackDialogGuard({ now });
  const log =
    options.log ??
    ((entry: ModulePackFoldersLogEntry) => {
      // Only these fields are ever logged: never a path or file name.
      const handle = entry.handlePrefix === undefined ? '' : ` handle=${entry.handlePrefix}`;
      console.warn(
        `modulepack folders pack=${entry.packId} op=${entry.op}${handle} bytes=${entry.bytes}`,
      );
    });

  const handles = new Map<string, HandleRecord>();
  /** Text bytes read per pack inside the trailing minute (rate limit). */
  const readWindows = new Map<string, Array<{ at: number; bytes: number }>>();

  function hasPermission(packId: string, moduleId: string): boolean {
    return (
      options.isServed(packId) &&
      options.grantedPermissions(packId).includes('folders') &&
      (options.modulePermissions(packId, moduleId)?.includes('folders') ?? false)
    );
  }

  function requirePermission(packId: string, moduleId: string): void {
    if (!hasPermission(packId, moduleId)) {
      fail('permission-denied', 'folders permission is not granted to this module');
    }
  }

  function createHandle(
    packId: string,
    moduleId: string,
    rootRealPath: string,
    name: string,
    allowProtected: boolean,
  ): string {
    let id: string;
    do {
      id = `fd_${Buffer.from(randomBytes(16)).toString('base64url')}`;
    } while (handles.has(id));
    handles.set(id, {
      packId,
      moduleId,
      rootRealPath,
      name,
      lastUsedAt: now(),
      allowProtected,
    });
    // Per-pack cap: evict the least recently used handles of this pack.
    const own = [...handles.entries()].filter(([, record]) => record.packId === packId);
    if (own.length > FOLDERS_MAX_HANDLES_PER_PACK) {
      own.sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
      for (const [evicted] of own.slice(0, own.length - FOLDERS_MAX_HANDLES_PER_PACK)) {
        handles.delete(evicted);
      }
    }
    return id;
  }

  function requireHandle(packId: string, moduleId: string, handle: string): HandleRecord {
    const record = handles.get(handle);
    // Another pack's or module's handle is indistinguishable from a
    // nonexistent one: existence across owners is never confirmed.
    if (record === undefined || record.packId !== packId || record.moduleId !== moduleId) {
      fail('invalid-handle', 'folder handle is not valid for this module');
    }
    record.lastUsedAt = now();
    // Refresh insertion order so equal timestamps still evict oldest first.
    handles.delete(handle);
    handles.set(handle, record);
    return record;
  }

  async function realpathOrFileError(path: string): Promise<string> {
    try {
      return await fs.realpath(path);
    } catch (error) {
      return fileError(error);
    }
  }

  async function lstatOrFileError(path: string): Promise<ModulePackFolderStat> {
    try {
      return await fs.lstat(path);
    } catch (error) {
      return fileError(error);
    }
  }

  /**
   * A drive/filesystem root is broad: it would put the whole volume in
   * scope. Covers POSIX `/`, Windows `C:\` (any drive) and a UNC share
   * root (`\\server\share`).
   */
  function isDriveRoot(realPath: string): boolean {
    const resolved = pathImpl.resolve(realPath);
    if (platform === 'win32') {
      return /^[A-Za-z]:\\?$/.test(resolved) || /^\\\\[^\\]+\\[^\\]+\\?$/.test(resolved);
    }
    return resolved === '/';
  }

  async function protectedRoots(): Promise<string[]> {
    return resolveProtectedRoots(options.protectedRoots, fs.realpath, comparator);
  }

  function requireNotCredentialDirectory(realPath: string): void {
    // Choosing a credential directory itself (or a folder inside one)
    // would leave no denylisted segment in the relative path, so the
    // root's own segments are checked too — only the directory names
    // and the `modulepack.secrets.*` prefix, not extensions or
    // `.env*`, which would false-positive on ancestors. This refusal
    // is never confirmable (D9 denylist).
    const segments = realPath.split(/[\\/]+/);
    if (
      segments.some(
        (segment) =>
          DENYLISTED_SEGMENTS.has(segment.toLowerCase()) ||
          segment.toLowerCase().startsWith('modulepack.secrets.'),
      )
    ) {
      fail('path-denied', 'folder is inside a credential directory');
    }
  }

  /**
   * Why the chosen folder is broad (D10), or null for an ordinary one:
   * a drive root, a protected root or an ancestor of one (choosing an
   * ancestor of the data directory would otherwise expose it through
   * relative paths), or the home directory itself. Broad is not
   * refused outright any more: it needs the user's confirmation.
   */
  async function broadFolderReason(realPath: string): Promise<ModulePackBroadFolderReason | null> {
    if (isDriveRoot(realPath)) return 'drive-root';
    for (const root of await protectedRoots()) {
      if (comparator.isInside(realPath, root) || comparator.isInside(root, realPath)) {
        return 'protected';
      }
    }
    if (options.homeDir !== undefined && options.homeDir.length > 0) {
      let homeReal: string;
      try {
        homeReal = await fs.realpath(options.homeDir);
      } catch {
        homeReal = pathImpl.resolve(options.homeDir);
      }
      if (comparator.samePath(realPath, homeReal)) return 'home';
    }
    return null;
  }

  async function requireNotProtected(realPath: string): Promise<void> {
    for (const root of await protectedRoots()) {
      if (comparator.isInside(realPath, root)) {
        fail('path-denied', 'path is inside a protected directory');
      }
    }
  }

  /**
   * Resolves one relative path inside the chosen root and re-verifies
   * the route: the real path must equal the lexical join (no symlink or
   * junction in any segment, including the root itself having been
   * swapped) and stay inside the root and outside protected roots.
   * Denylisted segments are refused before touching the filesystem, so
   * the answer does not depend on whether the entry exists.
   */
  async function resolveTarget(
    record: HandleRecord,
    relativePath: string,
  ): Promise<{ realPath: string; segments: string[] }> {
    const segments = relativePath.length === 0 ? [] : relativePath.split('/');
    if (segments.some(isDenylistedSegment)) {
      fail('path-denied', 'path is not allowed');
    }
    const lexical =
      segments.length === 0 ? record.rootRealPath : pathImpl.join(record.rootRealPath, ...segments);
    const realPath = await realpathOrFileError(lexical);
    if (!comparator.samePath(realPath, lexical)) {
      fail('path-denied', 'path resolves outside the chosen folder');
    }
    if (!comparator.isInside(realPath, record.rootRealPath)) {
      fail('path-denied', 'path resolves outside the chosen folder');
    }
    // A user-confirmed broad folder (D10) may reach protected roots
    // through this handle; every other handle stays outside them,
    // including roots that became protected after the choice.
    if (!record.allowProtected) await requireNotProtected(realPath);
    return { realPath, segments };
  }

  /**
   * Runs the native dialog under the shared guard. If the pack is
   * unloaded or loses the permission while the dialog is up, the
   * selection is discarded (`disposed`).
   */
  async function runDialog<T>(
    packId: string,
    moduleId: string,
    show: () => Promise<T>,
    isCancelled: (result: T) => boolean,
  ): Promise<T> {
    try {
      return await dialogGuard.run(packId, show, isCancelled, () =>
        hasPermission(packId, moduleId),
      );
    } catch (error) {
      if (error instanceof ModulePackDialogFailure) {
        return fail(error.reason, error.message);
      }
      return fileError(error);
    }
  }

  async function openFolder(
    packId: string,
    moduleId: string,
    request: Extract<ModulePackFoldersRequest, { op: 'open' }>,
    parent: unknown,
    report: (handle: string, bytes: number) => void,
  ): Promise<unknown> {
    const title = sanitizeDialogTitle(request.dialogTitle);
    const result = await runDialog(
      packId,
      moduleId,
      () =>
        options.showOpenDialog(
          {
            ...(title === undefined ? {} : { title }),
            properties: ['openDirectory'],
          },
          parent,
        ),
      (dialogResult) => dialogResult.canceled || dialogResult.filePaths.length === 0,
    );
    const selected = result.canceled ? undefined : result.filePaths[0];
    if (selected === undefined) return null;
    // Choosing a symlink/junction to a folder is fine as long as its
    // real target passes every check; the handle then names the target.
    const realPath = await realpathOrFileError(selected);
    const stat = await lstatOrFileError(realPath);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      fail('path-denied', 'path is not a directory');
    }
    requireNotCredentialDirectory(realPath);
    const broadReason = await broadFolderReason(realPath);
    let allowProtected = false;
    if (broadReason !== null) {
      // Broad folder (D10): only the user's explicit confirmation in a
      // main-side native dialog allows it. The pack cannot supply or
      // bypass the answer; declining (or no confirmation wired) keeps
      // the v0.4.0 refusal. The dialog spends the shared dialog budget
      // and a revoke/unload while it is up discards the choice.
      const confirm = options.confirmBroadFolder;
      if (confirm === undefined) {
        fail('path-denied', 'folder contains or is inside a protected directory');
      }
      const confirmed = await runDialog(
        packId,
        moduleId,
        () => confirm({ packId, reason: broadReason, path: realPath }, parent),
        (answer) => !answer,
      );
      if (!confirmed) {
        fail('path-denied', 'folder access was not confirmed');
      }
      // The folder may have been swapped while the dialog was up:
      // re-verify identity and the non-confirmable rules before issuing
      // the handle.
      const rechecked = await realpathOrFileError(realPath);
      if (!comparator.samePath(rechecked, realPath)) {
        fail('path-denied', 'path resolves outside the chosen folder');
      }
      const recheckedStat = await lstatOrFileError(rechecked);
      if (recheckedStat.isSymbolicLink() || !recheckedStat.isDirectory()) {
        fail('path-denied', 'path is not a directory');
      }
      requireNotCredentialDirectory(rechecked);
      allowProtected = true;
    }
    const name = pathImpl.basename(realPath) || realPath;
    const handle = createHandle(packId, moduleId, realPath, name, allowProtected);
    report(handle, 0);
    return { handle, name };
  }

  async function listFolder(
    packId: string,
    moduleId: string,
    handle: string,
    relativePath: string,
  ): Promise<unknown> {
    const record = requireHandle(packId, moduleId, handle);
    const { realPath } = await resolveTarget(record, relativePath);
    const stat = await lstatOrFileError(realPath);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      fail('path-denied', 'path is not a directory');
    }
    let names: string[];
    try {
      names = await fs.readdir(realPath);
    } catch (error) {
      return fileError(error);
    }
    // One level only, never truncated: a folder past the cap is refused
    // whole so a pack cannot mistake a partial listing for the truth.
    // The cap counts raw entries, before non-file/dir entries drop out.
    if (names.length > FOLDERS_MAX_LIST_ENTRIES) {
      fail('quota-exceeded', 'folder has too many entries');
    }
    const entries: ModulePackFolderEntry[] = [];
    for (const name of names) {
      let entryStat: ModulePackFolderStat;
      try {
        entryStat = await fs.lstat(pathImpl.join(realPath, name));
      } catch (error) {
        // An entry removed between readdir and lstat is simply gone.
        if ((error as { code?: unknown } | null)?.code === 'ENOENT') continue;
        return fileError(error);
      }
      // Symlinks/junctions and special files (sockets, devices, FIFOs)
      // are excluded rather than reported as `file`: the kind union has
      // no link kind, and calling one a file would promise a read that
      // readText then refuses. Their targets are never followed.
      if (entryStat.isSymbolicLink()) continue;
      if (entryStat.isDirectory()) {
        entries.push({ name, kind: 'dir' });
      } else if (entryStat.isFile()) {
        entries.push({ name, kind: 'file', size: entryStat.size });
      }
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return entries;
  }

  function readWindow(packId: string): Array<{ at: number; bytes: number }> {
    const cutoff = now() - 60_000;
    const kept = (readWindows.get(packId) ?? []).filter((entry) => entry.at > cutoff);
    readWindows.set(packId, kept);
    return kept;
  }

  async function readText(
    packId: string,
    moduleId: string,
    handle: string,
    relativePath: string,
    report: (handle: string, bytes: number) => void,
  ): Promise<unknown> {
    const record = requireHandle(packId, moduleId, handle);
    const { realPath } = await resolveTarget(record, relativePath);
    const stat = await lstatOrFileError(realPath);
    if (stat.isSymbolicLink()) fail('path-denied', 'symbolic links are not allowed');
    if (!stat.isFile()) fail('path-denied', 'path is not a regular file');
    if (stat.size > FOLDERS_MAX_TEXT_BYTES) {
      fail('quota-exceeded', 'file exceeds 1 MiB');
    }
    // Read-volume budget: judged on the stat size before reading when
    // possible (a refused read consumes nothing) and reserved up front,
    // so concurrent reads cannot each pass against the same headroom.
    // The reservation is then settled to the actual bytes read.
    const window = readWindow(packId);
    const used = window.reduce((sum, entry) => sum + entry.bytes, 0);
    if (used + stat.size > FOLDERS_READ_BYTES_PER_MINUTE) {
      fail('rate-limited', 'folder read rate limit exceeded for this pack');
    }
    const reservation = { at: now(), bytes: stat.size };
    window.push(reservation);
    let file: ModulePackFileHandle;
    try {
      file = await fs.open(realPath, 'r');
    } catch (error) {
      reservation.bytes = 0;
      return fileError(error);
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      // Read at most limit + 1 bytes so a file growing after the stat
      // check still cannot exceed the quota in memory.
      while (total <= FOLDERS_MAX_TEXT_BYTES) {
        const buffer = new Uint8Array(Math.min(64 * 1024, FOLDERS_MAX_TEXT_BYTES + 1 - total));
        const { bytesRead } = await file.read(buffer, 0, buffer.length, total);
        if (bytesRead === 0) break;
        chunks.push(buffer.subarray(0, bytesRead));
        total += bytesRead;
      }
    } catch (error) {
      reservation.bytes = total;
      return fileError(error);
    } finally {
      await file.close().catch(() => undefined);
    }
    reservation.bytes = total;
    // Permission lost while reading (revoke/unload racing the read):
    // the bytes stay charged to the budget, but no text is handed out.
    if (!hasPermission(packId, moduleId)) {
      fail('disposed', 'folder access was revoked while reading');
    }
    if (total > FOLDERS_MAX_TEXT_BYTES) {
      fail('quota-exceeded', 'file exceeds 1 MiB');
    }
    if (used + total > FOLDERS_READ_BYTES_PER_MINUTE) {
      // The file grew past the stat size into the budget: the bytes
      // were read, so they stay charged, but the text is not handed out.
      fail('rate-limited', 'folder read rate limit exceeded for this pack');
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    let text: string;
    try {
      // fatal: invalid UTF-8 is an error, not replacement characters.
      // The decoder also strips a leading BOM.
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      fail('invalid-encoding', 'file is not valid UTF-8 text');
    }
    report(handle, total);
    return { text, size: total };
  }

  return {
    async operate(packId, moduleId, rawRequest, parent) {
      let op = 'unknown';
      let handlePrefix: string | undefined;
      let bytes = 0;
      const report = (handle: string, count: number): void => {
        handlePrefix = handle.slice(0, 6);
        bytes = count;
      };
      try {
        requirePermission(packId, moduleId);
        if (
          typeof rawRequest === 'object' &&
          rawRequest !== null &&
          typeof (rawRequest as Record<string, unknown>)['op'] === 'string'
        ) {
          const rawOp = (rawRequest as Record<string, unknown>)['op'] as string;
          if (['open', 'list', 'readText', 'release'].includes(rawOp)) {
            op = rawOp;
          }
        }
        const request = validateFoldersRequest(rawRequest, true);
        if (request === null) {
          fail('invalid-params', 'folders request is invalid');
        }
        op = request.op;
        let value: unknown;
        switch (request.op) {
          case 'open':
            value = await openFolder(packId, moduleId, request, parent, report);
            break;
          case 'list':
            handlePrefix = request.handle.slice(0, 6);
            value = await listFolder(packId, moduleId, request.handle, request.path ?? '');
            break;
          case 'readText':
            handlePrefix = request.handle.slice(0, 6);
            value = await readText(packId, moduleId, request.handle, request.path, report);
            break;
          case 'release': {
            handlePrefix = request.handle.slice(0, 6);
            const record = handles.get(request.handle);
            if (
              record !== undefined &&
              (record.packId !== packId || record.moduleId !== moduleId)
            ) {
              fail('invalid-handle', 'folder handle is not valid for this module');
            }
            handles.delete(request.handle);
            value = null;
            break;
          }
        }
        return { ok: true, value };
      } catch (error) {
        if (error instanceof FoldersFailure) {
          return { ok: false, reason: error.reason, message: error.message };
        }
        return {
          ok: false,
          reason: 'file-error',
          message: 'file operation failed: UNKNOWN',
        };
      } finally {
        log({
          packId,
          op,
          ...(handlePrefix === undefined ? {} : { handlePrefix }),
          bytes,
        });
      }
    },
    abortPack(packId) {
      dialogGuard.abortPack(packId);
      readWindows.delete(packId);
      for (const [id, record] of handles) {
        if (record.packId === packId) handles.delete(id);
      }
    },
  };
}
