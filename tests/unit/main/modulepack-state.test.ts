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
  parseModulePackGrants,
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
import type { ModulePackSecret, PackPermission } from '../../../src/shared/modulepack';
import { createModulePackSecrets } from '../../../src/main/modulepack-secrets';
import type { ModulePackSecrets } from '../../../src/main/modulepack-secrets';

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
  version = '1.0.0',
  networkHosts?: string[],
  secrets?: ModulePackSecret[],
): Promise<void> {
  const dir = join(root, id);
  await mkdir(join(dir, 'modules'), { recursive: true });
  const manifest = {
    id,
    name: { ja: `${id} 日本語`, en: `${id} English` },
    version,
    apiVersion: 1,
    ...(permissions !== undefined ? { permissions } : {}),
    ...(networkHosts !== undefined ? { network: { hosts: networkHosts } } : {}),
    ...(secrets !== undefined ? { secrets } : {}),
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

/** Grants consent with the expected snapshot the dialog would have shown. */
async function grant(controller: ReturnType<typeof createModulePackController>, packId: string) {
  const listed = await controller.list();
  const pack = listed.packs.find((candidate) => candidate.manifest?.id === packId);
  return controller.setConsent(packId, true, {
    version: pack?.manifest?.version ?? '1.0.0',
    permissions: [...(pack?.permissions ?? [])],
    networkHosts: [...(pack?.manifest?.network?.hosts ?? [])].sort(),
    secrets: (pack?.manifest?.secrets ?? [])
      .map((secret) => ({ id: secret.id, hosts: [...secret.hosts].sort() }))
      .sort((a, b) => (a.id < b.id ? -1 : 1)),
  });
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

    await expect(grant(controller, 'acme.tools')).resolves.toEqual({ ok: true });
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
      version: 2,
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
      version: 2,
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
    await grant(controller, 'acme.tools');
    const granted = await controller.list();
    expect(granted.packs[0]?.consent).toBe('granted');
  });

  it('rejects consent changes for builtin, invalid and unknown packs', async () => {
    await writePack('acme.tools');
    await mkdir(join(root, 'broken.pack'), { recursive: true });
    const controller = createModulePackController({ store, packsDir: root });
    await expect(grant(controller, 'builtin')).resolves.toEqual({
      ok: false,
      reason: 'builtin',
    });
    await expect(controller.setConsent('Bad', true)).resolves.toEqual({
      ok: false,
      reason: 'invalid-pack-id',
    });
    await expect(grant(controller, 'missing.pack')).resolves.toEqual({
      ok: false,
      reason: 'unknown-pack',
    });
    await expect(grant(controller, 'broken.pack')).resolves.toEqual({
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

    await expect(grant(controller, 'acme.tools')).resolves.toEqual({ ok: true });
    expect(
      JSON.parse(await readFile(join(root, `${MODULEPACK_GRANTS_DATA_NAME}.json`), 'utf8')),
    ).toMatchObject({ version: 2 });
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
    const expected = { version: '1.0.0', permissions: [], networkHosts: [], secrets: [] };
    const results = await Promise.all([
      controller.setConsent('acme.tools', true, expected),
      controller.setConsent('example.notes', true, expected),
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

  async function writeGrants(grants: Record<string, unknown>): Promise<void> {
    await writeFile(
      join(root, `${MODULEPACK_GRANTS_DATA_NAME}.json`),
      JSON.stringify({ version: 1, grants }),
      'utf8',
    );
  }

  async function readGrants(): Promise<Record<string, unknown>> {
    const parsed = JSON.parse(
      await readFile(join(root, `${MODULEPACK_GRANTS_DATA_NAME}.json`), 'utf8'),
    ) as { grants: Record<string, unknown> };
    return parsed.grants;
  }

  const grantFor = (
    version: string,
    permissions: PackPermission[] = [],
    hosts?: string[],
    secrets?: Array<{ id: string; hosts: string[] }>,
  ) => ({
    permissions,
    ...(hosts !== undefined ? { hosts } : {}),
    ...(secrets !== undefined ? { secrets } : {}),
    version,
    grantedAt: '2027-01-01T00:00:00.000Z',
  });

  it('removes grants whose pack folder no longer exists on list', async () => {
    await writePack('acme.tools');
    await writeGrants({
      'acme.tools': grantFor('1.0.0'),
      'gone.pack': grantFor('1.0.0'),
    });
    const controller = createModulePackController({ store, packsDir: root });
    const listed = await controller.list();
    expect(listed.packs[0]?.consent).toBe('granted');
    expect(Object.keys(await readGrants())).toEqual(['acme.tools']);

    // Hand-deleting the folder and hand-placing a different build with the
    // same id must not resurrect consent.
    await rm(join(root, 'acme.tools'), { recursive: true, force: true });
    await controller.list();
    expect(await readGrants()).toEqual({});
    await writePack('acme.tools', 'shift+f5', [], '2.0.0');
    const relisted = await controller.list();
    expect(relisted.packs[0]?.consent).toBe('required');
  });

  it('keeps grants for invalid pack folders that still exist', async () => {
    await mkdir(join(root, 'broken.pack'), { recursive: true });
    await writeGrants({ 'broken.pack': grantFor('1.0.0') });
    const controller = createModulePackController({ store, packsDir: root });
    const listed = await controller.list();
    expect(listed.packs[0]).toMatchObject({ dirName: 'broken.pack', status: 'invalid' });
    expect(Object.keys(await readGrants())).toEqual(['broken.pack']);
  });

  it('does not clean up stale grants when the grants file is corrupt', async () => {
    await writePack('acme.tools');
    const raw = JSON.stringify({
      version: 1,
      grants: {
        'gone.pack': grantFor('1.0.0'),
        'evil.pack': { permissions: ['root-shell'], version: '1.0.0', grantedAt: 'x' },
      },
    });
    await writeFile(join(root, `${MODULEPACK_GRANTS_DATA_NAME}.json`), raw, 'utf8');
    const controller = createModulePackController({ store, packsDir: root });
    const listed = await controller.list();
    expect(listed.packs[0]?.consent).toBe('required');
    // Primary file untouched: cleanup must not rewrite an untrusted file.
    expect(await readFile(join(root, `${MODULEPACK_GRANTS_DATA_NAME}.json`), 'utf8')).toBe(raw);
  });

  it('does not clean up stale grants when the scan is truncated by the pack cap', async () => {
    for (let index = 0; index < 65; index += 1) {
      const name = `p${String(index).padStart(2, '0')}.pack`;
      await writePack(name, `shift+f${(index % 9) + 1}`);
    }
    // p64.pack exists on disk but is beyond the scan cap; gone.pack does not.
    await writeGrants({
      'p64.pack': grantFor('1.0.0'),
      'gone.pack': grantFor('1.0.0'),
    });
    const controller = createModulePackController({ store, packsDir: root });
    const listed = await controller.list();
    expect(listed.warnings.some((warning) => warning.includes('limit 64'))).toBe(true);
    expect(Object.keys(await readGrants()).sort()).toEqual(['gone.pack', 'p64.pack']);
  });

  it('binds consent to the exact pack version', async () => {
    await writePack('acme.tools', 'shift+f5', ['commands'], '2.0.0');
    await writeGrants({ 'acme.tools': grantFor('1.0.0', ['commands']) });
    const controller = createModulePackController({ store, packsDir: root });
    let listed = await controller.list();
    expect(listed.packs[0]?.consent).toBe('required');
    expect(
      isModulePackExecutable(listed.packs[0] as never, grantFor('1.0.0', ['commands'])),
    ).toBe(false);
    // The stale-version grant is kept (folder exists) until re-consent
    // overwrites it with the current version.
    expect(Object.keys(await readGrants())).toEqual(['acme.tools']);

    await expect(grant(controller, 'acme.tools')).resolves.toEqual({ ok: true });
    listed = await controller.list();
    expect(listed.packs[0]?.consent).toBe('granted');
    const saved = (await readGrants())['acme.tools'] as { version: string };
    expect(saved.version).toBe('2.0.0');
  });

  it('requires re-consent when a pack newly declares storage (M3c-2)', async () => {
    await writePack('acme.tools', 'shift+f5', ['commands', 'storage']);
    await writeGrants({ 'acme.tools': grantFor('1.0.0', ['commands', 'settings']) });
    const controller = createModulePackController({ store, packsDir: root });
    let listed = await controller.list();
    expect(listed.packs[0]?.consent).toBe('required');
    await expect(grant(controller, 'acme.tools')).resolves.toEqual({ ok: true });
    listed = await controller.list();
    expect(listed.packs[0]?.consent).toBe('granted');
    expect(controller.currentGrantedPermissions('acme.tools')).toContain('storage');
  });

  it('requires re-consent when a pack newly declares files (M3c-5)', async () => {
    await writePack('acme.tools', 'shift+f5', ['commands', 'files']);
    await writeGrants({ 'acme.tools': grantFor('1.0.0', ['commands', 'settings']) });
    const controller = createModulePackController({ store, packsDir: root });
    let listed = await controller.list();
    expect(listed.packs[0]?.consent).toBe('required');
    expect(controller.currentGrantedPermissions('acme.tools')).not.toContain('files');
    await expect(grant(controller, 'acme.tools')).resolves.toEqual({ ok: true });
    listed = await controller.list();
    expect(listed.packs[0]?.consent).toBe('granted');
    expect(controller.currentGrantedPermissions('acme.tools')).toContain('files');
  });

  it('unloads live only on disable/revoke, not on enable/grant (M3c-1)', async () => {
    await writePack('acme.tools', 'shift+f5', ['commands', 'settings']);
    const events: unknown[] = [];
    const controller = createModulePackController({
      store,
      packsDir: root,
      onUnload: (event) => events.push(event),
    });
    await controller.list();
    expect(controller.currentGrantedPermissions('acme.tools')).toEqual([]);

    await expect(grant(controller, 'acme.tools')).resolves.toEqual({ ok: true });
    expect(events).toEqual([]);
    expect(controller.currentGrantedPermissions('acme.tools')).toEqual([
      'commands',
      'settings',
    ]);

    await expect(controller.setEnabled('acme.tools', true)).resolves.toEqual({ ok: true });
    expect(events).toEqual([]);

    await expect(controller.setEnabled('acme.tools', false)).resolves.toEqual({ ok: true });
    expect(events).toEqual([{ packId: 'acme.tools', reason: 'disabled' }]);
    // Disabling does not revoke the grant itself.
    expect(controller.currentGrantedPermissions('acme.tools')).toEqual([
      'commands',
      'settings',
    ]);

    await expect(controller.setConsent('acme.tools', false)).resolves.toEqual({ ok: true });
    expect(events).toEqual([
      { packId: 'acme.tools', reason: 'disabled' },
      { packId: 'acme.tools', reason: 'revoked' },
    ]);
    expect(controller.currentGrantedPermissions('acme.tools')).toEqual([]);
    expect(controller.currentGrantedPermissions('unknown.pack')).toEqual([]);
    expect(controller.currentGrantedPermissions('../escape')).toEqual([]);
  });

  it('does not unload when the disable/revoke write fails (M3c-1)', async () => {
    await writePack('acme.tools', 'shift+f5', ['commands']);
    const events: unknown[] = [];
    let failWrites = false;
    const flakyStore = {
      load: (name: string) => store.load(name),
      save: async (name: string, text: string) => {
        if (failWrites) throw new Error('injected write failure');
        return store.save(name, text);
      },
    };
    const controller = createModulePackController({
      store: flakyStore,
      packsDir: root,
      onUnload: (event) => events.push(event),
    });
    await controller.list();
    await expect(grant(controller, 'acme.tools')).resolves.toEqual({ ok: true });

    failWrites = true;
    await expect(controller.setEnabled('acme.tools', false)).resolves.toEqual({
      ok: false,
      reason: 'write-failed',
    });
    await expect(controller.setConsent('acme.tools', false)).resolves.toEqual({
      ok: false,
      reason: 'write-failed',
    });
    expect(events).toEqual([]);
    // The grant is still in force because the revoke never persisted.
    expect(controller.currentGrantedPermissions('acme.tools')).toEqual(['commands']);
  });

  it('records granted network hosts sorted and exposes them (M3c-3)', async () => {
    await writePack('acme.tools', 'shift+f5', ['network'], '1.0.0', [
      'b.example.com',
      'a.example.com',
    ]);
    const controller = createModulePackController({ store, packsDir: root });
    let listed = await controller.list();
    expect(listed.packs[0]?.consent).toBe('required');
    expect(controller.currentGrantedHosts('acme.tools')).toEqual([]);

    await expect(grant(controller, 'acme.tools')).resolves.toEqual({ ok: true });
    listed = await controller.list();
    expect(listed.packs[0]?.consent).toBe('granted');
    expect(controller.currentGrantedHosts('acme.tools')).toEqual([
      'a.example.com',
      'b.example.com',
    ]);
    const saved = (await readGrants())['acme.tools'] as { hosts?: string[] };
    expect(saved.hosts).toEqual(['a.example.com', 'b.example.com']);

    await expect(controller.setConsent('acme.tools', false)).resolves.toEqual({ ok: true });
    expect(controller.currentGrantedHosts('acme.tools')).toEqual([]);
    expect(controller.currentGrantedHosts('../escape')).toEqual([]);
  });

  it('requires re-consent when declared hosts grow, not when they shrink (M3c-3)', async () => {
    await writePack('acme.tools', 'shift+f5', ['network'], '1.0.0', [
      'a.example.com',
      'b.example.com',
    ]);
    await writeGrants({
      'acme.tools': grantFor('1.0.0', ['network'], ['a.example.com']),
    });
    const controller = createModulePackController({ store, packsDir: root });
    let listed = await controller.list();
    // Hand-editing the manifest to add a host must not widen the grant.
    expect(listed.packs[0]?.consent).toBe('required');
    expect(
      isModulePackExecutable(
        listed.packs[0] as never,
        grantFor('1.0.0', ['network'], ['a.example.com']),
      ),
    ).toBe(false);

    // Shrinking the declaration stays within the granted hosts.
    await writePack('acme.tools', 'shift+f5', ['network'], '1.0.0', ['a.example.com']);
    await writeGrants({
      'acme.tools': grantFor('1.0.0', ['network'], ['a.example.com', 'b.example.com']),
    });
    listed = await controller.list();
    expect(listed.packs[0]?.consent).toBe('granted');
    expect(
      isModulePackExecutable(
        listed.packs[0] as never,
        grantFor('1.0.0', ['network'], ['a.example.com', 'b.example.com']),
      ),
    ).toBe(true);
  });

  it('treats inconsistent grant hosts as corrupt (M3c-3)', () => {
    const file = (grant: unknown): string =>
      JSON.stringify({ version: 1, grants: { 'acme.tools': grant } });
    // Existing files without hosts stay valid.
    expect(parseModulePackGrants(file(grantFor('1.0.0', ['commands']))).corrupt).toBe(false);
    expect(
      parseModulePackGrants(file(grantFor('1.0.0', ['network'], ['a.example.com']))).corrupt,
    ).toBe(false);
    for (const grant of [
      grantFor('1.0.0', ['network']), // network without hosts
      grantFor('1.0.0', ['network'], []), // empty hosts
      grantFor('1.0.0', ['commands'], ['a.example.com']), // hosts without network
      grantFor('1.0.0', ['network'], ['b.example.com', 'a.example.com']), // unsorted
      grantFor('1.0.0', ['network'], ['a.example.com', 'a.example.com']), // duplicate
      grantFor('1.0.0', ['network'], ['*.example.com']), // invalid host
      grantFor('1.0.0', ['network'], ['API.example.com']), // uppercase
    ]) {
      expect(parseModulePackGrants(file(grant)).corrupt).toBe(true);
    }
  });
  it('records consent only when the pack still matches the dialog (M3c-4 A0)', async () => {
    await writePack('acme.tools', 'shift+f5', ['network'], '1.0.0', ['a.example.com']);
    const controller = createModulePackController({ store, packsDir: root });
    await controller.list();
    const shown = {
      version: '1.0.0',
      permissions: ['network'] as PackPermission[],
      networkHosts: ['a.example.com'],
      secrets: [],
    };
    // Host added after the dialog was shown.
    await writePack('acme.tools', 'shift+f5', ['network'], '1.0.0', [
      'a.example.com',
      'b.example.com',
    ]);
    await expect(controller.setConsent('acme.tools', true, shown)).resolves.toEqual({
      ok: false,
      reason: 'changed',
    });
    expect(controller.currentGrantedHosts('acme.tools')).toEqual([]);
    // Permission changed.
    await writePack('acme.tools', 'shift+f5', ['network', 'storage'], '1.0.0', [
      'a.example.com',
    ]);
    await expect(controller.setConsent('acme.tools', true, shown)).resolves.toEqual({
      ok: false,
      reason: 'changed',
    });
    // Version changed.
    await writePack('acme.tools', 'shift+f5', ['network'], '1.0.1', ['a.example.com']);
    await expect(controller.setConsent('acme.tools', true, shown)).resolves.toEqual({
      ok: false,
      reason: 'changed',
    });
    expect(controller.currentGrantedHosts('acme.tools')).toEqual([]);
    // Missing expected never records.
    await expect(controller.setConsent('acme.tools', true)).resolves.toEqual({
      ok: false,
      reason: 'changed',
    });
    // Exact match records the scanned values.
    await expect(
      controller.setConsent('acme.tools', true, { ...shown, version: '1.0.1' }),
    ).resolves.toEqual({ ok: true });
    expect(controller.currentGrantedHosts('acme.tools')).toEqual(['a.example.com']);
    // Revoke needs no expected.
    await expect(controller.setConsent('acme.tools', false)).resolves.toEqual({ ok: true });
    expect(controller.currentGrantedHosts('acme.tools')).toEqual([]);
  });

  const SECRET_DECL = [
    { id: 'api_key', label: { ja: 'APIキー', en: 'API key' }, hosts: ['a.example.com'] },
  ];

  function controllerWithSecrets() {
    const queue = createModulePackQueue();
    const secrets = createModulePackSecrets({
      store,
      queue,
      isAppReady: () => true,
      platform: 'win32',
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value) => Buffer.from(`cipher:${value}`),
        decryptString: (encrypted) =>
          Buffer.from(encrypted)
            .toString('utf8')
            .replace(/^cipher:/, ''),
      },
      warn: () => {},
    });
    const controller = createModulePackController({
      store,
      packsDir: root,
      queue,
      secrets,
    });
    return { controller, secrets };
  }

  /** Fake secret store whose pack deletion can be made to fail. */
  function fakeSecrets(deletePackSecrets: ModulePackSecrets['deletePackSecretsWithinExclusive']) {
    const secrets: ModulePackSecrets = {
      isAvailable: () => true,
      protection: () => 'os-protected',
      statusWithinExclusive: async () => ({
        ok: true,
        protection: 'os-protected',
        platform: 'win32',
        secrets: [],
      }),
      setWithinExclusive: async () => ({ ok: true }),
      clearWithinExclusive: async () => ({ ok: true }),
      deletePackSecretsWithinExclusive: deletePackSecrets,
      pruneWithinExclusive: async () => ({ ok: true }),
      snapshotWithinExclusive: async () => null,
      restoreWithinExclusive: async () => ({ ok: true }),
      resolve: async () => null,
      has: async () => false,
    };
    return secrets;
  }

  it('keeps a stale grant when secret deletion fails and retries on the next scan (M4a-1)', async () => {
    await writePack('acme.tools');
    await writeGrants({
      'acme.tools': grantFor('1.0.0'),
      'gone.pack': grantFor('1.0.0'),
    });
    let failDelete = true;
    const deleted: string[] = [];
    const secrets = fakeSecrets(async (packId) => {
      if (failDelete) return { ok: false, reason: 'write-failed' };
      deleted.push(packId);
      return { ok: true };
    });
    const controller = createModulePackController({ store, packsDir: root, secrets });
    const first = await controller.list();
    // The grant survives so the deletion is retried, and a warning is shown.
    expect(Object.keys(await readGrants()).sort()).toEqual(['acme.tools', 'gone.pack']);
    expect(
      first.warnings.some((warning) =>
        warning.includes('could not remove stored secrets for a removed module pack'),
      ),
    ).toBe(true);
    failDelete = false;
    const second = await controller.list();
    expect(deleted).toEqual(['gone.pack']);
    expect(Object.keys(await readGrants())).toEqual(['acme.tools']);
    expect(
      second.warnings.some((warning) => warning.includes('could not remove stored secrets')),
    ).toBe(false);
  });

  it('keeps consent when secret deletion fails on revoke (M4a-1)', async () => {
    await writePack(
      'acme.tools',
      'shift+f5',
      ['network', 'secrets'],
      '1.0.0',
      ['a.example.com'],
      SECRET_DECL,
    );
    await writeGrants({
      'acme.tools': grantFor(
        '1.0.0',
        ['network', 'secrets'],
        ['a.example.com'],
        [{ id: 'api_key', hosts: ['a.example.com'] }],
      ),
    });
    const secrets = fakeSecrets(async () => ({ ok: false, reason: 'write-failed' }));
    const controller = createModulePackController({ store, packsDir: root, secrets });
    await controller.list();
    await expect(controller.setConsent('acme.tools', false)).resolves.toEqual({
      ok: false,
      reason: 'write-failed',
    });
    // Consent is intact and the revoke can be retried.
    expect(Object.keys(await readGrants())).toEqual(['acme.tools']);
    expect(controller.currentGrantedSecrets('acme.tools')).toEqual([
      { id: 'api_key', hosts: ['a.example.com'] },
    ]);
  });

  it('treats inconsistent grant secrets as corrupt (M4a-1)', () => {
    const file = (grant: unknown): string =>
      JSON.stringify({ version: 1, grants: { 'acme.tools': grant } });
    const valid = grantFor(
      '1.0.0',
      ['network', 'secrets'],
      ['a.example.com'],
      [{ id: 'api_key', hosts: ['a.example.com'] }],
    );
    expect(parseModulePackGrants(file(valid)).corrupt).toBe(false);
    for (const grant of [
      grantFor('1.0.0', ['network', 'secrets'], ['a.example.com']), // secrets missing
      grantFor('1.0.0', ['network', 'secrets'], ['a.example.com'], []), // empty
      grantFor(
        '1.0.0',
        ['network'],
        ['a.example.com'],
        [{ id: 'api_key', hosts: ['a.example.com'] }],
      ), // secrets without permission
      grantFor('1.0.0', ['secrets'], undefined, [{ id: 'api_key', hosts: ['a.example.com'] }]), // secrets without network/hosts
      grantFor(
        '1.0.0',
        ['network', 'secrets'],
        ['a.example.com'],
        [{ id: 'api_key', hosts: ['b.example.com'] }],
      ), // host outside granted hosts
      grantFor(
        '1.0.0',
        ['network', 'secrets'],
        ['a.example.com', 'b.example.com'],
        [
          { id: 'b_key', hosts: ['a.example.com'] },
          { id: 'a_key', hosts: ['a.example.com'] },
        ],
      ), // ids unsorted
      grantFor(
        '1.0.0',
        ['network', 'secrets'],
        ['a.example.com', 'b.example.com'],
        [{ id: 'api_key', hosts: ['b.example.com', 'a.example.com'] }],
      ), // hosts unsorted
      grantFor(
        '1.0.0',
        ['network', 'secrets'],
        ['a.example.com'],
        [
          { id: 'api_key', hosts: ['a.example.com'] },
          { id: 'api_key', hosts: ['a.example.com'] },
        ],
      ), // duplicate id
      grantFor(
        '1.0.0',
        ['network', 'secrets'],
        ['a.example.com'],
        [{ id: 'Bad Id', hosts: ['a.example.com'] }],
      ),
    ]) {
      expect(parseModulePackGrants(file(grant)).corrupt).toBe(true);
    }
  });

  it('records declared secrets in the grant and detects expected mismatch as changed (M4a-1)', async () => {
    await writePack(
      'acme.tools',
      'shift+f5',
      ['network', 'secrets'],
      '1.0.0',
      ['a.example.com', 'b.example.com'],
      SECRET_DECL,
    );
    const { controller } = controllerWithSecrets();
    await controller.list();
    const shown = {
      version: '1.0.0',
      permissions: ['network', 'secrets'] as PackPermission[],
      networkHosts: ['a.example.com', 'b.example.com'],
      secrets: [{ id: 'api_key', hosts: ['a.example.com', 'b.example.com'] }],
    };
    // Dialog showed wider secret hosts than the manifest now declares.
    await expect(controller.setConsent('acme.tools', true, shown)).resolves.toEqual({
      ok: false,
      reason: 'changed',
    });
    expect(controller.currentGrantedSecrets('acme.tools')).toEqual([]);
    await expect(
      controller.setConsent('acme.tools', true, {
        ...shown,
        secrets: [{ id: 'api_key', hosts: ['a.example.com'] }],
      }),
    ).resolves.toEqual({ ok: true });
    expect(controller.currentGrantedSecrets('acme.tools')).toEqual([
      { id: 'api_key', hosts: ['a.example.com'] },
    ]);
    const saved = (await readGrants())['acme.tools'] as Record<string, unknown>;
    expect(saved.secrets).toEqual([{ id: 'api_key', hosts: ['a.example.com'] }]);
    expect(saved.hosts).toEqual(['a.example.com', 'b.example.com']);
  });

  it('requires re-consent when a secret is added or its hosts widen, not on shrink (M4a-1)', async () => {
    await writeGrants({
      'acme.tools': grantFor(
        '1.0.0',
        ['network', 'secrets'],
        ['a.example.com', 'b.example.com'],
        [{ id: 'api_key', hosts: ['a.example.com'] }],
      ),
    });
    const { controller } = controllerWithSecrets();
    // Widened secret hosts.
    await writePack(
      'acme.tools',
      'shift+f5',
      ['network', 'secrets'],
      '1.0.0',
      ['a.example.com', 'b.example.com'],
      [{ ...SECRET_DECL[0], hosts: ['a.example.com', 'b.example.com'] }] as never,
    );
    expect((await controller.list()).packs[0]?.consent).toBe('required');
    // Added secret.
    await writePack(
      'acme.tools',
      'shift+f5',
      ['network', 'secrets'],
      '1.0.0',
      ['a.example.com', 'b.example.com'],
      [...SECRET_DECL, { id: 'other_key', label: { ja: 'B', en: 'B' }, hosts: ['b.example.com'] }],
    );
    expect((await controller.list()).packs[0]?.consent).toBe('required');
    // Same declaration as granted.
    await writePack(
      'acme.tools',
      'shift+f5',
      ['network', 'secrets'],
      '1.0.0',
      ['a.example.com', 'b.example.com'],
      SECRET_DECL,
    );
    expect((await controller.list()).packs[0]?.consent).toBe('granted');
  });

  it('authorizes secret operations from its own scan and never returns values (M4a-1)', async () => {
    await writePack(
      'acme.tools',
      'shift+f5',
      ['network', 'secrets'],
      '1.0.0',
      ['a.example.com'],
      SECRET_DECL,
    );
    const { controller } = controllerWithSecrets();
    await controller.list();
    // Not consented yet.
    await expect(controller.secretStatus('acme.tools')).resolves.toEqual({
      ok: false,
      reason: 'permission-denied',
    });
    await expect(controller.secretSet('acme.tools', 'api_key', 'sk-1')).resolves.toEqual({
      ok: false,
      reason: 'permission-denied',
    });
    // Deletion only needs a valid pack declaring the id, even unconsented.
    await expect(controller.secretClear('acme.tools', 'api_key')).resolves.toEqual({
      ok: true,
    });
    await expect(controller.secretClear('acme.tools', 'other_key')).resolves.toEqual({
      ok: false,
      reason: 'unknown-secret',
    });
    await expect(grant(controller, 'acme.tools')).resolves.toEqual({ ok: true });
    // Undeclared id is rejected even though the pack is granted.
    await expect(controller.secretSet('acme.tools', 'other_key', 'sk-1')).resolves.toEqual({
      ok: false,
      reason: 'unknown-secret',
    });
    await expect(controller.secretClear('acme.tools', 'other_key')).resolves.toEqual({
      ok: false,
      reason: 'unknown-secret',
    });
    await expect(controller.secretSet('acme.tools', 'api_key', 'sk-1')).resolves.toEqual({
      ok: true,
      platform: 'win32',
      protection: 'os-protected',
    });
    // Main rejects control characters even if a renderer sends them.
    await expect(
      controller.secretSet('acme.tools', 'api_key', 'sk-\u0001x'),
    ).resolves.toEqual({ ok: false, reason: 'invalid-params' });
    const status = await controller.secretStatus('acme.tools');
    expect(status).toEqual({
      ok: true,
      platform: 'win32',
      protection: 'os-protected',
      secrets: [{ id: 'api_key', set: true, broken: false }],
    });
    expect(JSON.stringify(status)).not.toContain('sk-1');
    // Disabled packs cannot read status or set values, but deletion of a
    // stored secret stays possible.
    await controller.setEnabled('acme.tools', false);
    await expect(controller.secretStatus('acme.tools')).resolves.toEqual({
      ok: false,
      reason: 'permission-denied',
    });
    await expect(controller.secretSet('acme.tools', 'api_key', 'sk-2')).resolves.toEqual({
      ok: false,
      reason: 'permission-denied',
    });
    await expect(controller.secretClear('acme.tools', 'api_key')).resolves.toEqual({
      ok: true,
    });
    await controller.setEnabled('acme.tools', true);
    await expect(controller.secretStatus('acme.tools')).resolves.toEqual({
      ok: true,
      platform: 'win32',
      protection: 'os-protected',
      secrets: [{ id: 'api_key', set: false, broken: false }],
    });
    await expect(controller.secretStatus('missing.pack')).resolves.toEqual({
      ok: false,
      reason: 'unknown-pack',
    });
  });

  it('deletes stored secrets on consent revoke and prunes on re-grant (M4a-1)', async () => {
    await writePack(
      'acme.tools',
      'shift+f5',
      ['network', 'secrets'],
      '1.0.0',
      ['a.example.com', 'b.example.com'],
      [
        { id: 'api_key', label: { ja: 'A', en: 'A' }, hosts: ['a.example.com', 'b.example.com'] },
        { id: 'other_key', label: { ja: 'B', en: 'B' }, hosts: ['b.example.com'] },
      ],
    );
    const { controller, secrets } = controllerWithSecrets();
    await controller.list();
    // Orphan value from before any grant must not survive the first grant.
    await secrets.setWithinExclusive('acme.tools', 'api_key', 'orphan');
    await expect(grant(controller, 'acme.tools')).resolves.toEqual({ ok: true });
    await expect(secrets.resolve('acme.tools', 'api_key')).resolves.toBeNull();

    await controller.secretSet('acme.tools', 'api_key', 'sk-1');
    await controller.secretSet('acme.tools', 'other_key', 'sk-2');
    // Declaration narrows api_key and drops other_key; re-grant prunes both.
    await writePack(
      'acme.tools',
      'shift+f5',
      ['network', 'secrets'],
      '1.0.0',
      ['a.example.com', 'b.example.com'],
      [{ id: 'api_key', label: { ja: 'A', en: 'A' }, hosts: ['a.example.com'] }],
    );
    await expect(grant(controller, 'acme.tools')).resolves.toEqual({ ok: true });
    await expect(secrets.resolve('acme.tools', 'api_key')).resolves.toBeNull();
    await expect(secrets.resolve('acme.tools', 'other_key')).resolves.toBeNull();

    // Widening keeps the value (consent covers the wider hosts).
    await controller.secretSet('acme.tools', 'api_key', 'sk-3');
    await writePack(
      'acme.tools',
      'shift+f5',
      ['network', 'secrets'],
      '1.0.0',
      ['a.example.com', 'b.example.com'],
      [
        {
          id: 'api_key',
          label: { ja: 'A', en: 'A' },
          hosts: ['a.example.com', 'b.example.com'],
        },
      ],
    );
    await expect(grant(controller, 'acme.tools')).resolves.toEqual({ ok: true });
    await expect(secrets.resolve('acme.tools', 'api_key')).resolves.toBe('sk-3');

    // Revoke deletes everything.
    await expect(controller.setConsent('acme.tools', false)).resolves.toEqual({ ok: true });
    await expect(secrets.resolve('acme.tools', 'api_key')).resolves.toBeNull();
    await expect(secrets.snapshotWithinExclusive('acme.tools')).resolves.toBeNull();
  });
});

describe('per-module grant caps (D6, grants v2)', () => {
  async function writeTwoModulePack(
    permissions: PackPermission[] = ['commands', 'storage', 'network'],
    version = '1.0.0',
  ): Promise<void> {
    const dir = join(root, 'acme.tools');
    await mkdir(join(dir, 'modules'), { recursive: true });
    const manifest = {
      id: 'acme.tools',
      name: { ja: 'x', en: 'x' },
      version,
      apiVersion: 1,
      permissions,
      ...(permissions.includes('network') ? { network: { hosts: ['api.example.com'] } } : {}),
      modules: [
        { id: 'panel', title: { ja: 'x', en: 'x' }, entry: 'modules/panel.js' },
        {
          id: 'quiet',
          title: { ja: 'x', en: 'x' },
          entry: 'modules/quiet.js',
          permissions: permissions.filter((permission) => permission !== 'commands'),
        },
      ],
    };
    await writeFile(join(dir, 'modulepack.json'), JSON.stringify(manifest), 'utf8');
    await writeFile(join(dir, 'modules', 'panel.js'), ENTRY, 'utf8');
    await writeFile(join(dir, 'modules', 'quiet.js'), ENTRY, 'utf8');
  }

  async function grantsFile(): Promise<{
    version: number;
    grants: Record<string, Record<string, unknown>>;
  }> {
    return JSON.parse(
      await readFile(join(root, `${MODULEPACK_GRANTS_DATA_NAME}.json`), 'utf8'),
    ) as { version: number; grants: Record<string, Record<string, unknown>> };
  }

  it('migrates a v1 grants file to v2 in memory and writes v2', async () => {
    await writeTwoModulePack();
    await writeFile(
      join(root, `${MODULEPACK_GRANTS_DATA_NAME}.json`),
      JSON.stringify({
        version: 1,
        grants: {
          'acme.tools': {
            permissions: ['commands', 'storage', 'network'],
            hosts: ['api.example.com'],
            version: '1.0.0',
            grantedAt: '2027-01-01T00:00:00.000Z',
          },
        },
      }),
      'utf8',
    );
    const parsed = parseModulePackGrants(
      await readFile(join(root, `${MODULEPACK_GRANTS_DATA_NAME}.json`), 'utf8'),
    );
    expect(parsed.corrupt).toBe(false);
    expect(parsed.state.version).toBe(2);
    expect(parsed.state.grants['acme.tools']?.modules).toBeUndefined();

    const controller = createModulePackController({ store, packsDir: root });
    const listed = await controller.list();
    expect(listed.packs[0]?.consent).toBe('granted');
    expect(listed.packs[0]?.moduleGrants).toBeUndefined();
    // No cap: the module ceiling is the whole pack grant.
    expect(controller.currentModuleGrantedPermissions('acme.tools', 'panel')).toEqual([
      'commands',
      'storage',
      'network',
    ]);

    await expect(
      controller.setModulePermissions('acme.tools', 'quiet', ['storage']),
    ).resolves.toEqual({ ok: true });
    const saved = await grantsFile();
    expect(saved.version).toBe(2);
    expect(saved.grants['acme.tools']?.['modules']).toEqual({ quiet: ['storage'] });
  });

  it('sets, reads and clears caps; empty means none, null restores inheritance', async () => {
    await writeTwoModulePack();
    const controller = createModulePackController({ store, packsDir: root });
    await grant(controller, 'acme.tools');

    await expect(
      controller.setModulePermissions('acme.tools', 'panel', ['network', 'storage']),
    ).resolves.toEqual({ ok: true });
    // Stored in canonical permission order.
    expect(controller.currentModuleGrantedPermissions('acme.tools', 'panel')).toEqual([
      'storage',
      'network',
    ]);
    expect(controller.currentModuleGrantedPermissions('acme.tools', 'quiet')).toEqual([
      'commands',
      'storage',
      'network',
    ]);
    let listed = await controller.list();
    expect(listed.packs[0]?.moduleGrants).toEqual({ panel: ['storage', 'network'] });
    // Pack consent display is unchanged by caps.
    expect(listed.packs[0]?.consent).toBe('granted');

    await expect(controller.setModulePermissions('acme.tools', 'panel', [])).resolves.toEqual({
      ok: true,
    });
    expect(controller.currentModuleGrantedPermissions('acme.tools', 'panel')).toEqual([]);
    listed = await controller.list();
    expect(listed.packs[0]?.moduleGrants).toEqual({ panel: [] });
    expect(listed.packs[0]?.consent).toBe('granted');

    await expect(controller.setModulePermissions('acme.tools', 'panel', null)).resolves.toEqual({
      ok: true,
    });
    expect(controller.currentModuleGrantedPermissions('acme.tools', 'panel')).toEqual([
      'commands',
      'storage',
      'network',
    ]);
    listed = await controller.list();
    expect(listed.packs[0]?.moduleGrants).toBeUndefined();
    expect((await grantsFile()).grants['acme.tools']).not.toHaveProperty('modules');
  });

  it('rejects unknown modules, ungranted permissions and missing grants', async () => {
    await writeTwoModulePack(['commands', 'storage']);
    const controller = createModulePackController({ store, packsDir: root });

    // No grant yet: a cap cannot be recorded without pack consent.
    await expect(
      controller.setModulePermissions('acme.tools', 'panel', ['storage']),
    ).resolves.toEqual({ ok: false, reason: 'not-granted' });
    // Clearing is idempotent without a grant.
    await expect(controller.setModulePermissions('acme.tools', 'panel', null)).resolves.toEqual({
      ok: true,
    });

    await grant(controller, 'acme.tools');
    await expect(
      controller.setModulePermissions('acme.tools', 'nope', ['storage']),
    ).resolves.toEqual({ ok: false, reason: 'unknown-module' });
    await expect(
      controller.setModulePermissions('acme.tools', 'Bad Id', ['storage']),
    ).resolves.toEqual({ ok: false, reason: 'invalid-module-id' });
    // Beyond the pack grant: rejected, never silently truncated.
    await expect(
      controller.setModulePermissions('acme.tools', 'panel', ['storage', 'network']),
    ).resolves.toEqual({ ok: false, reason: 'permission-not-granted' });
    await expect(
      controller.setModulePermissions('acme.tools', 'panel', ['storage', 'storage']),
    ).resolves.toEqual({ ok: false, reason: 'invalid-permission' });
    await expect(controller.setModulePermissions('builtin', 'panel', ['storage'])).resolves.toEqual(
      { ok: false, reason: 'builtin' },
    );
    await expect(
      controller.setModulePermissions('missing.pack', 'panel', ['storage']),
    ).resolves.toEqual({ ok: false, reason: 'unknown-pack' });
    // Nothing was recorded by the rejected calls.
    expect((await grantsFile()).grants['acme.tools']).not.toHaveProperty('modules');
    expect(controller.currentModuleGrantedPermissions('../escape', 'panel')).toEqual([]);
    expect(controller.currentModuleGrantedPermissions('acme.tools', 'Bad Id')).toEqual([]);
  });

  it('reflects hand-edited caps on the next list', async () => {
    await writeTwoModulePack();
    const controller = createModulePackController({ store, packsDir: root });
    await grant(controller, 'acme.tools');
    const saved = await grantsFile();
    const grantEntry = saved.grants['acme.tools'] as Record<string, unknown>;
    grantEntry['modules'] = { panel: [], quiet: ['network'] };
    await writeFile(
      join(root, `${MODULEPACK_GRANTS_DATA_NAME}.json`),
      JSON.stringify(saved),
      'utf8',
    );
    const listed = await controller.list();
    expect(listed.warnings).toEqual([]);
    expect(listed.packs[0]?.consent).toBe('granted');
    expect(listed.packs[0]?.moduleGrants).toEqual({ panel: [], quiet: ['network'] });
    expect(controller.currentModuleGrantedPermissions('acme.tools', 'panel')).toEqual([]);
    expect(controller.currentModuleGrantedPermissions('acme.tools', 'quiet')).toEqual(['network']);
  });

  it('treats malformed modules as corrupting the whole grants file', () => {
    const base = {
      permissions: ['commands', 'storage'],
      version: '1.0.0',
      grantedAt: '2027-01-01T00:00:00.000Z',
    };
    const file = (version: number, modules: unknown): string =>
      JSON.stringify({
        version,
        grants: { 'acme.tools': { ...base, modules } },
      });
    expect(parseModulePackGrants(file(2, { panel: ['storage'] })).corrupt).toBe(false);
    expect(parseModulePackGrants(file(2, { panel: [] })).corrupt).toBe(false);
    for (const [version, modules] of [
      [1, { panel: ['storage'] }], // modules is a v2 field
      [2, {}], // empty: omit the field instead
      [2, []], // not an object
      [2, { 'Bad Id': ['storage'] }], // invalid module id
      [2, { panel: 'storage' }], // not an array
      [2, { panel: ['root-shell'] }], // unknown permission
      [2, { panel: ['storage', 'storage'] }], // duplicate
      [2, { panel: ['network'] }], // beyond the pack grant
    ] as Array<[number, unknown]>) {
      expect(parseModulePackGrants(file(version, modules)).corrupt).toBe(true);
    }
  });

  it('keeps caps across re-grant, pruned to the new pack grant', async () => {
    await writeTwoModulePack();
    const controller = createModulePackController({ store, packsDir: root });
    await grant(controller, 'acme.tools');
    await controller.setModulePermissions('acme.tools', 'panel', ['storage', 'network']);
    await controller.setModulePermissions('acme.tools', 'quiet', ['network']);

    // New version drops network; re-consent keeps the restriction intent.
    await writeTwoModulePack(['commands', 'storage'], '1.1.0');
    await expect(grant(controller, 'acme.tools')).resolves.toEqual({ ok: true });
    const listed = await controller.list();
    expect(listed.packs[0]?.consent).toBe('granted');
    expect(listed.packs[0]?.moduleGrants).toEqual({ panel: ['storage'], quiet: [] });
    expect(parseModulePackGrants(JSON.stringify(await grantsFile())).corrupt).toBe(false);

    // Revoke removes the whole grant including caps.
    await expect(controller.setConsent('acme.tools', false)).resolves.toEqual({ ok: true });
    expect(controller.currentModuleGrantedPermissions('acme.tools', 'panel')).toEqual([]);
    expect((await grantsFile()).grants).toEqual({});
  });

  it('snapshots and restores caps exactly for installer rollback', async () => {
    await writeTwoModulePack();
    const controller = createModulePackController({ store, packsDir: root });
    await grant(controller, 'acme.tools');
    await controller.setModulePermissions('acme.tools', 'quiet', []);
    const snapshot = await controller.snapshotGrantWithinExclusive('acme.tools');
    expect(snapshot?.modules).toEqual({ quiet: [] });

    await controller.clearGrantWithinExclusive('acme.tools');
    await expect(controller.restoreGrantWithinExclusive('acme.tools', snapshot)).resolves.toEqual({
      ok: true,
    });
    const listed = await controller.list();
    expect(listed.packs[0]?.moduleGrants).toEqual({ quiet: [] });
    expect(controller.currentModuleGrantedPermissions('acme.tools', 'quiet')).toEqual([]);
  });
});
