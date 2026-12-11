// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyAppearance,
  isValidFontFamily,
  uiRowHeight,
} from '../../src/renderer/settings/apply';
import { buildAppSections, storedAppSections } from '../../src/renderer/settings/app-sections';

describe('font-family validation', () => {
  it('accepts real font-family values', () => {
    expect(isValidFontFamily("'Inter', 'Noto Sans JP', system-ui, sans-serif")).toBe(true);
    expect(isValidFontFamily('ui-monospace, monospace')).toBe(true);
  });

  it('rejects CSS injection and empty or huge values', () => {
    for (const value of ['', '   ', 'a; color: red', 'a{b}', 'a}', 'url(evil)', 'a\nb', 'a\rb']) {
      expect(isValidFontFamily(value), value).toBe(false);
    }
    expect(isValidFontFamily('x'.repeat(201))).toBe(false);
    expect(isValidFontFamily(42)).toBe(false);
  });
});

describe('appearance application', () => {
  beforeEach(() => {
    const root = document.documentElement;
    root.style.removeProperty('--font-ui');
    root.style.removeProperty('--font-mono');
    root.style.removeProperty('--font-size-ui');
    root.style.removeProperty('--row-height');
  });

  it('writes fonts, size and a matching row height to the root element', () => {
    const sections = buildAppSections(['dark']);
    applyAppearance(
      { uiFont: 'My UI', monoFont: 'My Mono', uiFontSize: 20 },
      sections,
    );
    const style = document.documentElement.style;
    expect(style.getPropertyValue('--font-ui')).toBe('My UI');
    expect(style.getPropertyValue('--font-mono')).toBe('My Mono');
    expect(style.getPropertyValue('--font-size-ui')).toBe('20px');
    expect(style.getPropertyValue('--row-height')).toBe(`${uiRowHeight(20)}px`);
  });

  it('skips invalid font values but still applies the size', () => {
    const sections = buildAppSections(['dark']);
    applyAppearance({ uiFont: 'a;b', monoFont: 'url(x)', uiFontSize: 10 }, sections);
    const style = document.documentElement.style;
    expect(style.getPropertyValue('--font-ui')).toBe('');
    expect(style.getPropertyValue('--font-mono')).toBe('');
    expect(style.getPropertyValue('--font-size-ui')).toBe('10px');
    expect(style.getPropertyValue('--row-height')).toBe(`${uiRowHeight(10)}px`);
  });

  it('keeps rows usable at both ends of the 10..24 px range', () => {
    expect(uiRowHeight(10)).toBe(22);
    expect(uiRowHeight(24)).toBe(41);
  });
});

describe('built-in app sections', () => {
  it('lists user themes after the built-ins', () => {
    const appearance = buildAppSections(['dark', 'dark-contrast', 'mine']).find(
      (section) => section.id === 'appearance',
    );
    const theme = appearance?.fields.find((field) => field.key === 'theme');
    expect(theme?.options?.map((option) => option.value)).toEqual(['dark', 'dark-contrast', 'mine']);
  });

  it('stores everything except the language selector (layout state owns it)', () => {
    const stored = storedAppSections(buildAppSections(['dark']));
    const keys = stored.flatMap((section) => section.fields.map((field) => field.key));
    expect(keys).not.toContain('language');
    expect(keys).toEqual(expect.arrayContaining(['theme', 'uiFont', 'uiFontSize', 'monoFont']));
  });
});
