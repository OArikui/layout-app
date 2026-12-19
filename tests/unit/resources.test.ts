import { describe, expect, it } from 'vitest';
import {
  RESOURCE_DEFAULTS,
  RESOURCE_KEYS,
  RESOURCE_PRESETS,
  presetAsSettings,
  readResourceValues,
  releaseDelayMs,
  releaseMsOverrideFromEnv,
  resourceSettingUpdates,
  runtimePolicyFromValues,
  timerVisibleFor,
} from '../../src/shared/resources';

function values(overrides: Record<string, unknown> = {}) {
  const source: Record<string, unknown> = {
    [RESOURCE_KEYS.mode]: 'balanced',
    [RESOURCE_KEYS.releaseWhenHidden]: '15min',
    [RESOURCE_KEYS.hardwareAcceleration]: true,
    [RESOURCE_KEYS.lowerPriorityWhenHidden]: true,
    [RESOURCE_KEYS.backgroundEditors]: 'pause',
    [RESOURCE_KEYS.trimMemoryWhenHidden]: true,
    [RESOURCE_KEYS.lowMemoryMode]: false,
    ...overrides,
  };
  return readResourceValues((key) => source[key]);
}

describe('resource defaults and presets', () => {
  it('defaults to balanced', () => {
    expect(RESOURCE_DEFAULTS.mode).toBe('balanced');
    expect(RESOURCE_DEFAULTS.releaseWhenHidden).toBe('15min');
    expect(RESOURCE_DEFAULTS.hardwareAcceleration).toBe(true);
    expect(RESOURCE_DEFAULTS.lowMemoryMode).toBe(false);
  });

  it('defines the documented preset values', () => {
    expect(RESOURCE_PRESETS.ready.releaseWhenHidden).toBe('never');
    expect(RESOURCE_PRESETS.ready.lowerPriorityWhenHidden).toBe(false);
    expect(RESOURCE_PRESETS.ready.trimMemoryWhenHidden).toBe(false);
    expect(RESOURCE_PRESETS.balanced.releaseWhenHidden).toBe('15min');
    expect(RESOURCE_PRESETS.saver.releaseWhenHidden).toBe('1min');
    expect(RESOURCE_PRESETS.saver.hardwareAcceleration).toBe(false);
    expect(RESOURCE_PRESETS.saver.lowerPriorityWhenHidden).toBe(true);
    expect(RESOURCE_PRESETS.saver.trimMemoryWhenHidden).toBe(true);
    expect(RESOURCE_PRESETS.ready.lowMemoryMode).toBe(false);
    expect(RESOURCE_PRESETS.balanced.lowMemoryMode).toBe(false);
    expect(RESOURCE_PRESETS.saver.lowMemoryMode).toBe(false);
  });

  it('expands a preset to every setting key', () => {
    const updates = resourceSettingUpdates(values(), RESOURCE_KEYS.mode, 'saver');
    expect(updates).toEqual(presetAsSettings('saver'));
    expect(updates).toMatchObject({
      [RESOURCE_KEYS.mode]: 'saver',
      [RESOURCE_KEYS.releaseWhenHidden]: '1min',
      [RESOURCE_KEYS.hardwareAcceleration]: false,
      [RESOURCE_KEYS.lowMemoryMode]: false,
    });
  });

  it('switches to custom when one option changes', () => {
    expect(resourceSettingUpdates(values(), RESOURCE_KEYS.hardwareAcceleration, false)).toEqual({
      [RESOURCE_KEYS.hardwareAcceleration]: false,
      [RESOURCE_KEYS.mode]: 'custom',
    });
    expect(resourceSettingUpdates(values(), RESOURCE_KEYS.backgroundEditors, 'run')).toEqual({
      [RESOURCE_KEYS.backgroundEditors]: 'run',
      [RESOURCE_KEYS.mode]: 'custom',
    });
    expect(resourceSettingUpdates(values(), RESOURCE_KEYS.lowMemoryMode, true)).toEqual({
      [RESOURCE_KEYS.lowMemoryMode]: true,
      [RESOURCE_KEYS.mode]: 'custom',
    });
  });

  it('rejects unknown keys and invalid values', () => {
    expect(resourceSettingUpdates(values(), 'theme', 'dark')).toBeNull();
    expect(resourceSettingUpdates(values(), RESOURCE_KEYS.releaseWhenHidden, '2min')).toBeNull();
    expect(resourceSettingUpdates(values(), RESOURCE_KEYS.mode, 'turbo')).toBeNull();
  });

  it('keeps the other values when the mode becomes custom', () => {
    expect(resourceSettingUpdates(values(), RESOURCE_KEYS.mode, 'custom')).toEqual({
      [RESOURCE_KEYS.mode]: 'custom',
    });
  });
});

describe('readResourceValues', () => {
  it('coerces stored values and falls back to defaults', () => {
    const read = readResourceValues((key) => {
      if (key === RESOURCE_KEYS.releaseWhenHidden) return 'bogus';
      if (key === RESOURCE_KEYS.hardwareAcceleration) return 'false';
      if (key === RESOURCE_KEYS.backgroundEditors) return 'run';
      return undefined;
    });
    expect(read.releaseWhenHidden).toBe(RESOURCE_DEFAULTS.releaseWhenHidden);
    expect(read.hardwareAcceleration).toBe(true);
    expect(read.backgroundEditors).toBe('run');
    expect(read.lowMemoryMode).toBe(false);
    expect(read.mode).toBe('balanced');
    expect(
      readResourceValues((key) => (key === RESOURCE_KEYS.lowMemoryMode ? true : undefined))
        .lowMemoryMode,
    ).toBe(true);
  });
});

describe('release delay', () => {
  it('maps every enum value', () => {
    expect(releaseDelayMs('never')).toBeNull();
    expect(releaseDelayMs('immediately')).toBe(0);
    expect(releaseDelayMs('1min')).toBe(60_000);
    expect(releaseDelayMs('30min')).toBe(1_800_000);
  });

  it('uses LAYOUTAPP_RELEASE_MS only for non-never values', () => {
    expect(releaseDelayMs('15min', 1500)).toBe(1500);
    expect(releaseDelayMs('never', 1500)).toBeNull();
    expect(releaseDelayMs('1min', -5)).toBe(60_000);
    expect(releaseDelayMs('1min', Number.NaN)).toBe(60_000);
  });

  it('parses the env override strictly', () => {
    expect(releaseMsOverrideFromEnv({ LAYOUTAPP_RELEASE_MS: '1500' })).toBe(1500);
    expect(releaseMsOverrideFromEnv({ LAYOUTAPP_RELEASE_MS: '0' })).toBe(0);
    expect(releaseMsOverrideFromEnv({ LAYOUTAPP_RELEASE_MS: 'soon' })).toBeNull();
    expect(releaseMsOverrideFromEnv({})).toBeNull();
  });
});

describe('timer policy while hidden', () => {
  it('pause stops timers for hidden windows and areas', () => {
    expect(timerVisibleFor(true, true, 'pause')).toBe(true);
    expect(timerVisibleFor(false, true, 'pause')).toBe(false);
    expect(timerVisibleFor(false, false, 'pause')).toBe(false);
  });

  it('run keeps timers for hidden windows but not for hidden areas of a visible window', () => {
    expect(timerVisibleFor(true, true, 'run')).toBe(true);
    expect(timerVisibleFor(false, true, 'run')).toBe(false);
    expect(timerVisibleFor(false, false, 'run')).toBe(true);
  });
});

describe('runtime policy', () => {
  it('carries the values the main process needs', () => {
    const policy = runtimePolicyFromValues(values({ [RESOURCE_KEYS.mode]: 'saver' }), true);
    expect(policy).toEqual({
      closeToTray: true,
      releaseWhenHidden: '15min',
      lowerPriorityWhenHidden: true,
      trimMemoryWhenHidden: true,
      backgroundEditors: 'pause',
    });
  });
});
