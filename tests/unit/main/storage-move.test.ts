// @vitest-environment node
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  copyPlannedFiles,
  executeStorageMove,
  planStorageMove,
  type StorageMoveFs,
} from '../../../src/main/storage-move';

class MemoryFs implements StorageMoveFs {
  readonly files = new Map<string, string>();
  failCopy: ((from: string, to: string) => boolean) | null = null;
  copyCount = 0;

  async listFiles(dir: string): Promise<string[]> {
    const names: string[] = [];
    for (const path of this.files.keys()) {
      if (dirname(path) === dir) names.push(path.slice(dir.length + 1));
    }
    return names;
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }

  async mkdir(_dir: string): Promise<void> {
    /* Flat map: directories are implicit. */
  }

  async copyFile(from: string, to: string): Promise<void> {
    this.copyCount += 1;
    if (this.failCopy?.(from, to)) throw Object.assign(new Error('injected copy failure'), { code: 'EIO' });
    const text = this.files.get(from);
    if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    this.files.set(to, text);
  }

  async stat(path: string): Promise<{ size: number }> {
    const text = this.files.get(path);
    if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return { size: Buffer.byteLength(text) };
  }

  async unlink(path: string): Promise<void> {
    this.files.delete(path);
  }

  async rename(from: string, to: string): Promise<void> {
    const text = this.files.get(from);
    if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    this.files.delete(from);
    this.files.set(to, text);
  }
}

const oldDir = join('/tmp', 'layoutapp-old');
const newDir = join('/tmp', 'layoutapp-new');

function seed(fs: MemoryFs): void {
  fs.files.set(join(oldDir, 'preset.one.json'), 'one');
  fs.files.set(join(oldDir, 'preset.two.json'), 'two');
}

describe('planStorageMove', () => {
  it('lists files, skips location.json/temp files and reports conflicts', async () => {
    const fs = new MemoryFs();
    seed(fs);
    fs.files.set(join(oldDir, 'location.json'), '{}');
    fs.files.set(join(oldDir, 'x.layoutapp-1.tmp'), 'tmp');
    fs.files.set(join(newDir, 'preset.two.json'), 'existing');

    const plan = await planStorageMove([{ category: 'presets', from: oldDir, to: newDir }], fs);
    expect(plan.files.map((f) => f.name).sort()).toEqual(['preset.one.json', 'preset.two.json']);
    expect(plan.conflicts).toEqual([
      expect.objectContaining({ category: 'presets', name: 'preset.two.json' }),
    ]);
  });

  it('ignores requests whose source and target are the same directory', async () => {
    const fs = new MemoryFs();
    seed(fs);
    const plan = await planStorageMove([{ category: 'presets', from: oldDir, to: oldDir }], fs);
    expect(plan.files).toEqual([]);
  });
});

describe('executeStorageMove', () => {
  it('copy mode copies and keeps the source files', async () => {
    const fs = new MemoryFs();
    seed(fs);
    const plan = await planStorageMove([{ category: 'presets', from: oldDir, to: newDir }], fs);
    const result = await executeStorageMove(plan, 'copy', { overwrite: false }, fs);
    expect(result).toMatchObject({ ok: true, copied: 2 });
    expect(fs.files.get(join(newDir, 'preset.one.json'))).toBe('one');
    expect(fs.files.get(join(oldDir, 'preset.one.json'))).toBe('one');
  });

  it('move mode copies then deletes the source files', async () => {
    const fs = new MemoryFs();
    seed(fs);
    const plan = await planStorageMove([{ category: 'presets', from: oldDir, to: newDir }], fs);
    const result = await executeStorageMove(plan, 'move', { overwrite: false }, fs);
    expect(result.ok).toBe(true);
    expect(fs.files.has(join(oldDir, 'preset.one.json'))).toBe(false);
    expect(fs.files.get(join(newDir, 'preset.one.json'))).toBe('one');
  });

  it('does not touch anything when conflicts exist and overwrite is false', async () => {
    const fs = new MemoryFs();
    seed(fs);
    fs.files.set(join(newDir, 'preset.one.json'), 'existing');
    const plan = await planStorageMove([{ category: 'presets', from: oldDir, to: newDir }], fs);
    const result = await copyPlannedFiles(plan, { overwrite: false }, fs);
    expect(result.ok).toBe(false);
    expect(fs.copyCount).toBe(0);
    expect(fs.files.get(join(newDir, 'preset.one.json'))).toBe('existing');
  });

  it('replaces destination files only when overwrite is true', async () => {
    const fs = new MemoryFs();
    seed(fs);
    fs.files.set(join(newDir, 'preset.one.json'), 'existing');
    const plan = await planStorageMove([{ category: 'presets', from: oldDir, to: newDir }], fs);
    const result = await copyPlannedFiles(plan, { overwrite: true }, fs);
    expect(result).toMatchObject({ ok: true, copied: 2 });
    expect(fs.files.get(join(newDir, 'preset.one.json'))).toBe('one');
    expect([...fs.files.keys()].some((path) => path.endsWith('.bak'))).toBe(false);
  });

  it('rolls back copied files and restores overwritten files on a partial failure', async () => {
    const fs = new MemoryFs();
    seed(fs);
    fs.files.set(join(newDir, 'preset.two.json'), 'old-two');
    fs.failCopy = (from) => from.endsWith('preset.two.json');
    const plan = await planStorageMove([{ category: 'presets', from: oldDir, to: newDir }], fs);
    const result = await copyPlannedFiles(plan, { overwrite: true }, fs);
    expect(result.ok).toBe(false);
    // The first copy was rolled back; the overwritten file is back; sources remain.
    expect(fs.files.has(join(newDir, 'preset.one.json'))).toBe(false);
    expect(fs.files.get(join(newDir, 'preset.two.json'))).toBe('old-two');
    expect(fs.files.get(join(oldDir, 'preset.one.json'))).toBe('one');
    expect(fs.files.get(join(oldDir, 'preset.two.json'))).toBe('two');
    expect([...fs.files.keys()].some((path) => path.endsWith('.tmp') || path.endsWith('.bak'))).toBe(false);
  });
});
