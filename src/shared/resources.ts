/**
 * Resource-saving settings (T16). Pure data and helpers shared by the renderer
 * settings UI, the preload bridge and the main process. No Electron imports: the
 * main process owns the effects, the renderer only describes what it wants.
 */

export const RESOURCE_MODES = ['ready', 'balanced', 'saver', 'custom'] as const;
export type ResourceMode = (typeof RESOURCE_MODES)[number];

export const RELEASE_WHEN_HIDDEN_VALUES = [
  'never',
  'immediately',
  '1min',
  '5min',
  '15min',
  '30min',
] as const;
export type ReleaseWhenHidden = (typeof RELEASE_WHEN_HIDDEN_VALUES)[number];

export const BACKGROUND_EDITOR_VALUES = ['pause', 'run'] as const;
export type BackgroundEditors = (typeof BACKGROUND_EDITOR_VALUES)[number];

/** Setting keys exactly as they appear in settings.json. */
export const RESOURCE_KEYS = {
  mode: 'resources.mode',
  releaseWhenHidden: 'resources.releaseWhenHidden',
  hardwareAcceleration: 'resources.hardwareAcceleration',
  lowerPriorityWhenHidden: 'resources.lowerPriorityWhenHidden',
  backgroundEditors: 'resources.backgroundEditors',
  trimMemoryWhenHidden: 'resources.trimMemoryWhenHidden',
  lowMemoryMode: 'resources.lowMemoryMode',
} as const;

export type ResourceSettingKey = (typeof RESOURCE_KEYS)[keyof typeof RESOURCE_KEYS];

export interface ResourceValues {
  mode: ResourceMode;
  releaseWhenHidden: ReleaseWhenHidden;
  hardwareAcceleration: boolean;
  lowerPriorityWhenHidden: boolean;
  backgroundEditors: BackgroundEditors;
  trimMemoryWhenHidden: boolean;
  /** Experimental Chromium/V8 low-memory switches; read at startup only. */
  lowMemoryMode: boolean;
}

/** Defaults match the 'balanced' preset; the setting `resources.mode` defaults to balanced. */
export const RESOURCE_DEFAULTS: ResourceValues = {
  mode: 'balanced',
  releaseWhenHidden: '15min',
  hardwareAcceleration: true,
  lowerPriorityWhenHidden: true,
  backgroundEditors: 'pause',
  trimMemoryWhenHidden: true,
  lowMemoryMode: false,
};

export type ResourcePresetName = Exclude<ResourceMode, 'custom'>;

/**
 * Presets are the only place defaults are defined twice on purpose: the values are
 * a product decision, not derived from the balanced defaults. `ready` keeps every
 * renderer alive, `saver` trades responsiveness for memory.
 */
export const RESOURCE_PRESETS: Record<ResourcePresetName, ResourceValues> = {
  ready: {
    mode: 'ready',
    releaseWhenHidden: 'never',
    hardwareAcceleration: true,
    lowerPriorityWhenHidden: false,
    backgroundEditors: 'pause',
    trimMemoryWhenHidden: false,
    lowMemoryMode: false,
  },
  balanced: { ...RESOURCE_DEFAULTS, mode: 'balanced' },
  saver: {
    mode: 'saver',
    releaseWhenHidden: '1min',
    hardwareAcceleration: false,
    lowerPriorityWhenHidden: true,
    backgroundEditors: 'pause',
    trimMemoryWhenHidden: true,
    lowMemoryMode: false,
  },
};

export function isResourceMode(value: unknown): value is ResourceMode {
  return typeof value === 'string' && (RESOURCE_MODES as readonly string[]).includes(value);
}

export function isResourcePreset(value: unknown): value is ResourcePresetName {
  return value === 'ready' || value === 'balanced' || value === 'saver';
}

export function isReleaseWhenHidden(value: unknown): value is ReleaseWhenHidden {
  return (
    typeof value === 'string' &&
    (RELEASE_WHEN_HIDDEN_VALUES as readonly string[]).includes(value)
  );
}

export function isBackgroundEditors(value: unknown): value is BackgroundEditors {
  return (
    typeof value === 'string' && (BACKGROUND_EDITOR_VALUES as readonly string[]).includes(value)
  );
}

export function isResourceKey(key: string): key is ResourceSettingKey {
  return (Object.values(RESOURCE_KEYS) as readonly string[]).includes(key);
}

function booleanFrom(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/**
 * Reads the known values through an injected getter (SettingsStore in the renderer,
 * the sync startup reader in main). Invalid values fall back to the balanced default.
 */
export function readResourceValues(get: (key: string) => unknown): ResourceValues {
  const release = get(RESOURCE_KEYS.releaseWhenHidden);
  const mode = get(RESOURCE_KEYS.mode);
  const background = get(RESOURCE_KEYS.backgroundEditors);
  return {
    mode: isResourceMode(mode) ? mode : RESOURCE_DEFAULTS.mode,
    releaseWhenHidden: isReleaseWhenHidden(release)
      ? release
      : RESOURCE_DEFAULTS.releaseWhenHidden,
    hardwareAcceleration: booleanFrom(
      get(RESOURCE_KEYS.hardwareAcceleration),
      RESOURCE_DEFAULTS.hardwareAcceleration,
    ),
    lowerPriorityWhenHidden: booleanFrom(
      get(RESOURCE_KEYS.lowerPriorityWhenHidden),
      RESOURCE_DEFAULTS.lowerPriorityWhenHidden,
    ),
    backgroundEditors: isBackgroundEditors(background)
      ? background
      : RESOURCE_DEFAULTS.backgroundEditors,
    trimMemoryWhenHidden: booleanFrom(
      get(RESOURCE_KEYS.trimMemoryWhenHidden),
      RESOURCE_DEFAULTS.trimMemoryWhenHidden,
    ),
    lowMemoryMode: booleanFrom(
      get(RESOURCE_KEYS.lowMemoryMode),
      RESOURCE_DEFAULTS.lowMemoryMode,
    ),
  };
}

/**
 * Applies one change from the settings dialog. Choosing a preset expands to every
 * value; editing any individual option switches the mode to 'custom'. Returns the
 * complete set of settings to write, or null for non-resource keys.
 */
export function resourceSettingUpdates(
  current: ResourceValues,
  key: string,
  value: unknown,
): Record<string, unknown> | null {
  if (key === RESOURCE_KEYS.mode) {
    if (isResourcePreset(value)) return { ...presetAsSettings(value) };
    if (value === 'custom') return { [RESOURCE_KEYS.mode]: 'custom' };
    return null;
  }
  if (!isResourceKey(key)) return null;

  const next: ResourceValues = { ...current };
  switch (key) {
    case RESOURCE_KEYS.releaseWhenHidden:
      if (!isReleaseWhenHidden(value)) return null;
      next.releaseWhenHidden = value;
      break;
    case RESOURCE_KEYS.backgroundEditors:
      if (!isBackgroundEditors(value)) return null;
      next.backgroundEditors = value;
      break;
    case RESOURCE_KEYS.hardwareAcceleration:
    case RESOURCE_KEYS.lowerPriorityWhenHidden:
    case RESOURCE_KEYS.trimMemoryWhenHidden:
    case RESOURCE_KEYS.lowMemoryMode:
      if (typeof value !== 'boolean') return null;
      break;
    default:
      return null;
  }
  return {
    [key]: value,
    // Editing one option makes the preset name misleading.
    [RESOURCE_KEYS.mode]: 'custom',
  };
}

/** Preset values keyed by settings keys (for writing through SettingsStore). */
export function presetAsSettings(mode: ResourcePresetName): Record<string, unknown> {
  const preset = RESOURCE_PRESETS[mode];
  return {
    [RESOURCE_KEYS.mode]: mode,
    [RESOURCE_KEYS.releaseWhenHidden]: preset.releaseWhenHidden,
    [RESOURCE_KEYS.hardwareAcceleration]: preset.hardwareAcceleration,
    [RESOURCE_KEYS.lowerPriorityWhenHidden]: preset.lowerPriorityWhenHidden,
    [RESOURCE_KEYS.backgroundEditors]: preset.backgroundEditors,
    [RESOURCE_KEYS.trimMemoryWhenHidden]: preset.trimMemoryWhenHidden,
    [RESOURCE_KEYS.lowMemoryMode]: preset.lowMemoryMode,
  };
}

const RELEASE_DELAYS_MS: Record<ReleaseWhenHidden, number | null> = {
  never: null,
  immediately: 0,
  '1min': 60_000,
  '5min': 5 * 60_000,
  '15min': 15 * 60_000,
  '30min': 30 * 60_000,
};

/**
 * Delay before renderers are destroyed, or null for 'never'. `overrideMs` exists
 * for E2E only (`LAYOUTAPP_RELEASE_MS`); real builds never set it.
 */
export function releaseDelayMs(
  value: ReleaseWhenHidden,
  overrideMs?: number | null,
): number | null {
  const base = RELEASE_DELAYS_MS[value];
  if (base === null) return null;
  if (overrideMs !== undefined && overrideMs !== null && Number.isFinite(overrideMs) && overrideMs >= 0) {
    return Math.round(overrideMs);
  }
  return base;
}

export function releaseMsOverrideFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): number | null {
  const raw = env['LAYOUTAPP_RELEASE_MS']?.trim();
  if (raw === undefined || raw.length === 0) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/** Renderer-side timer policy for one area, used by Screen.updateVisibility. */
export function timerVisibleFor(
  areaVisible: boolean,
  windowVisible: boolean,
  backgroundEditors: BackgroundEditors,
): boolean {
  if (areaVisible) return true;
  // 'run' keeps timers alive only while the renderer still exists and the window is
  // merely hidden. A destroyed window has no timers at all (releaseWhenHidden).
  return !windowVisible && backgroundEditors === 'run';
}

/** Everything the main process needs to act on the saved settings. */
export interface ResourcesRuntimePolicy {
  closeToTray: boolean;
  releaseWhenHidden: ReleaseWhenHidden;
  lowerPriorityWhenHidden: boolean;
  trimMemoryWhenHidden: boolean;
  backgroundEditors: BackgroundEditors;
}

export function runtimePolicyFromValues(
  values: ResourceValues,
  closeToTray: boolean,
): ResourcesRuntimePolicy {
  return {
    closeToTray,
    releaseWhenHidden: values.releaseWhenHidden,
    lowerPriorityWhenHidden: values.lowerPriorityWhenHidden,
    trimMemoryWhenHidden: values.trimMemoryWhenHidden,
    backgroundEditors: values.backgroundEditors,
  };
}

export function isResourcesRuntimePolicy(value: unknown): value is ResourcesRuntimePolicy {
  if (typeof value !== 'object' || value === null) return false;
  const raw = value as Record<string, unknown>;
  return (
    typeof raw.closeToTray === 'boolean' &&
    isReleaseWhenHidden(raw.releaseWhenHidden) &&
    typeof raw.lowerPriorityWhenHidden === 'boolean' &&
    typeof raw.trimMemoryWhenHidden === 'boolean' &&
    isBackgroundEditors(raw.backgroundEditors)
  );
}

/** Sanitized per-process metrics exposed to the renderer (main-only source). */
export interface ResourceProcessMetrics {
  /** Browser, Renderer, GPU, Utility or Other. */
  type: string;
  /** Number of processes aggregated into this row. */
  count: number;
  workingSetMb: number;
  cpuPercent: number;
}

export interface AppMetrics {
  available: boolean;
  /** Epoch milliseconds, or 0 when unavailable. */
  at: number;
  processes: ResourceProcessMetrics[];
  totalWorkingSetMb: number;
  totalCpuPercent: number;
  /** True when the renderer windows were destroyed by releaseWhenHidden. */
  windowsReleased: boolean;
}
