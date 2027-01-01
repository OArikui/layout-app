// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scanModulePacks } from '../../../src/main/modulepacks';
import {
  MAX_MODULE_PACK_FILE_BYTES,
  MAX_MODULE_PACK_MANIFEST_BYTES,
  MAX_MODULE_PACK_TOTAL_BYTES,
  MAX_MODULE_PACKS,
} from '../../../src/shared/modulepack-loader';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'layoutapp-modulepacks-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

interface ManifestOverrides {
  [key: string]: unknown;
}

function manifestFor(id: string, overrides: ManifestOverrides = {}): Record<string, unknown> {
  return {
    id,
    name: { ja: `${id} 日本語`, en: `${id} English` },
    version: '1.0.0',
    apiVersion: 1,
    description: { ja: '説明', en: 'Description' },
    modules: [
      {
        id: 'scratchpad',
        title: { ja: 'スクラッチパッド', en: 'Scratchpad' },
        entry: 'modules/scratchpad.js',
      },
    ],
    ...overrides,
  };
}

const ENTRY_CONTENT = '// fixture entry (never executed)\nexport default {};\n';

async function writePack(
  folder: string,
  manifest: Record<string, unknown> | string,
  options: { entries?: Record<string, string>; withEntry?: boolean } = {},
): Promise<string> {
  const dir = join(root, folder);
  await mkdir(dir, { recursive: true });
  const text = typeof manifest === 'string' ? manifest : JSON.stringify(manifest, null, 2);
  await writeFile(join(dir, 'modulepack.json'), text, 'utf8');
  const entries = options.entries ?? { 'modules/scratchpad.js': ENTRY_CONTENT };
  for (const [rel, content] of Object.entries(entries)) {
    const target = join(dir, ...rel.split('/'));
    await mkdir(join(target, '..'), { recursive: true });
    await writeFile(target, content, 'utf8');
  }
  return dir;
}

function errorsOf(result: { errors: Array<{ code: string; path: string }> }): string[] {
  return result.errors.map((error) => `${error.code}@${error.path}`);
}

describe('scanModulePacks', () => {
  it('returns an empty list for a missing modulepacks folder', async () => {
    await expect(scanModulePacks(join(root, 'missing'))).resolves.toEqual({
      packs: [],
      warnings: [],
    });
  });

  it('loads a valid declarative pack with entry and sha256 integrity', async () => {
    const dir = join(root, 'acme.tools');
    await mkdir(join(dir, 'modules'), { recursive: true });
    await writeFile(join(dir, 'modules', 'scratchpad.js'), ENTRY_CONTENT, 'utf8');
    const manifest = manifestFor('acme.tools', {
      modules: [
        {
          id: 'scratchpad',
          title: { ja: 'スクラッチパッド', en: 'Scratchpad' },
          entry: 'modules/scratchpad.js',
          shortcut: 'shift+f5',
          settings: [
            {
              id: 'scratchpad',
              title: { ja: 'スクラッチパッド', en: 'Scratchpad' },
              fields: [
                {
                  key: 'wrap',
                  type: 'boolean',
                  label: { ja: '折り返し', en: 'Wrap' },
                  default: false,
                },
              ],
            },
          ],
        },
      ],
      integrity: {
        algorithm: 'sha256',
        files: { 'modules/scratchpad.js': sha256(ENTRY_CONTENT) },
      },
    });
    await writeFile(join(dir, 'modulepack.json'), JSON.stringify(manifest), 'utf8');

    const scan = await scanModulePacks(root);
    expect(scan.warnings).toEqual([]);
    expect(scan.packs).toHaveLength(1);
    const pack = scan.packs[0];
    expect(pack?.dirName).toBe('acme.tools');
    expect(pack?.status).toBe('ok');
    expect(pack?.errors).toEqual([]);
    expect(pack?.warnings).toEqual([]);
    expect(pack?.manifest?.id).toBe('acme.tools');
    expect(pack?.manifest?.version).toBe('1.0.0');
    expect(pack?.manifest?.modules[0]?.shortcut).toBe('shift+f5');
    expect(pack?.manifest?.description).toEqual({ ja: '説明', en: 'Description' });
  });

  it('accepts a leading UTF-8 BOM in modulepack.json', async () => {
    await writePack('acme.tools', `\uFEFF${JSON.stringify(manifestFor('acme.tools'))}`);
    const scan = await scanModulePacks(root);
    expect(scan.packs[0]?.status).toBe('ok');
    expect(scan.packs[0]?.errors).toEqual([]);
  });

  it('reports invalid JSON and invalid manifests without throwing', async () => {
    await writePack('broken.pack', '{ not json');
    await writePack('bad.pack', manifestFor('bad.pack', { version: 'nope' }));
    const scan = await scanModulePacks(root);
    const broken = scan.packs.find((pack) => pack.dirName === 'broken.pack');
    const bad = scan.packs.find((pack) => pack.dirName === 'bad.pack');
    expect(broken?.status).toBe('invalid');
    expect(broken?.manifest).toBeUndefined();
    expect(errorsOf(broken ?? { errors: [] })).toContain('shape@');
    expect(bad?.status).toBe('invalid');
    expect(errorsOf(bad ?? { errors: [] })).toContain('invalid-version@version');
  });

  it('rejects a missing manifest and a folder/manifest id mismatch', async () => {
    await mkdir(join(root, 'empty.pack'), { recursive: true });
    await writePack('wrong-folder', manifestFor('acme.tools'));
    const scan = await scanModulePacks(root);
    const empty = scan.packs.find((pack) => pack.dirName === 'empty.pack');
    const wrong = scan.packs.find((pack) => pack.dirName === 'wrong-folder');
    expect(empty?.status).toBe('invalid');
    expect(errorsOf(empty ?? { errors: [] })).toContain('missing-manifest@modulepack.json');
    expect(wrong?.status).toBe('invalid');
    expect(errorsOf(wrong ?? { errors: [] })).toContain('folder-mismatch@id');
  });

  it('rejects a missing declared entry file', async () => {
    await writePack('acme.tools', manifestFor('acme.tools'), {
      entries: { 'modules/other.js': ENTRY_CONTENT },
    });
    const scan = await scanModulePacks(root);
    expect(scan.packs[0]?.status).toBe('invalid');
    expect(errorsOf(scan.packs[0] ?? { errors: [] })).toContain('missing-entry@modules[0].entry');
  });

  it('loads declared assets with integrity and returns only metadata', async () => {
    const assetContent = 'asset fixture content';
    await writePack(
      'acme.tools',
      manifestFor('acme.tools', {
        permissions: ['commands', 'settings'],
        assets: ['assets/icon.txt', 'assets/data/info.json'],
        integrity: {
          algorithm: 'sha256',
          files: { 'assets/icon.txt': sha256(assetContent) },
        },
      }),
      {
        entries: {
          'modules/scratchpad.js': ENTRY_CONTENT,
          'assets/icon.txt': assetContent,
          'assets/data/info.json': '{}',
        },
      },
    );
    const scan = await scanModulePacks(root);
    const pack = scan.packs[0];
    expect(pack?.status).toBe('ok');
    expect(pack?.errors).toEqual([]);
    expect(pack?.permissions).toEqual(['commands', 'settings']);
    expect(pack?.assetCount).toBe(2);
    // Only metadata crosses the loader result: no asset contents or absolute paths.
    expect(JSON.stringify(pack)).not.toContain(root);
    expect(JSON.stringify(pack)).not.toContain(assetContent);
  });

  it('rejects missing, non-regular and oversized assets', async () => {
    await writePack(
      'missing.pack',
      manifestFor('missing.pack', { assets: ['assets/absent.txt'] }),
    );
    const dir = await writePack(
      'directory.pack',
      manifestFor('directory.pack', { assets: ['assets/folder.txt'] }),
    );
    await mkdir(join(dir, 'assets', 'folder.txt'), { recursive: true });
    const bigDir = await writePack(
      'big.pack',
      manifestFor('big.pack', { assets: ['assets/big.txt'] }),
    );
    await mkdir(join(bigDir, 'assets'), { recursive: true });
    const bigFile = join(bigDir, 'assets', 'big.txt');
    await writeFile(bigFile, '', 'utf8');
    await truncate(bigFile, MAX_MODULE_PACK_FILE_BYTES + 1);

    const scan = await scanModulePacks(root);
    const missing = scan.packs.find((pack) => pack.dirName === 'missing.pack');
    const directory = scan.packs.find((pack) => pack.dirName === 'directory.pack');
    const big = scan.packs.find((pack) => pack.dirName === 'big.pack');
    expect(missing?.status).toBe('invalid');
    expect(errorsOf(missing ?? { errors: [] })).toContain('missing-asset@assets[0]');
    expect(directory?.status).toBe('invalid');
    expect(errorsOf(directory ?? { errors: [] })).toContain('missing-asset@assets[0]');
    expect(big?.status).toBe('invalid');
    expect(errorsOf(big ?? { errors: [] })).toContain('asset-too-large@assets[0]');
    expect(missing?.permissions).toEqual([]);
    expect(missing?.assetCount).toBe(0);
  });

  it('rejects assets whose total size exceeds the limit', async () => {
    const assets = Array.from({ length: 5 }, (_, i) => `assets/f${i}.txt`);
    const dir = await writePack('total.pack', manifestFor('total.pack', { assets }));
    await mkdir(join(dir, 'assets'), { recursive: true });
    for (const asset of assets) {
      const file = join(dir, ...asset.split('/'));
      await writeFile(file, '', 'utf8');
      await truncate(file, MAX_MODULE_PACK_FILE_BYTES);
    }
    expect(5 * MAX_MODULE_PACK_FILE_BYTES).toBeGreaterThan(MAX_MODULE_PACK_TOTAL_BYTES);
    const scan = await scanModulePacks(root);
    const pack = scan.packs.find((candidate) => candidate.dirName === 'total.pack');
    expect(pack?.status).toBe('invalid');
    expect(errorsOf(pack ?? { errors: [] })).toContain('assets-too-large@assets');
  });

  it('rejects a symlinked asset and an asset integrity mismatch', async () => {
    const outside = join(root, 'outside-asset.txt');
    await writeFile(outside, 'outside', 'utf8');
    const linkDir = await writePack(
      'link.pack',
      manifestFor('link.pack', { assets: ['assets/link.txt'] }),
    );
    await mkdir(join(linkDir, 'assets'), { recursive: true });
    let linked = true;
    try {
      await symlink(outside, join(linkDir, 'assets', 'link.txt'), 'file');
    } catch {
      linked = false;
    }
    await writePack(
      'mismatch-asset.pack',
      manifestFor('mismatch-asset.pack', {
        assets: ['assets/icon.txt'],
        integrity: {
          algorithm: 'sha256',
          files: { 'assets/icon.txt': '0'.repeat(64) },
        },
      }),
      { entries: { 'modules/scratchpad.js': ENTRY_CONTENT, 'assets/icon.txt': 'real' } },
    );
    const scan = await scanModulePacks(root);
    if (linked) {
      const link = scan.packs.find((pack) => pack.dirName === 'link.pack');
      expect(link?.status).toBe('invalid');
      expect(errorsOf(link ?? { errors: [] })).toContain('symlink@assets/link.txt');
    }
    const mismatch = scan.packs.find((pack) => pack.dirName === 'mismatch-asset.pack');
    expect(mismatch?.status).toBe('invalid');
    expect(errorsOf(mismatch ?? { errors: [] })).toContain(
      'integrity-mismatch@integrity.files["assets/icon.txt"]',
    );
  });

  it('rejects an oversized manifest before parsing', async () => {
    const text = JSON.stringify(manifestFor('acme.tools')) + ' '.repeat(MAX_MODULE_PACK_MANIFEST_BYTES + 10);
    await writePack('acme.tools', text);
    const scan = await scanModulePacks(root);
    expect(scan.packs[0]?.status).toBe('invalid');
    expect(errorsOf(scan.packs[0] ?? { errors: [] })).toContain(
      'manifest-too-large@modulepack.json',
    );
  });

  it('rejects integrity mismatches and missing integrity files', async () => {
    await writePack('mismatch.pack', manifestFor('mismatch.pack', {
      integrity: {
        algorithm: 'sha256',
        files: { 'modules/scratchpad.js': '0'.repeat(64) },
      },
    }));
    await writePack('missing.pack', manifestFor('missing.pack', {
      integrity: {
        algorithm: 'sha256',
        files: { 'modules/absent.js': '0'.repeat(64) },
      },
    }));
    const scan = await scanModulePacks(root);
    const mismatch = scan.packs.find((pack) => pack.dirName === 'mismatch.pack');
    const missing = scan.packs.find((pack) => pack.dirName === 'missing.pack');
    expect(mismatch?.status).toBe('invalid');
    expect(errorsOf(mismatch ?? { errors: [] })).toContain(
      'integrity-mismatch@integrity.files["modules/scratchpad.js"]',
    );
    expect(missing?.status).toBe('invalid');
    expect(errorsOf(missing ?? { errors: [] })).toContain(
      'missing-integrity-file@integrity.files["modules/absent.js"]',
    );
  });

  it('treats integrity path names like __proto__ safely (Map/null-prototype handling)', async () => {
    const dir = join(root, 'proto.pack');
    await mkdir(join(dir, 'modules'), { recursive: true });
    const protoContent = 'prototype-safe content';
    await writeFile(join(dir, '__proto__'), protoContent, 'utf8');
    await writeFile(join(dir, 'modules', 'scratchpad.js'), ENTRY_CONTENT, 'utf8');
    // Raw JSON keeps `__proto__` as an own key (an object literal would set the prototype).
    const manifest = manifestFor('proto.pack');
    const withIntegrity = JSON.stringify({
      ...manifest,
      integrity: { algorithm: 'sha256', files: {} },
    }).replace(
      '"files":{}',
      `"files":{"__proto__":"${sha256(protoContent)}"}`,
    );
    await writeFile(join(dir, 'modulepack.json'), withIntegrity, 'utf8');

    const scan = await scanModulePacks(root);
    const pack = scan.packs[0];
    expect(pack?.status).toBe('ok');
    expect(pack?.errors).toEqual([]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    // A wrong hash for the `__proto__` entry must still be checked, not skipped.
    await writeFile(
      join(dir, 'modulepack.json'),
      withIntegrity.replace(sha256(protoContent), '0'.repeat(64)),
      'utf8',
    );
    const mismatch = await scanModulePacks(root);
    expect(mismatch.packs[0]?.status).toBe('invalid');
    expect(errorsOf(mismatch.packs[0] ?? { errors: [] })).toContain(
      'integrity-mismatch@integrity.files["__proto__"]',
    );
  });

  it('warns about pack permissions no module uses, unless a module inherits (M4b)', async () => {
    const modules = (panelPermissions: string[] | undefined) => [
      {
        id: 'scratchpad',
        title: { ja: 'x', en: 'x' },
        entry: 'modules/scratchpad.js',
        ...(panelPermissions === undefined ? {} : { permissions: panelPermissions }),
      },
      {
        id: 'quiet',
        title: { ja: 'x', en: 'x' },
        entry: 'modules/quiet.js',
        permissions: ['storage'],
      },
    ];
    const entries = {
      'modules/scratchpad.js': ENTRY_CONTENT,
      'modules/quiet.js': ENTRY_CONTENT,
    };
    // Every module narrows and none uses `network`: over-declared.
    await writePack(
      'acme.over',
      manifestFor('acme.over', {
        permissions: ['storage', 'network'],
        network: { hosts: ['api.example.com'] },
        modules: modules(['storage']),
      }),
      { entries },
    );
    // An inheriting module uses the whole pack set: no warning.
    await writePack(
      'acme.inherit',
      manifestFor('acme.inherit', {
        permissions: ['storage', 'network'],
        network: { hosts: ['api.example.com'] },
        modules: modules(undefined),
      }),
      { entries },
    );
    const scan = await scanModulePacks(root);
    const over = scan.packs.find((pack) => pack.dirName === 'acme.over');
    const inherit = scan.packs.find((pack) => pack.dirName === 'acme.inherit');
    expect(over?.status).toBe('ok');
    expect(over?.warnings).toHaveLength(1);
    expect(over?.warnings[0]).toContain('"network"');
    expect(over?.warnings[0]).toContain('no module uses');
    expect(inherit?.status).toBe('ok');
    expect(inherit?.warnings).toEqual([]);
  });

  it('disables only colliding shortcuts with warnings against built-ins, globals and earlier packs', async () => {
    await writePack('acme.tools', manifestFor('acme.tools', {
      modules: [
        {
          id: 'builtin-clash',
          title: { ja: '組み込み衝突', en: 'Builtin clash' },
          entry: 'modules/scratchpad.js',
          shortcut: 'Shift+F1',
        },
        {
          id: 'global-clash',
          title: { ja: 'グローバル衝突', en: 'Global clash' },
          entry: 'modules/scratchpad.js',
          shortcut: 'Ctrl+,',
        },
        {
          id: 'first-ok',
          title: { ja: '先着', en: 'First ok' },
          entry: 'modules/scratchpad.js',
          shortcut: 'Shift+F5',
        },
      ],
    }));
    await writePack('example.notes', manifestFor('example.notes', {
      modules: [
        {
          id: 'second-clash',
          title: { ja: '後着衝突', en: 'Later clash' },
          entry: 'modules/scratchpad.js',
          shortcut: 'shift+f5',
        },
        {
          id: 'second-ok',
          title: { ja: '後着', en: 'Later ok' },
          entry: 'modules/scratchpad.js',
          shortcut: 'shift+f6',
        },
      ],
    }));
    const scan = await scanModulePacks(root);
    const acme = scan.packs.find((pack) => pack.dirName === 'acme.tools');
    const example = scan.packs.find((pack) => pack.dirName === 'example.notes');
    expect(acme?.status).toBe('ok');
    expect(acme?.warnings).toHaveLength(2);
    expect(acme?.manifest?.modules.map((mod) => mod.shortcut)).toEqual([undefined, undefined, 'Shift+F5']);
    expect(example?.status).toBe('ok');
    expect(example?.warnings).toHaveLength(1);
    expect(example?.warnings[0]).toContain('shift+f5');
    expect(example?.manifest?.modules.map((mod) => mod.shortcut)).toEqual([undefined, 'shift+f6']);
  });

  it('keeps the lexicographically first folder for duplicate pack ids and marks later ones duplicate-pack', async () => {
    await writePack('acme.tools', manifestFor('acme.tools'));
    await writePack('acme.tools-copy', manifestFor('acme.tools'));
    const scan = await scanModulePacks(root);
    expect(scan.packs.map((pack) => pack.dirName)).toEqual(['acme.tools', 'acme.tools-copy']);
    expect(scan.packs[0]?.status).toBe('ok');
    expect(scan.packs[1]?.status).toBe('invalid');
    expect(errorsOf(scan.packs[1] ?? { errors: [] })).toContain('duplicate-pack@id');
  });

  it('rejects symlinked pack folders and symlinked contents when symlinks are available', async () => {
    const realDir = await writePack('real.pack', manifestFor('real.pack'));
    let linked = true;
    try {
      await symlink(realDir, join(root, 'z-linked.pack'), 'junction');
    } catch {
      linked = false;
    }
    if (!linked) return; // Windows without symlink privileges: covered on CI/Linux.

    const scan = await scanModulePacks(root);
    const linkResult = scan.packs.find((pack) => pack.dirName === 'z-linked.pack');
    expect(linkResult?.status).toBe('invalid');
    expect(errorsOf(linkResult ?? { errors: [] })).toContain('symlink@');

    const withContentLink = join(root, 'content.pack');
    await mkdir(join(withContentLink, 'modules'), { recursive: true });
    await writeFile(
      join(withContentLink, 'modulepack.json'),
      JSON.stringify(manifestFor('content.pack')),
      'utf8',
    );
    await writeFile(join(withContentLink, 'modules', 'scratchpad.js'), ENTRY_CONTENT, 'utf8');
    const linkedFile = join(withContentLink, 'linked');
    let contentLinked = true;
    try {
      await symlink(realDir, linkedFile, 'junction');
    } catch {
      contentLinked = false;
    }
    if (!contentLinked) return;
    const second = await scanModulePacks(root);
    const contentResult = second.packs.find((pack) => pack.dirName === 'content.pack');
    expect(contentResult?.status).toBe('invalid');
    expect(errorsOf(contentResult ?? { errors: [] })).toContain('symlink@linked');
  });

  it('scans at most 64 packs and ignores the rest with a warning', async () => {
    for (let index = 0; index < MAX_MODULE_PACKS + 1; index += 1) {
      const name = `p${String(index).padStart(2, '0')}.pack`;
      await writePack(name, manifestFor(name));
    }
    const scan = await scanModulePacks(root);
    expect(scan.packs).toHaveLength(MAX_MODULE_PACKS);
    expect(scan.packs.every((pack) => pack.status === 'ok')).toBe(true);
    expect(scan.packs.some((pack) => pack.dirName === 'p64.pack')).toBe(false);
    expect(scan.warnings).toHaveLength(1);
    expect(scan.warnings[0]).toContain('limit 64');
  });

  it('does not let disabled packs claim shortcuts or strip later enabled shortcuts', async () => {
    await writePack('acme.tools', manifestFor('acme.tools', {
      modules: [
        {
          id: 'scratchpad',
          title: { ja: 'スクラッチパッド', en: 'Scratchpad' },
          entry: 'modules/scratchpad.js',
          shortcut: 'shift+f5',
        },
      ],
    }));
    await writePack('example.notes', manifestFor('example.notes', {
      modules: [
        {
          id: 'scratchpad',
          title: { ja: 'スクラッチパッド', en: 'Scratchpad' },
          entry: 'modules/scratchpad.js',
          shortcut: 'shift+f5',
        },
      ],
    }));

    const enabledScan = await scanModulePacks(root);
    expect(enabledScan.packs[0]?.enabled).toBe(true);
    expect(enabledScan.packs[1]?.warnings).toHaveLength(1);

    const disabledScan = await scanModulePacks(root, { disabled: new Set(['acme.tools']) });
    const acme = disabledScan.packs.find((pack) => pack.dirName === 'acme.tools');
    const example = disabledScan.packs.find((pack) => pack.dirName === 'example.notes');
    expect(acme?.enabled).toBe(false);
    expect(acme?.warnings).toEqual([]);
    expect(acme?.manifest?.modules[0]?.shortcut).toBe('shift+f5');
    expect(example?.enabled).toBe(true);
    expect(example?.warnings).toEqual([]);
    expect(example?.manifest?.modules[0]?.shortcut).toBe('shift+f5');
  });

  it('reports an invalid disabled pack as invalid while keeping enabled false', async () => {
    await writePack('broken.pack', '{ not json');
    const scan = await scanModulePacks(root, { disabled: new Set(['broken.pack']) });
    expect(scan.packs[0]).toMatchObject({ dirName: 'broken.pack', enabled: false, status: 'invalid' });
    expect(scan.packs[0]?.errors.length).toBeGreaterThan(0);
  });

  it('rejects entry and asset paths whose letter case differs from disk', async () => {
    // Manifest declares `Scratchpad.js` / `Icon.txt`; disk has lowercase
    // names. The readdir-based check must report case mismatch even on
    // case-insensitive filesystems where lstat would happily resolve them.
    await writePack(
      'entry-case.pack',
      manifestFor('entry-case.pack', {
        modules: [
          {
            id: 'scratchpad',
            title: { ja: 'スクラッチパッド', en: 'Scratchpad' },
            entry: 'modules/Scratchpad.js',
          },
        ],
      }),
    );
    await writePack(
      'asset-case.pack',
      manifestFor('asset-case.pack', { assets: ['assets/Icon.txt'] }),
      {
        entries: {
          'modules/scratchpad.js': ENTRY_CONTENT,
          'assets/icon.txt': 'icon',
        },
      },
    );
    await writePack(
      'dir-case.pack',
      manifestFor('dir-case.pack', { assets: ['Assets/icon.txt'] }),
      {
        entries: {
          'modules/scratchpad.js': ENTRY_CONTENT,
          'assets/icon.txt': 'icon',
        },
      },
    );

    const scan = await scanModulePacks(root);
    const entryCase = scan.packs.find((pack) => pack.dirName === 'entry-case.pack');
    expect(entryCase?.status).toBe('invalid');
    expect(errorsOf(entryCase ?? { errors: [] })).toContain('missing-entry@modules[0].entry');
    expect(entryCase?.errors[0]?.message).toContain('does not match the on-disk letter case');

    const assetCase = scan.packs.find((pack) => pack.dirName === 'asset-case.pack');
    expect(assetCase?.status).toBe('invalid');
    expect(errorsOf(assetCase ?? { errors: [] })).toContain('missing-asset@assets[0]');
    expect(assetCase?.errors[0]?.message).toContain('does not match the on-disk letter case');

    const dirCase = scan.packs.find((pack) => pack.dirName === 'dir-case.pack');
    expect(dirCase?.status).toBe('invalid');
    expect(errorsOf(dirCase ?? { errors: [] })).toContain('missing-asset@assets[0]');
    expect(dirCase?.errors[0]?.message).toContain('does not match the on-disk letter case');
  });

  it('does not hash an already-errored asset listed in integrity files', async () => {
    const dir = await writePack(
      'big-integrity.pack',
      manifestFor('big-integrity.pack', {
        assets: ['assets/big.txt'],
        integrity: {
          algorithm: 'sha256',
          // Deliberately wrong: if the loader hashed the oversized file it
          // would also report integrity-mismatch (or fs-error).
          files: { 'assets/big.txt': '0'.repeat(64) },
        },
      }),
    );
    await mkdir(join(dir, 'assets'), { recursive: true });
    const bigFile = join(dir, 'assets', 'big.txt');
    await writeFile(bigFile, '', 'utf8');
    await truncate(bigFile, MAX_MODULE_PACK_FILE_BYTES + 1);

    const scan = await scanModulePacks(root);
    const pack = scan.packs.find((candidate) => candidate.dirName === 'big-integrity.pack');
    expect(pack?.status).toBe('invalid');
    expect(errorsOf(pack ?? { errors: [] })).toEqual(['asset-too-large@assets[0]']);
  });

  it('uses only async filesystem APIs in the loader source', async () => {
    const source = await readFile(join(process.cwd(), 'src', 'main', 'modulepacks.ts'), 'utf8');
    expect(source).not.toMatch(
      /\b(readFileSync|readdirSync|lstatSync|statSync|existsSync|opendirSync|accessSync|realpathSync)\s*\(/,
    );
    // M2a never loads or executes pack code.
    expect(source).not.toMatch(/\b(child_process|worker_threads|node:vm)\b|new Function|\beval\s*\(|\bimport\s*\(/);
  });
});
