/**
 * User-chosen file access for module packs (M3c-5), behind the `files`
 * permission. A pack never names a path: `open`/`save` run the native
 * dialog in main and hand back an opaque, single-mode handle that lives
 * only for this launch. The recorded real path is re-verified on every
 * operation, so swapping the chosen file for a symlink (or moving a
 * parent) after selection is refused instead of followed.
 *
 * Dialogs and the filesystem are injected so unit tests use neither real
 * dialogs nor real files; production wires Electron's `dialog` and
 * `node:fs/promises` (see index.ts).
 */
import { randomBytes as cryptoRandomBytes } from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import {
  FILES_MAX_HANDLES_PER_PACK,
  FILES_MAX_TEXT_BYTES,
  validateFilesRequest,
} from '../shared/modulepack-bridge';
import type {
  ModulePackFileFilter,
  ModulePackFilesErrorReason,
  ModulePackFilesRequest,
  ModulePackFilesResult,
} from '../shared/modulepack-loader';
import type { PackPermission } from '../shared/modulepack';

export const FILES_DIALOG_RATE_PER_MINUTE = 10;
export const FILES_DIALOG_CANCEL_LIMIT = 3;
export const FILES_DIALOG_CANCEL_COOLDOWN_MS = 30_000;
export const FILES_MAX_DIALOG_TITLE_LENGTH = 120;

/** Save destinations with these final extensions are always refused. */
export const FILES_SAVE_EXTENSION_DENYLIST: ReadonlySet<string> = new Set([
  'exe', 'dll', 'bat', 'cmd', 'com', 'msi', 'msc', 'scr', 'pif', 'lnk',
  'url', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'hta', 'cpl', 'reg',
  'ps1', 'jar', 'appx', 'msix', 'scf', 'inf', 'psm1', 'psd1', 'ps1xml',
  'chm', 'jnlp', 'msp', 'mst', 'application', 'gadget', 'ws', 'wsc', 'sct',
  'xll', 'sys', 'drv', 'ocx',
]);

export interface ModulePackFileDialogOptions {
  title?: string;
  defaultPath?: string;
  properties?: string[];
  filters?: Array<{ name: string; extensions: string[] }>;
}

export interface ModulePackOpenDialogResult {
  canceled: boolean;
  filePaths: string[];
}

export interface ModulePackSaveDialogResult {
  canceled: boolean;
  filePath?: string;
}

export interface ModulePackFileStat {
  isFile(): boolean;
  isSymbolicLink(): boolean;
  size: number;
}

export interface ModulePackFileHandle {
  read(
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): Promise<{ bytesRead: number }>;
  close(): Promise<void>;
}

/** The slice of `node:fs/promises` this controller uses (injectable). */
export interface ModulePackFilesFs {
  realpath(path: string): Promise<string>;
  lstat(path: string): Promise<ModulePackFileStat>;
  open(path: string, flags: string): Promise<ModulePackFileHandle>;
  writeFile(
    path: string,
    data: string,
    options: { encoding: 'utf8'; flag: string },
  ): Promise<void>;
  rename(oldPath: string, newPath: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

export interface ModulePackFilesLogEntry {
  readonly packId: string;
  readonly op: string;
  /** First 6 characters of the handle id, when one is involved. */
  readonly handlePrefix?: string;
  readonly bytes: number;
}

export interface ModulePackFilesOptions {
  /** True while `lmpack://` serves the pack in this launch (registry). */
  readonly isServed: (packId: string) => boolean;
  readonly grantedPermissions: (packId: string) => readonly PackPermission[];
  /**
   * Declared permissions of the calling module from the served snapshot
   * (M4b); null when the pack is not served or the module is unknown.
   * `files` must be declared here on top of the pack grant.
   */
  readonly modulePermissions: (
    packId: string,
    moduleId: string,
  ) => readonly PackPermission[] | null;
  /**
   * Native dialogs. `parent` is the IPC sender's window (opaque here so
   * this module stays Electron-free); production resolves it in ipc.ts.
   */
  readonly showOpenDialog: (
    options: ModulePackFileDialogOptions,
    parent?: unknown,
  ) => Promise<ModulePackOpenDialogResult>;
  readonly showSaveDialog: (
    options: ModulePackFileDialogOptions,
    parent?: unknown,
  ) => Promise<ModulePackSaveDialogResult>;
  readonly fs?: ModulePackFilesFs;
  /**
   * Roots a pack may never read or write inside: the data directory, the
   * app install/executable directories, `process.resourcesPath` and
   * Electron `userData` (wired in index.ts).
   */
  readonly protectedRoots: readonly string[];
  readonly now?: () => number;
  readonly randomBytes?: (size: number) => Uint8Array;
  readonly log?: (entry: ModulePackFilesLogEntry) => void;
  /** Injectable for case-insensitive path comparison tests. */
  readonly platform?: NodeJS.Platform;
}

export interface ModulePackFilesController {
  operate(
    packId: string,
    moduleId: string,
    request: unknown,
    parent?: unknown,
  ): Promise<ModulePackFilesResult>;
  /** Revokes every handle of a pack (revoke/disable/uninstall/replace). */
  abortPack(packId: string): void;
}

class FilesFailure extends Error {
  readonly reason: ModulePackFilesErrorReason;
  constructor(reason: ModulePackFilesErrorReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

function fail(reason: ModulePackFilesErrorReason, message: string): never {
  throw new FilesFailure(reason, message);
}

/** Filesystem failures report only the errno code, never the path. */
function fileError(error: unknown): never {
  const code = (error as { code?: unknown } | null)?.code;
  const safe = typeof code === 'string' && /^[A-Z][A-Z0-9]*$/.test(code) ? code : 'UNKNOWN';
  return fail('file-error', `file operation failed: ${safe}`);
}

const productionFs: ModulePackFilesFs = {
  realpath: (path) => fsPromises.realpath(path),
  lstat: (path) => fsPromises.lstat(path),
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
  writeFile: (path, data, options) => fsPromises.writeFile(path, data, options),
  rename: (oldPath, newPath) => fsPromises.rename(oldPath, newPath),
  unlink: (path) => fsPromises.unlink(path),
};

interface HandleRecord {
  packId: string;
  moduleId: string;
  mode: 'read' | 'write';
  /** Verified real path of the chosen file; never leaves main. */
  realPath: string;
  /** Real path of the parent directory at selection time. */
  parentRealPath: string;
  name: string;
  lastUsedAt: number;
}

interface DialogBudget {
  /** Dialog open times inside the trailing minute. */
  times: number[];
  cancelStreak: number;
  cooldownUntil: number;
}

function sanitizeDialogTitle(title: string | undefined): string | undefined {
  if (title === undefined) return undefined;
  // The title is host-built from the manifest name; strip control
  // characters anyway and cap it so a long pack name cannot take over.
  const clean = [...title]
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code > 0x1f && code !== 0x7f;
    })
    .join('')
    .slice(0, FILES_MAX_DIALOG_TITLE_LENGTH)
    .trim();
  return clean.length > 0 ? clean : undefined;
}

function dialogFilters(
  accept: ModulePackFileFilter[],
): Array<{ name: string; extensions: string[] }> {
  return accept.map((filter) => ({
    name: filter.description,
    extensions: [...filter.extensions],
  }));
}

export function createModulePackFiles(
  options: ModulePackFilesOptions,
): ModulePackFilesController {
  const fs = options.fs ?? productionFs;
  const now = options.now ?? Date.now;
  const randomBytes = options.randomBytes ?? ((size: number) => cryptoRandomBytes(size));
  const platform = options.platform ?? process.platform;
  const caseInsensitive = platform === 'win32' || platform === 'darwin';
  const log =
    options.log ??
    ((entry: ModulePackFilesLogEntry) => {
      // Only these fields are ever logged: never a path or file name.
      const handle = entry.handlePrefix === undefined ? '' : ` handle=${entry.handlePrefix}`;
      console.warn(
        `modulepack files pack=${entry.packId} op=${entry.op}${handle} bytes=${entry.bytes}`,
      );
    });

  const handles = new Map<string, HandleRecord>();
  const budgets = new Map<string, DialogBudget>();
  const generations = new Map<string, number>();
  let dialogOpen = false;

  function normalize(path: string): string {
    const resolved = resolve(path);
    return caseInsensitive ? resolved.toLowerCase() : resolved;
  }

  function samePath(a: string, b: string): boolean {
    return normalize(a) === normalize(b);
  }

  function isInside(path: string, root: string): boolean {
    const target = normalize(path);
    const base = normalize(root);
    if (target === base) return true;
    const prefix = base.endsWith(sep) ? base : base + sep;
    return target.startsWith(prefix);
  }

  function resolveProtectedRoots(): Promise<string[]> {
    // Resolved per operation, not cached: a root created (or repointed)
    // after the first check must still be judged by its current real path.
    return Promise.all(
      options.protectedRoots
        .filter((root) => typeof root === 'string' && root.length > 0)
        .map(async (root) => {
          try {
            return await fs.realpath(root);
          } catch {
            // A root that does not exist yet still protects its lexical
            // location (for example a not-yet-created data directory).
            return resolve(root);
          }
        }),
    );
  }

  async function requireNotProtected(realPath: string): Promise<void> {
    for (const root of await resolveProtectedRoots()) {
      if (isInside(realPath, root)) {
        fail('path-denied', 'path is inside a protected directory');
      }
    }
  }

  function requirePermission(packId: string, moduleId: string): void {
    if (
      !options.isServed(packId) ||
      !options.grantedPermissions(packId).includes('files') ||
      !(options.modulePermissions(packId, moduleId)?.includes('files') ?? false)
    ) {
      fail('permission-denied', 'files permission is not granted to this module');
    }
  }

  function budgetFor(packId: string): DialogBudget {
    let budget = budgets.get(packId);
    if (budget === undefined) {
      budget = { times: [], cancelStreak: 0, cooldownUntil: 0 };
      budgets.set(packId, budget);
    }
    return budget;
  }

  /** Spends one dialog slot or fails `rate-limited` before any dialog. */
  function takeDialogSlot(packId: string): DialogBudget {
    if (dialogOpen) fail('rate-limited', 'another file dialog is already open');
    const budget = budgetFor(packId);
    const at = now();
    if (at < budget.cooldownUntil) {
      fail('rate-limited', 'file dialog cancelled too many times; wait before retrying');
    }
    budget.times = budget.times.filter((time) => time > at - 60_000);
    if (budget.times.length >= FILES_DIALOG_RATE_PER_MINUTE) {
      fail('rate-limited', 'file dialog rate limit exceeded for this pack');
    }
    budget.times.push(at);
    return budget;
  }

  function noteDialogOutcome(budget: DialogBudget, cancelled: boolean): void {
    if (!cancelled) {
      budget.cancelStreak = 0;
      return;
    }
    budget.cancelStreak += 1;
    if (budget.cancelStreak >= FILES_DIALOG_CANCEL_LIMIT) {
      budget.cancelStreak = 0;
      budget.cooldownUntil = now() + FILES_DIALOG_CANCEL_COOLDOWN_MS;
    }
  }

  function createHandle(
    packId: string,
    moduleId: string,
    mode: 'read' | 'write',
    realPath: string,
    parentRealPath: string,
    name: string,
  ): string {
    let id: string;
    do {
      id = `fh_${Buffer.from(randomBytes(16)).toString('base64url')}`;
    } while (handles.has(id));
    handles.set(id, {
      packId,
      moduleId,
      mode,
      realPath,
      parentRealPath,
      name,
      lastUsedAt: now(),
    });
    // Per-pack cap: evict the least recently used handles of this pack.
    const own = [...handles.entries()].filter(([, record]) => record.packId === packId);
    if (own.length > FILES_MAX_HANDLES_PER_PACK) {
      own.sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
      for (const [evicted] of own.slice(0, own.length - FILES_MAX_HANDLES_PER_PACK)) {
        handles.delete(evicted);
      }
    }
    return id;
  }

  function requireHandle(
    packId: string,
    moduleId: string,
    handle: string,
    mode: 'read' | 'write',
  ): HandleRecord {
    const record = handles.get(handle);
    // Another pack's or module's handle is indistinguishable from a
    // nonexistent one: existence across owners is never confirmed.
    if (
      record === undefined ||
      record.packId !== packId ||
      record.moduleId !== moduleId ||
      record.mode !== mode
    ) {
      fail('invalid-handle', 'file handle is not valid for this module');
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

  async function lstatOrFileError(path: string): Promise<ModulePackFileStat> {
    try {
      return await fs.lstat(path);
    } catch (error) {
      return fileError(error);
    }
  }

  function requireRegularFile(stat: ModulePackFileStat): void {
    if (stat.isSymbolicLink()) fail('path-denied', 'symbolic links are not allowed');
    if (!stat.isFile()) fail('path-denied', 'path is not a regular file');
  }

  /**
   * Runs one native dialog under the global single-dialog rule and the
   * per-pack budget. If the pack is unloaded or loses the permission
   * while the dialog is up, the selection is discarded (`disposed`).
   */
  async function runDialog<T>(
    packId: string,
    moduleId: string,
    show: () => Promise<T>,
    isCancelled: (result: T) => boolean,
  ): Promise<T> {
    const budget = takeDialogSlot(packId);
    const generation = generations.get(packId) ?? 0;
    dialogOpen = true;
    let result: T;
    try {
      result = await show();
    } catch (error) {
      return fileError(error);
    } finally {
      dialogOpen = false;
    }
    noteDialogOutcome(budget, isCancelled(result));
    if (
      (generations.get(packId) ?? 0) !== generation ||
      !options.isServed(packId) ||
      !options.grantedPermissions(packId).includes('files') ||
      !(options.modulePermissions(packId, moduleId)?.includes('files') ?? false)
    ) {
      fail('disposed', 'pack was unloaded while the file dialog was open');
    }
    return result;
  }

  async function openFile(
    packId: string,
    moduleId: string,
    request: Extract<ModulePackFilesRequest, { op: 'open' }>,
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
            properties: ['openFile'],
            ...(request.accept === undefined
              ? {}
              : { filters: dialogFilters(request.accept) }),
          },
          parent,
        ),
      (dialogResult) => dialogResult.canceled || dialogResult.filePaths.length === 0,
    );
    const selected = result.canceled ? undefined : result.filePaths[0];
    if (selected === undefined) return null;
    const realPath = await realpathOrFileError(selected);
    const stat = await lstatOrFileError(realPath);
    requireRegularFile(stat);
    await requireNotProtected(realPath);
    const name = basename(realPath);
    const handle = createHandle(packId, moduleId, 'read', realPath, dirname(realPath), name);
    report(handle, stat.size);
    return { handle, name, size: stat.size };
  }

  function requireSaveNameAllowed(name: string): void {
    // Alternate data streams and names Windows would silently trim.
    if (name.includes(':') || name.endsWith('.') || name.endsWith(' ')) {
      fail('path-denied', 'file name is not allowed');
    }
    const dot = name.lastIndexOf('.');
    const extension = dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
    if (FILES_SAVE_EXTENSION_DENYLIST.has(extension)) {
      fail('path-denied', 'file extension is not allowed for saving');
    }
  }

  async function saveFile(
    packId: string,
    moduleId: string,
    request: Extract<ModulePackFilesRequest, { op: 'save' }>,
    parent: unknown,
    report: (handle: string, bytes: number) => void,
  ): Promise<unknown> {
    const title = sanitizeDialogTitle(request.dialogTitle);
    const result = await runDialog(
      packId,
      moduleId,
      () =>
        options.showSaveDialog(
          {
            ...(title === undefined ? {} : { title }),
            // A bare suggested name only; the folder is the user's choice
            // in the dialog, never a pack-supplied path.
            ...(request.suggestedName === undefined
              ? {}
              : { defaultPath: request.suggestedName }),
            ...(request.accept === undefined
              ? {}
              : { filters: dialogFilters(request.accept) }),
          },
          parent,
        ),
      (dialogResult) => dialogResult.canceled || dialogResult.filePath === undefined,
    );
    const selected = result.canceled ? undefined : result.filePath;
    if (selected === undefined || selected.length === 0) return null;
    const name = basename(selected);
    requireSaveNameAllowed(name);
    const parentRealPath = await realpathOrFileError(dirname(selected));
    let realPath = join(parentRealPath, name);
    let existing: ModulePackFileStat | null = null;
    try {
      existing = await fs.lstat(realPath);
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code !== 'ENOENT') fileError(error);
    }
    if (existing !== null) {
      requireRegularFile(existing);
      const resolved = await realpathOrFileError(realPath);
      if (!samePath(resolved, realPath)) {
        fail('path-denied', 'path resolves outside the chosen folder');
      }
      realPath = resolved;
    }
    await requireNotProtected(realPath);
    const handle = createHandle(
      packId,
      moduleId,
      'write',
      realPath,
      parentRealPath,
      basename(realPath),
    );
    report(handle, 0);
    return { handle, name: basename(realPath) };
  }

  async function readText(
    packId: string,
    moduleId: string,
    handle: string,
    report: (handle: string, bytes: number) => void,
  ): Promise<unknown> {
    const record = requireHandle(packId, moduleId, handle, 'read');
    // Re-verify the exact file the user chose: a symlink swap changes the
    // real path, and lstat catches a link that resolves back to itself.
    const resolved = await realpathOrFileError(record.realPath);
    if (!samePath(resolved, record.realPath)) {
      fail('path-denied', 'file changed since it was chosen');
    }
    const stat = await lstatOrFileError(record.realPath);
    requireRegularFile(stat);
    if (stat.size > FILES_MAX_TEXT_BYTES) {
      fail('quota-exceeded', 'file exceeds 1 MiB');
    }
    await requireNotProtected(record.realPath);
    let file: ModulePackFileHandle;
    try {
      file = await fs.open(record.realPath, 'r');
    } catch (error) {
      return fileError(error);
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      // Read at most limit + 1 bytes so a file growing after the stat
      // check still cannot exceed the quota in memory.
      while (total <= FILES_MAX_TEXT_BYTES) {
        const buffer = new Uint8Array(
          Math.min(64 * 1024, FILES_MAX_TEXT_BYTES + 1 - total),
        );
        const { bytesRead } = await file.read(buffer, 0, buffer.length, total);
        if (bytesRead === 0) break;
        chunks.push(buffer.subarray(0, bytesRead));
        total += bytesRead;
      }
    } catch (error) {
      return fileError(error);
    } finally {
      await file.close().catch(() => undefined);
    }
    if (total > FILES_MAX_TEXT_BYTES) {
      fail('quota-exceeded', 'file exceeds 1 MiB');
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

  async function writeText(
    packId: string,
    moduleId: string,
    handle: string,
    text: string,
    report: (handle: string, bytes: number) => void,
  ): Promise<unknown> {
    const bytes = new TextEncoder().encode(text).length;
    if (bytes > FILES_MAX_TEXT_BYTES) {
      fail('quota-exceeded', 'file text exceeds 1 MiB');
    }
    const record = requireHandle(packId, moduleId, handle, 'write');
    const parentRealPath = await realpathOrFileError(dirname(record.realPath));
    if (!samePath(parentRealPath, record.parentRealPath)) {
      fail('path-denied', 'folder changed since the file was chosen');
    }
    requireSaveNameAllowed(record.name);
    await requireNotProtected(record.realPath);
    let existing: ModulePackFileStat | null = null;
    try {
      existing = await fs.lstat(record.realPath);
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code !== 'ENOENT') fileError(error);
    }
    if (existing !== null) {
      requireRegularFile(existing);
      const resolved = await realpathOrFileError(record.realPath);
      if (!samePath(resolved, record.realPath)) {
        fail('path-denied', 'file changed since it was chosen');
      }
    }
    // Write a sibling temp file and rename over the target, so a failed
    // or interrupted write never truncates the user's file. (The rename
    // itself is still a check-then-act step; see ADR-0010 M3c-5 notes.)
    const tempName = `.layoutapp-${Buffer.from(randomBytes(8)).toString('hex')}.tmp`;
    const tempPath = join(record.parentRealPath, tempName);
    try {
      await fs.writeFile(tempPath, text, { encoding: 'utf8', flag: 'wx' });
      await fs.rename(tempPath, record.realPath);
    } catch (error) {
      await fs.unlink(tempPath).catch(() => undefined);
      return fileError(error);
    }
    report(handle, bytes);
    return null;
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
          if (['open', 'save', 'readText', 'writeText', 'release'].includes(rawOp)) {
            op = rawOp;
          }
        }
        const request = validateFilesRequest(rawRequest, true);
        if (request === null) {
          fail('invalid-params', 'files request is invalid');
        }
        op = request.op;
        let value: unknown;
        switch (request.op) {
          case 'open':
            value = await openFile(packId, moduleId, request, parent, report);
            break;
          case 'save':
            value = await saveFile(packId, moduleId, request, parent, report);
            break;
          case 'readText':
            handlePrefix = request.handle.slice(0, 6);
            value = await readText(packId, moduleId, request.handle, report);
            break;
          case 'writeText':
            handlePrefix = request.handle.slice(0, 6);
            value = await writeText(packId, moduleId, request.handle, request.text, report);
            break;
          case 'release': {
            handlePrefix = request.handle.slice(0, 6);
            const record = handles.get(request.handle);
            if (
              record !== undefined &&
              (record.packId !== packId || record.moduleId !== moduleId)
            ) {
              fail('invalid-handle', 'file handle is not valid for this module');
            }
            handles.delete(request.handle);
            value = null;
            break;
          }
        }
        return { ok: true, value };
      } catch (error) {
        if (error instanceof FilesFailure) {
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
      generations.set(packId, (generations.get(packId) ?? 0) + 1);
      for (const [id, record] of handles) {
        if (record.packId === packId) handles.delete(id);
      }
    },
  };
}
