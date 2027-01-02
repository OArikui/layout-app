// @vitest-environment node
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildModulePackCsp,
  createModulePackRegistry,
  handleModulePackRequest,
  MODULEPACK_PROTOCOL_SCHEME,
} from '../../../src/main/modulepack-protocol';
import type { ModulePackLoadResult } from '../../../src/shared/modulepack-loader';
import type { ModulePackManifest, PackPermission } from '../../../src/shared/modulepack';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'layoutapp-modulepack-protocol-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

function manifestFor(id: string): ModulePackManifest {
  return {
    id,
    name: { ja: `${id} 日本語`, en: `${id} English` },
    version: '1.0.0',
    apiVersion: 1,
    modules: [
      {
        id: 'scratchpad',
        title: { ja: 'スクラッチパッド', en: 'Scratchpad' },
        entry: 'modules/scratchpad.js',
      },
    ],
    assets: ['assets/icon.png', 'assets/style.css'],
  };
}

async function writePack(id: string): Promise<void> {
  const dir = join(root, id);
  await mkdir(join(dir, 'modules'), { recursive: true });
  await mkdir(join(dir, 'assets'), { recursive: true });
  await writeFile(join(dir, 'modules', 'scratchpad.js'), 'export const fixture = true;\n', 'utf8');
  await writeFile(join(dir, 'assets', 'icon.png'), 'fixture-png');
  await writeFile(join(dir, 'assets', 'style.css'), 'body { color: red; }\n', 'utf8');
}

function loadResult(
  id: string,
  overrides: Partial<ModulePackLoadResult> = {},
): ModulePackLoadResult {
  return {
    dirName: id,
    enabled: true,
    consent: 'granted',
    servedThisLaunch: true,
    status: 'ok',
    manifest: manifestFor(id),
    permissions: [],
    assetCount: 2,
    errors: [],
    warnings: [],
    ...overrides,
  };
}

const TOKEN = 'testtoken0123456789abcdef';

function makeRegistry(...packs: ModulePackLoadResult[]) {
  return createModulePackRegistry(packs, root, undefined, { token: () => TOKEN });
}

describe('lmpack protocol', () => {

  it('snapshots declared secrets for injection and drops them on revoke (M4a-2)', async () => {
    await writePack('acme.secrets');
    const manifest = manifestFor('acme.secrets');
    manifest.permissions = ['network', 'secrets'];
    manifest.network = { hosts: ['api.example.com', 'other.example.com'] };
    manifest.secrets = [
      {
        id: 'api_key',
        label: { ja: 'APIキー', en: 'API key' },
        hosts: ['other.example.com', 'api.example.com'],
      },
    ];
    const registry = makeRegistry(
      loadResult('acme.secrets', { manifest, permissions: ['network', 'secrets'] }),
    );
    // Normalized {id, hosts} only: no label, no value.
    expect(registry.declaredSecrets('acme.secrets')).toEqual([
      { id: 'api_key', hosts: ['api.example.com', 'other.example.com'] },
    ]);
    expect(registry.declaredSecrets('acme.missing')).toEqual([]);
    registry.revoke('acme.secrets');
    expect(registry.declaredSecrets('acme.secrets')).toEqual([]);
  });

  it('snapshots per-module declared permissions, resolving inheritance (M4b)', async () => {
    await writePack('acme.tools');
    const manifest = manifestFor('acme.tools');
    manifest.permissions = ['commands', 'storage', 'network'];
    manifest.network = { hosts: ['api.example.com'] };
    manifest.modules.push({
      id: 'quiet',
      title: { ja: 'x', en: 'x' },
      entry: 'modules/quiet.js',
      permissions: ['storage'],
    });
    const registry = makeRegistry(
      loadResult('acme.tools', {
        manifest,
        permissions: ['commands', 'storage', 'network'],
      }),
    );
    // Omitted module permissions inherit the pack declaration.
    expect(registry.modulePermissions('acme.tools', 'scratchpad')).toEqual([
      'commands',
      'storage',
      'network',
    ]);
    expect(registry.modulePermissions('acme.tools', 'quiet')).toEqual(['storage']);
    // Unknown module / unserved pack: null (callers deny).
    expect(registry.modulePermissions('acme.tools', 'nope')).toBeNull();
    expect(registry.modulePermissions('acme.missing', 'quiet')).toBeNull();
    registry.revoke('acme.tools');
    expect(registry.modulePermissions('acme.tools', 'quiet')).toBeNull();
  });

  it('applies user per-module caps to the snapshot permissions (D6)', async () => {
    await writePack('acme.tools');
    const manifest = manifestFor('acme.tools');
    manifest.permissions = ['commands', 'storage', 'network'];
    manifest.network = { hosts: ['api.example.com'] };
    manifest.modules.push(
      {
        id: 'quiet',
        title: { ja: 'x', en: 'x' },
        entry: 'modules/quiet.js',
        permissions: ['storage', 'network'],
      },
      { id: 'muted', title: { ja: 'x', en: 'x' }, entry: 'modules/muted.js' },
    );
    const pack = loadResult('acme.tools', {
      manifest,
      permissions: ['commands', 'storage', 'network'],
      // Caps as filled in by the state controller from the grants file.
      moduleGrants: { quiet: ['storage'], muted: [] },
    });
    const registry = makeRegistry(pack);
    // No cap: inherits the pack grant. Cap: declared ∩ grant ∩ cap.
    expect(registry.modulePermissions('acme.tools', 'scratchpad')).toEqual([
      'commands',
      'storage',
      'network',
    ]);
    expect(registry.modulePermissions('acme.tools', 'quiet')).toEqual(['storage']);
    // Empty cap: the module still runs, with no permissions.
    expect(registry.modulePermissions('acme.tools', 'muted')).toEqual([]);

    // The grants map (when supplied) is authoritative for grant and caps.
    const grant = {
      permissions: ['commands', 'storage', 'network'] as const,
      hosts: ['api.example.com'],
      modules: { scratchpad: ['commands'] as const },
      version: '1.0.0',
      grantedAt: '2027-01-01T00:00:00.000Z',
    };
    const fromGrants = createModulePackRegistry(
      [loadResult('acme.tools', { manifest, permissions: manifest.permissions })],
      root,
      {
        'acme.tools': {
          ...grant,
          permissions: [...grant.permissions],
          modules: { scratchpad: ['commands'] },
        },
      },
      { token: () => TOKEN },
    );
    expect(fromGrants.modulePermissions('acme.tools', 'scratchpad')).toEqual(['commands']);
    expect(fromGrants.modulePermissions('acme.tools', 'quiet')).toEqual(['storage', 'network']);

    // Live add() with an explicit grant re-snapshots under the new caps.
    const live = makeRegistry();
    expect(
      live.add(loadResult('acme.tools', { manifest, permissions: manifest.permissions }), {
        permissions: ['commands', 'storage', 'network'],
        hosts: ['api.example.com'],
        modules: { quiet: [] },
        version: '1.0.0',
        grantedAt: '2027-01-01T00:00:00.000Z',
      }),
    ).toBe(true);
    expect(live.modulePermissions('acme.tools', 'quiet')).toEqual([]);
    expect(live.modulePermissions('acme.tools', 'scratchpad')).toEqual([
      'commands',
      'storage',
      'network',
    ]);
  });

  it('intersects the snapshot with the current cap at check time (R1)', async () => {
    await writePack('acme.tools');
    const manifest = manifestFor('acme.tools');
    manifest.permissions = ['commands', 'storage', 'network'];
    manifest.network = { hosts: ['api.example.com'] };
    manifest.modules.push({
      id: 'quiet',
      title: { ja: 'x', en: 'x' },
      entry: 'modules/quiet.js',
      permissions: ['storage', 'network'],
    });
    // The current cap comes from the live grants cache: narrowing it (via
    // Settings or a hand-edited grants file picked up by a re-read) must
    // apply immediately, even if the registry re-snapshot never happens.
    let current: PackPermission[] = ['commands', 'storage', 'network'];
    const registry = createModulePackRegistry(
      [loadResult('acme.tools', { manifest, permissions: manifest.permissions })],
      root,
      undefined,
      { token: () => TOKEN, currentModulePermissions: () => current },
    );
    expect(registry.modulePermissions('acme.tools', 'scratchpad')).toEqual([
      'commands',
      'storage',
      'network',
    ]);
    current = ['storage'];
    expect(registry.modulePermissions('acme.tools', 'scratchpad')).toEqual(['storage']);
    expect(registry.modulePermissions('acme.tools', 'quiet')).toEqual(['storage']);
    current = [];
    expect(registry.modulePermissions('acme.tools', 'scratchpad')).toEqual([]);
    // Widening the current cap past the snapshot never widens the snapshot.
    current = ['commands', 'storage', 'network', 'files'];
    expect(registry.modulePermissions('acme.tools', 'quiet')).toEqual(['storage', 'network']);
    expect(registry.modulePermissions('acme.tools', 'nope')).toBeNull();
  });

  it('serves the SDK shell with a per-response nonce CSP and pack token', async () => {
    await writePack('acme.tools');
    const registry = makeRegistry(loadResult('acme.tools'));
    const response = await handleModulePackRequest(
      registry,
      { url: `lmpack://acme.tools/?module=scratchpad`, method: 'GET', headers: { 'sec-fetch-dest': 'iframe' } },
      { nonce: () => 'TESTNONCE' },
    );
    expect(response.status).toBe(200);
    expect(response.headers['Content-Type']).toBe('text/html; charset=utf-8');
    expect(response.headers['X-Content-Type-Options']).toBe('nosniff');
    expect(response.headers['Cache-Control']).toBe('no-store');
    expect(response.headers['Access-Control-Allow-Origin']).toBe('*');
    expect(response.headers['Content-Security-Policy']).toBe(
      "default-src 'none'; script-src 'nonce-TESTNONCE' lmpack://acme.tools; style-src 'nonce-TESTNONCE' lmpack://acme.tools; style-src-attr 'unsafe-inline'; img-src lmpack://acme.tools data:; font-src lmpack://acme.tools; connect-src 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'",
    );
    const body = response.body?.toString('utf8') ?? '';
    expect(body).toContain('<div id="lm-root"></div>');
    expect(body).toContain(`<meta name="lm-token" content="${TOKEN}">`);
    expect(body).toContain('<style nonce="TESTNONCE">');
    expect(body).toContain('<script nonce="TESTNONCE">');
    expect(body).toContain('lm:init');
    expect(response.headers['Referrer-Policy']).toBe('same-origin');
  });

  it('generates distinct CSP nonces when none is injected', () => {
    expect(buildModulePackCsp('acme.tools', 'a')).not.toBe(buildModulePackCsp('acme.tools', 'b'));
  });

  it('serves declared entries/assets with fixed MIME and supports HEAD', async () => {
    await writePack('acme.tools');
    const registry = makeRegistry(loadResult('acme.tools'));

    const css = await handleModulePackRequest(registry, {
      url: `${MODULEPACK_PROTOCOL_SCHEME}://acme.tools/${TOKEN}/assets/style.css`,
      method: 'GET',
    });
    expect(css.status).toBe(200);
    expect(css.headers['Content-Type']).toBe('text/css; charset=utf-8');
    expect(css.headers['X-Content-Type-Options']).toBe('nosniff');
    expect(css.headers['Cache-Control']).toBe('no-store');
    expect(css.headers['Access-Control-Allow-Origin']).toBe('*');
    expect(css.body?.toString('utf8')).toContain('body');
    expect(css.headers['Content-Length']).toBe(String(css.body?.length));

    const png = await handleModulePackRequest(registry, {
      url: `lmpack://acme.tools/${TOKEN}/assets/icon.png`,
      method: 'HEAD',
    });
    expect(png.status).toBe(200);
    expect(png.headers['Content-Type']).toBe('image/png');
    expect(png.body).toBeNull();
    expect(png.headers['Content-Length']).toBe('11');

    const entry = await handleModulePackRequest(registry, {
      url: `lmpack://acme.tools/${TOKEN}/modules/scratchpad.js`,
      method: 'GET',
    });
    expect(entry.status).toBe(200);
    expect(entry.headers['Content-Type']).toBe('text/javascript; charset=utf-8');
    expect(entry.body?.toString('utf8')).toContain('fixture');
  });

  it('only registers valid, enabled and consented packs', async () => {
    await writePack('acme.tools');
    await writePack('disabled.pack');
    await writePack('unconsented.pack');
    const registry = makeRegistry(
      loadResult('acme.tools'),
      loadResult('disabled.pack', { enabled: false }),
      loadResult('unconsented.pack', { consent: 'required' }),
      {
        dirName: 'invalid.pack',
        enabled: true,
        consent: 'required',
        servedThisLaunch: false,
        status: 'invalid',
        permissions: [],
        assetCount: 0,
        errors: [],
        warnings: [],
      },
      loadResult('wrong.id', { consent: 'granted' }),
    );
    const get = (host: string) =>
      handleModulePackRequest(registry, {
        url: `lmpack://${host}/${TOKEN}/assets/icon.png`,
        method: 'GET',
      });
    expect((await get('acme.tools')).status).toBe(200);
    expect((await get('disabled.pack')).status).toBe(404);
    expect((await get('unconsented.pack')).status).toBe(404);
    expect((await get('invalid.pack')).status).toBe(404);
    expect((await get('unknown.pack')).status).toBe(404);
  });

  it('re-checks grant version and permissions when grants are supplied', async () => {
    await writePack('acme.tools');
    const grant = (version: string, permissions: Array<'commands' | 'settings'> = []) => ({
      permissions,
      version,
      grantedAt: '2027-01-01T00:00:00.000Z',
    });
    const get = (registry: ReturnType<typeof createModulePackRegistry>) =>
      handleModulePackRequest(registry, {
        url: `lmpack://acme.tools/${registry.packs.get('acme.tools')?.token ?? 'none'}/assets/icon.png`,
        method: 'GET',
      });
    // consent metadata says granted, but the grant is for another version.
    const stale = createModulePackRegistry([loadResult('acme.tools')], root, {
      'acme.tools': grant('0.9.0'),
    });
    expect((await get(stale)).status).toBe(404);
    const current = createModulePackRegistry([loadResult('acme.tools')], root, {
      'acme.tools': grant('1.0.0'),
    });
    expect((await get(current)).status).toBe(200);
    const missing = createModulePackRegistry([loadResult('acme.tools')], root, {});
    expect((await get(missing)).status).toBe(404);
  });

  it('rejects invalid methods and malformed/traversal/encoded URLs', async () => {
    await writePack('acme.tools');
    const registry = makeRegistry(loadResult('acme.tools'));
    const handle = (url: string, method = 'GET') =>
      handleModulePackRequest(registry, { url, method });

    expect((await handle('lmpack://acme.tools/assets/icon.png', 'POST')).status).toBe(405);
    for (const url of [
      'lmpack://Acme.Tools/assets/icon.png',
      'lmpack://acme.tools/assets/../icon.png',
      'lmpack://acme.tools/assets/%2e%2e/icon.png',
      'lmpack://acme.tools/assets%2ficon.png',
      'lmpack://acme.tools/assets%5cicon.png',
      'lmpack://acme.tools/assets%00icon.png',
      'lmpack://acme.tools/assets%252e%252e/icon.png',
      'lmpack://acme.tools/assets\\icon.png',
      'lmpack://acme.tools/assets/icon.png?x=1',
      'lmpack://acme.tools/assets/icon.png#frag',
      'lmpack://acme.tools//assets/icon.png',
      'lmpack://acme.tools/assets//icon.png',
      'lmpack://acme.tools/assets/icon.png/',
      'lmpack://acme.tools/assets/%E0%A4%A.png',
      'lmpack://user@acme.tools/assets/icon.png',
      'lmpack://acme.tools:1234/assets/icon.png',
      'http://acme.tools/assets/icon.png',
    ]) {
      expect({ url, status: (await handle(url)).status }).toEqual({ url, status: 400 });
    }
    expect((await handle(`lmpack://acme.tools/${TOKEN}/assets/missing.css`)).status).toBe(404);
    expect((await handle(`lmpack://acme.tools/${TOKEN}/assets/ICON.png`)).status).toBe(404);
    expect(
      (
        await handleModulePackRequest(registry, {
          url: 'lmpack://acme.tools/?module=missing',
          method: 'GET',
          headers: { 'sec-fetch-dest': 'iframe' },
        })
      ).status,
    ).toBe(404);
    expect((await handle('lmpack://acme.tools/?module=scratchpad&extra=1')).status).toBe(400);
    expect((await handle('lmpack://acme.tools/')).status).toBe(400);
  });

  it('requires the pack token for assets (cross-pack reads are refused)', async () => {
    await writePack('acme.tools');
    await writePack('other.pack');
    let counter = 0;
    const registry = createModulePackRegistry(
      [loadResult('acme.tools'), loadResult('other.pack')],
      root,
      undefined,
      { token: () => `token-${(counter += 1)}` },
    );
    const own = registry.packs.get('acme.tools')?.token;
    const other = registry.packs.get('other.pack')?.token;
    expect(own).toBeTruthy();
    expect(other).toBeTruthy();
    expect(own).not.toBe(other);
    const get = (url: string, headers?: Record<string, string>) =>
      handleModulePackRequest(registry, {
        url,
        method: 'GET',
        ...(headers ? { headers } : {}),
      });
    expect((await get(`lmpack://acme.tools/${own}/assets/icon.png`)).status).toBe(200);
    // No token, wrong token, and the other pack's token all fail.
    expect((await get('lmpack://acme.tools/assets/icon.png')).status).toBe(404);
    expect((await get('lmpack://acme.tools/guessed/assets/icon.png')).status).toBe(404);
    expect((await get(`lmpack://acme.tools/${other}/assets/icon.png`)).status).toBe(404);
    // A Referer from another pack is refused even with a valid token.
    expect(
      (
        await get(`lmpack://acme.tools/${own}/assets/icon.png`, {
          referer: 'lmpack://other.pack/?module=scratchpad',
        })
      ).status,
    ).toBe(403);
  });

  it('gates shell and assets on Sec-Fetch-Dest', async () => {
    await writePack('acme.tools');
    const registry = makeRegistry(loadResult('acme.tools'));
    const get = (url: string, dest?: string) =>
      handleModulePackRequest(registry, {
        url,
        method: 'GET',
        ...(dest === undefined ? {} : { headers: { 'sec-fetch-dest': dest } }),
      });
    const shell = 'lmpack://acme.tools/?module=scratchpad';
    expect((await get(shell, 'iframe')).status).toBe(200);
    // Electron sends no Sec-Fetch-Dest for custom schemes (measured in E2E).
    expect((await get(shell)).status).toBe(200);
    expect((await get(shell, 'document')).status).toBe(403);
    expect((await get(shell, 'empty')).status).toBe(403);
    const asset = `lmpack://acme.tools/${TOKEN}/modules/scratchpad.js`;
    for (const dest of ['script', 'style', 'image', 'font', 'empty', undefined]) {
      expect({ dest, status: (await get(asset, dest)).status }).toEqual({ dest, status: 200 });
    }
    for (const dest of ['document', 'iframe', 'frame']) {
      expect({ dest, status: (await get(asset, dest)).status }).toEqual({ dest, status: 403 });
    }
  });

  it('rejects a symlinked asset per request', async () => {
    await writePack('acme.tools');
    const registry = makeRegistry(loadResult('acme.tools'));
    const outside = join(root, 'outside.css');
    await writeFile(outside, 'outside', 'utf8');
    await rm(join(root, 'acme.tools', 'assets', 'style.css'));
    await symlink(outside, join(root, 'acme.tools', 'assets', 'style.css'));
    const response = await handleModulePackRequest(registry, {
      url: `lmpack://acme.tools/${TOKEN}/assets/style.css`,
      method: 'GET',
    });
    expect(response.status).toBe(403);
  });

  it('stops serving shell and assets after a live revoke (M3c-1)', async () => {
    await writePack('acme.tools');
    await writePack('other.pack');
    const registry = makeRegistry(loadResult('acme.tools'), loadResult('other.pack'));
    const shell = 'lmpack://acme.tools/?module=scratchpad';
    const asset = `lmpack://acme.tools/${TOKEN}/assets/style.css`;
    expect(registry.has('acme.tools')).toBe(true);
    expect((await handleModulePackRequest(registry, { url: shell, method: 'GET' })).status).toBe(200);
    expect((await handleModulePackRequest(registry, { url: asset, method: 'GET' })).status).toBe(200);

    expect(registry.revoke('acme.tools')).toBe(true);
    expect(registry.revoke('acme.tools')).toBe(false);
    expect(registry.has('acme.tools')).toBe(false);
    expect((await handleModulePackRequest(registry, { url: shell, method: 'GET' })).status).toBe(404);
    expect((await handleModulePackRequest(registry, { url: asset, method: 'GET' })).status).toBe(404);

    // Other packs keep being served.
    expect(registry.has('other.pack')).toBe(true);
    expect(
      (
        await handleModulePackRequest(registry, {
          url: 'lmpack://other.pack/?module=scratchpad',
          method: 'GET',
        })
      ).status,
    ).toBe(200);
  });

  it('adds a pack live with a fresh token and refuses ineligible packs (v0.5.0)', async () => {
    await writePack('acme.tools');
    let counter = 0;
    const registry = createModulePackRegistry([], root, undefined, {
      token: () => `token-${(counter += 1)}`,
    });
    expect(registry.has('acme.tools')).toBe(false);
    expect(registry.add(loadResult('acme.tools', { consent: 'required' }))).toBe(false);
    expect(registry.add(loadResult('acme.tools', { enabled: false }))).toBe(false);
    expect(registry.add(loadResult('acme.tools'))).toBe(true);
    const shell = await handleModulePackRequest(registry, {
      url: 'lmpack://acme.tools/?module=scratchpad',
      method: 'GET',
    });
    expect(shell.status).toBe(200);
    expect(shell.body?.toString()).toContain('token-1');
    // Re-adding (replace) rotates the token; the old one stops working.
    expect(registry.add(loadResult('acme.tools'))).toBe(true);
    expect(
      (
        await handleModulePackRequest(registry, {
          url: 'lmpack://acme.tools/token-1/assets/style.css',
          method: 'GET',
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await handleModulePackRequest(registry, {
          url: 'lmpack://acme.tools/token-2/assets/style.css',
          method: 'GET',
        })
      ).status,
    ).toBe(200);
  });
});
