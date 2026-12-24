// @vitest-environment node
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDataStore } from '../../../src/main/data';
import type { DataStore } from '../../../src/main/data';
import {
  createModulePackController,
  parseModulePackState,
  serializeModulePackState,
} from '../../../src/main/modulepack-state';
import {
  MAX_DISABLED_MODULE_PACKS,
  MODULEPACK_STATE_BACKUP_DATA_NAME,
  MODULEPACK_STATE_DATA_NAME,
  MODULEPACK_STATE_VERSION,
} from '../../../src/shared/modulepack-loader';

let root: string;
let store: DataStore;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'layoutapp-modulepack-state-'));
  store = createDataStore(root);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

const ENTRY = '// fixture entry (never executed)\n';

async function writePack(id: string, shortcut = 'shift+f5'): Promise<void> {
  const dir = join(root, id);
  await mkdir(join(dir, 'modules'), { recursive: true });
  const manifest = {
    id,
    name: { ja: `${id} 日本語`, en: `${id} English` },
    version: '1.0.0',
    apiVersion: 1,
    modules: [
      {
        id: 'scratchpad',
        title: { ja: 'スクラッチパッド', en: 'Scratchpad' },
        entry: 'modules/scratchpad.js',
        shortcut,
      },
    ],
  };
  await writeFile(join(dir, 'modulepack.json'), JSON.stringify(manifest), 'utf8');
  await writeFile(join(dir, 'modules', 'scratchpad.js'), ENTRY, 'utf8');
}

async function stateText(): Promise<string> {
  return readFile(join(root, `${MODULEPACK_STATE_DATA_NAME}.json`), 'utf8');
}

async function backupText(): Promise<string> {
  return readFile(join(root, `${MODULEPACK_STATE_BACKUP_DATA_NAME}.json`), 'utf8');
}

describe('parseModulePackState', () => {
  it('sanitizes invalid ids, duplicates and keeps at most 64 ids', () => {
    const many = Array.from({ length: 70 }, (_, index) => `p${index}.pack`);
    const parsed = parseModulePackState(
      JSON.stringify({
        version: 1,
        disabled: ['acme.tools', 'acme.tools', 'builtin', 'Bad', 42, ...many],
      }),
    );
    expect(parsed.corrupt).toBe(false);
    expect(parsed.warning).toBeNull();
    expect(parsed.state.disabled).toContain('acme.tools');
    expect(parsed.state.disabled).not.toContain('builtin');
    expect(parsed.state.disabled).not.toContain('Bad');
    expect(new Set(parsed.state.disabled).size).toBe(parsed.state.disabled.length);
    expect(parsed.state.disabled).toHaveLength(MAX_DISABLED_MODULE_PACKS);
  });

  it('reports corrupt/unknown-version state with one warning', () => {
    for (const raw of ['{oops', '{"version":2,"disabled":[]}', '{"version":1}']) {
      const parsed = parseModulePackState(raw);
      expect(parsed.corrupt).toBe(true);
      expect(parsed.state.disabled).toEqual([]);
      expect(parsed.warning).toContain(MODULEPACK_STATE_DATA_NAME);
    }
    expect(serializeModulePackState({ version: 1, disabled: ['acme.tools'] })).toContain(
      '"version": 1',
    );
  });
});

describe('createModulePackController', () => {
  it('defaults to enabled packs and persists disabled state', async () => {
    await writePack('acme.tools');
    const controller = createModulePackController({ store, packsDir: root });

    let listed = await controller.list();
    expect(listed.warnings).toEqual([]);
    expect(listed.packs.map((pack) => [pack.dirName, pack.enabled])).toEqual([['acme.tools', true]]);

    await expect(controller.setEnabled('acme.tools', false)).resolves.toEqual({ ok: true });
    expect(JSON.parse(await stateText())).toEqual({ version: 1, disabled: ['acme.tools'] });

    listed = await controller.list();
    expect(listed.packs[0]?.enabled).toBe(false);
    expect(listed.packs[0]?.status).toBe('ok');

    await expect(controller.setEnabled('acme.tools', true)).resolves.toEqual({ ok: true });
    expect(JSON.parse(await stateText())).toEqual({ version: 1, disabled: [] });
    listed = await controller.list();
    expect(listed.packs[0]?.enabled).toBe(true);
  });

  it('rejects invalid, builtin and unknown pack ids, and invalid packs', async () => {
    await writePack('acme.tools');
    await mkdir(join(root, 'broken.pack'), { recursive: true });
    const controller = createModulePackController({ store, packsDir: root });

    await expect(controller.setEnabled('Bad', false)).resolves.toEqual({
      ok: false,
      reason: 'invalid-pack-id',
    });
    await expect(controller.setEnabled('../escape', false)).resolves.toEqual({
      ok: false,
      reason: 'invalid-pack-id',
    });
    await expect(controller.setEnabled('builtin', false)).resolves.toEqual({
      ok: false,
      reason: 'builtin',
    });
    await expect(controller.setEnabled('missing.pack', false)).resolves.toEqual({
      ok: false,
      reason: 'unknown-pack',
    });
    await expect(controller.setEnabled('broken.pack', false)).resolves.toEqual({
      ok: false,
      reason: 'unknown-pack',
    });
  });

  it('backs up corrupt state as raw text, keeps one warning and does not overwrite primary', async () => {
    await writePack('acme.tools');
    const raw = '{corrupt modulepack.state';
    await writeFile(join(root, `${MODULEPACK_STATE_DATA_NAME}.json`), raw, 'utf8');
    const controller = createModulePackController({ store, packsDir: root });

    const listed = await controller.list();
    expect(listed.warnings).toHaveLength(1);
    expect(listed.packs[0]?.enabled).toBe(true);
    expect(await backupText()).toBe(raw);
    expect(await stateText()).toBe(raw);

    await expect(controller.setEnabled('acme.tools', false)).resolves.toEqual({ ok: true });
    expect(JSON.parse(await stateText())).toEqual({ version: 1, disabled: ['acme.tools'] });
    expect(await backupText()).toBe(raw);
  });

  it('treats an unknown state version as corrupt and backs it up', async () => {
    await writePack('acme.tools');
    const raw = JSON.stringify({ version: 99, disabled: ['acme.tools'] });
    await writeFile(join(root, `${MODULEPACK_STATE_DATA_NAME}.json`), raw, 'utf8');
    const controller = createModulePackController({ store, packsDir: root });

    const listed = await controller.list();
    expect(listed.warnings).toHaveLength(1);
    expect(listed.packs[0]?.enabled).toBe(true);
    expect(await backupText()).toBe(raw);
    expect(await stateText()).toBe(raw);
  });

  it('rejects more than 64 disabled ids without rewriting the state file', async () => {
    await writePack('acme.tools');
    const disabled = Array.from({ length: MAX_DISABLED_MODULE_PACKS }, (_, index) => `p${index}.pack`);
    const raw = serializeModulePackState({ version: MODULEPACK_STATE_VERSION, disabled });
    await writeFile(join(root, `${MODULEPACK_STATE_DATA_NAME}.json`), raw, 'utf8');
    const controller = createModulePackController({ store, packsDir: root });

    await expect(controller.setEnabled('acme.tools', false)).resolves.toEqual({
      ok: false,
      reason: 'too-many',
    });
    expect(await stateText()).toBe(raw);
  });

  it('serializes concurrent toggles without losing a disabled id', async () => {
    await writePack('acme.tools', 'shift+f5');
    await writePack('example.notes', 'shift+f6');
    const controller = createModulePackController({ store, packsDir: root });

    const results = await Promise.all([
      controller.setEnabled('acme.tools', false),
      controller.setEnabled('example.notes', false),
    ]);
    expect(results).toEqual([{ ok: true }, { ok: true }]);
    const saved = JSON.parse(await stateText()) as { disabled: string[] };
    expect(saved.disabled).toEqual(expect.arrayContaining(['acme.tools', 'example.notes']));
    const listed = await controller.list();
    expect(listed.packs.map((pack) => pack.enabled)).toEqual([false, false]);
  });

  it('returns write-failed when the state cannot be saved', async () => {
    await writePack('acme.tools');
    const failingStore: Pick<DataStore, 'load' | 'save'> = {
      load: (name) => store.load(name),
      save: async (name, text) => {
        if (name === MODULEPACK_STATE_DATA_NAME) throw new Error('disk full');
        await store.save(name, text);
      },
    };
    const controller = createModulePackController({ store: failingStore, packsDir: root });
    await expect(controller.setEnabled('acme.tools', false)).resolves.toEqual({
      ok: false,
      reason: 'write-failed',
    });
  });

  it('marks disabled packs independently of validity', async () => {
    await writePack('acme.tools');
    await mkdir(join(root, 'broken.pack'), { recursive: true });
    await writeFile(
      join(root, `${MODULEPACK_STATE_DATA_NAME}.json`),
      serializeModulePackState({
        version: 1,
        disabled: ['acme.tools', 'broken.pack'],
      }),
      'utf8',
    );
    const controller = createModulePackController({ store, packsDir: root });
    const listed = await controller.list();
    const acme = listed.packs.find((pack) => pack.dirName === 'acme.tools');
    const broken = listed.packs.find((pack) => pack.dirName === 'broken.pack');
    expect(acme).toMatchObject({ status: 'ok', enabled: false });
    expect(broken).toMatchObject({ status: 'invalid', enabled: false });
  });
});
