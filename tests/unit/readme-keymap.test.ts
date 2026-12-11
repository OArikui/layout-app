// @vitest-environment node
// Keeps the README shortcuts table in sync with the real default keymap (src/renderer/keymap.ts).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  KEYMAP_TABLE_END,
  KEYMAP_TABLE_START,
  renderKeymapTable,
} from '../../src/renderer/keymap-table';

const README = join(process.cwd(), 'README.md');

function extractTable(readme: string): string {
  const start = readme.indexOf(KEYMAP_TABLE_START);
  const end = readme.indexOf(KEYMAP_TABLE_END);
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`README.md must contain ${KEYMAP_TABLE_START} ... ${KEYMAP_TABLE_END} markers`);
  }
  return readme.slice(start + KEYMAP_TABLE_START.length, end).trim();
}

describe('README keyboard shortcuts', () => {
  it('matches the generated table from the default keymap', () => {
    const generated = renderKeymapTable().trim();

    // Small escape hatch for regenerating: UPDATE_KEYMAP_README=1 npx vitest run tests/unit/readme-keymap.test.ts
    if (process.env.UPDATE_KEYMAP_README) {
      const readme = readFileSync(README, 'utf8');
      const start = readme.indexOf(KEYMAP_TABLE_START);
      const end = readme.indexOf(KEYMAP_TABLE_END);
      if (start === -1 || end === -1 || end < start) {
        throw new Error(
          `README.md must contain ${KEYMAP_TABLE_START} ... ${KEYMAP_TABLE_END} markers`,
        );
      }
      const updated =
        readme.slice(0, start + KEYMAP_TABLE_START.length) +
        '\n' +
        generated +
        '\n' +
        readme.slice(end);
      writeFileSync(README, updated, 'utf8');
    }

    const readme = readFileSync(README, 'utf8');
    expect(extractTable(readme)).toBe(generated);
  });
});
