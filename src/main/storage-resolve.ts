/**
 * Pure storage resolution (no file system access) so the priority rules can be
 * unit tested. `storage.ts` adds validation, reading location.json and moving
 * files.
 */
import { isAbsolute, join, resolve } from 'node:path';
import type {
  StorageCategory,
  StorageCategoryInfo,
  StorageLocation,
  StorageSource,
} from '../shared/storage';
import { STORAGE_CATEGORIES } from '../shared/storage';

export interface ResolveStorageEnvironment {
  readonly LAYOUTAPP_DATA?: string | undefined;
  readonly PORTABLE_EXECUTABLE_DIR?: string | undefined;
}

export interface ResolveStorageInput {
  readonly env: ResolveStorageEnvironment;
  readonly argv: readonly string[];
  readonly location: StorageLocation | null;
  /** `PORTABLE_EXECUTABLE_DIR` (folder containing the portable exe), if any. */
  readonly portableDir?: string | undefined;
  readonly userData: string;
}

export interface ResolvedStorage {
  readonly base: string;
  readonly baseSource: StorageSource;
  readonly categories: Record<StorageCategory, StorageCategoryInfo>;
  readonly warnings: string[];
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

/** Returns an absolute normalized path, or null for empty/relative/invalid input. */
export function absolutePath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = unquote(value);
  if (text.length === 0 || text.includes('\u0000')) return null;
  if (!isAbsolute(text)) return null;
  return resolve(text);
}

/** `--data-dir=<path>` (also accepts `--data-dir <path>`). */
export function dataDirFromArgv(argv: readonly string[]): string | null {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === '--data-dir') {
      return absolutePath(argv[i + 1]);
    }
    if (arg.startsWith('--data-dir=')) {
      return absolutePath(arg.slice('--data-dir='.length));
    }
  }
  return null;
}

export function resolveStorage(input: ResolveStorageInput): ResolvedStorage {
  const warnings: string[] = [];
  const envBaseRaw = input.env.LAYOUTAPP_DATA;
  const envBase = absolutePath(envBaseRaw);
  if (envBaseRaw !== undefined && unquote(envBaseRaw).length > 0 && envBase === null) {
    warnings.push('LAYOUTAPP_DATA is not an absolute path; ignored');
  }

  const argvBase = dataDirFromArgv(input.argv);
  if (argvBase === null && input.argv.some((arg) => arg.startsWith('--data-dir'))) {
    warnings.push('--data-dir is not an absolute path; ignored');
  }

  let base: string;
  let baseSource: StorageSource;
  let explicitBase = false;

  if (envBase !== null) {
    base = envBase;
    baseSource = 'env';
    explicitBase = true;
  } else if (argvBase !== null) {
    base = argvBase;
    baseSource = 'argv';
    explicitBase = true;
  } else {
    const locationBase = absolutePath(input.location?.base);
    if (input.location?.base !== undefined && locationBase === null) {
      warnings.push('location.json base is not an absolute path; ignored');
    }

    if (locationBase !== null) {
      base = locationBase;
      baseSource = 'location';
    } else {
      const portableRaw = input.portableDir ?? input.env.PORTABLE_EXECUTABLE_DIR;
      const portable = absolutePath(portableRaw);
      if (portableRaw !== undefined && unquote(portableRaw).length > 0 && portable === null) {
        warnings.push('PORTABLE_EXECUTABLE_DIR is not an absolute path; ignored');
      }
      if (portable !== null) {
        base = join(portable, 'data');
        baseSource = 'portable';
      } else {
        base = resolve(input.userData);
        baseSource = 'default';
      }
    }
  }

  const overrides = input.location?.overrides;
  const overrideKeys = overrides ? Object.keys(overrides) : [];
  if (explicitBase && overrideKeys.length > 0) {
    warnings.push(`${baseSource} data dir ignores per-category overrides from location.json`);
  }

  const categories = {} as Record<StorageCategory, StorageCategoryInfo>;
  for (const category of STORAGE_CATEGORIES) {
    const defaultPath = join(base, category);
    const overrideRaw = explicitBase ? undefined : overrides?.[category];
    const override = absolutePath(overrideRaw);
    if (overrideRaw !== undefined && override === null) {
      warnings.push(`location.json override for ${category} is not an absolute path; ignored`);
    }
    if (override !== null) {
      categories[category] = {
        path: override,
        source: 'location',
        defaultPath,
        override,
      };
    } else {
      categories[category] = {
        path: defaultPath,
        source: baseSource,
        defaultPath,
        override: null,
      };
    }
  }

  return { base, baseSource, categories, warnings };
}
