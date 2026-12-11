// @vitest-environment node
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import {
  assertValidDataName,
  createDataStore,
  createRoutedDataStore,
  deleteData,
  isValidDataName,
  listData,
  readData,
  renameWithRetry,
  resolveDataDir,
  writeData,
} from '../../../src/main/data';
import { STORAGE_CATEGORIES } from '../../../src/shared/storage';
import type { StorageCategory } from '../../../src/shared/storage';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'layoutapp-data-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe('data name validation', () => {
  it('rejects traversal, separators, empty, hidden, control and reserved names', () => {
    const invalid = [
      '',
      '../x',
      '..',
      'a/b',
      'a\\b',
      '.hidden',
      'a..b',
      'a\u0000b',
      'a\nb',
      'a\tb',
      'a\u007fb',
      'a:b',
      'a*b',
      'a?b',
      'a"b',
      'a<b',
      'a>b',
      'a|b',
      'x'.repeat(121),
    ];

    for (const name of invalid) {
      expect(isValidDataName(name), JSON.stringify(name)).toBe(false);
      expect(() => assertValidDataName(name), JSON.stringify(name)).toThrow('invalid name');
    }
  });

  it('rejects non-string input', () => {
    for (const value of [undefined, null, 42, {}, []]) {
      expect(isValidDataName(value)).toBe(false);
      expect(() => assertValidDataName(value)).toThrow('invalid name');
    }
  });

  it('accepts ordinary names and names up to 120 characters', () => {
    const valid = ['layout.main', 'preset.one', 'a-b_c', 'x'.repeat(120)];
    for (const name of valid) {
      expect(isValidDataName(name)).toBe(true);
      expect(assertValidDataName(name)).toBe(name);
    }
  });
});

describe('data name Windows edge cases', () => {
  const deviceNames = [
    'CON',
    'PRN',
    'AUX',
    'NUL',
    ...Array.from({ length: 9 }, (_, index) => `COM${index + 1}`),
    ...Array.from({ length: 9 }, (_, index) => `LPT${index + 1}`),
  ];

  it.each([
    ...deviceNames,
    ...deviceNames.map((name) => name.toLowerCase()),
    ...deviceNames.map((name) => `${name}.txt`),
    'Con.json',
    'nul.json',
    'nul.something.json',
    'NUL.json',
    'COM1.txt',
    'com9.log',
    'lpt1.json',
    'LPT9.txt',
    'name.',
    'name ',
    'name. ',
    'name .',
    '  ',
    '   ',
    '...',
    ' . ',
    ' .',
    '. ',
    '. .',
    'loaded ',
    'loaded.',
  ])('rejects %j', (name) => {
    expect(isValidDataName(name)).toBe(false);
    expect(() => assertValidDataName(name)).toThrow('invalid name');
  });

  it.each([
    'con-artist',
    'console',
    'com0',
    'COM10',
    'lpt',
    'LPT10',
    'nulify.json',
    'data.nul',
    'layout.con',
    'preset.nul',
    'theme.lpt1',
    'layout.main',
    'layout.win-1234',
    'layout.日本語',
    'preset.one',
    'preset.two.words',
    'preset.日本語',
    'preset.日本語.テスト',
    'theme.custom',
    'theme.夜',
    'keymap',
    'settings',
    'name.with.dots',
    '  leading',
    '日本語',
    '設定',
    'テーマ.夜',
    'レイアウト',
    'a'.repeat(120),
  ])('accepts %j', (name) => {
    expect(isValidDataName(name)).toBe(true);
    expect(assertValidDataName(name)).toBe(name);
  });

  it('rejects only the base before the first dot as a device name', () => {
    expect(isValidDataName('nul.json')).toBe(false);
    expect(isValidDataName('nul.something.json')).toBe(false);
    expect(isValidDataName('data.nul')).toBe(true);
  });
});

describe('data files', () => {
  it('writes atomically and leaves no temporary file behind', async () => {
    await writeData(dir, 'layout.main', 'version 1');
    expect(await readData(dir, 'layout.main')).toBe('version 1');

    await writeData(dir, 'layout.main', 'version 2');
    expect(await readData(dir, 'layout.main')).toBe('version 2');

    expect(await readdir(dir)).toEqual(['layout.main.json']);
    expect(await readFile(join(dir, 'layout.main.json'), 'utf8')).toBe('version 2');
  });

  it('never writes outside the data directory', async () => {
    await expect(writeData(dir, '../escape', 'x')).rejects.toThrow('invalid name');
    expect(existsSync(join(dir, '..', 'escape.json'))).toBe(false);
    expect(await readdir(dir)).toEqual([]);
  });

  it('returns null for missing names and ignores removing them', async () => {
    expect(await readData(dir, 'missing')).toBeNull();
    await expect(deleteData(dir, 'missing')).resolves.toBeUndefined();

    await writeData(dir, 'layout.main', 'x');
    await deleteData(dir, 'layout.main');
    expect(await readData(dir, 'layout.main')).toBeNull();
  });

  it('lists names by prefix, sorted, ignoring non-JSON entries and directories', async () => {
    await writeData(dir, 'preset.two', '2');
    await writeData(dir, 'preset.one', '1');
    await writeData(dir, 'layout.main', 'm');
    await writeFile(join(dir, 'notes.txt'), 'ignored');
    await mkdir(join(dir, 'folder.json'));

    expect(await listData(dir, 'preset.')).toEqual(['preset.one', 'preset.two']);
    expect(await listData(dir, '')).toEqual(['layout.main', 'preset.one', 'preset.two']);
    expect(await listData(dir, 'nothing.')).toEqual([]);
  });

  it('creates the data directory on demand through the store', async () => {
    const nested = join(dir, 'nested', 'data');
    const store = createDataStore(nested);

    expect(store.dir).toBe(nested);
    await store.ensure();
    await store.save('layout.main', 'saved');
    expect(await store.load('layout.main')).toBe('saved');
    expect(await store.list('layout.')).toEqual(['layout.main']);
  });
});

describe('concurrent writes', () => {
  it('50 parallel writeData calls resolve and leave no tmp files', async () => {
    const promises: Promise<void>[] = [];
    for (let i = 0; i < 50; i += 1) {
      promises.push(writeData(dir, 'layout.main', `value-${i}`));
    }
    await Promise.all(promises);
    expect(await readData(dir, 'layout.main')).toBe('value-49');
    const entries = await readdir(dir);
    expect(entries).toEqual(['layout.main.json']);
  });
});

describe('renameWithRetry', () => {
  it('retries on EPERM then succeeds', async () => {
    let calls = 0;
    const renameFn = vi.fn(async () => {
      calls += 1;
      if (calls <= 3) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
    });
    const sleep = vi.fn(async () => undefined);
    await renameWithRetry('a', 'b', { rename: renameFn, sleep });
    expect(renameFn).toHaveBeenCalledTimes(4);
    expect(sleep).toHaveBeenCalledTimes(3);
  });

  it('gives up after max attempts on EPERM', async () => {
    const renameFn = vi.fn(async () => {
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
    });
    const sleep = vi.fn(async () => undefined);
    await expect(renameWithRetry('a', 'b', { rename: renameFn, sleep })).rejects.toThrow('EPERM');
    expect(renameFn).toHaveBeenCalledTimes(6);
    expect(sleep).toHaveBeenCalledTimes(5);
  });

  it('throws immediately on non-retryable error', async () => {
    const renameFn = vi.fn(async () => {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    });
    const sleep = vi.fn(async () => undefined);
    await expect(renameWithRetry('a', 'b', { rename: renameFn, sleep })).rejects.toThrow('ENOENT');
    expect(renameFn).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledTimes(0);
  });
});

describe('routed data store', () => {
  it('routes each category name to its own directory and lists across categories', async () => {
    const base = join(dir, 'base');
    const categories = {} as Record<StorageCategory, string>;
    for (const category of STORAGE_CATEGORIES) categories[category] = join(base, category);
    const store = createRoutedDataStore(base, categories);
    await store.save('layout.main', 'layout');
    await store.save('preset.one', 'preset');
    await store.save('theme.custom', 'theme');
    await store.save('keymap', 'keymap');
    await store.save('settings', 'settings');
    await store.save('log.app', 'log');

    expect(await store.load('layout.main')).toBe('layout');
    expect(await readFile(join(categories.layouts, 'layout.main.json'), 'utf8')).toBe('layout');
    expect(await readFile(join(categories.presets, 'preset.one.json'), 'utf8')).toBe('preset');
    expect(await readFile(join(categories.themes, 'theme.custom.json'), 'utf8')).toBe('theme');
    expect(await readFile(join(categories.keymap, 'keymap.json'), 'utf8')).toBe('keymap');
    expect(await readFile(join(categories.settings, 'settings.json'), 'utf8')).toBe('settings');
    expect(await readFile(join(categories.logs, 'log.app.json'), 'utf8')).toBe('log');

    expect(await store.list('preset.')).toEqual(['preset.one']);
    expect(await store.list('')).toEqual([
      'keymap',
      'layout.main',
      'log.app',
      'preset.one',
      'settings',
      'theme.custom',
    ]);
  });
});

describe('resolveDataDir', () => {
  const userData = join(tmpdir(), 'layoutapp-user-data');

  it('prefers LAYOUTAPP_DATA', () => {
    const explicit = join(tmpdir(), 'layoutapp-explicit');
    const portable = join(tmpdir(), 'layoutapp-portable');
    expect(
      resolveDataDir({ LAYOUTAPP_DATA: explicit, PORTABLE_EXECUTABLE_DIR: portable }, userData),
    ).toBe(resolvePath(explicit));
  });

  it('uses PORTABLE_EXECUTABLE_DIR/data next', () => {
    const portable = join(tmpdir(), 'layoutapp-portable');
    expect(resolveDataDir({ PORTABLE_EXECUTABLE_DIR: portable }, userData)).toBe(
      resolvePath(portable, 'data'),
    );
  });

  it('falls back to the userData directory', () => {
    expect(resolveDataDir({}, userData)).toBe(resolvePath(userData));
  });

  it('treats empty environment variables as unset', () => {
    expect(resolveDataDir({ LAYOUTAPP_DATA: '', PORTABLE_EXECUTABLE_DIR: '' }, userData)).toBe(
      resolvePath(userData),
    );
  });
});
