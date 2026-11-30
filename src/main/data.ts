/**
 * Data directory and JSON file storage for the main process.
 *
 * All names go through `assertValidDataName` before a path is built, so a caller
 * can never escape the data directory. Writes go to a temporary file in the same
 * directory and are then renamed over the target (atomic replace), so a crash
 * during a write cannot corrupt the previous version.
 */
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { assertValidDataName } from '../shared/data-name';

export {
  InvalidDataNameError,
  MAX_DATA_NAME_LENGTH,
  assertValidDataName,
  isValidDataName,
} from '../shared/data-name';

export interface DataDirEnvironment {
  readonly LAYOUTAPP_DATA?: string | undefined;
  readonly PORTABLE_EXECUTABLE_DIR?: string | undefined;
}

/**
 * Data directory priority (docs/DESIGN.md 6):
 * LAYOUTAPP_DATA > PORTABLE_EXECUTABLE_DIR/data > userData.
 * Empty environment variables are treated as unset.
 */
export function resolveDataDir(env: DataDirEnvironment, userDataDir: string): string {
  const explicit = env.LAYOUTAPP_DATA?.trim();
  if (explicit) return resolve(explicit);

  const portable = env.PORTABLE_EXECUTABLE_DIR?.trim();
  if (portable) return resolve(portable, 'data');

  return resolve(userDataDir);
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

function isRetryableRenameError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false;
  const code = (error as { code?: unknown }).code;
  return code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
}

function dataFilePath(dir: string, name: unknown): string {
  return join(dir, `${assertValidDataName(name)}.json`);
}

export async function ensureDataDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
}

/** Reads `<name>.json`; returns null when the file does not exist. */
export async function readData(dir: string, name: string): Promise<string | null> {
  const file = dataFilePath(dir, name);
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

let tempCounter = 0;

const RETRY_DELAYS_MS = [10, 20, 40, 80, 160, 320];

export type RenameFn = (from: string, to: string) => Promise<void>;
export type SleepFn = (ms: number) => Promise<void>;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Renames `from` over `to`, retrying on Windows EPERM/EACCES/EBUSY.
 * Injectable `renameFn`/`sleep` keep tests deterministic.
 */
export async function renameWithRetry(
  from: string,
  to: string,
  renameFnOrOptions?: RenameFn | { rename?: RenameFn; sleep?: SleepFn },
  sleepArg?: SleepFn,
): Promise<void> {
  let renameFn: RenameFn = rename;
  let sleep: SleepFn = defaultSleep;
  if (typeof renameFnOrOptions === 'function') {
    renameFn = renameFnOrOptions;
    if (sleepArg) sleep = sleepArg;
  } else if (renameFnOrOptions && typeof renameFnOrOptions === 'object') {
    if (renameFnOrOptions.rename) renameFn = renameFnOrOptions.rename;
    if (renameFnOrOptions.sleep) sleep = renameFnOrOptions.sleep;
  }
  let lastError: unknown;
  for (let attempt = 0; attempt < RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      await renameFn(from, to);
      return;
    } catch (error) {
      lastError = error;
      if (!isRetryableRenameError(error) || attempt === RETRY_DELAYS_MS.length - 1) {
        throw error;
      }
      await sleep(RETRY_DELAYS_MS[attempt]!);
    }
  }
  throw lastError;
}

// Backwards/alternative names for callers/tests.
export const retryRename = renameWithRetry;
export const renameRetry = renameWithRetry;
export const atomicRename = renameWithRetry;

/** Serializes writes per target file. */
const writeChains = new Map<string, Promise<void>>();

/** Writes `<name>.json` atomically (temp file + rename in the same directory). */
export async function writeData(dir: string, name: string, text: string): Promise<void> {
  const file = dataFilePath(dir, name);
  if (typeof text !== 'string') throw new TypeError('text must be a string');

  const run = async (): Promise<void> => {
    await ensureDataDir(dir);
    tempCounter = (tempCounter + 1) % Number.MAX_SAFE_INTEGER;
    const temp = `${file}.${process.pid}.${tempCounter}.tmp`;

    try {
      await writeFile(temp, text, 'utf8');
      await renameWithRetry(temp, file);
    } catch (error) {
      await unlink(temp).catch(() => undefined);
      throw error;
    }
  };

  const previous = writeChains.get(file);
  const chain = previous ? previous.then(run, run) : run();
  writeChains.set(file, chain);
  try {
    await chain;
  } finally {
    if (writeChains.get(file) === chain) writeChains.delete(file);
  }
}

/** Removes `<name>.json`; a missing file is not an error. */
export async function deleteData(dir: string, name: string): Promise<void> {
  const file = dataFilePath(dir, name);
  try {
    await unlink(file);
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
}

/** Lists the stems of `<name>.json` files whose name starts with `prefix`, sorted. */
export async function listData(dir: string, prefix: string): Promise<string[]> {
  if (typeof prefix !== 'string') throw new TypeError('prefix must be a string');
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (isNotFound(error)) return [];
    throw error;
  }

  const names: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const stem = entry.name.slice(0, -'.json'.length);
    if (stem.startsWith(prefix)) names.push(stem);
  }
  return names.sort();
}

export interface DataStore {
  readonly dir: string;
  ensure(): Promise<void>;
  load(name: string): Promise<string | null>;
  save(name: string, text: string): Promise<void>;
  remove(name: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
}

export function createDataStore(dir: string): DataStore {
  return {
    dir,
    ensure: () => ensureDataDir(dir),
    load: (name) => readData(dir, name),
    save: (name, text) => writeData(dir, name, text),
    remove: (name) => deleteData(dir, name),
    list: (prefix) => listData(dir, prefix),
  };
}
