import { describe, expect, it } from 'vitest';
import { coerce, defaultsOf, isModified, matches } from '../../src/renderer/settings/schema';
import type { SettingField, SettingSection } from '../../src/renderer/settings/schema';

const text = { ja: 'ラベル', en: 'Label' };

const booleanField: SettingField = {
  key: 'flag',
  type: 'boolean',
  label: text,
  default: true,
};

const enumField: SettingField = {
  key: 'mode',
  type: 'enum',
  label: { ja: '表示モード', en: 'Display mode' },
  description: { ja: '配色を選びます。', en: 'Pick a palette.' },
  default: 'dark',
  options: [
    { value: 'dark', label: { ja: 'ダーク', en: 'Dark' } },
    { value: 'light', label: { ja: 'ライト', en: 'Light' } },
  ],
};

const numberField: SettingField = {
  key: 'size',
  type: 'number',
  label: { ja: 'サイズ', en: 'Size' },
  default: 12,
  min: 10,
  max: 24,
};

const fontField: SettingField = {
  key: 'font',
  type: 'font',
  label: { ja: 'フォント', en: 'Font' },
  default: 'Inter',
};

const sections: SettingSection[] = [
  {
    id: 'one',
    title: { ja: '一般', en: 'General' },
    fields: [booleanField, enumField, numberField, fontField],
  },
];

describe('settings schema helpers', () => {
  it('collects defaults from every section', () => {
    expect(defaultsOf(sections)).toEqual({ flag: true, mode: 'dark', size: 12, font: 'Inter' });
  });

  it('coerces booleans and enum values, falling back to the default', () => {
    expect(coerce(booleanField, false)).toBe(false);
    expect(coerce(booleanField, 'false')).toBe(true);
    expect(coerce(enumField, 'light')).toBe('light');
    expect(coerce(enumField, 'unknown')).toBe('dark');
    expect(coerce(enumField, 3)).toBe('dark');
  });

  it('coerces numbers and clamps them to min/max', () => {
    expect(coerce(numberField, 18)).toBe(18);
    expect(coerce(numberField, 1)).toBe(10);
    expect(coerce(numberField, 99)).toBe(24);
    expect(coerce(numberField, Number.NaN)).toBe(12);
    expect(coerce(numberField, '18')).toBe(12);
  });

  it('keeps string and font values only when they are strings', () => {
    expect(coerce(fontField, 'Noto Sans JP')).toBe('Noto Sans JP');
    expect(coerce(fontField, 5)).toBe('Inter');
  });

  it('detects modified values with Object.is semantics', () => {
    expect(isModified(numberField, 12)).toBe(false);
    expect(isModified(numberField, 13)).toBe(true);
    expect(isModified(fontField, 'Inter')).toBe(false);
  });

  it('searches both languages and ignores the current text case', () => {
    expect(matches(enumField, '', 'ja')).toBe(true);
    expect(matches(enumField, '配色', 'ja')).toBe(true);
    expect(matches(enumField, 'PALETTE', 'en')).toBe(true);
    expect(matches(enumField, 'ダーク', 'ja')).toBe(false); // option labels are not searched
    expect(matches(enumField, 'micr', 'en')).toBe(false);
  });
});
