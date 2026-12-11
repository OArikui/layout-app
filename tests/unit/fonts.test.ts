// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const FONT_DIR = join(process.cwd(), 'src', 'renderer', 'assets', 'fonts');
const THEME_CSS = join(process.cwd(), 'src', 'renderer', 'theme', 'theme.css');

describe('bundled fonts', () => {
  it('ships Noto Sans JP as WOFF2 and no TTF files', () => {
    const files = readdirSync(FONT_DIR);
    expect(files.filter((name) => name.endsWith('.ttf'))).toEqual([]);
    expect(files).toEqual(expect.arrayContaining([
      'NotoSansJP-Regular.woff2',
      'NotoSansJP-Bold.woff2',
      'NotoSansJP-LICENSE.txt',
    ]));

    for (const name of ['NotoSansJP-Regular.woff2', 'NotoSansJP-Bold.woff2']) {
      const bytes = readFileSync(join(FONT_DIR, name));
      expect(bytes.subarray(0, 4).toString('latin1')).toBe('wOF2');
    }
  });

  it('points every @font-face at WOFF2 assets that exist', () => {
    const css = readFileSync(THEME_CSS, 'utf8');
    expect(css).not.toMatch(/\.ttf/);
    expect(css).not.toContain('truetype');

    const faces = [...css.matchAll(/@font-face\s*{([^}]*)}/g)].map((match) => match[1] ?? '');
    const sources = faces.flatMap((face) =>
      [...face.matchAll(/url\('([^']+)'\)\s*format\('([^']+)'\)/g)].map((match) => ({
        url: match[1] ?? '',
        format: match[2] ?? '',
      })),
    );
    expect(sources.length).toBeGreaterThanOrEqual(7);
    for (const source of sources) {
      expect(source.format, source.url).toBe('woff2');
      const file = source.url.split('/').pop() ?? '';
      expect(readdirSync(FONT_DIR), source.url).toContain(file);
    }
  });

  it('keeps both Japanese weights declared for the same family', () => {
    const css = readFileSync(THEME_CSS, 'utf8');
    expect(css).toMatch(
      /font-family:\s*'Noto Sans JP';[\s\S]*?NotoSansJP-Regular\.woff2[\s\S]*?font-weight:\s*400/,
    );
    expect(css).toMatch(
      /font-family:\s*'Noto Sans JP';[\s\S]*?NotoSansJP-Bold\.woff2[\s\S]*?font-weight:\s*700/,
    );
  });
});
