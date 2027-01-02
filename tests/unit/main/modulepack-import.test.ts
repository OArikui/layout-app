// @vitest-environment node
import { createHash } from 'node:crypto';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync, crc32 } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createModulePackInstaller,
  type ModulePackInstaller,
  type ModulePackImportHooks,
} from '../../../src/main/modulepack-import';
import {
  MAX_MODULE_PACK_ARCHIVE_BYTES,
  MAX_MODULE_PACK_ENTRIES,
  MAX_MODULE_PACK_FILE_BYTES,
  MAX_MODULE_PACK_MANIFEST_BYTES,
  MAX_MODULE_PACK_TOTAL_BYTES,
  type ModulePackImportSummary,
  type ModulePackSetEnabledResult,
} from '../../../src/shared/modulepack-loader';
import { scanModulePacks } from '../../../src/main/modulepacks';
import type { ModulePackGrant } from '../../../src/shared/modulepack-consent';
import {
  createModulePackController,
  createModulePackQueue,
} from '../../../src/main/modulepack-state';

interface ZipInput {
  readonly name: string;
  readonly data?: Buffer | string;
  readonly method?: number;
  readonly flags?: number;
  readonly externalAttrs?: number;
  readonly versionMadeBy?: number;
  readonly crc?: number;
  readonly compressedSize?: number;
  readonly uncompressedSize?: number;
}

function buildZip(entries: readonly ZipInput[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? '', 'utf8');
    const method = entry.method ?? 0;
    const data = method === 8 ? deflateRawSync(raw) : raw;
    const crc = entry.crc ?? crc32(raw);
    const compressed = entry.compressedSize ?? data.length;
    const uncompressed = entry.uncompressedSize ?? raw.length;
    const flags = entry.flags ?? 0;
    const madeBy = entry.versionMadeBy ?? (3 << 8) | 20;
    const external = entry.externalAttrs ?? (0o100644 << 16) >>> 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(compressed >>> 0, 18);
    local.writeUInt32LE(uncompressed >>> 0, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(madeBy, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(compressed >>> 0, 20);
    central.writeUInt32LE(uncompressed >>> 0, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(external >>> 0, 38);
    central.writeUInt32LE(offset >>> 0, 42);
    centrals.push(central, name);

    offset += local.length + name.length + data.length;
  }
  const centralDir = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralDir, eocd]);
}

const ENTRY = '// fixture entry (never executed)\nexport default {};\n';

function manifestFor(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    name: { ja: `${id} 日本語`, en: `${id} English` },
    version: '1.0.0',
    apiVersion: 1,
    description: { ja: '説明', en: 'Description' },
    author: 'Acme',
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

function zipEntriesFor(
  id: string,
  options: {
    manifest?: unknown;
    manifestText?: string | Buffer;
    version?: string;
    entry?: string;
    entryName?: string;
    extra?: ZipInput[];
  } = {},
): ZipInput[] {
  const manifest =
    options.manifestText ??
    JSON.stringify(
      options.manifest ?? manifestFor(id, options.version ? { version: options.version } : {}),
    );
  return [
    { name: 'modulepack.json', data: manifest },
    { name: options.entryName ?? 'modules/scratchpad.js', data: options.entry ?? ENTRY },
    ...(options.extra ?? []),
  ];
}

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'layoutapp-modulepack-import-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

interface Harness {
  installer: ModulePackInstaller;
  packsDir: string;
  removeDisabled: ReturnType<typeof vi.fn>;
  recordGrant: ReturnType<typeof vi.fn>;
  clearGrant: ReturnType<typeof vi.fn>;
  snapshotGrant: ReturnType<typeof vi.fn>;
  restoreGrant: ReturnType<typeof vi.fn>;
  snapshotPackData: ReturnType<typeof vi.fn>;
  deletePackData: ReturnType<typeof vi.fn>;
  restorePackData: ReturnType<typeof vi.fn>;
  onUnload: ReturnType<typeof vi.fn>;
  onReconcile: ReturnType<typeof vi.fn>;
  /** In-memory stored-secrets text by pack id (ciphertext stand-in). */
  secretTexts: Map<string, string>;
  pruneSecrets: ReturnType<typeof vi.fn>;
  deleteSecrets: ReturnType<typeof vi.fn>;
}

function makeHarness(
  options: {
    packsDir?: string;
    now?: () => number;
    tokenTtlMs?: number;
    hooks?: ModulePackImportHooks;
    removeDisabled?: (packId: string) => Promise<ModulePackSetEnabledResult>;
    recordGrant?: (
      packId: string,
      permissions: readonly string[],
      version: string,
      hosts: readonly string[],
    ) => Promise<ModulePackSetEnabledResult>;
    clearGrant?: (packId: string) => Promise<ModulePackSetEnabledResult>;
    snapshotGrant?: (packId: string) => Promise<ModulePackGrant | null>;
    restoreGrant?: (
      packId: string,
      grant: ModulePackGrant | null,
    ) => Promise<ModulePackSetEnabledResult>;
    snapshotPackData?: (packId: string) => Promise<string | null>;
    deletePackData?: (packId: string) => Promise<{ ok: true } | { ok: false; reason: 'write-failed' }>;
    restorePackData?: (
      packId: string,
      snapshot: string | null,
    ) => Promise<{ ok: true } | { ok: false; reason: 'write-failed' }>;
    onUnload?: (event: { packId: string; reason: string }) => void;
    secretTexts?: Map<string, string>;
  } = {},
): Harness {
  const packsDir = options.packsDir ?? join(root, 'packs');
  const removeDisabled = vi.fn(async (_packId: string): Promise<ModulePackSetEnabledResult> =>
    options.removeDisabled ? options.removeDisabled(_packId) : { ok: true },
  );
  const recordGrant = vi.fn(
    async (
      packId: string,
      permissions: readonly string[],
      version: string,
      hosts: readonly string[],
    ): Promise<ModulePackSetEnabledResult> =>
      options.recordGrant
        ? options.recordGrant(packId, permissions, version, hosts)
        : { ok: true },
  );
  const clearGrant = vi.fn(async (packId: string): Promise<ModulePackSetEnabledResult> =>
    options.clearGrant ? options.clearGrant(packId) : { ok: true },
  );
  const snapshotGrant = vi.fn(async (packId: string) =>
    options.snapshotGrant ? options.snapshotGrant(packId) : null,
  );
  const restoreGrant = vi.fn(
    async (packId: string, grant: ModulePackGrant | null): Promise<ModulePackSetEnabledResult> =>
      options.restoreGrant ? options.restoreGrant(packId, grant) : { ok: true },
  );
  const snapshotPackData = vi.fn(async (packId: string) =>
    options.snapshotPackData ? options.snapshotPackData(packId) : null,
  );
  const deletePackData = vi.fn(async (packId: string) =>
    options.deletePackData ? options.deletePackData(packId) : { ok: true as const },
  );
  const restorePackData = vi.fn(async (packId: string, snapshot: string | null) =>
    options.restorePackData ? options.restorePackData(packId, snapshot) : { ok: true as const },
  );
  const onUnload = vi.fn((event: { packId: string; reason: string }) => {
    options.onUnload?.(event);
  });
  const onReconcile = vi.fn(async (_packId: string) => undefined);
  const secretTexts = options.secretTexts ?? new Map<string, string>();
  const pruneSecrets = vi.fn(async (packId: string, keepIds: ReadonlySet<string>) => {
    const text = secretTexts.get(packId);
    if (text !== undefined) {
      const entries = JSON.parse(text) as Record<string, string>;
      for (const id of Object.keys(entries)) {
        if (!keepIds.has(id)) delete entries[id];
      }
      if (Object.keys(entries).length === 0) secretTexts.delete(packId);
      else secretTexts.set(packId, JSON.stringify(entries));
    }
    return { ok: true as const };
  });
  const deleteSecrets = vi.fn(async (packId: string) => {
    secretTexts.delete(packId);
    return { ok: true as const };
  });
  const installer = createModulePackInstaller({
    packsDir,
    onUnload,
    onReconcile,
    removeDisabled,
    recordGrant,
    clearGrant,
    snapshotGrant,
    restoreGrant,
    snapshotPackData,
    deletePackData,
    restorePackData,
    snapshotSecrets: async (packId) => secretTexts.get(packId) ?? null,
    pruneSecrets,
    deleteSecrets,
    restoreSecrets: async (packId, text) => {
      if (text === null) secretTexts.delete(packId);
      else secretTexts.set(packId, text);
      return { ok: true as const };
    },
    ...(options.now !== undefined ? { now: options.now } : {}),
    ...(options.tokenTtlMs !== undefined ? { tokenTtlMs: options.tokenTtlMs } : {}),
    ...(options.hooks !== undefined ? { hooks: options.hooks } : {}),
  });
  return { installer, packsDir, removeDisabled, recordGrant, clearGrant, snapshotGrant, restoreGrant, snapshotPackData, deletePackData, restorePackData, onUnload, onReconcile, secretTexts, pruneSecrets, deleteSecrets };
}

async function writeArchive(entries: readonly ZipInput[], name = 'pack.lmpack'): Promise<string> {
  const path = join(root, name);
  await writeFile(path, buildZip(entries));
  return path;
}

async function writeFolderPack(
  packsDir: string,
  id: string,
  options: {
    version?: string;
    entry?: string;
    permissions?: string[];
    network?: { hosts: string[] };
    secrets?: Array<{ id: string; label: { ja: string; en: string }; hosts: string[] }>;
  } = {},
): Promise<string> {
  const dir = join(packsDir, id);
  await mkdir(join(dir, 'modules'), { recursive: true });
  await writeFile(
    join(dir, 'modulepack.json'),
    JSON.stringify(
      manifestFor(id, {
        version: options.version ?? '1.0.0',
        ...(options.permissions !== undefined ? { permissions: options.permissions } : {}),
        ...(options.network !== undefined ? { network: options.network } : {}),
        ...(options.secrets !== undefined ? { secrets: options.secrets } : {}),
      }),
    ),
    'utf8',
  );
  await writeFile(join(dir, 'modules', 'scratchpad.js'), options.entry ?? ENTRY, 'utf8');
  return dir;
}

async function stagingNames(packsDir: string): Promise<string[]> {
  const names = await readdir(packsDir).catch(() => [] as string[]);
  return names.filter((name) => name.startsWith('.'));
}

async function expectFailure(entries: readonly ZipInput[], reason: string): Promise<void> {
  const archive = await writeArchive(
    entries,
    `${reason}-${Math.random().toString(16).slice(2)}.lmpack`,
  );
  const { installer, packsDir } = makeHarness();
  const result = await installer.prepare(archive);
  expect(result).toMatchObject({ ok: false, reason });
  expect(await stagingNames(packsDir)).toEqual([]);
}

describe('module pack archive preparation', () => {
  it('stages a valid archive without installing until confirm, then commits cleanly', async () => {
    const archive = await writeArchive(zipEntriesFor('acme.tools', { version: '1.2.3' }));
    const { installer, packsDir, removeDisabled } = makeHarness();
    const prepared = await installer.prepare(archive);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const summary: ModulePackImportSummary = prepared.summary;
    expect(summary).toMatchObject({
      packId: 'acme.tools',
      version: '1.2.3',
      author: 'Acme',
      moduleCount: 1,
      replacesExisting: false,
      existingVersion: null,
      downgrade: false,
    });
    expect(summary.token.length).toBeGreaterThan(20);
    expect(summary.name).toEqual({ ja: 'acme.tools 日本語', en: 'acme.tools English' });
    expect(await stagingNames(packsDir)).toHaveLength(1);
    expect(await readdir(packsDir)).not.toContain('acme.tools');

    const confirmed = await installer.confirm(summary.token);
    expect(confirmed).toMatchObject({ ok: true, packId: 'acme.tools', replacesExisting: false });
    expect(removeDisabled).toHaveBeenCalledWith('acme.tools');
    expect(await readdir(packsDir)).toEqual(['acme.tools']);
    expect(await readFile(join(packsDir, 'acme.tools', 'modules', 'scratchpad.js'), 'utf8')).toBe(
      ENTRY,
    );
    const scan = await scanModulePacks(packsDir);
    expect(scan.packs[0]).toMatchObject({ dirName: 'acme.tools', status: 'ok' });
    // Tokens are single-use.
    await expect(installer.confirm(summary.token)).resolves.toMatchObject({
      ok: false,
      reason: 'unknown-token',
    });
  });

  it('auto-unwraps a single top-level archive folder with the manifest directly inside', async () => {
    const manifest = JSON.stringify(manifestFor('acme.tools'));
    const cases = [
      [
        { name: 'release-pack/modulepack.json', data: manifest },
        { name: 'release-pack/modules/scratchpad.js', data: ENTRY },
      ],
      [
        { name: 'Release Pack/', data: '' },
        { name: 'Release Pack/modulepack.json', data: manifest },
        { name: 'Release Pack/modules/scratchpad.js', data: ENTRY },
      ],
    ] as const;
    for (const [index, entries] of cases.entries()) {
      const archive = await writeArchive(entries, `wrapped-${index}.lmpack`);
      const packsDir = join(root, `packs-wrapped-${index}`);
      const { installer } = makeHarness({ packsDir });
      const prepared = await installer.prepare(archive);
      expect(prepared.ok).toBe(true);
      if (!prepared.ok) return;
      expect(prepared.summary.packId).toBe('acme.tools');
      await expect(installer.confirm(prepared.summary.token)).resolves.toMatchObject({ ok: true });
      expect((await scanModulePacks(packsDir)).packs[0]).toMatchObject({
        dirName: 'acme.tools',
        status: 'ok',
      });
      expect(
        await readFile(join(packsDir, 'acme.tools', 'modules', 'scratchpad.js'), 'utf8'),
      ).toBe(ENTRY);
      expect(await stagingNames(packsDir)).toEqual([]);
    }
  });

  it('rejects a real high-compression zip bomb quickly without staging files', async () => {
    const manifest = JSON.stringify(
      manifestFor('bomb.pack', {
        modules: [
          {
            id: 'bomb',
            title: { ja: '爆弾', en: 'Bomb' },
            entry: 'modules/bomb.js',
          },
        ],
      }),
    );
    const archive = await writeArchive(
      [
        { name: 'modulepack.json', data: manifest },
        { name: 'modules/bomb.js', data: Buffer.alloc(24 * 1024 * 1024), method: 8 },
      ],
      'zip-bomb.lmpack',
    );
    const { installer, packsDir } = makeHarness();
    const started = performance.now();
    const result = await installer.prepare(archive);
    const elapsed = performance.now() - started;
    expect(result).toMatchObject({ ok: false, reason: 'compression-ratio' });
    expect(elapsed).toBeLessThan(2000);
    expect(await stagingNames(packsDir)).toEqual([]);
  });

  it('copies a selected folder into staging and accepts deflated archive entries with integrity', async () => {
    const source = await writeFolderPack(root, 'source.folder');
    const folderHarness = makeHarness({ packsDir: join(root, 'packs-folder') });
    const folderResult = await folderHarness.installer.prepare(source);
    expect(folderResult.ok).toBe(true);
    if (!folderResult.ok) return;
    expect(await stagingNames(folderHarness.packsDir)).toHaveLength(1);
    expect(await readdir(folderHarness.packsDir)).toHaveLength(1);
    expect(await folderHarness.installer.confirm(folderResult.summary.token)).toMatchObject({
      ok: true,
    });
    expect(await scanModulePacks(folderHarness.packsDir)).toMatchObject({
      packs: [{ dirName: 'source.folder', status: 'ok' }],
    });

    const hash = createHash('sha256').update(ENTRY).digest('hex');
    const manifest = manifestFor('deflated.pack', {
      integrity: { algorithm: 'sha256', files: { 'modules/scratchpad.js': hash } },
    });
    const archive = await writeArchive(
      zipEntriesFor('deflated.pack', { manifest }).map((entry) => ({
        ...entry,
        method: entry.name.endsWith('.json') ? 0 : 8,
      })),
      'deflated.lmpack',
    );
    const harness = makeHarness({ packsDir: join(root, 'packs-deflated') });
    const result = await harness.installer.prepare(archive);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(await harness.installer.confirm(result.summary.token)).toMatchObject({ ok: true });
    expect((await scanModulePacks(harness.packsDir)).packs[0]?.status).toBe('ok');
  });

  it('cancels staging, rejects unknown tokens and expires tokens with staging cleanup', async () => {
    const archive = await writeArchive(zipEntriesFor('acme.tools'));
    let clock = 1000;
    const { installer, packsDir } = makeHarness({ now: () => clock, tokenTtlMs: 100 });
    const prepared = await installer.prepare(archive);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const cancelled = await installer.cancel(prepared.summary.token);
    expect(cancelled).toEqual({ ok: true });
    expect(await stagingNames(packsDir)).toEqual([]);
    await expect(installer.cancel(prepared.summary.token)).resolves.toMatchObject({
      ok: false,
      reason: 'unknown-token',
    });

    const second = await installer.prepare(archive);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    clock += 101;
    await expect(installer.confirm(second.summary.token)).resolves.toMatchObject({
      ok: false,
      reason: 'expired-token',
    });
    expect(await stagingNames(packsDir)).toEqual([]);
    await expect(installer.confirm(second.summary.token)).resolves.toMatchObject({
      ok: false,
      reason: 'unknown-token',
    });
  });

  it('rejects malformed, unsafe, oversized and inconsistent archives with explicit reasons', async () => {
    const valid = zipEntriesFor('acme.tools');
    await expectFailure([{ name: 'modules/scratchpad.js', data: ENTRY }], 'missing-manifest');
    await expectFailure(
      [
        { name: 'outer/inner/modulepack.json', data: JSON.stringify(manifestFor('acme.tools')) },
        { name: 'outer/inner/modules/scratchpad.js', data: ENTRY },
      ],
      'nested-root-folder',
    );
    await expectFailure(
      [
        { name: 'nested/', data: '' },
        { name: 'nested/modulepack.json', data: JSON.stringify(manifestFor('acme.tools')) },
        { name: 'nested/modules/scratchpad.js', data: ENTRY },
        { name: 'README.txt', data: 'extra' },
      ],
      'nested-root-folder',
    );
    await expectFailure(
      [
        { name: 'nested/modulepack.json', data: JSON.stringify(manifestFor('acme.tools')) },
        { name: 'nested/modules/scratchpad.js', data: ENTRY },
        { name: 'nested/extra.js', data: 'x' },
      ],
      'unreferenced-file',
    );
    await expectFailure(
      zipEntriesFor('acme.tools', { manifestText: '{ bad json' }),
      'manifest-invalid',
    );
    await expectFailure(
      zipEntriesFor('acme.tools', { manifestText: Buffer.from([0xff, 0xfe]) }),
      'invalid-encoding',
    );
    await expectFailure([...valid, { name: '../escape.js', data: 'x' }], 'unsafe-path');
    await expectFailure([...valid, { name: '/absolute.js', data: 'x' }], 'unsafe-path');
    await expectFailure([...valid, { name: 'modules\\win.js', data: 'x' }], 'unsafe-path');
    await expectFailure([...valid, { name: 'C:/evil.js', data: 'x' }], 'unsafe-path');
    await expectFailure([...valid, { name: 'C:evil.js', data: 'x' }], 'unsafe-path');
    await expectFailure([...valid, { name: 'modules/name./a.js', data: 'x' }], 'unsafe-path');
    await expectFailure([...valid, { name: 'modules/name /a.js', data: 'x' }], 'unsafe-path');
    await expectFailure([...valid, { name: 'modules/CON.js', data: 'x' }], 'unsafe-path');
    await expectFailure([...valid, { name: 'extra.js', data: 'x' }], 'unreferenced-file');
    await expectFailure(
      [{ name: 'modulepack.json', data: JSON.stringify(manifestFor('acme.tools')) }],
      'missing-entry',
    );
    await expectFailure(
      zipEntriesFor('acme.tools', {
        manifest: manifestFor('acme.tools', {
          integrity: { algorithm: 'sha256', files: { 'modules/missing.js': '0'.repeat(64) } },
        }),
      }),
      'missing-integrity-file',
    );
    await expectFailure(
      zipEntriesFor('acme.tools', {
        manifest: manifestFor('acme.tools', {
          integrity: { algorithm: 'sha256', files: { 'modules/scratchpad.js': '0'.repeat(64) } },
        }),
      }),
      'integrity-mismatch',
    );
    await expectFailure(
      valid.map((entry) =>
        entry.name === 'modules/scratchpad.js' ? { ...entry, flags: 1, method: 8 } : entry,
      ),
      'encrypted',
    );
    await expectFailure(
      valid.map((entry) =>
        entry.name === 'modules/scratchpad.js' ? { ...entry, method: 12 } : entry,
      ),
      'unsupported-compression',
    );
    await expectFailure(
      valid.map((entry) =>
        entry.name === 'modules/scratchpad.js'
          ? { ...entry, externalAttrs: (0o120777 << 16) >>> 0 }
          : entry,
      ),
      'symlink',
    );
    await expectFailure(
      [...valid, { name: 'modules/scratchpad.js', data: ENTRY }],
      'duplicate-entry',
    );
    await expectFailure(
      [...valid, { name: 'Modules/SCRATCHPAD.js', data: ENTRY }],
      'case-collision',
    );
    await expectFailure(
      [
        { name: 'modulepack.json', data: JSON.stringify(manifestFor('acme.tools')) },
        { name: 'modules', data: 'not a folder' },
        { name: 'modules/scratchpad.js', data: ENTRY },
      ],
      'path-conflict',
    );
    await expectFailure(
      valid.map((entry) =>
        entry.name === 'modules/scratchpad.js' ? { ...entry, crc: 1234 } : entry,
      ),
      'crc-mismatch',
    );
    await expectFailure(
      valid.map((entry) =>
        entry.name === 'modules/scratchpad.js'
          ? { ...entry, uncompressedSize: Buffer.byteLength(ENTRY) + 1 }
          : entry,
      ),
      'size-mismatch',
    );
    const deepName = `${Array.from({ length: 17 }, (_, i) => `d${i + 1}`).join('/')}/file.js`;
    await expectFailure([...valid, { name: deepName, data: 'x' }], 'path-too-deep');
    await expectFailure(
      zipEntriesFor('acme.tools', {
        extra: [{ name: 'modules/bomb.js', data: Buffer.alloc(10000, 0x61), method: 8 }],
      }),
      'compression-ratio',
    );
    await expectFailure(
      [
        { name: 'modulepack.json', data: JSON.stringify(manifestFor('acme.tools')) },
        ...Array.from({ length: MAX_MODULE_PACK_ENTRIES }, (_, i) => ({
          name: `f${i}`,
          data: '',
        })),
      ],
      'too-many-entries',
    );
    const tooLarge = join(root, 'too-large.lmpack');
    await writeFile(tooLarge, Buffer.alloc(0));
    await truncate(tooLarge, MAX_MODULE_PACK_ARCHIVE_BYTES + 1);
    const largeHarness = makeHarness();
    await expect(largeHarness.installer.prepare(tooLarge)).resolves.toMatchObject({
      ok: false,
      reason: 'archive-too-large',
    });
    expect(await stagingNames(largeHarness.packsDir)).toEqual([]);

    const garbage = join(root, 'garbage.lmpack');
    await writeFile(garbage, 'not a zip');
    await expect(makeHarness().installer.prepare(garbage)).resolves.toMatchObject({
      ok: false,
      reason: 'invalid-archive',
    });
    await expect(makeHarness().installer.prepare(join(root, 'missing'))).resolves.toMatchObject({
      ok: false,
      reason: 'not-found',
    });
    await expect(makeHarness().installer.prepare('')).resolves.toMatchObject({
      ok: false,
      reason: 'invalid-source',
    });
  });

  it('imports declared assets from archives and rejects undeclared, missing and malicious assets', async () => {
    const manifest = manifestFor('acme.tools', {
      assets: ['assets/icon.txt', 'assets/data/info.json'],
      permissions: ['commands', 'settings'],
    });
    const archive = await writeArchive([
      { name: 'modulepack.json', data: JSON.stringify(manifest) },
      { name: 'modules/scratchpad.js', data: ENTRY },
      { name: 'assets/icon.txt', data: 'icon-bytes' },
      { name: 'assets/data/info.json', data: '{"ok":true}' },
    ]);
    const harness = makeHarness();
    const prepared = await harness.installer.prepare(archive);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.summary.permissions).toEqual(['commands', 'settings']);
    await expect(harness.installer.confirm(prepared.summary.token)).resolves.toMatchObject({
      ok: true,
    });
    expect(
      await readFile(join(harness.packsDir, 'acme.tools', 'assets', 'icon.txt'), 'utf8'),
    ).toBe('icon-bytes');
    expect((await scanModulePacks(harness.packsDir)).packs[0]).toMatchObject({
      dirName: 'acme.tools',
      status: 'ok',
      permissions: ['commands', 'settings'],
      assetCount: 2,
    });

    await expectFailure(
      [
        { name: 'modulepack.json', data: JSON.stringify(manifest) },
        { name: 'modules/scratchpad.js', data: ENTRY },
        { name: 'assets/undeclared.txt', data: 'nope' },
      ],
      'unreferenced-file',
    );
    await expectFailure(
      [
        { name: 'modulepack.json', data: JSON.stringify(manifest) },
        { name: 'modules/scratchpad.js', data: ENTRY },
      ],
      'missing-asset',
    );
    await expectFailure(
      zipEntriesFor('acme.tools', {
        manifest: manifestFor('acme.tools', { assets: ['../escape.txt'] }),
      }),
      'manifest-invalid',
    );
    await expectFailure(
      zipEntriesFor('acme.tools', {
        manifest: manifestFor('acme.tools', { assets: ['/absolute.txt'] }),
      }),
      'manifest-invalid',
    );
    await expectFailure(
      zipEntriesFor('acme.tools', {
        manifest: manifestFor('acme.tools', { assets: ['assets/Icon.txt'] }),
        extra: [
          { name: 'assets/Icon.txt', data: 'ok' },
          { name: 'assets/icon.txt', data: 'collision' },
        ],
      }),
      'case-collision',
    );
    await expectFailure(
      zipEntriesFor('acme.tools', {
        manifest: manifestFor('acme.tools', { assets: ['assets/icon.txt'] }),
        extra: [
          {
            name: 'assets/icon.txt',
            data: Buffer.alloc(MAX_MODULE_PACK_FILE_BYTES + 1),
          },
        ],
      }),
      'file-too-large',
    );
  });

  it('imports assets from a folder and rejects undeclared folder files', async () => {
    const source = join(root, 'folder.assets');
    await mkdir(join(source, 'modules'), { recursive: true });
    await mkdir(join(source, 'assets'), { recursive: true });
    await writeFile(
      join(source, 'modulepack.json'),
      JSON.stringify(manifestFor('folder.assets', { assets: ['assets/icon.txt'] })),
      'utf8',
    );
    await writeFile(join(source, 'modules', 'scratchpad.js'), ENTRY, 'utf8');
    await writeFile(join(source, 'assets', 'icon.txt'), 'icon-bytes', 'utf8');

    const harness = makeHarness();
    const prepared = await harness.installer.prepare(source);
    expect(prepared.ok).toBe(true);
    if (prepared.ok) {
      await expect(harness.installer.confirm(prepared.summary.token)).resolves.toMatchObject({
        ok: true,
      });
    }
    expect(
      await readFile(join(harness.packsDir, 'folder.assets', 'assets', 'icon.txt'), 'utf8'),
    ).toBe('icon-bytes');

    await writeFile(join(source, 'assets', 'extra.txt'), 'extra', 'utf8');
    const unreferenced = await makeHarness().installer.prepare(source);
    expect(unreferenced).toMatchObject({ ok: false, reason: 'unreferenced-file' });
    await rm(join(source, 'assets', 'extra.txt'));
    await rm(join(source, 'assets', 'icon.txt'));
    const missing = await makeHarness().installer.prepare(source);
    expect(missing).toMatchObject({ ok: false, reason: 'missing-asset' });
  });

  it('rejects a folder containing symlinks, special names or unreferenced files', async () => {
    const source = await writeFolderPack(root, 'folder.source');
    await writeFile(join(source, 'extra.js'), 'extra', 'utf8');
    const unreferenced = await makeHarness().installer.prepare(source);
    expect(unreferenced).toMatchObject({ ok: false, reason: 'unreferenced-file' });

    const second = await writeFolderPack(root, 'folder.symlink');
    const outside = join(root, 'outside.txt');
    await writeFile(outside, 'outside', 'utf8');
    await symlink(outside, join(second, 'modules', 'link.js'));
    const linked = await makeHarness().installer.prepare(second);
    expect(linked).toMatchObject({ ok: false, reason: 'symlink' });
  });
});

describe('module pack confirmation safety', () => {
  it('replaces the same ID with backup rollback and reports downgrades', async () => {
    const harness = makeHarness();
    const oldDir = await writeFolderPack(harness.packsDir, 'acme.tools', {
      version: '2.0.0',
      entry: 'old entry\n',
    });
    const downgradeArchive = await writeArchive(
      zipEntriesFor('acme.tools', { version: '1.0.0' }),
      'downgrade.lmpack',
    );
    const prepared = await harness.installer.prepare(downgradeArchive);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.summary).toMatchObject({
      replacesExisting: true,
      existingVersion: '2.0.0',
      downgrade: true,
    });
    const confirmed = await harness.installer.confirm(prepared.summary.token);
    expect(confirmed).toMatchObject({ ok: true, replacesExisting: true });
    expect(harness.removeDisabled).not.toHaveBeenCalled();
    expect(await readdir(harness.packsDir)).toEqual(['acme.tools']);
    expect(await readFile(join(oldDir, 'modules', 'scratchpad.js'), 'utf8')).toBe(ENTRY);
    const scan = await scanModulePacks(harness.packsDir);
    expect(scan.packs[0]?.manifest?.version).toBe('1.0.0');
    expect(await stagingNames(harness.packsDir)).toEqual([]);
  });

  it('restores the old pack when commit fails after moving it to backup', async () => {
    const packsDir = join(root, 'packs-rollback');
    const oldDir = await writeFolderPack(packsDir, 'acme.tools', {
      version: '1.0.0',
      entry: 'old entry\n',
    });
    const harness = makeHarness({
      packsDir,
      hooks: {
        afterBackup: async () => {
          throw new Error('injected failure');
        },
      },
    });
    const archive = await writeArchive(zipEntriesFor('acme.tools', { version: '2.0.0' }));
    const prepared = await harness.installer.prepare(archive);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const result = await harness.installer.confirm(prepared.summary.token);
    expect(result).toMatchObject({
      ok: false,
      reason: 'commit-failed',
      detail: 'old pack folder was restored',
    });
    expect(await readFile(join(oldDir, 'modules', 'scratchpad.js'), 'utf8')).toBe('old entry\n');
    expect(await readdir(packsDir)).toEqual(['acme.tools']);
    expect((await scanModulePacks(packsDir)).packs[0]?.manifest?.version).toBe('1.0.0');
  });

  it('rejects target changes, staging changes and state failures without leaving packs behind', async () => {
    const harness = makeHarness();
    const archive = await writeArchive(zipEntriesFor('acme.tools', { version: '1.0.0' }));
    const pre = await harness.installer.prepare(archive);
    expect(pre.ok).toBe(true);
    if (!pre.ok) return;
    await writeFolderPack(harness.packsDir, 'acme.tools', { version: '0.9.0' });
    await expect(harness.installer.confirm(pre.summary.token)).resolves.toMatchObject({
      ok: false,
      reason: 'target-changed',
    });
    expect(await stagingNames(harness.packsDir)).toEqual([]);

    const replaceHarness = makeHarness({ packsDir: join(root, 'packs-target') });
    await writeFolderPack(replaceHarness.packsDir, 'acme.tools', { version: '1.0.0' });
    const replacePrepared = await replaceHarness.installer.prepare(archive);
    expect(replacePrepared.ok).toBe(true);
    if (!replacePrepared.ok) return;
    await writeFolderPack(replaceHarness.packsDir, 'acme.tools', { version: '1.1.0' });
    await expect(
      replaceHarness.installer.confirm(replacePrepared.summary.token),
    ).resolves.toMatchObject({ ok: false, reason: 'target-changed' });
    expect((await scanModulePacks(replaceHarness.packsDir)).packs[0]?.manifest?.version).toBe(
      '1.1.0',
    );

    const stagingHarness = makeHarness({ packsDir: join(root, 'packs-staging') });
    const staged = await stagingHarness.installer.prepare(archive);
    expect(staged.ok).toBe(true);
    if (!staged.ok) return;
    const stagingRoot = (await readdir(stagingHarness.packsDir)).find((name) =>
      name.startsWith('.staging-'),
    );
    expect(stagingRoot).toBeDefined();
    if (stagingRoot) {
      const stagedManifest = join(
        stagingHarness.packsDir,
        stagingRoot,
        'acme.tools',
        'modulepack.json',
      );
      await writeFile(
        stagedManifest,
        JSON.stringify(manifestFor('acme.tools', { version: '9.9.9' })),
      );
    }
    await expect(stagingHarness.installer.confirm(staged.summary.token)).resolves.toMatchObject({
      ok: false,
      reason: 'staging-changed',
    });
    expect(await stagingNames(stagingHarness.packsDir)).toEqual([]);

    const stateHarness = makeHarness({
      packsDir: join(root, 'packs-state'),
      removeDisabled: async () => ({ ok: false, reason: 'write-failed' }),
    });
    const statePrepared = await stateHarness.installer.prepare(archive);
    expect(statePrepared.ok).toBe(true);
    if (!statePrepared.ok) return;
    await expect(
      stateHarness.installer.confirm(statePrepared.summary.token),
    ).resolves.toMatchObject({ ok: false, reason: 'state-write-failed' });
    expect(await readdir(stateHarness.packsDir)).toEqual([]);
  });
});

describe('module pack uninstall', () => {
  it('deletes a direct pack folder and removes its disabled-state entry', async () => {
    const harness = makeHarness();
    const dir = await writeFolderPack(harness.packsDir, 'acme.tools');
    await expect(harness.installer.uninstall('acme.tools')).resolves.toEqual({
      ok: true,
      packId: 'acme.tools',
    });
    expect(harness.removeDisabled).toHaveBeenCalledWith('acme.tools');
    await expect(lstat(dir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('deletes private data on uninstall and restores it on rollback (M3c-2)', async () => {
    const harness = makeHarness({ snapshotPackData: async () => '{"version":1}' });
    await writeFolderPack(harness.packsDir, 'acme.tools');
    await expect(harness.installer.uninstall('acme.tools')).resolves.toMatchObject({ ok: true });
    expect(harness.snapshotPackData).toHaveBeenCalledWith('acme.tools');
    expect(harness.deletePackData).toHaveBeenCalledWith('acme.tools');
    expect(harness.restorePackData).not.toHaveBeenCalled();

    // Data deletion fails: folder and grant are restored, disabled untouched.
    const failing = makeHarness({
      packsDir: join(root, 'packs-data-fail'),
      snapshotPackData: async () => 'snapshot',
      deletePackData: async () => ({ ok: false, reason: 'write-failed' }),
    });
    await writeFolderPack(failing.packsDir, 'acme.tools');
    await expect(failing.installer.uninstall('acme.tools')).resolves.toMatchObject({
      ok: false,
    });
    expect(await readdir(failing.packsDir)).toEqual(['acme.tools']);
    expect(failing.removeDisabled).not.toHaveBeenCalled();

    // Disabled-state removal fails after data deletion: data is restored.
    const stateFailing = makeHarness({
      packsDir: join(root, 'packs-data-state-fail'),
      snapshotPackData: async () => 'snapshot-text',
      removeDisabled: async () => ({ ok: false, reason: 'write-failed' }),
    });
    await writeFolderPack(stateFailing.packsDir, 'acme.tools');
    await expect(stateFailing.installer.uninstall('acme.tools')).resolves.toMatchObject({
      ok: false,
      reason: 'state-write-failed',
    });
    expect(stateFailing.restorePackData).toHaveBeenCalledWith('acme.tools', 'snapshot-text');
    expect(await readdir(stateFailing.packsDir)).toEqual(['acme.tools']);
  });

  it('keeps private data when a pack is replaced (M3c-2)', async () => {
    const harness = makeHarness();
    await writeFolderPack(harness.packsDir, 'acme.tools', { version: '1.0.0' });
    const archive = await writeArchive(zipEntriesFor('acme.tools', { version: '1.1.0' }));
    const prepared = await harness.installer.prepare(archive);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    await expect(harness.installer.confirm(prepared.summary.token)).resolves.toMatchObject({
      ok: true,
      replacesExisting: true,
    });
    expect(harness.deletePackData).not.toHaveBeenCalled();
  });

  it('rejects built-ins, unsafe IDs, missing/file targets, symlinks and state failures', async () => {
    const harness = makeHarness();
    await expect(harness.installer.uninstall('builtin')).resolves.toMatchObject({
      ok: false,
      reason: 'builtin',
    });
    await expect(harness.installer.uninstall('../outside')).resolves.toMatchObject({
      ok: false,
      reason: 'invalid-pack-id',
    });
    await expect(harness.installer.uninstall('a/b')).resolves.toMatchObject({
      ok: false,
      reason: 'invalid-pack-id',
    });
    await expect(harness.installer.uninstall('missing.pack')).resolves.toMatchObject({
      ok: false,
      reason: 'unknown-pack',
    });
    await mkdir(harness.packsDir, { recursive: true });
    await writeFile(join(harness.packsDir, 'file.pack'), 'file', 'utf8');
    await expect(harness.installer.uninstall('file.pack')).resolves.toMatchObject({
      ok: false,
      reason: 'invalid-pack',
    });
    const outside = join(root, 'outside-dir');
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, 'keep.txt'), 'keep', 'utf8');
    await symlink(outside, join(harness.packsDir, 'linked.pack'), 'junction');
    await expect(harness.installer.uninstall('linked.pack')).resolves.toMatchObject({
      ok: false,
      reason: 'symlink',
    });
    expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('keep');
    expect(harness.removeDisabled).not.toHaveBeenCalled();

    const stateHarness = makeHarness({
      packsDir: join(root, 'packs-uninstall-state'),
      removeDisabled: async () => ({ ok: false, reason: 'write-failed' }),
    });
    await writeFolderPack(stateHarness.packsDir, 'acme.tools');
    await expect(stateHarness.installer.uninstall('acme.tools')).resolves.toMatchObject({
      ok: false,
      reason: 'state-write-failed',
    });
    expect(await readdir(stateHarness.packsDir)).toEqual(['acme.tools']);
  });
});

describe('module pack review fixes', () => {
  it('replaces an invalid existing pack (missing entry) and warns on downgrade', async () => {
    const harness = makeHarness();
    // Existing pack is invalid for the scanner (entry file missing) but its
    // manifest is readable, so prepare/confirm must agree on its version.
    const oldDir = join(harness.packsDir, 'acme.tools');
    await mkdir(oldDir, { recursive: true });
    await writeFile(
      join(oldDir, 'modulepack.json'),
      JSON.stringify(manifestFor('acme.tools', { version: '2.0.0' })),
      'utf8',
    );
    expect((await scanModulePacks(harness.packsDir)).packs[0]?.status).toBe('invalid');

    const archive = await writeArchive(zipEntriesFor('acme.tools', { version: '1.0.0' }));
    const prepared = await harness.installer.prepare(archive);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.summary).toMatchObject({
      replacesExisting: true,
      existingVersion: '2.0.0',
      downgrade: true,
    });
    await expect(harness.installer.confirm(prepared.summary.token)).resolves.toMatchObject({
      ok: true,
      replacesExisting: true,
    });
    expect((await scanModulePacks(harness.packsDir)).packs[0]).toMatchObject({
      status: 'ok',
      manifest: { version: '1.0.0' },
    });
    expect(await stagingNames(harness.packsDir)).toEqual([]);
  });

  it('keeps folder and disabled state consistent when uninstall steps fail', async () => {
    // State write fails after the folder moved to backup: folder is restored.
    const stateHarness = makeHarness({
      packsDir: join(root, 'packs-uninstall-state2'),
      removeDisabled: async () => ({ ok: false, reason: 'write-failed' }),
    });
    await writeFolderPack(stateHarness.packsDir, 'acme.tools');
    await expect(stateHarness.installer.uninstall('acme.tools')).resolves.toMatchObject({
      ok: false,
      reason: 'state-write-failed',
    });
    expect(await readdir(stateHarness.packsDir)).toEqual(['acme.tools']);

    // Rename to backup fails: disabled state is never touched.
    const renameHarness = makeHarness({
      packsDir: join(root, 'packs-uninstall-rename'),
      hooks: {
        beforeUninstallBackup: async () => {
          throw new Error('injected rename failure');
        },
      },
    });
    await writeFolderPack(renameHarness.packsDir, 'acme.tools');
    await expect(renameHarness.installer.uninstall('acme.tools')).resolves.toMatchObject({
      ok: false,
      reason: 'fs-error',
    });
    expect(renameHarness.removeDisabled).not.toHaveBeenCalled();
    expect(await readdir(renameHarness.packsDir)).toEqual(['acme.tools']);

    // Backup deletion fails: uninstall still succeeds, only a hidden
    // leftover remains, and startup cleanup removes it without restoring.
    const rmHarness = makeHarness({
      packsDir: join(root, 'packs-uninstall-rm'),
      hooks: {
        beforeRemoveUninstallBackup: async () => {
          throw new Error('injected rm failure');
        },
      },
    });
    await writeFolderPack(rmHarness.packsDir, 'acme.tools');
    await expect(rmHarness.installer.uninstall('acme.tools')).resolves.toEqual({
      ok: true,
      packId: 'acme.tools',
    });
    expect(rmHarness.removeDisabled).toHaveBeenCalledWith('acme.tools');
    const leftovers = await stagingNames(rmHarness.packsDir);
    expect(leftovers).toHaveLength(1);
    expect(leftovers[0]).toMatch(/^\.backup-u-acme\.tools-[0-9a-f]{24}$/);
    const cleaned = await rmHarness.installer.cleanupLeftovers();
    expect(cleaned.backupsRemoved).toBe(1);
    expect(await readdir(rmHarness.packsDir)).toEqual([]);
  });

  it('rolls a fresh import back when clearing disabled state fails after rename', async () => {
    const harness = makeHarness({
      packsDir: join(root, 'packs-fresh-state'),
      removeDisabled: async () => ({ ok: false, reason: 'write-failed' }),
    });
    const archive = await writeArchive(zipEntriesFor('acme.tools'));
    const prepared = await harness.installer.prepare(archive);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    await expect(harness.installer.confirm(prepared.summary.token)).resolves.toMatchObject({
      ok: false,
      reason: 'state-write-failed',
    });
    // Neither the pack nor staging remains; the disabled entry was not
    // cleared for a pack that is not installed.
    expect(await readdir(harness.packsDir)).toEqual([]);
  });

  it('cleans staging and recovers backups at startup', async () => {
    const harness = makeHarness({ packsDir: join(root, 'packs-cleanup') });
    const packsDir = harness.packsDir;
    await mkdir(join(packsDir, '.staging-deadbeef', 'acme.tools'), { recursive: true });
    // Replacement backup with no pack folder: restored.
    await writeFolderPack(packsDir, '.backup-r-acme.tools-0123456789abcdef01234567', {
      version: '1.0.0',
    }).catch(() => undefined);
    // writeFolderPack joins packsDir/id; the backup dir needs the manifest of
    // acme.tools inside it, which the helper wrote with id = folder name.
    // Rewrite it with the real id so the restored pack scans as ok.
    const backupDir = join(packsDir, '.backup-r-acme.tools-0123456789abcdef01234567');
    await writeFile(
      join(backupDir, 'modulepack.json'),
      JSON.stringify(manifestFor('acme.tools')),
      'utf8',
    );
    // Replacement backup whose pack folder exists: deleted.
    await writeFolderPack(packsDir, 'example.notes');
    const staleBackup = join(packsDir, '.backup-r-example.notes-0123456789abcdef01234567');
    await mkdir(join(staleBackup, 'modules'), { recursive: true });
    await writeFile(
      join(staleBackup, 'modulepack.json'),
      JSON.stringify(manifestFor('example.notes')),
      'utf8',
    );
    // Uninstall backup: always deleted, never restored.
    const uninstallBackup = join(packsDir, '.backup-u-gone.pack-0123456789abcdef01234567');
    await mkdir(uninstallBackup, { recursive: true });
    await writeFile(join(uninstallBackup, 'modulepack.json'), '{}', 'utf8');
    // Legacy backup (hex only) identified by its manifest: restored.
    const legacyBackup = join(packsDir, '.backup-0123456789abcdef01234567');
    await mkdir(join(legacyBackup, 'modules'), { recursive: true });
    await writeFile(
      join(legacyBackup, 'modulepack.json'),
      JSON.stringify(manifestFor('legacy.pack')),
      'utf8',
    );
    await writeFile(join(legacyBackup, 'modules', 'scratchpad.js'), ENTRY, 'utf8');

    const cleaned = await harness.installer.cleanupLeftovers();
    expect(cleaned).toEqual({ stagingRemoved: 1, backupsRestored: 2, backupsRemoved: 2 });
    expect((await readdir(packsDir)).sort()).toEqual([
      'acme.tools',
      'example.notes',
      'legacy.pack',
    ]);
    const scan = await scanModulePacks(packsDir);
    expect(scan.packs.map((pack) => pack.status)).toEqual(['ok', 'ok', 'ok']);
    // Idempotent on a clean directory, and a missing directory is fine.
    await expect(harness.installer.cleanupLeftovers()).resolves.toEqual({
      stagingRemoved: 0,
      backupsRestored: 0,
      backupsRemoved: 0,
    });
    const missing = makeHarness({ packsDir: join(root, 'packs-missing') });
    await expect(missing.installer.cleanupLeftovers()).resolves.toEqual({
      stagingRemoved: 0,
      backupsRestored: 0,
      backupsRemoved: 0,
    });
  });

  it('caps pending imports instead of staging without bound', async () => {
    const harness = makeHarness({ packsDir: join(root, 'packs-pending') });
    const archive = await writeArchive(zipEntriesFor('acme.tools'));
    const tokens: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const prepared = await harness.installer.prepare(archive);
      expect(prepared.ok).toBe(true);
      if (prepared.ok) tokens.push(prepared.summary.token);
    }
    await expect(harness.installer.prepare(archive)).resolves.toMatchObject({
      ok: false,
      reason: 'too-many-pending',
    });
    expect(await stagingNames(harness.packsDir)).toHaveLength(4);
    // Cancelling one frees a slot.
    const first = tokens[0];
    if (first) await harness.installer.cancel(first);
    const again = await harness.installer.prepare(archive);
    expect(again.ok).toBe(true);
  });

  it('serializes uninstall against toggles through the shared queue', async () => {
    const packsDir = join(root, 'packs-race');
    await writeFolderPack(packsDir, 'acme.tools');
    let stateText: string | null = JSON.stringify({ version: 1, disabled: ['acme.tools'] });
    const store = {
      load: async (_name: string) => stateText,
      save: async (_name: string, text: string) => {
        stateText = text;
      },
    };
    const queue = createModulePackQueue();
    const controller = createModulePackController({ store, packsDir, queue });
    const installer = createModulePackInstaller({
      packsDir,
      runExclusive: queue,
      removeDisabled: (packId) => controller.removeDisabledWithinExclusive(packId),
      recordGrant: (packId, permissions, version, hosts, secrets) =>
        controller.recordGrantWithinExclusive(packId, permissions, version, hosts, secrets),
      clearGrant: (packId) => controller.clearGrantWithinExclusive(packId),
      snapshotGrant: (packId) => controller.snapshotGrantWithinExclusive(packId),
      restoreGrant: (packId, grant) => controller.restoreGrantWithinExclusive(packId, grant),
    });
    // Uninstall and a disable toggle race: whichever order the queue picks,
    // no disabled entry may survive for a pack that no longer exists.
    const [uninstalled, toggled] = await Promise.all([
      installer.uninstall('acme.tools'),
      controller.setEnabled('acme.tools', false),
    ]);
    expect(uninstalled).toEqual({ ok: true, packId: 'acme.tools' });
    expect(toggled.ok === false || toggled.ok === true).toBe(true);
    expect(await readdir(packsDir)).toEqual([]);
    const finalState = JSON.parse(stateText ?? '{}') as { disabled: string[] };
    expect(finalState.disabled).toEqual([]);
    const scan = await controller.list();
    expect(scan.packs).toEqual([]);
  });

  it('requires the UTF-8 flag for non-ASCII zip entry names', async () => {
    const manifest = manifestFor('acme.tools', {
      modules: [
        {
          id: 'scratchpad',
          title: { ja: 'スクラッチパッド', en: 'Scratchpad' },
          entry: 'modules/café.js',
        },
      ],
    });
    const unflagged = await writeArchive(
      [
        { name: 'modulepack.json', data: JSON.stringify(manifest) },
        { name: 'modules/café.js', data: ENTRY },
      ],
      'unflagged.lmpack',
    );
    await expect(makeHarness().installer.prepare(unflagged)).resolves.toMatchObject({
      ok: false,
      reason: 'invalid-encoding',
    });
    const flagged = await writeArchive(
      [
        { name: 'modulepack.json', data: JSON.stringify(manifest), flags: 0x800 },
        { name: 'modules/café.js', data: ENTRY, flags: 0x800 },
      ],
      'flagged.lmpack',
    );
    const harness = makeHarness({ packsDir: join(root, 'packs-utf8') });
    const prepared = await harness.installer.prepare(flagged);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    await expect(harness.installer.confirm(prepared.summary.token)).resolves.toMatchObject({
      ok: true,
    });
    expect(
      await readFile(join(harness.packsDir, 'acme.tools', 'modules', 'café.js'), 'utf8'),
    ).toBe(ENTRY);
  });

  it('enforces declared size limits at their boundaries', async () => {
    const manifest = JSON.stringify(manifestFor('acme.tools'));
    // One file over 32 MiB declared (ratio kept legal): file-too-large.
    await expectFailure(
      [
        { name: 'modulepack.json', data: manifest },
        {
          name: 'modules/scratchpad.js',
          data: ENTRY,
          method: 8,
          uncompressedSize: MAX_MODULE_PACK_FILE_BYTES + 1,
          compressedSize: 400_000,
        },
      ],
      'file-too-large',
    );
    // Exactly 32 MiB declared passes the limit check and only fails later,
    // when the actual bytes do not match the declaration.
    const exactArchive = await writeArchive(
      [
        { name: 'modulepack.json', data: manifest },
        {
          name: 'modules/scratchpad.js',
          data: ENTRY,
          method: 8,
          uncompressedSize: MAX_MODULE_PACK_FILE_BYTES,
          compressedSize: 400_000,
        },
      ],
      'exact-file-limit.lmpack',
    );
    const exactResult = await makeHarness().installer.prepare(exactArchive);
    expect(exactResult.ok).toBe(false);
    if (!exactResult.ok) expect(exactResult.reason).not.toBe('file-too-large');
    // Manifest over 256 KiB declared: manifest-too-large.
    await expectFailure(
      [
        {
          name: 'modulepack.json',
          data: manifest,
          method: 8,
          uncompressedSize: MAX_MODULE_PACK_MANIFEST_BYTES + 1,
          compressedSize: 4_000,
        },
        { name: 'modules/scratchpad.js', data: ENTRY },
      ],
      'manifest-too-large',
    );
    // Total over 128 MiB declared across files under the per-file cap.
    const chunk = 27 * 1024 * 1024;
    await expectFailure(
      [
        { name: 'modulepack.json', data: manifest },
        { name: 'modules/scratchpad.js', data: ENTRY },
        ...Array.from({ length: 5 }, (_, i) => ({
          name: `modules/extra${i}.js`,
          data: 'x',
          method: 8,
          uncompressedSize: chunk,
          compressedSize: 300_000,
        })),
      ],
      'total-too-large',
    );
    expect(MAX_MODULE_PACK_TOTAL_BYTES).toBe(128 * 1024 * 1024);
  });

  it('uninstalls a pack with a broken manifest', async () => {
    const harness = makeHarness({ packsDir: join(root, 'packs-broken-uninstall') });
    const dir = join(harness.packsDir, 'broken.pack');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'modulepack.json'), '{ broken json', 'utf8');
    expect((await scanModulePacks(harness.packsDir)).packs[0]?.status).toBe('invalid');
    await expect(harness.installer.uninstall('broken.pack')).resolves.toEqual({
      ok: true,
      packId: 'broken.pack',
    });
    expect(await readdir(harness.packsDir)).toEqual([]);
  });
});

describe('module pack execution consent (M3b-1)', () => {
  const previousGrant: ModulePackGrant = {
    permissions: ['commands'],
    version: '1.0.0',
    grantedAt: '2027-01-01T00:00:00.000Z',
  };

  it('records a grant with declared permissions and version on fresh import', async () => {
    const harness = makeHarness({ packsDir: join(root, 'packs-consent-fresh') });
    const archive = await writeArchive(
      zipEntriesFor('acme.tools', {
        manifest: manifestFor('acme.tools', {
          version: '1.2.3',
          permissions: ['commands', 'settings'],
        }),
      }),
      'consent-fresh.lmpack',
    );
    const prepared = await harness.installer.prepare(archive);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    await expect(harness.installer.confirm(prepared.summary.token)).resolves.toMatchObject({
      ok: true,
      replacesExisting: false,
    });
    expect(harness.recordGrant).toHaveBeenCalledTimes(1);
    expect(harness.recordGrant).toHaveBeenCalledWith(
      'acme.tools',
      ['commands', 'settings'],
      '1.2.3',
      [],
      [],
    );
    expect(harness.clearGrant).not.toHaveBeenCalled();
    expect(harness.restoreGrant).not.toHaveBeenCalled();
  });

  it('updates the grant to the new declared permissions on replacement', async () => {
    const harness = makeHarness({ packsDir: join(root, 'packs-consent-replace') });
    await writeFolderPack(harness.packsDir, 'acme.tools', {
      version: '1.0.0',
      permissions: ['commands'],
    });
    const archive = await writeArchive(
      zipEntriesFor('acme.tools', {
        manifest: manifestFor('acme.tools', {
          version: '2.0.0',
          permissions: ['commands', 'settings'],
        }),
      }),
      'consent-replace.lmpack',
    );
    const prepared = await harness.installer.prepare(archive);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.summary).toMatchObject({
      replacesExisting: true,
      existingPermissions: ['commands'],
      permissions: ['commands', 'settings'],
    });
    await expect(harness.installer.confirm(prepared.summary.token)).resolves.toMatchObject({
      ok: true,
      replacesExisting: true,
    });
    expect(harness.recordGrant).toHaveBeenCalledWith(
      'acme.tools',
      ['commands', 'settings'],
      '2.0.0',
      [],
      [],
    );
    expect((await scanModulePacks(harness.packsDir)).packs[0]?.manifest?.version).toBe('2.0.0');
  });

  it('records declared network hosts on import and replacement (M3c-3)', async () => {
    const harness = makeHarness({ packsDir: join(root, 'packs-consent-network') });
    await writeFolderPack(harness.packsDir, 'acme.tools', {
      version: '1.0.0',
      permissions: ['network'],
      network: { hosts: ['a.example.com'] },
    });
    const archive = await writeArchive(
      zipEntriesFor('acme.tools', {
        manifest: manifestFor('acme.tools', {
          version: '2.0.0',
          permissions: ['network'],
          network: { hosts: ['b.example.com', 'a.example.com'] },
        }),
      }),
      'consent-network.lmpack',
    );
    const prepared = await harness.installer.prepare(archive);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.summary).toMatchObject({
      networkHosts: ['a.example.com', 'b.example.com'],
      existingNetworkHosts: ['a.example.com'],
    });
    await expect(harness.installer.confirm(prepared.summary.token)).resolves.toMatchObject({
      ok: true,
      replacesExisting: true,
    });
    expect(harness.recordGrant).toHaveBeenCalledWith(
      'acme.tools',
      ['network'],
      '2.0.0',
      ['a.example.com', 'b.example.com'],
      [],
    );
  });

  it('rolls a fresh import back to staging when recording the grant fails', async () => {
    const harness = makeHarness({
      packsDir: join(root, 'packs-consent-record-fail'),
      recordGrant: async () => ({ ok: false, reason: 'write-failed' }),
    });
    const archive = await writeArchive(zipEntriesFor('acme.tools'), 'consent-fail.lmpack');
    const prepared = await harness.installer.prepare(archive);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    await expect(harness.installer.confirm(prepared.summary.token)).resolves.toMatchObject({
      ok: false,
      reason: 'state-write-failed',
    });
    expect(harness.recordGrant).toHaveBeenCalledWith('acme.tools', [], '1.0.0', [], []);
    expect(harness.removeDisabled).not.toHaveBeenCalled();
    // Folder went back to staging and staging was cleaned: nothing remains.
    expect(await readdir(harness.packsDir)).toEqual([]);
  });

  it('restores the old folder when recording the grant fails on replacement', async () => {
    const harness = makeHarness({
      packsDir: join(root, 'packs-consent-replace-fail'),
      recordGrant: async () => ({ ok: false, reason: 'write-failed' }),
    });
    const oldDir = await writeFolderPack(harness.packsDir, 'acme.tools', {
      version: '1.0.0',
      entry: 'old entry\n',
      permissions: ['commands'],
    });
    const archive = await writeArchive(
      zipEntriesFor('acme.tools', { version: '2.0.0' }),
      'consent-replace-fail.lmpack',
    );
    const prepared = await harness.installer.prepare(archive);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    await expect(harness.installer.confirm(prepared.summary.token)).resolves.toMatchObject({
      ok: false,
      reason: 'state-write-failed',
    });
    expect(await readdir(harness.packsDir)).toEqual(['acme.tools']);
    expect(await readFile(join(oldDir, 'modules', 'scratchpad.js'), 'utf8')).toBe('old entry\n');
    expect((await scanModulePacks(harness.packsDir)).packs[0]?.manifest?.version).toBe('1.0.0');
  });

  it('restores the exact grant snapshot when clearing disabled state fails on fresh import', async () => {
    for (const snapshot of [previousGrant, null] as const) {
      const packsDir = join(
        root,
        snapshot === null ? 'packs-consent-snapshot-null' : 'packs-consent-snapshot-grant',
      );
      const harness = makeHarness({
        packsDir,
        removeDisabled: async () => ({ ok: false, reason: 'write-failed' }),
        snapshotGrant: async () => snapshot,
      });
      const archive = await writeArchive(
        zipEntriesFor('acme.tools'),
        `consent-snapshot-${snapshot === null ? 'null' : 'grant'}.lmpack`,
      );
      const prepared = await harness.installer.prepare(archive);
      expect(prepared.ok).toBe(true);
      if (!prepared.ok) return;
      await expect(harness.installer.confirm(prepared.summary.token)).resolves.toMatchObject({
        ok: false,
        reason: 'state-write-failed',
      });
      expect(harness.snapshotGrant).toHaveBeenCalledWith('acme.tools');
      expect(harness.recordGrant).toHaveBeenCalledWith('acme.tools', [], '1.0.0', [], []);
      // Rollback restores the snapshot verbatim (absence included), never a
      // grant invented from the new manifest.
      expect(harness.restoreGrant).toHaveBeenCalledTimes(1);
      expect(harness.restoreGrant).toHaveBeenCalledWith('acme.tools', snapshot);
      expect(await readdir(packsDir)).toEqual([]);
    }
  });

  it('clears the grant on uninstall', async () => {
    const harness = makeHarness({ packsDir: join(root, 'packs-consent-uninstall') });
    await writeFolderPack(harness.packsDir, 'acme.tools');
    await expect(harness.installer.uninstall('acme.tools')).resolves.toEqual({
      ok: true,
      packId: 'acme.tools',
    });
    expect(harness.clearGrant).toHaveBeenCalledTimes(1);
    expect(harness.clearGrant).toHaveBeenCalledWith('acme.tools');
    expect(harness.restoreGrant).not.toHaveBeenCalled();
    expect(await readdir(harness.packsDir)).toEqual([]);
  });

  it('restores the folder when clearing the grant fails on uninstall', async () => {
    const harness = makeHarness({
      packsDir: join(root, 'packs-consent-uninstall-clear-fail'),
      clearGrant: async () => ({ ok: false, reason: 'write-failed' }),
      snapshotGrant: async () => previousGrant,
    });
    const dir = await writeFolderPack(harness.packsDir, 'acme.tools');
    await expect(harness.installer.uninstall('acme.tools')).resolves.toMatchObject({
      ok: false,
      reason: 'state-write-failed',
    });
    expect(harness.clearGrant).toHaveBeenCalledWith('acme.tools');
    expect(harness.removeDisabled).not.toHaveBeenCalled();
    expect(await readdir(harness.packsDir)).toEqual(['acme.tools']);
    expect(await readFile(join(dir, 'modules', 'scratchpad.js'), 'utf8')).toBe(ENTRY);
  });

  it('restores folder and grant snapshot when clearing disabled state fails on uninstall', async () => {
    for (const snapshot of [previousGrant, null] as const) {
      const packsDir = join(
        root,
        snapshot === null
          ? 'packs-consent-uninstall-state-null'
          : 'packs-consent-uninstall-state-grant',
      );
      const harness = makeHarness({
        packsDir,
        removeDisabled: async () => ({ ok: false, reason: 'write-failed' }),
        snapshotGrant: async () => snapshot,
      });
      const dir = await writeFolderPack(packsDir, 'acme.tools');
      await expect(harness.installer.uninstall('acme.tools')).resolves.toMatchObject({
        ok: false,
        reason: 'state-write-failed',
      });
      expect(harness.clearGrant).toHaveBeenCalledWith('acme.tools');
      expect(harness.restoreGrant).toHaveBeenCalledTimes(1);
      expect(harness.restoreGrant).toHaveBeenCalledWith('acme.tools', snapshot);
      expect(await readdir(packsDir)).toEqual(['acme.tools']);
      expect(await readFile(join(dir, 'modules', 'scratchpad.js'), 'utf8')).toBe(ENTRY);
    }
  });
});

describe('module pack live unload (M3c-1, stop-first v0.5.0)', () => {
  it('stops before fresh import, replacement and uninstall, then reconciles', async () => {
    const harness = makeHarness();
    const first = await writeArchive(zipEntriesFor('acme.tools', { version: '1.0.0' }), 'v1.lmpack');
    const prepared1 = await harness.installer.prepare(first);
    if (!prepared1.ok) throw new Error('prepare failed');
    await expect(harness.installer.confirm(prepared1.summary.token)).resolves.toMatchObject({
      ok: true,
      replacesExisting: false,
    });
    // Fresh import stops any stale served instance before the folder lands.
    expect(harness.onUnload).toHaveBeenCalledTimes(1);
    expect(harness.onReconcile).toHaveBeenCalledWith('acme.tools');

    const second = await writeArchive(zipEntriesFor('acme.tools', { version: '2.0.0' }), 'v2.lmpack');
    const prepared2 = await harness.installer.prepare(second);
    if (!prepared2.ok) throw new Error('prepare failed');
    expect(prepared2.summary.replacesExisting).toBe(true);
    await expect(harness.installer.confirm(prepared2.summary.token)).resolves.toMatchObject({
      ok: true,
      replacesExisting: true,
    });
    expect(harness.onUnload).toHaveBeenCalledTimes(2);
    expect(harness.onUnload).toHaveBeenLastCalledWith({ packId: 'acme.tools', reason: 'replaced' });

    await expect(harness.installer.uninstall('acme.tools')).resolves.toMatchObject({ ok: true });
    expect(harness.onUnload).toHaveBeenCalledTimes(3);
    expect(harness.onUnload).toHaveBeenLastCalledWith({
      packId: 'acme.tools',
      reason: 'uninstalled',
    });
  });

  it('stops first and reconciles (restarts old) when replacement/uninstall rolls back', async () => {
    // Replacement whose consent write fails restores the old folder.
    const replaceHarness = makeHarness({
      recordGrant: async () => ({ ok: false, reason: 'write-failed' }),
    });
    await writeFolderPack(replaceHarness.packsDir, 'acme.tools', { version: '1.0.0' });
    const archive = await writeArchive(zipEntriesFor('acme.tools', { version: '2.0.0' }), 'v2.lmpack');
    const prepared = await replaceHarness.installer.prepare(archive);
    if (!prepared.ok) throw new Error('prepare failed');
    await expect(
      replaceHarness.installer.confirm(prepared.summary.token),
    ).resolves.toMatchObject({ ok: false, reason: 'state-write-failed' });
    expect(replaceHarness.onUnload).toHaveBeenCalledWith({ packId: 'acme.tools', reason: 'replaced' });
    expect(replaceHarness.onReconcile).toHaveBeenCalledWith('acme.tools');
    expect(await readdir(replaceHarness.packsDir)).toEqual(['acme.tools']);

    // Uninstall whose consent removal fails restores the folder.
    const uninstallHarness = makeHarness({
      packsDir: join(root, 'packs-rollback'),
      clearGrant: async () => ({ ok: false, reason: 'write-failed' }),
    });
    await writeFolderPack(uninstallHarness.packsDir, 'acme.tools');
    await expect(uninstallHarness.installer.uninstall('acme.tools')).resolves.toMatchObject({
      ok: false,
      reason: 'state-write-failed',
    });
    expect(uninstallHarness.onUnload).toHaveBeenCalledWith({ packId: 'acme.tools', reason: 'uninstalled' });
    expect(uninstallHarness.onReconcile).toHaveBeenCalledWith('acme.tools');
    expect(await readdir(uninstallHarness.packsDir)).toEqual(['acme.tools']);
  });
  it('deletes orphan secrets on fresh import and records declared secrets (M4a-1)', async () => {
    const harness = makeHarness({
      secretTexts: new Map([['acme.tools', JSON.stringify({ api_key: 'cipher' })]]),
    });
    const archive = await writeArchive(
      zipEntriesFor('acme.tools', {
        manifest: manifestFor('acme.tools', {
          permissions: ['network', 'secrets'],
          network: { hosts: ['a.example.com'] },
          secrets: [
            { id: 'api_key', label: { ja: 'APIキー', en: 'API key' }, hosts: ['a.example.com'] },
          ],
        }),
      }),
      'secrets-fresh.lmpack',
    );
    const prepared = await harness.installer.prepare(archive);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.summary.secrets).toEqual([
      { id: 'api_key', label: { ja: 'APIキー', en: 'API key' }, hosts: ['a.example.com'] },
    ]);
    await expect(harness.installer.confirm(prepared.summary.token)).resolves.toMatchObject({
      ok: true,
    });
    // No consent continuity on a fresh import: the orphan value is gone.
    expect(harness.secretTexts.has('acme.tools')).toBe(false);
    expect(harness.recordGrant).toHaveBeenCalledWith(
      'acme.tools',
      ['network', 'secrets'],
      '1.0.0',
      ['a.example.com'],
      [{ id: 'api_key', hosts: ['a.example.com'] }],
    );
  });

  it('restores orphan secrets when a fresh import rolls back (M4a-1)', async () => {
    const orphan = JSON.stringify({ api_key: 'cipher' });
    const harness = makeHarness({
      recordGrant: async () => ({ ok: false, reason: 'write-failed' }),
      secretTexts: new Map([['acme.tools', orphan]]),
    });
    const archive = await writeArchive(zipEntriesFor('acme.tools'), 'secrets-rollback.lmpack');
    const prepared = await harness.installer.prepare(archive);
    if (!prepared.ok) throw new Error('prepare failed');
    await expect(harness.installer.confirm(prepared.summary.token)).resolves.toMatchObject({
      ok: false,
      reason: 'state-write-failed',
    });
    expect(harness.secretTexts.get('acme.tools')).toBe(orphan);
  });

  it('prunes removed/narrowed secrets on replacement, keeps widened ones (M4a-1)', async () => {
    const previousGrant: ModulePackGrant = {
      permissions: ['network', 'secrets'],
      hosts: ['a.example.com', 'b.example.com'],
      secrets: [
        { id: 'api_key', hosts: ['a.example.com', 'b.example.com'] },
        { id: 'other_key', hosts: ['b.example.com'] },
      ],
      version: '1.0.0',
      grantedAt: '2027-01-01T00:00:00.000Z',
    };
    const stored = JSON.stringify({ api_key: 'cipher-a', other_key: 'cipher-b' });
    const harness = makeHarness({
      snapshotGrant: async () => previousGrant,
      secretTexts: new Map([['acme.tools', stored]]),
    });
    await writeFolderPack(harness.packsDir, 'acme.tools', {
      version: '1.0.0',
      permissions: ['network', 'secrets'],
      network: { hosts: ['a.example.com', 'b.example.com'] },
      secrets: [
        { id: 'api_key', label: { ja: 'A', en: 'A' }, hosts: ['a.example.com', 'b.example.com'] },
        { id: 'other_key', label: { ja: 'B', en: 'B' }, hosts: ['b.example.com'] },
      ],
    });
    // api_key narrows to a.example.com and other_key disappears.
    const archive = await writeArchive(
      zipEntriesFor('acme.tools', {
        manifest: manifestFor('acme.tools', {
          version: '2.0.0',
          permissions: ['network', 'secrets'],
          network: { hosts: ['a.example.com', 'b.example.com'] },
          secrets: [{ id: 'api_key', label: { ja: 'A', en: 'A' }, hosts: ['a.example.com'] }],
        }),
      }),
      'secrets-replace.lmpack',
    );
    const prepared = await harness.installer.prepare(archive);
    if (!prepared.ok) throw new Error('prepare failed');
    expect(prepared.summary.existingSecrets).toEqual(previousGrant.secrets);
    await expect(harness.installer.confirm(prepared.summary.token)).resolves.toMatchObject({
      ok: true,
      replacesExisting: true,
    });
    expect(harness.secretTexts.has('acme.tools')).toBe(false);
  });

  it('deletes stored secrets on uninstall and restores them on rollback (M4a-1)', async () => {
    const stored = JSON.stringify({ api_key: 'cipher' });
    const harness = makeHarness({
      secretTexts: new Map([['acme.tools', stored]]),
    });
    await writeFolderPack(harness.packsDir, 'acme.tools');
    await expect(harness.installer.uninstall('acme.tools')).resolves.toMatchObject({
      ok: true,
    });
    expect(harness.deleteSecrets).toHaveBeenCalledWith('acme.tools');
    expect(harness.secretTexts.has('acme.tools')).toBe(false);

    const rollback = makeHarness({
      packsDir: join(root, 'packs-secrets-rollback'),
      removeDisabled: async () => ({ ok: false, reason: 'write-failed' }),
      secretTexts: new Map([['acme.tools', stored]]),
    });
    await writeFolderPack(rollback.packsDir, 'acme.tools');
    await expect(rollback.installer.uninstall('acme.tools')).resolves.toMatchObject({
      ok: false,
      reason: 'state-write-failed',
    });
    expect(rollback.secretTexts.get('acme.tools')).toBe(stored);
    expect(await readdir(rollback.packsDir)).toEqual(['acme.tools']);
  });
});
