// @vitest-environment node
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDataStore } from '../../../src/main/data';
import type { DataStore } from '../../../src/main/data';
import {
  createModulePackController,
  createModulePackQueue,
  parseModulePackState,
  serializeModulePackState,
} from '../../../src/main/modulepack-state';
import {
  MAX_DISABLED_MODULE_PACKS,
  MODULEPACK_GRANTS_BACKUP_DATA_NAME,
  MODULEPACK_GRANTS_DATA_NAME,
  MODULEPACK_STATE_BACKUP_DATA_NAME,
  MODULEPACK_STATE_DATA_NAME,
  MODULEPACK_STATE_VERSION,
} from '../../../src/shared/modulepack-loader';
import { isModulePackExecutable } from '../../../src/shared/modulepack-consent';
import type { PackPermission } from '../../../src/shared/modulepack';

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

async function writePack(
  id: string,
  shortcut = 'shift+f5',
  permissions?: PackPermission[],
): Promise<void> {
  const dir = join(root, id);
  await mkdir(join(dir, 'modules'), { recursive: true });
  const manifest = {
    id,
    name: { ja: `${id} 日本語`, en: `${id} English` },
    version: '1.0.0',
    apiVersion: 1,
    ...(permissions !== undefined ? { permissions } : {}),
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

  it('records and revokes grants from the scanned manifest permissions', async () => {
    await writePack('acme.tools', 'shift+f5', ['commands', 'settings']);
    let now = 1700000000000;
    const controller = createModulePackController({
      store,
      packsDir: root,
      now: () => now,
    });
    let listed = await controller.list();
    expect(listed.packs[0]?.consent).toBe('required');

    await expect(controller.setConsent('acme.tools', true)).resolves.toEqual({ ok: true });
    const saved = JSON.parse(
      await readFile(join(root, `${MODULEPACK_GRANTS_DATA_NAME}.json`), 'utf8'),
    ) as {
      version: number;
      grants: Record<
        string,
        { permissions: PackPermission[]; version: string; grantedAt: string }
      >;
    };
    expect(saved).toEqual({
      version: 1,
      grants: {
        'acme.tools': {
          permissions: ['commands', 'settings'],
          version: '1.0.0',
          grantedAt: new Date(now).toISOString(),
        },
      },
    });
    listed = await controller.list();
    expect(listed.packs[0]?.consent).toBe('granted');
    expect(
      isModulePackExecutable(listed.packs[0] as never, saved.grants['acme.tools']),
    ).toBe(true);

    now += 1000;
    await expect(controller.setConsent('acme.tools', false)).resolves.toEqual({ ok: true });
    expect(JSON.parse(await readFile(join(root, `${MODULEPACK_GRANTS_DATA_NAME}.json`), 'utf8'))).toEqual({
      version: 1,
      grants: {},
    });
    listed = await controller.list();
    expect(listed.packs[0]?.consent).toBe('required');
  });

  it('still requires a grant when a pack declares no permissions', async () => {
    await writePack('acme.tools');
    const controller = createModulePackController({ store, packsDir: root });
    const listed = await controller.list();
    expect(listed.packs[0]?.permissions).toEqual([]);
    expect(listed.packs[0]?.consent).toBe('required');
    expect(isModulePackExecutable(listed.packs[0] as never, undefined)).toBe(false);
    await controller.setConsent('acme.tools', true);
    const granted = await controller.list();
    expect(granted.packs[0]?.consent).toBe('granted');
  });

  it('rejects consent changes for builtin, invalid and unknown packs', async () => {
    await writePack('acme.tools');
    await mkdir(join(root, 'broken.pack'), { recursive: true });
    const controller = createModulePackController({ store, packsDir: root });
    await expect(controller.setConsent('builtin', true)).resolves.toEqual({
      ok: false,
      reason: 'builtin',
    });
    await expect(controller.setConsent('Bad', true)).resolves.toEqual({
      ok: false,
      reason: 'invalid-pack-id',
    });
    await expect(controller.setConsent('missing.pack', true)).resolves.toEqual({
      ok: false,
      reason: 'unknown-pack',
    });
    await expect(controller.setConsent('broken.pack', true)).resolves.toEqual({
      ok: false,
      reason: 'unknown-pack',
    });
  });

  it('backs up corrupt grants as raw text and treats every pack as unconsented', async () => {
    await writePack('acme.tools');
    const raw = '{"version":99,"grants":{}}';
    await writeFile(join(root, `${MODULEPACK_GRANTS_DATA_NAME}.json`), raw, 'utf8');
    const controller = createModulePackController({ store, packsDir: root });
    const listed = await controller.list();
    expect(listed.warnings).toHaveLength(1);
    expect(listed.warnings[0]).toContain(MODULEPACK_GRANTS_DATA_NAME);
    expect(listed.packs[0]?.consent).toBe('required');
    expect(
      await readFile(join(root, `${MODULEPACK_GRANTS_BACKUP_DATA_NAME}.json`), 'utf8'),
    ).toBe(raw);
    expect(await readFile(join(root, `${MODULEPACK_GRANTS_DATA_NAME}.json`), 'utf8')).toBe(raw);

    await expect(controller.setConsent('acme.tools', true)).resolves.toEqual({ ok: true });
    expect(
      JSON.parse(await readFile(join(root, `${MODULEPACK_GRANTS_DATA_NAME}.json`), 'utf8')),
    ).toMatchObject({ version: 1 });
    expect(
      await readFile(join(root, `${MODULEPACK_GRANTS_BACKUP_DATA_NAME}.json`), 'utf8'),
    ).toBe(raw);
  });

  it('treats one malformed grant entry as corrupting the whole grants file', async () => {
    await writePack('acme.tools');
    const raw = JSON.stringify({
      version: 1,
      grants: {
        'acme.tools': {
          permissions: [],
          version: '1.0.0',
          grantedAt: '2027-01-01T00:00:00.000Z',
        },
        'evil.pack': { permissions: ['root-shell'], version: '1.0.0', grantedAt: 'x' },
      },
    });
    await writeFile(join(root, `${MODULEPACK_GRANTS_DATA_NAME}.json`), raw, 'utf8');
    const controller = createModulePackController({ store, packsDir: root });
    const listed = await controller.list();
    // Even the well-formed grant is dropped: partial consent is never kept.
    expect(listed.packs[0]?.consent).toBe('required');
    expect(listed.warnings).toHaveLength(1);
    expect(
      await readFile(join(root, `${MODULEPACK_GRANTS_BACKUP_DATA_NAME}.json`), 'utf8'),
    ).toBe(raw);
  });

  it('serializes concurrent consent updates through the shared queue', async () => {
    await writePack('acme.tools', 'shift+f5');
    await writePack('example.notes', 'shift+f6');
    const queue = createModulePackQueue();
    const controller = createModulePackController({ store, packsDir: root, queue });
    const results = await Promise.all([
      controller.setConsent('acme.tools', true),
      controller.setConsent('example.notes', true),
      controller.setConsent('acme.tools', false),
    ]);
    expect(results).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    const saved = JSON.parse(
      await readFile(join(root, `${MODULEPACK_GRANTS_DATA_NAME}.json`), 'utf8'),
    ) as { grants: Record<string, unknown> };
    expect(Object.keys(saved.grants)).toEqual(['example.notes']);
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
    await writeFile(
      join(root, `${MODULEPACK_GRANTS_DATA_NAME}.json`),
      JSON.stringify({
        version: 1,
        grants: {
          'acme.tools': {
            permissions: [],
            version: '1.0.0',
            grantedAt: '2027-01-01T00:00:00.000Z',
          },
        },
      }),
      'utf8',
    );
    const controller = createModulePackController({ store, packsDir: root });
    const listed = await controller.list();
    const acme = listed.packs.find((pack) => pack.dirName === 'acme.tools');
    const broken = listed.packs.find((pack) => pack.dirName === 'broken.pack');
    // Consent is recorded independently of enabled state (still revocable),
    // but a disabled pack is never executable.
    expect(acme).toMatchObject({ status: 'ok', enabled: false, consent: 'granted' });
    expect(
      isModulePackExecutable(
        acme as never,
        { permissions: [], version: '1.0.0', grantedAt: '2027-01-01T00:00:00.000Z' },
      ),
    ).toBe(false);
    expect(broken).toMatchObject({ status: 'invalid', enabled: false });
  });
});
