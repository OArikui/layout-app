import type { HostAPI } from '../../shared/host';
import { assertValidDataName } from '../../shared/data-name';
import { PALETTE_ROLES, DEFAULT_PALETTE, DARK_CONTRAST_PALETTE, type Palette } from './palette';
import { contrastRatio } from './contrast';

export type ThemeName = string;

export function validateColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value.trim());
}

export interface ParsedTheme {
  name: string;
  palette: Palette;
  warnings: string[];
}

export function parseThemeText(text: string): ParsedTheme | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const name = typeof o.name === 'string' ? o.name : 'unnamed';
  const palette: Palette = { ...DEFAULT_PALETTE };
  const warnings: string[] = [];
  const p = o.palette;
  if (p !== undefined) {
    if (typeof p !== 'object' || p === null) {
      warnings.push('invalid palette');
    } else {
      const po = p as Record<string, unknown>;
      for (const role of PALETTE_ROLES) {
        const v = po[role];
        if (v === undefined) continue;
        if (validateColor(v)) {
          palette[role] = (v as string).trim();
        } else {
          warnings.push(`invalid color for ${role}`);
        }
      }
    }
  }
  const r1 = contrastRatio(palette.text, palette.base);
  if (r1 !== null && r1 < 4.5) warnings.push('low contrast: text/base');
  const r2 = contrastRatio(palette.text, palette.surface);
  if (r2 !== null && r2 < 4.5) warnings.push('low contrast: text/surface');
  return { name, palette, warnings };
}

export function applyPalette(palette: Palette): void {
  const root = document.documentElement;
  for (const role of PALETTE_ROLES) {
    root.style.setProperty(`--p-${role}`, palette[role]);
  }
}

export async function listThemeNames(host: HostAPI): Promise<string[]> {
  const builtins = ['dark', 'dark-contrast'];
  const files = await host.list('theme.');
  const fromFiles: string[] = [];
  for (const stem of files) {
    // HostAPI.list() returns data-name stems without the ".json" extension.
    if (!stem.startsWith('theme.')) continue;
    try {
      assertValidDataName(stem);
    } catch {
      continue;
    }
    const name = stem.slice('theme.'.length);
    if (name.length === 0 || builtins.includes(name)) continue;
    fromFiles.push(name);
  }
  fromFiles.sort((a, b) => a.localeCompare(b));
  return [...builtins, ...fromFiles];
}

export async function loadTheme(host: HostAPI, name: string): Promise<ParsedTheme> {
  if (name === 'dark') {
    applyPalette(DEFAULT_PALETTE);
    return { name: 'dark', palette: DEFAULT_PALETTE, warnings: [] };
  }
  if (name === 'dark-contrast') {
    applyPalette(DARK_CONTRAST_PALETTE);
    return { name: 'dark-contrast', palette: DARK_CONTRAST_PALETTE, warnings: [] };
  }
  const dataName = `theme.${name}`;
  try {
    assertValidDataName(dataName);
  } catch {
    applyPalette(DEFAULT_PALETTE);
    return { name: 'dark', palette: DEFAULT_PALETTE, warnings: ['invalid theme name'] };
  }
  const text = await host.load(dataName);
  if (!text) {
    applyPalette(DEFAULT_PALETTE);
    return { name: 'dark', palette: DEFAULT_PALETTE, warnings: ['theme not found'] };
  }
  const parsed = parseThemeText(text);
  if (!parsed) {
    applyPalette(DEFAULT_PALETTE);
    return { name: 'dark', palette: DEFAULT_PALETTE, warnings: ['invalid theme file'] };
  }
  applyPalette(parsed.palette);
  return parsed;
}

export async function getActiveThemeName(host: HostAPI): Promise<string> {
  try {
    const text = await host.load('settings');
    if (!text) return 'dark';
    const o = JSON.parse(text) as Record<string, unknown>;
    return typeof o.theme === 'string' ? o.theme : 'dark';
  } catch {
    return 'dark';
  }
}

export async function setActiveThemeName(host: HostAPI, name: string): Promise<void> {
  let obj: Record<string, unknown> = {};
  try {
    const text = await host.load('settings');
    if (text) {
      const parsed = JSON.parse(text) as unknown;
      if (typeof parsed === 'object' && parsed !== null) obj = parsed as Record<string, unknown>;
    }
  } catch {
    obj = {};
  }
  obj.theme = name;
  await host.save('settings', JSON.stringify(obj));
}
