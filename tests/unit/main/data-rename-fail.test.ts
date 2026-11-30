// @vitest-environment node
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual('node:fs/promises');
  return {
    ...actual,
    rename: vi.fn().mockRejectedValue(Object.assign(new Error('EPERM'), { code: 'EPERM' })),
  };
});

import { writeData } from '../../../src/main/data';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'layoutapp-renamefail-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe('writeData rename failure cleanup', () => {
  it('removes temp file when final rename fails', async () => {
    await expect(writeData(dir, 'layout.main', 'x')).rejects.toThrow('EPERM');
    const entries = await readdir(dir);
    expect(entries.filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });
});
