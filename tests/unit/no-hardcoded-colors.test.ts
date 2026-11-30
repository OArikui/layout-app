/// <reference types="node" />
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';
import { describe, expect, it } from 'vitest';

const ROOT = join(process.cwd(), 'src', 'renderer');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (name === 'theme') continue;
      walk(full, out);
    } else if (/\.(ts|css)$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

const COLOR_RE = /#[0-9a-fA-F]{3,8}\b|rgba?\s*\(|hsla?\s*\(/;

describe('no hard-coded colors outside theme', () => {
  it('scans src/renderer for color literals', () => {
    const files = walk(ROOT);
    const offenders: string[] = [];
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      if (COLOR_RE.test(text)) offenders.push(relative(process.cwd(), f));
    }
    expect(offenders).toEqual([]);
  });
});
