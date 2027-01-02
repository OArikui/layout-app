// @vitest-environment node
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createStorageController,
  resolveBootstrapLocation,
  validateStoragePath,
} from '../../../src/main/storage';
import type { StorageMoveFs } from '../../../src/main/storage-move';

let root: string;
let userData: string;
let oldBase: string;
let newPresets: string;
let locationPath: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'layoutapp-storage-'));
  userData = join(root, 'user-data');
  oldBase = join(root, 'old-base');
  newPresets = join(root, 'new-presets');
  locationPath = join(root, 'location.json');
  await mkdir(userData, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

async function controllerWithBase(): Promise<ReturnType<typeof createStorageController>> {
  await writeFile(locationPath, JSON.stringify({ version: 1, base: oldBase }), 'utf8');
  return createStorageController({
    env: {},
    argv: [],
    userData,
    locationPath,
    warn: () => undefined,
  });
}

describe('validateStoragePath', () => {
  it('accepts an absolute writable directory and creates it', async () => {
    const dir = join(root, 'created', 'nested');
    const result = await validateStoragePath(dir);
    expect(result).toMatchObject({ ok: true, path: dir });
    expect(existsSync(dir)).toBe(true);
  });

  it('rejects relative paths, NUL and files', async () => {
    expect((await validateStoragePath('relative/path')).error).toContain('absolute');
    expect((await validateStoragePath('a\u0000b')).error).toContain('NUL');
    const file = join(root, 'file.txt');
    await writeFile(file, 'x', 'utf8');
    expect((await validateStoragePath(file)).error).toContain('not a folder');
  });

  it('warns instead of rejecting paths inside, equal to, or containing the application folder', async () => {
    const installDir = join(root, 'app');
    for (const candidate of [join(installDir, 'data'), installDir, root]) {
      const result = await validateStoragePath(candidate, { installDir });
      expect(result.ok, candidate).toBe(true);
      expect(result.placementRisk, candidate).toBe(true);
      expect(result.warnings.join(' '), candidate).toContain('application folder');
    }
    const safe = await validateStoragePath(join(root, 'elsewhere'), { installDir });
    expect(safe).toMatchObject({ ok: true, placementRisk: false });
  });

  it('rejects illegal Windows characters on Windows', async () => {
    if (process.platform !== 'win32') return;
    const result = await validateStoragePath(join(root, 'bad<name'));
    expect(result.ok).toBe(false);
    expect(result.error).toContain('illegal character');
  });

  it('rejects reserved or trailing-dot final segments on every platform', async () => {
    for (const name of ['CON', 'nul', 'COM1', 'lpt9', 'data.']) {
      const result = await validateStoragePath(join(root, name));
      expect(result.ok, name).toBe(false);
      expect(result.error, name).toContain('Windows cannot create');
    }
  });

  it('trims a trailing space from the typed path before creating the folder', async () => {
    const result = await validateStoragePath(`${join(root, 'data')} `);
    expect(result).toMatchObject({ ok: true, path: join(root, 'data') });
  });

  it('accepts a normal final segment next to reserved-looking names', async () => {
    const result = await validateStoragePath(join(root, 'console', 'com0', 'data'));
    expect(result).toMatchObject({ ok: true, path: join(root, 'console', 'com0', 'data') });
  });
});

describe('resolveBootstrapLocation', () => {
  it('uses the portable data folder when it is writable', () => {
    const portable = join(root, 'portable');
    const found = resolveBootstrapLocation({ userData, portableDir: portable });
    expect(found.path).toBe(join(portable, 'data', 'location.json'));
    expect(found.portable).toBe(true);
  });
});

describe('storage controller', () => {
  it('reads location.json synchronously and resolves the configured paths', async () => {
    await writeFile(
      locationPath,
      JSON.stringify({ version: 1, base: oldBase, overrides: { presets: newPresets } }),
      'utf8',
    );
    const controller = createStorageController({
      env: {},
      argv: [],
      userData,
      locationPath,
      warn: () => undefined,
    });
    const info = controller.getInfo();
    expect(info.base).toBe(oldBase);
    expect(info.baseSource).toBe('location');
    expect(info.categories.layouts.path).toBe(join(oldBase, 'layouts'));
    expect(info.categories.presets.path).toBe(newPresets);
    expect(info.categories.presets.source).toBe('location');
    expect(info.restartRequired).toBe(false);
  });

  it('ignores a corrupt location.json with a warning', async () => {
    await writeFile(locationPath, '{bad json', 'utf8');
    const warnings: string[] = [];
    const controller = createStorageController({
      env: {},
      argv: [],
      userData,
      locationPath,
      warn: (message) => warnings.push(message),
    });
    const info = controller.getInfo();
    expect(info.base).toBe(userData);
    expect(info.baseSource).toBe('default');
    expect(warnings.some((w) => w.includes('valid JSON'))).toBe(true);
    expect(info.warnings.some((w) => w.includes('valid JSON'))).toBe(true);
  });

  it('reads the UTF-16LE location.json written by the installer', async () => {
    const json = JSON.stringify({ version: 1, base: oldBase });
    await writeFile(
      locationPath,
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(json, 'utf16le')]),
    );
    const controller = createStorageController({
      env: {},
      argv: [],
      userData,
      locationPath,
      warn: () => undefined,
    });
    expect(controller.getInfo().base).toBe(oldBase);
    expect(controller.getInfo().baseSource).toBe('location');
  });

  it('previews and moves one category, then writes location.json', async () => {
    const controller = await controllerWithBase();
    await mkdir(join(oldBase, 'presets'), { recursive: true });
    await writeFile(join(oldBase, 'presets', 'preset.one.json'), 'one', 'utf8');

    const preview = await controller.preview({ overrides: { presets: newPresets } });
    expect(preview.ok).toBe(true);
    expect(preview.changes).toEqual([
      { category: 'presets', from: join(oldBase, 'presets'), to: newPresets },
    ]);
    expect(preview.files).toBe(1);
    expect(preview.conflicts).toEqual([]);

    const result = await controller.setStorage(
      { overrides: { presets: newPresets } },
      { move: 'move' },
    );
    expect(result.ok).toBe(true);
    expect(result.files).toBe(1);
    expect(result.restartRequired).toBe(true);
    expect(await readFile(join(newPresets, 'preset.one.json'), 'utf8')).toBe('one');
    expect(existsSync(join(oldBase, 'presets', 'preset.one.json'))).toBe(false);
    expect(result.info.categories.presets.path).toBe(newPresets);
    const written = JSON.parse(await readFile(locationPath, 'utf8')) as {
      version: number;
      base?: string;
      overrides?: Record<string, string>;
    };
    expect(written.version).toBe(1);
    expect(written.base).toBe(oldBase);
    expect(written.overrides?.presets).toBe(newPresets);
  });

  it('reports conflicts without writing or moving when overwrite is not confirmed', async () => {
    const controller = await controllerWithBase();
    await mkdir(join(oldBase, 'presets'), { recursive: true });
    await mkdir(newPresets, { recursive: true });
    await writeFile(join(oldBase, 'presets', 'preset.one.json'), 'one', 'utf8');
    await writeFile(join(newPresets, 'preset.one.json'), 'existing', 'utf8');

    const result = await controller.setStorage(
      { overrides: { presets: newPresets } },
      { move: 'move' },
    );
    expect(result.ok).toBe(false);
    expect(result.conflicts).toHaveLength(1);
    expect(await readFile(join(oldBase, 'presets', 'preset.one.json'), 'utf8')).toBe('one');
    expect(await readFile(join(newPresets, 'preset.one.json'), 'utf8')).toBe('existing');
    const written = JSON.parse(await readFile(locationPath, 'utf8')) as {
      overrides?: Record<string, string>;
    };
    expect(written.overrides).toBeUndefined();
  });

  it('leaves location.json and the old data untouched when copying fails', async () => {
    const failingFs: StorageMoveFs = {
      listFiles: async () => ['preset.one.json'],
      exists: async () => false,
      mkdir: async () => undefined,
      copyFile: async () => {
        throw Object.assign(new Error('injected copy failure'), { code: 'EIO' });
      },
      stat: async () => ({ size: 1 }),
      unlink: async () => undefined,
      rename: async () => undefined,
    };
    await writeFile(locationPath, JSON.stringify({ version: 1, base: oldBase }), 'utf8');
    const controller = createStorageController({
      env: {},
      argv: [],
      userData,
      locationPath,
      moveFs: failingFs,
      warn: () => undefined,
    });
    await mkdir(join(oldBase, 'presets'), { recursive: true });
    await writeFile(join(oldBase, 'presets', 'preset.one.json'), 'one', 'utf8');
    const before = await readFile(locationPath, 'utf8');

    const result = await controller.setStorage(
      { overrides: { presets: newPresets } },
      { move: 'move' },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain('copy failure');
    expect(await readFile(locationPath, 'utf8')).toBe(before);
    expect(await readFile(join(oldBase, 'presets', 'preset.one.json'), 'utf8')).toBe('one');
  });

  it('overwrites only after explicit confirmation', async () => {
    const controller = await controllerWithBase();
    await mkdir(join(oldBase, 'presets'), { recursive: true });
    await mkdir(newPresets, { recursive: true });
    await writeFile(join(oldBase, 'presets', 'preset.one.json'), 'one', 'utf8');
    await writeFile(join(newPresets, 'preset.one.json'), 'existing', 'utf8');

    const result = await controller.setStorage(
      { overrides: { presets: newPresets } },
      { move: 'move', overwrite: true },
    );
    expect(result.ok).toBe(true);
    expect(await readFile(join(newPresets, 'preset.one.json'), 'utf8')).toBe('one');
  });

  it('does not let an unavailable unrelated category block another change', async () => {
    const controller = await controllerWithBase();
    await mkdir(oldBase, { recursive: true });
    // A file where the layouts folder should be: unusable, but not part of this change.
    await writeFile(join(oldBase, 'layouts'), 'not a directory', 'utf8');
    await mkdir(join(oldBase, 'presets'), { recursive: true });
    await writeFile(join(oldBase, 'presets', 'preset.one.json'), 'one', 'utf8');

    const result = await controller.setStorage(
      { overrides: { presets: newPresets } },
      { move: 'move' },
    );
    expect(result.ok).toBe(true);
    expect(await readFile(join(newPresets, 'preset.one.json'), 'utf8')).toBe('one');
  });

  it('refuses changes when --data-dir fixes the base', async () => {
    const controller = createStorageController({
      env: {},
      argv: ['--data-dir=' + oldBase],
      userData,
      locationPath,
      warn: () => undefined,
    });
    const result = await controller.setStorage({ overrides: { presets: newPresets } });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('--data-dir');
  });

  it('flags a base inside the install dir and records intentional continuation', async () => {
    const installDir = join(root, 'app');
    const riskyBase = join(installDir, 'userdata');
    await writeFile(locationPath, JSON.stringify({ version: 1, base: riskyBase }), 'utf8');
    const make = (): ReturnType<typeof createStorageController> =>
      createStorageController({
        env: {},
        argv: [],
        userData,
        locationPath,
        installDir,
        warn: () => undefined,
      });
    const controller = make();
    expect(controller.getInfo().placementRisk).toEqual({
      paths: [riskyBase],
      acknowledged: false,
    });

    await controller.acknowledgePlacementRisk();
    expect(controller.getInfo().placementRisk?.acknowledged).toBe(true);
    // A fresh controller (next launch) does not warn again for the same base.
    expect(make().getInfo().placementRisk?.acknowledged).toBe(true);

    // Moving the base re-judges: a different risky base is not covered.
    const otherRisky = join(installDir, 'other-data');
    const moved = await make().setStorage({ base: otherRisky }, { acknowledgeRisk: true });
    expect(moved.ok).toBe(true);
    expect(moved.info.placementRisk).toEqual({ paths: [otherRisky], acknowledged: true });
  });

  it('requires acknowledgement before applying a risky storage change', async () => {
    const installDir = join(root, 'app');
    const riskyBase = join(installDir, 'userdata');
    const controller = createStorageController({
      env: {},
      argv: [],
      userData,
      locationPath,
      installDir,
      warn: () => undefined,
    });
    const preview = await controller.preview({ base: riskyBase });
    expect(preview.ok).toBe(true);
    expect(preview.placementRisk).toEqual({ paths: [riskyBase], acknowledged: false });

    const refused = await controller.setStorage({ base: riskyBase });
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain('acknowledg');
    expect(existsSync(locationPath)).toBe(false);

    const applied = await controller.setStorage({ base: riskyBase }, { acknowledgeRisk: true });
    expect(applied.ok).toBe(true);
    expect(applied.info.placementRisk?.acknowledged).toBe(true);

    // Returning to a safe base clears the recorded acknowledgement.
    const safe = await controller.setStorage({ base: null });
    expect(safe.ok).toBe(true);
    expect(safe.info.placementRisk).toBeNull();
    const written = JSON.parse(await readFile(locationPath, 'utf8')) as Record<string, unknown>;
    expect(written['riskAcknowledgedFor']).toBeUndefined();
  });

  it('reset base removes the location base instead of pinning the default', async () => {
    const controller = await controllerWithBase();
    const result = await controller.setStorage({ base: null });
    expect(result.ok).toBe(true);
    const written = JSON.parse(await readFile(locationPath, 'utf8')) as { base?: string };
    expect(written.base).toBeUndefined();
    expect(result.info.base).toBe(userData);
  });
});
