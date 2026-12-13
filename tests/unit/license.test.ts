// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const read = (name: string): string => readFileSync(join(root, name), 'utf8');

const pkg = JSON.parse(read('package.json')) as { license?: unknown; private?: unknown };
const lock = JSON.parse(read('package-lock.json')) as {
  packages?: Record<string, { license?: unknown }>;
};

describe('license metadata', () => {
  it('declares the SPDX id once in package.json and mirrors it in the lockfile', () => {
    expect(pkg.license).toBe('GPL-3.0-or-later');
    expect(pkg.private).toBe(true);
    expect(lock.packages?.['']?.license).toBe(pkg.license);
  });

  it('uses the package.json SPDX id in README and THIRD_PARTY_NOTICES.md', () => {
    for (const file of ['README.md', 'THIRD_PARTY_NOTICES.md']) {
      const text = read(file);
      expect(text, file).toContain(String(pkg.license));
      expect(text, file).not.toMatch(/\bUNLICENSED\b/);
    }
  });

  it('ships the unmodified GPLv3 text as LICENSE at the repo root', () => {
    const text = read('LICENSE');
    const lines = text.split('\n');

    expect(lines[0]?.trim()).toBe('GNU GENERAL PUBLIC LICENSE');
    expect(lines[1]?.trim()).toBe('Version 3, 29 June 2007');
    expect(text).toContain('END OF TERMS AND CONDITIONS');
    // Verbatim GNU text: LF only, no reflow/edits, and no project copyright line inserted.
    expect(text).not.toContain('\r');
    expect(text).not.toContain('OArikui');
    expect(text.endsWith('\n')).toBe(true);
  });
});
