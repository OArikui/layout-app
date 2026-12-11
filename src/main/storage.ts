/**
 * Storage controller: fixed bootstrap file, path validation, moving data and
 * the resolution result exposed to the settings dialog.
 *
 * location.json is read synchronously before any data access. A corrupt file is
 * ignored with one warning; startup never depends on it being valid.
 */
import { randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { copyFile, mkdir, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, basename, isAbsolute, join, relative, resolve } from 'node:path';
import type {
  StorageChangeRequest,
  StorageChangeResult,
  StorageConflict,
  StorageInfo,
  StorageLocation,
  StorageMoveMode,
  StoragePreview,
} from '../shared/storage';
import { STORAGE_CATEGORIES, parseStorageLocation } from '../shared/storage';
import { hasTrailingDotOrSpace, isWindowsReservedName } from '../shared/data-name';
import { renameWithRetry } from './data';
import {
  copyPlannedFiles,
  deletePlannedSources,
  planStorageMove,
  type StorageMoveFs,
  type StorageMovePlan,
  type StorageMoveRequest,
} from './storage-move';
import {
  absolutePath,
  resolveStorage,
  type ResolveStorageEnvironment,
  type ResolvedStorage,
} from './storage-resolve';

export interface StorageControllerOptions {
  readonly env: ResolveStorageEnvironment;
  /** process.argv or the equivalent (used only for --data-dir). */
  readonly argv: readonly string[];
  readonly userData: string;
  readonly portableDir?: string | undefined;
  /** Installed application directory; storage inside it is rejected. */
  readonly installDir?: string | undefined;
  /** Test override: use this location.json instead of discovering one. */
  readonly locationPath?: string | undefined;
  /** Test override for copy/move file operations. */
  readonly moveFs?: StorageMoveFs | undefined;
  readonly warn?: (message: string) => void;
}

export interface ValidatedStoragePath {
  readonly ok: boolean;
  readonly path: string | null;
  readonly error: string | null;
  readonly warnings: string[];
}

export interface StorageController {
  getInfo(): StorageInfo;
  getRuntime(): ResolvedStorage;
  getLocationPath(): string;
  preview(request: StorageChangeRequest): Promise<StoragePreview>;
  setStorage(
    request: StorageChangeRequest,
    options?: { move?: StorageMoveMode; overwrite?: boolean },
  ): Promise<StorageChangeResult>;
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

function canWriteDirectorySync(dir: string): boolean {
  const probe = join(dir, `.layoutapp-probe-${process.pid}-${randomUUID()}.tmp`);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(probe, 'probe', { encoding: 'utf8', flag: 'wx' });
    unlinkSync(probe);
    return true;
  } catch {
    try {
      unlinkSync(probe);
    } catch {
      /* Nothing to clean up. */
    }
    return false;
  }
}

export interface BootstrapLocation {
  readonly path: string;
  readonly portable: boolean;
  readonly warnings: string[];
}

/**
 * Fixed bootstrap location. Portable builds prefer `<exeDir>/data` only when it
 * is writable; otherwise the bootstrap stays in userData.
 */
export function resolveBootstrapLocation(options: {
  userData: string;
  portableDir?: string | undefined;
}): BootstrapLocation {
  const warnings: string[] = [];
  const portable = absolutePath(options.portableDir);
  if (portable !== null) {
    const dir = join(portable, 'data');
    if (canWriteDirectorySync(dir)) {
      return { path: join(dir, 'location.json'), portable: true, warnings };
    }
    warnings.push('portable data folder is not writable; using userData for location.json');
  }
  return { path: join(resolve(options.userData), 'location.json'), portable: false, warnings };
}

export interface ReadLocationResult {
  readonly location: StorageLocation | null;
  readonly warning: string | null;
}

export function readLocationFile(path: string): ReadLocationResult {
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    if (isNotFound(error)) return { location: null, warning: null };
    return { location: null, warning: `could not read ${path}: ${String(error)}` };
  }
  // The NSIS installer writes location.json as UTF-16LE with a BOM so custom
  // folder names outside the ASCII range survive. The app itself writes UTF-8.
  const text =
    bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe
      ? bytes.subarray(2).toString('utf16le')
      : bytes.toString('utf8');
  const parsed = parseStorageLocation(text);
  if (parsed.location === null) {
    return { location: null, warning: `${path}: ${parsed.error ?? 'invalid location.json'}; using defaults` };
  }
  return { location: parsed.location, warning: null };
}

function locationText(location: StorageLocation): string {
  return `${JSON.stringify(location, null, 2)}\n`;
}

async function writeLocationFile(path: string, location: StorageLocation): Promise<void> {
  const dir = dirname(path);
  await mkdir(dir, { recursive: true });
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, locationText(location), 'utf8');
    await renameWithRetry(temp, path);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

function isInside(child: string, parent: string): boolean {
  // Windows paths are case-insensitive, so compare them that way before deciding
  // whether a storage path would live inside the installed application folder.
  const fold = (path: string): string =>
    process.platform === 'win32' ? path.toLowerCase() : path;
  const rel = relative(fold(resolve(parent)), fold(resolve(child)));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function hasIllegalWindowsCharacter(text: string): boolean {
  for (const character of text) {
    if (character.charCodeAt(0) < 32 || '<>"|?*'.includes(character)) return true;
  }
  return false;
}

function networkOrRemovableWarning(path: string): string | null {
  if (path.startsWith('\\\\') || path.startsWith('//')) {
    return `network path: ${path}`;
  }
  if (path.startsWith('/mnt/') || path.startsWith('/media/') || path.startsWith('/run/media/')) {
    return `removable or mounted path: ${path}`;
  }
  return null;
}

/** Async path validation: absolute, legal, not a file, writable, not in install dir. */
export async function validateStoragePath(
  raw: unknown,
  options: { installDir?: string | undefined; label?: string } = {},
): Promise<ValidatedStoragePath> {
  const label = options.label ?? 'storage path';
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return { ok: false, path: null, error: `${label} must be a non-empty string`, warnings: [] };
  }
  const text = raw.trim();
  if (text.includes('\u0000')) {
    return { ok: false, path: null, error: `${label} contains a NUL character`, warnings: [] };
  }
  if (process.platform === 'win32' && hasIllegalWindowsCharacter(text)) {
    return { ok: false, path: null, error: `${label} contains an illegal character`, warnings: [] };
  }
  const normalized = absolutePath(text);
  if (normalized === null) {
    return { ok: false, path: null, error: `${label} must be an absolute path`, warnings: [] };
  }
  // The app creates this final folder (and `<final>/<category>` below it).
  // Reject names Windows cannot create even when running on Linux.
  const segment = basename(normalized);
  if (segment.length > 0 && (isWindowsReservedName(segment) || hasTrailingDotOrSpace(segment))) {
    return {
      ok: false,
      path: null,
      error: `${label} ends with a name Windows cannot create: "${segment}"`,
      warnings: [],
    };
  }
  if (options.installDir && isInside(normalized, options.installDir)) {
    return {
      ok: false,
      path: null,
      error: `${label} is inside the application folder (it is replaced on update)`,
      warnings: [],
    };
  }

  try {
    const info = statSync(normalized);
    if (!info.isDirectory()) {
      return { ok: false, path: null, error: `${label} is not a folder`, warnings: [] };
    }
  } catch (error) {
    if (!isNotFound(error)) {
      return {
        ok: false,
        path: null,
        error: `${label} cannot be inspected: ${error instanceof Error ? error.message : String(error)}`,
        warnings: [],
      };
    }
  }

  const probe = join(normalized, `.layoutapp-probe-${process.pid}-${randomUUID()}.tmp`);
  try {
    await mkdir(normalized, { recursive: true });
    await writeFile(probe, 'probe', { encoding: 'utf8', flag: 'wx' });
    await unlink(probe);
  } catch (error) {
    await unlink(probe).catch(() => undefined);
    return {
      ok: false,
      path: null,
      error: `${label} is not writable: ${error instanceof Error ? error.message : String(error)}`,
      warnings: [],
    };
  }

  const warning = networkOrRemovableWarning(normalized);
  return { ok: true, path: normalized, error: null, warnings: warning ? [warning] : [] };
}

function defaultMoveFs(): StorageMoveFs {
  return {
    async listFiles(dir: string): Promise<string[]> {
      try {
        const entries = await readdir(dir, { withFileTypes: true });
        return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
      } catch (error) {
        if (isNotFound(error)) return [];
        throw error;
      }
    },
    async exists(path: string): Promise<boolean> {
      try {
        await stat(path);
        return true;
      } catch (error) {
        if (isNotFound(error)) return false;
        throw error;
      }
    },
    mkdir: async (dir) => {
      await mkdir(dir, { recursive: true });
    },
    copyFile: (from, to) => copyFile(from, to),
    stat: async (path) => ({ size: (await stat(path)).size }),
    unlink: (path) => unlink(path),
    rename: (from, to) => rename(from, to),
  };
}

function cloneLocation(location: StorageLocation): StorageLocation {
  const result: StorageLocation = { version: 1 };
  if (location.base !== undefined) result.base = location.base;
  if (location.overrides !== undefined) result.overrides = { ...location.overrides };
  return result;
}

interface PreparedChange {
  nextLocation: StorageLocation;
  next: ResolvedStorage;
  plan: StorageMovePlan;
  warnings: string[];
  error: string | null;
  restartRequired: boolean;
}

export function createStorageController(options: StorageControllerOptions): StorageController {
  const warn = options.warn ?? ((message: string): void => console.warn(message));
  const bootstrap = options.locationPath
    ? { path: options.locationPath, portable: false, warnings: [] }
    : resolveBootstrapLocation({
        userData: options.userData,
        portableDir: options.portableDir ?? options.env.PORTABLE_EXECUTABLE_DIR,
      });
  for (const warning of bootstrap.warnings) warn(warning);

  const loaded = readLocationFile(bootstrap.path);
  if (loaded.warning) warn(loaded.warning);

  const runtime = resolveStorage({
    env: options.env,
    argv: options.argv,
    location: loaded.location,
    portableDir: options.portableDir,
    userData: options.userData,
  });
  const defaults = resolveStorage({
    env: options.env,
    argv: options.argv,
    location: null,
    portableDir: options.portableDir,
    userData: options.userData,
  });
  for (const warning of runtime.warnings) warn(warning);

  let configuredLocation = loaded.location ?? { version: 1 };
  let configured = runtime;
  let extraWarnings = loaded.warning ? [loaded.warning] : [];
  const moveFs = options.moveFs ?? defaultMoveFs();

  function getInfo(): StorageInfo {
    const restartRequired = STORAGE_CATEGORIES.some(
      (category) => configured.categories[category].path !== runtime.categories[category].path,
    );
    return {
      locationPath: bootstrap.path,
      base: configured.base,
      defaultBase: defaults.base,
      baseSource: configured.baseSource,
      categories: configured.categories,
      warnings: [...new Set([...extraWarnings, ...configured.warnings])],
      restartRequired,
    };
  }

  async function prepare(request: StorageChangeRequest): Promise<PreparedChange> {
    const warnings: string[] = [];
    const nextLocation = cloneLocation(configuredLocation);
    const explicitBase = (): boolean =>
      configured.baseSource === 'env' || configured.baseSource === 'argv';

    if (explicitBase() && (request.base !== undefined || request.overrides !== undefined)) {
      return {
        nextLocation,
        next: configured,
        plan: { files: [], conflicts: [] },
        warnings,
        error: 'storage is fixed by LAYOUTAPP_DATA or --data-dir',
        restartRequired: getInfo().restartRequired,
      };
    }

    if (request.base !== undefined) {
      if (request.base === null) {
        delete nextLocation.base;
      } else {
        const checked = await validateStoragePath(request.base, {
          installDir: options.installDir,
          label: 'base data folder',
        });
        warnings.push(...checked.warnings);
        if (!checked.ok || checked.path === null) {
          return {
            nextLocation,
            next: configured,
            plan: { files: [], conflicts: [] },
            warnings,
            error: checked.error,
            restartRequired: getInfo().restartRequired,
          };
        }
        nextLocation.base = checked.path;
      }
    }

    if (request.overrides !== undefined) {
      const overrides = { ...(nextLocation.overrides ?? {}) };
      for (const category of STORAGE_CATEGORIES) {
        if (!(category in request.overrides)) continue;
        const value = request.overrides[category];
        if (value === undefined) continue;
        if (value === null) {
          delete overrides[category];
        } else {
          const checked = await validateStoragePath(value, {
            installDir: options.installDir,
            label: category,
          });
          warnings.push(...checked.warnings);
          if (!checked.ok || checked.path === null) {
            return {
              nextLocation,
              next: configured,
              plan: { files: [], conflicts: [] },
              warnings,
              error: checked.error,
              restartRequired: getInfo().restartRequired,
            };
          }
          overrides[category] = checked.path;
        }
      }
      if (Object.keys(overrides).length > 0) nextLocation.overrides = overrides;
      else delete nextLocation.overrides;
    }

    const next = resolveStorage({
      env: options.env,
      argv: options.argv,
      location: nextLocation,
      portableDir: options.portableDir,
      userData: options.userData,
    });
    warnings.push(...next.warnings);

    // Validate the paths this change actually affects, including inherited ones
    // after a base change. An unrelated category that is currently unavailable
    // (for example an unplugged drive) must not block fixing another category.
    const seen = new Set<string>();
    for (const category of STORAGE_CATEGORIES) {
      const path = next.categories[category].path;
      if (path === configured.categories[category].path || seen.has(path)) continue;
      seen.add(path);
      const checked = await validateStoragePath(path, {
        installDir: options.installDir,
        label: category,
      });
      warnings.push(...checked.warnings);
      if (!checked.ok) {
        return {
          nextLocation,
          next,
          plan: { files: [], conflicts: [] },
          warnings,
          error: checked.error,
          restartRequired: getInfo().restartRequired,
        };
      }
    }

    const requests: StorageMoveRequest[] = [];
    for (const category of STORAGE_CATEGORIES) {
      const from = configured.categories[category].path;
      const to = next.categories[category].path;
      if (from !== to) requests.push({ category, from, to });
    }
    const plan = await planStorageMove(requests, moveFs);
    const restartRequired = STORAGE_CATEGORIES.some(
      (category) => next.categories[category].path !== runtime.categories[category].path,
    );
    return {
      nextLocation,
      next,
      plan,
      warnings: [...new Set(warnings)],
      error: null,
      restartRequired,
    };
  }

  async function preview(request: StorageChangeRequest): Promise<StoragePreview> {
    const prepared = await prepare(request);
    const changes = STORAGE_CATEGORIES.flatMap((category) => {
      const from = configured.categories[category].path;
      const to = prepared.next.categories[category].path;
      return from === to ? [] : [{ category, from, to }];
    });
    return {
      ok: prepared.error === null,
      error: prepared.error,
      warnings: prepared.warnings,
      changes,
      conflicts: prepared.plan.conflicts,
      restartRequired: prepared.restartRequired,
      files: prepared.plan.files.length,
    };
  }

  async function setStorage(
    request: StorageChangeRequest,
    setOptions: { move?: StorageMoveMode; overwrite?: boolean } = {},
  ): Promise<StorageChangeResult> {
    const prepared = await prepare(request);
    const info = getInfo();
    if (prepared.error !== null) {
      return {
        ok: false,
        error: prepared.error,
        warnings: prepared.warnings,
        conflicts: [],
        files: 0,
        restartRequired: info.restartRequired,
        info,
      };
    }
    const conflicts: StorageConflict[] = prepared.plan.conflicts;
    const overwrite = setOptions.overwrite ?? false;
    const move = setOptions.move ?? 'none';
    if (conflicts.length > 0 && !overwrite) {
      return {
        ok: false,
        error: 'destination files already exist',
        warnings: prepared.warnings,
        conflicts,
        files: prepared.plan.files.length,
        restartRequired: info.restartRequired,
        info,
      };
    }

    let copied = 0;
    if (move !== 'none' && prepared.plan.files.length > 0) {
      // Copy first: a failed copy leaves location.json and the old data untouched.
      const copy = await copyPlannedFiles(prepared.plan, { overwrite }, moveFs);
      copied = copy.copied;
      if (!copy.ok) {
        return {
          ok: false,
          error: copy.error ?? 'could not copy data',
          warnings: prepared.warnings,
          conflicts,
          files: 0,
          restartRequired: info.restartRequired,
          info,
        };
      }
    }

    try {
      await writeLocationFile(bootstrap.path, prepared.nextLocation);
    } catch (error) {
      // The new copies are harmless; keep pointing at the old data.
      return {
        ok: false,
        error: `could not write location.json: ${error instanceof Error ? error.message : String(error)}`,
        warnings: prepared.warnings,
        conflicts,
        files: copied,
        restartRequired: info.restartRequired,
        info,
      };
    }

    if (move === 'move' && prepared.plan.files.length > 0) {
      // Delete sources only after the new location is committed.
      const removed = await deletePlannedSources(prepared.plan, moveFs);
      if (!removed.ok) {
        configuredLocation = prepared.nextLocation;
        configured = prepared.next;
        extraWarnings = [...prepared.warnings];
        return {
          ok: false,
          error: `data was copied but old files could not be removed: ${removed.error ?? ''}`,
          warnings: prepared.warnings,
          conflicts,
          files: copied,
          restartRequired: prepared.restartRequired,
          info: getInfo(),
        };
      }
    }

    configuredLocation = prepared.nextLocation;
    configured = prepared.next;
    extraWarnings = [...prepared.warnings];
    return {
      ok: true,
      error: null,
      warnings: prepared.warnings,
      conflicts,
      files: copied,
      restartRequired: prepared.restartRequired,
      info: getInfo(),
    };
  }

  return {
    getInfo,
    getRuntime: () => runtime,
    getLocationPath: () => bootstrap.path,
    preview,
    setStorage,
  };
}
