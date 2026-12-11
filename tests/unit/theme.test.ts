// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { createFakeHost } from './fake-host';
import {
  listThemeNames,
  loadTheme,
  parseThemeText,
} from '../../src/renderer/theme/theme';
import { DEFAULT_PALETTE } from '../../src/renderer/theme/palette';

describe('theme files', () => {
  it('lists built-ins plus theme.<name> file stems in deterministic order', async () => {
    const host = createFakeHost({
      list: async () => [
        'theme.zeta',
        'theme.dark',
        'theme.alpha',
        'theme.',
        'theme.bad/name',
        'theme..dots',
        'preset.other',
      ],
    });
    expect(await listThemeNames(host)).toEqual(['dark', 'dark-contrast', 'alpha', 'zeta']);
  });

  it('loads a valid theme file and applies its palette', async () => {
    const host = createFakeHost({
      load: async (name) =>
        name === 'theme.mine'
          ? JSON.stringify({
              version: 1,
              name: 'mine',
              palette: { base: '#111111', text: '#eeeeee' },
            })
          : null,
    });
    const result = await loadTheme(host, 'mine');
    expect(result.name).toBe('mine');
    expect(result.warnings).toEqual([]);
    expect(result.palette.base).toBe('#111111');
    expect(result.palette.surface).toBe(DEFAULT_PALETTE.surface);
    expect(document.documentElement.style.getPropertyValue('--p-base')).toBe('#111111');
  });

  it('falls back with a warning for missing or invalid theme files', async () => {
    const missing = await loadTheme(createFakeHost({ load: async () => null }), 'gone');
    expect(missing.name).toBe('dark');
    expect(missing.warnings).toContain('theme not found');
    expect(missing.palette.base).toBe(DEFAULT_PALETTE.base);

    const invalid = await loadTheme(createFakeHost({ load: async () => '{oops' }), 'broken');
    expect(invalid.name).toBe('dark');
    expect(invalid.warnings).toContain('invalid theme file');
  });
});

describe('parseThemeText', () => {
  it('ignores unknown keys and keeps defaults for missing roles', () => {
    const parsed = parseThemeText(
      JSON.stringify({ version: 1, name: 'x', palette: { base: '#222222' }, extra: true }),
    );
    expect(parsed).not.toBeNull();
    expect(parsed?.palette.base).toBe('#222222');
    expect(parsed?.palette.text).toBe(DEFAULT_PALETTE.text);
    expect(parsed?.warnings).toEqual([]);
  });

  it('rejects invalid colors with a warning but keeps the default', () => {
    const parsed = parseThemeText(
      JSON.stringify({ name: 'x', palette: { base: 'not-a-color' } }),
    );
    expect(parsed?.palette.base).toBe(DEFAULT_PALETTE.base);
    expect(parsed?.warnings).toContain('invalid color for base');
  });
});
