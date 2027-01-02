/**
 * Storage locations shared by the main process, the preload bridge and the
 * settings dialog. This module has no Node imports so the renderer can use it.
 *
 * Every kind of saved data has its own category. A category defaults to
 * `<base>/<category>` (see docs/adr/0006-storage-locations.md) and can be
 * overridden from `location.json`. The bootstrap file itself never moves.
 */

export const STORAGE_CATEGORIES = [
  'layouts',
  'presets',
  'themes',
  'keymap',
  'settings',
  'logs',
  'modulepacks',
] as const;

export type StorageCategory = (typeof STORAGE_CATEGORIES)[number];

/** Where the effective path for a category came from. */
export type StorageSource = 'env' | 'argv' | 'location' | 'portable' | 'default';

export interface StorageCategoryInfo {
  /** Absolute directory used for this category. */
  path: string;
  source: StorageSource;
  /** Effective path when the category inherits from the base dir. */
  defaultPath: string;
  /** Explicit override from location.json, if any. */
  override: string | null;
}

/**
 * Data placement that overlaps the installed application folder (inside it,
 * equal to it, or containing it). Updates/reinstalls replace that folder, so
 * co-located data can be deleted; intentional expert use is allowed after an
 * explicit acknowledgement (Issue #51).
 */
export interface StoragePlacementRisk {
  /** Risky configured paths (base and/or category overrides). */
  paths: string[];
  /** True when the user chose to keep this exact placement. */
  acknowledged: boolean;
}

export interface StorageInfo {
  /** Fixed bootstrap file (`userData/location.json` or `portableDir/data/location.json`). */
  locationPath: string;
  base: string;
  /** Base directory before location.json (env/argv/portable/userData). */
  defaultBase: string;
  baseSource: StorageSource;
  categories: Record<StorageCategory, StorageCategoryInfo>;
  warnings: string[];
  /** True when location.json differs from what this process loaded at startup. */
  restartRequired: boolean;
  /** Overlap with the application folder, or null when placement is safe. */
  placementRisk: StoragePlacementRisk | null;
}

export interface StorageLocation {
  version: 1;
  base?: string;
  overrides?: Partial<Record<StorageCategory, string>>;
  /**
   * Risky paths the user explicitly chose to keep. Re-judged whenever the
   * configured placement changes; a different risky path is not covered.
   */
  riskAcknowledgedFor?: string[];
}

export interface StorageLocationParseResult {
  location: StorageLocation | null;
  error: string | null;
}

export type StorageMoveMode = 'move' | 'copy' | 'none';

export interface StorageApplyOptions {
  move?: StorageMoveMode;
  overwrite?: boolean;
  /** Required to apply a change whose placement overlaps the app folder. */
  acknowledgeRisk?: boolean;
}

/** A partial update. `null` removes a base/override. */
export interface StorageChangeRequest {
  base?: string | null;
  overrides?: Partial<Record<StorageCategory, string | null>>;
}

export interface StorageConflict {
  category: StorageCategory;
  /** File name inside the category directory (including `.json`). */
  name: string;
  from: string;
  to: string;
}

export interface StoragePreview {
  ok: boolean;
  error: string | null;
  warnings: string[];
  /** Categories whose effective directory would change. */
  changes: Array<{ category: StorageCategory; from: string; to: string }>;
  conflicts: StorageConflict[];
  restartRequired: boolean;
  /** Number of existing files that would be copied/moved. */
  files: number;
  /** Placement risk of the configuration after this change, if any. */
  placementRisk: StoragePlacementRisk | null;
}

export interface StorageChangeResult {
  ok: boolean;
  error: string | null;
  warnings: string[];
  conflicts: StorageConflict[];
  /** Number of files copied (or moved) to the new directories. */
  files: number;
  restartRequired: boolean;
  info: StorageInfo;
}

export function isStorageCategory(value: unknown): value is StorageCategory {
  return typeof value === 'string' && (STORAGE_CATEGORIES as readonly string[]).includes(value);
}

/**
 * Parses `location.json`. A corrupt or invalid file is ignored as a whole (one
 * warning in the main process) so a bad edit can never stop startup.
 */
export function parseStorageLocation(text: string): StorageLocationParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { location: null, error: 'location.json is not valid JSON' };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { location: null, error: 'location.json must be an object' };
  }
  const o = raw as Record<string, unknown>;
  if (o.version !== 1) {
    return { location: null, error: 'location.json version must be 1' };
  }

  const result: StorageLocation = { version: 1 };
  if (o.base !== undefined) {
    if (typeof o.base !== 'string' || o.base.trim().length === 0) {
      return { location: null, error: 'location.json base must be a non-empty string' };
    }
    result.base = o.base;
  }

  if (o.overrides !== undefined) {
    if (typeof o.overrides !== 'object' || o.overrides === null || Array.isArray(o.overrides)) {
      return { location: null, error: 'location.json overrides must be an object' };
    }
    const overrides: Partial<Record<StorageCategory, string>> = {};
    for (const [key, value] of Object.entries(o.overrides)) {
      if (!isStorageCategory(key)) continue;
      if (typeof value !== 'string' || value.trim().length === 0) {
        return {
          location: null,
          error: `location.json override for ${key} must be a non-empty string`,
        };
      }
      overrides[key] = value;
    }
    if (Object.keys(overrides).length > 0) result.overrides = overrides;
  }

  if (o.riskAcknowledgedFor !== undefined) {
    if (
      !Array.isArray(o.riskAcknowledgedFor) ||
      o.riskAcknowledgedFor.some((value) => typeof value !== 'string' || value.trim().length === 0)
    ) {
      return { location: null, error: 'location.json riskAcknowledgedFor must be a string array' };
    }
    if (o.riskAcknowledgedFor.length > 0) {
      result.riskAcknowledgedFor = [...(o.riskAcknowledgedFor as string[])];
    }
  }

  return { location: result, error: null };
}

/** Picks the storage category for a validated data name (`<name>.json` stem). */
export function categoryForDataName(name: string): StorageCategory {
  if (name.startsWith('layout.')) return 'layouts';
  if (name.startsWith('preset.')) return 'presets';
  if (name.startsWith('theme.')) return 'themes';
  if (name === 'keymap') return 'keymap';
  if (name === 'settings' || name.startsWith('settings.')) return 'settings';
  if (name.startsWith('log.')) return 'logs';
  if (name.startsWith('modulepack.')) return 'modulepacks';
  // Unknown names stay with layouts so old callers (tests, future features) keep
  // the same base directory instead of failing.
  return 'layouts';
}

/** Data-name prefix that selects a category when listing. */
export function categoryForListPrefix(prefix: string): StorageCategory | null {
  if (prefix.startsWith('layout.')) return 'layouts';
  if (prefix.startsWith('preset.')) return 'presets';
  if (prefix.startsWith('theme.')) return 'themes';
  if (prefix === 'keymap' || prefix.startsWith('keymap')) return 'keymap';
  if (prefix === 'settings' || prefix.startsWith('settings')) return 'settings';
  if (prefix.startsWith('log.')) return 'logs';
  if (prefix.startsWith('modulepack.')) return 'modulepacks';
  return null;
}
