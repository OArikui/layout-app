// Appearance values -> CSS variables. Pure helpers are exported for tests.
import { coerce } from './schema';
import type { SettingSection } from './schema';

export const DEFAULT_UI_FONT_SIZE = 12;
export const MIN_UI_FONT_SIZE = 10;
export const MAX_UI_FONT_SIZE = 24;

/**
 * Font-family strings are written to a CSS custom property. Reject anything that can
 * escape the declaration or that cannot be a font family. This is deliberately strict:
 * users type the value, and it must never become arbitrary CSS.
 */
export function isValidFontFamily(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (text.length === 0 || text.length > 200) return false;
  if (/[;{}\r\n]/.test(text)) return false;
  if (/url\s*\(/i.test(text)) return false;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/** Header row height keeps text unclipped at 10..24 px without wasting space at 12 px. */
export function uiRowHeight(fontSize: number): number {
  return Math.max(22, Math.round(fontSize * 1.7));
}

function numberFrom(sections: ReadonlyArray<SettingSection>, values: Record<string, unknown>, key: string, fallback: number): number {
  for (const section of sections) {
    for (const field of section.fields) {
      if (field.key !== key) continue;
      const value = coerce(field, values[key]);
      return typeof value === 'number' ? value : fallback;
    }
  }
  return fallback;
}

function stringFrom(sections: ReadonlyArray<SettingSection>, values: Record<string, unknown>, key: string, fallback: string): string {
  for (const section of sections) {
    for (const field of section.fields) {
      if (field.key !== key) continue;
      const value = coerce(field, values[key]);
      return typeof value === 'string' ? value : fallback;
    }
  }
  return fallback;
}

/**
 * Applies appearance values (`uiFont`, `monoFont`, `uiFontSize`) to `:root`.
 * Invalid font strings are skipped so a bad stored value cannot break the UI.
 */
export function applyAppearance(
  values: Record<string, unknown>,
  sections: ReadonlyArray<SettingSection>,
): void {
  const root = document.documentElement;
  const uiFont = stringFrom(sections, values, 'uiFont', '');
  const monoFont = stringFrom(sections, values, 'monoFont', '');
  if (isValidFontFamily(uiFont)) root.style.setProperty('--font-ui', uiFont);
  if (isValidFontFamily(monoFont)) root.style.setProperty('--font-mono', monoFont);

  const size = numberFrom(sections, values, 'uiFontSize', DEFAULT_UI_FONT_SIZE);
  root.style.setProperty('--font-size-ui', `${size}px`);
  root.style.setProperty('--row-height', `${uiRowHeight(size)}px`);
}
