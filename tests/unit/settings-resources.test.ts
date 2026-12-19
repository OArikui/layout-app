import { describe, expect, it } from 'vitest';
import { dicts } from '../../src/renderer/i18n';
import { buildAppSections, storedAppSections } from '../../src/renderer/settings/app-sections';
import { coerce } from '../../src/renderer/settings/schema';
import type { SettingField } from '../../src/renderer/settings/schema';
import {
  RESOURCE_DEFAULTS,
  RESOURCE_KEYS,
  RESOURCE_MODES,
  RELEASE_WHEN_HIDDEN_VALUES,
} from '../../src/shared/resources';

function resourcesSection(): ReturnType<typeof buildAppSections>[number] {
  const section = buildAppSections(['dark']).find((entry) => entry.id === 'resources');
  if (!section) throw new Error('resources section is missing');
  return section;
}

function field(key: string): SettingField {
  const found = resourcesSection().fields.find((entry) => entry.key === key);
  if (!found) throw new Error(`missing field ${key}`);
  return found;
}

describe('Resources settings section', () => {
  it('exists in both languages and is stored in settings.json', () => {
    const section = resourcesSection();
    expect(section.title.ja).toBe('リソース');
    expect(section.title.en).toBe('Resources');
    const stored = storedAppSections(buildAppSections(['dark'])).find(
      (entry) => entry.id === 'resources',
    );
    expect(stored?.fields).toHaveLength(section.fields.length);
  });

  it('contains exactly the seven documented keys', () => {
    expect(resourcesSection().fields.map((entry) => entry.key)).toEqual([
      RESOURCE_KEYS.mode,
      RESOURCE_KEYS.releaseWhenHidden,
      RESOURCE_KEYS.hardwareAcceleration,
      RESOURCE_KEYS.lowerPriorityWhenHidden,
      RESOURCE_KEYS.backgroundEditors,
      RESOURCE_KEYS.trimMemoryWhenHidden,
      RESOURCE_KEYS.lowMemoryMode,
    ]);
  });

  it('defaults match the balanced preset', () => {
    expect(field(RESOURCE_KEYS.mode).default).toBe(RESOURCE_DEFAULTS.mode);
    expect(field(RESOURCE_KEYS.releaseWhenHidden).default).toBe('15min');
    expect(field(RESOURCE_KEYS.hardwareAcceleration).default).toBe(true);
    expect(field(RESOURCE_KEYS.lowerPriorityWhenHidden).default).toBe(true);
    expect(field(RESOURCE_KEYS.backgroundEditors).default).toBe('pause');
    expect(field(RESOURCE_KEYS.trimMemoryWhenHidden).default).toBe(true);
    expect(field(RESOURCE_KEYS.lowMemoryMode).default).toBe(false);
  });

  it('offers every mode and release option', () => {
    expect(field(RESOURCE_KEYS.mode).options?.map((option) => option.value)).toEqual([
      ...RESOURCE_MODES,
    ]);
    expect(
      field(RESOURCE_KEYS.releaseWhenHidden).options?.map((option) => option.value),
    ).toEqual([...RELEASE_WHEN_HIDDEN_VALUES]);
  });

  it('marks the startup-only options as restart required', () => {
    expect(field(RESOURCE_KEYS.hardwareAcceleration).restartRequired).toBe(true);
    expect(field(RESOURCE_KEYS.lowMemoryMode).restartRequired).toBe(true);
    expect(field(RESOURCE_KEYS.mode).restartRequired).toBeUndefined();
  });

  it('coerces stored values through the schema', () => {
    expect(coerce(field(RESOURCE_KEYS.releaseWhenHidden), '1min')).toBe('1min');
    expect(coerce(field(RESOURCE_KEYS.releaseWhenHidden), '2min')).toBe('15min');
    expect(coerce(field(RESOURCE_KEYS.hardwareAcceleration), false)).toBe(false);
    expect(coerce(field(RESOURCE_KEYS.hardwareAcceleration), 'false')).toBe(true);
    expect(coerce(field(RESOURCE_KEYS.lowMemoryMode), true)).toBe(true);
    expect(coerce(field(RESOURCE_KEYS.lowMemoryMode), 'true')).toBe(false);
    expect(coerce(field(RESOURCE_KEYS.mode), 'saver')).toBe('saver');
  });

  it('has ja/en labels for every resource string', () => {
    const keys = [
      'settings.resources',
      'settings.resources.mode',
      'settings.resources.releaseWhenHidden',
      'settings.resources.hardwareAcceleration',
      'settings.resources.lowerPriorityWhenHidden',
      'settings.resources.backgroundEditors',
      'settings.resources.trimMemoryWhenHidden',
      'settings.resources.lowMemoryMode',
      'settings.resources.restartRequired',
      'settings.resources.monitor.title',
      'settings.resources.monitor.released',
    ] as const;
    for (const key of keys) {
      expect(dicts.ja[key].length).toBeGreaterThan(0);
      expect(dicts.en[key].length).toBeGreaterThan(0);
      expect(dicts.ja[key]).not.toBe(dicts.en[key]);
    }
  });
});
