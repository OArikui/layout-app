/**
 * Copy/move planner for relocating storage categories.
 *
 * The file system is injected so the rollback behavior (conflicts, partial copy
 * failure) can be unit tested. The controller copies first, commits
 * location.json, and only then deletes the old files when the user chose Move.
 * Copying first means a failed copy never removes the old data.
 */
import { dirname, join, resolve } from 'node:path';
import type { StorageCategory, StorageConflict, StorageMoveMode } from '../shared/storage';

export interface StorageMoveRequest {
  readonly category: StorageCategory;
  readonly from: string;
  readonly to: string;
}

export interface PlannedStorageFile {
  readonly category: StorageCategory;
  readonly name: string;
  readonly source: string;
  readonly target: string;
  readonly targetExists: boolean;
}

export interface StorageMovePlan {
  readonly files: PlannedStorageFile[];
  readonly conflicts: StorageConflict[];
}

export interface StorageMoveFs {
  listFiles(dir: string): Promise<string[]>;
  exists(path: string): Promise<boolean>;
  mkdir(dir: string): Promise<void>;
  copyFile(from: string, to: string): Promise<void>;
  stat(path: string): Promise<{ size: number }>;
  unlink(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
}

function shouldCopy(name: string): boolean {
  if (!name.endsWith('.json')) return false;
  if (name === 'location.json') return false;
  if (name.includes('.layoutapp-')) return false;
  return true;
}

export async function planStorageMove(
  requests: readonly StorageMoveRequest[],
  fs: StorageMoveFs,
): Promise<StorageMovePlan> {
  const files: PlannedStorageFile[] = [];
  const conflicts: StorageConflict[] = [];
  for (const request of requests) {
    if (resolve(request.from) === resolve(request.to)) continue;
    const names = await fs.listFiles(request.from);
    for (const name of names) {
      if (!shouldCopy(name)) continue;
      const source = join(request.from, name);
      const target = join(request.to, name);
      const targetExists = await fs.exists(target);
      files.push({ category: request.category, name, source, target, targetExists });
      if (targetExists) conflicts.push({ category: request.category, name, from: source, to: target });
    }
  }
  return { files, conflicts };
}

export interface CopyResult {
  ok: boolean;
  error: string | null;
  copied: number;
}

let tempCounter = 0;

function tempName(target: string, suffix: string): string {
  tempCounter = (tempCounter + 1) % Number.MAX_SAFE_INTEGER;
  return `${target}.layoutapp-${process.pid}-${tempCounter}.${suffix}`;
}

/**
 * Copies every planned file. Existing destination files are only replaced when
 * `overwrite` is true; backups are restored if any step fails.
 */
export async function copyPlannedFiles(
  plan: StorageMovePlan,
  options: { overwrite: boolean },
  fs: StorageMoveFs,
): Promise<CopyResult> {
  if (plan.conflicts.length > 0 && !options.overwrite) {
    return { ok: false, error: 'destination files already exist', copied: 0 };
  }

  const written: string[] = [];
  const backups: Array<{ target: string; backup: string }> = [];
  const temps: string[] = [];
  let copied = 0;

  const rollback = async (): Promise<void> => {
    for (const temp of temps) await fs.unlink(temp).catch(() => undefined);
    for (const target of written) await fs.unlink(target).catch(() => undefined);
    for (const entry of backups.reverse()) {
      await fs.rename(entry.backup, entry.target).catch(() => undefined);
    }
  };

  try {
    for (const file of plan.files) {
      await fs.mkdir(dirname(file.target));
      const temp = tempName(file.target, 'tmp');
      temps.push(temp);

      let backup: string | null = null;
      if (file.targetExists) {
        if (!options.overwrite) throw new Error(`destination file exists: ${file.target}`);
        backup = tempName(file.target, 'bak');
        await fs.rename(file.target, backup);
        backups.push({ target: file.target, backup });
      }

      await fs.copyFile(file.source, temp);
      const sourceSize = (await fs.stat(file.source)).size;
      const copiedSize = (await fs.stat(temp)).size;
      if (sourceSize !== copiedSize) {
        throw new Error(`size mismatch for ${file.name}`);
      }
      await fs.rename(temp, file.target);
      written.push(file.target);
      copied += 1;
    }
  } catch (error) {
    await rollback();
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      copied,
    };
  }

  // The new copies are verified and in place; the old contents of overwritten
  // files are no longer needed.
  for (const entry of backups) {
    await fs.unlink(entry.backup).catch(() => undefined);
  }
  return { ok: true, error: null, copied };
}

/** Deletes old files after location.json has been committed successfully. */
export async function deletePlannedSources(
  plan: StorageMovePlan,
  fs: StorageMoveFs,
): Promise<{ ok: boolean; error: string | null }> {
  for (const file of plan.files) {
    try {
      await fs.unlink(file.source);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
  return { ok: true, error: null };
}

export async function executeStorageMove(
  plan: StorageMovePlan,
  mode: StorageMoveMode,
  options: { overwrite: boolean },
  fs: StorageMoveFs,
): Promise<CopyResult> {
  if (mode === 'none') return { ok: true, error: null, copied: 0 };
  const copy = await copyPlannedFiles(plan, options, fs);
  if (!copy.ok || mode === 'copy') return copy;
  const removed = await deletePlannedSources(plan, fs);
  if (!removed.ok) return { ok: false, error: removed.error, copied: copy.copied };
  return copy;
}
