// @vitest-environment node
import { posix } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createModulePackFiles } from '../../../src/main/modulepack-files';
import type {
  ModulePackFileDialogOptions,
  ModulePackFilesFs,
  ModulePackFilesLogEntry,
} from '../../../src/main/modulepack-files';
import type { ModulePackFilesResult } from '../../../src/shared/modulepack-loader';
import type { PackPermission } from '../../../src/shared/modulepack';

const MIB = 1024 * 1024;

type FakeNode =
  | { kind: 'file'; content: Buffer; sizeOverride?: number }
  | { kind: 'dir' }
  | { kind: 'symlink'; target: string };

function fsError(code: string): Error & { code: string } {
  const error = new Error(code) as Error & { code: string };
  error.code = code;
  return error;
}

/**
 * In-memory fs with symlink-aware realpath; no real files are touched.
 * Paths are POSIX-shaped on every host: production joins with the host
 * separator (backslashes on Windows), so incoming paths are normalized
 * to '/' and internal joins use posix, keeping node keys consistent.
 */
class FakeFs implements ModulePackFilesFs {
  readonly nodes = new Map<string, FakeNode>([
    ['/', { kind: 'dir' }],
    ['/work', { kind: 'dir' }],
    ['/data', { kind: 'dir' }],
    ['/app', { kind: 'dir' }],
    ['/elsewhere', { kind: 'dir' }],
  ]);
  failWrite = false;
  failRename = false;
  readonly readLengths: number[] = [];
  readonly unlinked: string[] = [];

  private normalize(path: string): string {
    return path.replace(/\\/g, '/');
  }

  addFile(path: string, content: string | Buffer): void {
    this.nodes.set(this.normalize(path), {
      kind: 'file',
      content: typeof content === 'string' ? Buffer.from(content, 'utf8') : content,
    });
  }

  addDir(path: string): void {
    this.nodes.set(this.normalize(path), { kind: 'dir' });
  }

  addSymlink(path: string, target: string): void {
    this.nodes.set(this.normalize(path), { kind: 'symlink', target: this.normalize(target) });
  }

  content(path: string): string {
    const node = this.nodes.get(this.normalize(path));
    if (node?.kind !== 'file') throw new Error(`no file at ${path}`);
    return node.content.toString('utf8');
  }

  private resolve(rawPath: string, followFinal: boolean, depth = 0): string {
    if (depth > 16) throw fsError('ELOOP');
    const path = this.normalize(rawPath);
    const parent = posix.dirname(path);
    const realParent = parent === path ? path : this.resolve(parent, true, depth + 1);
    const candidate = parent === path ? path : posix.join(realParent, posix.basename(path));
    const node = this.nodes.get(candidate);
    if (node === undefined) throw fsError('ENOENT');
    if (node.kind === 'symlink' && followFinal) {
      return this.resolve(node.target, true, depth + 1);
    }
    return candidate;
  }

  async realpath(path: string): Promise<string> {
    return this.resolve(path, true);
  }

  async lstat(path: string) {
    const resolved = this.resolve(path, false);
    const node = this.nodes.get(resolved) as FakeNode;
    return {
      isFile: () => node.kind === 'file',
      isSymbolicLink: () => node.kind === 'symlink',
      size: node.kind === 'file' ? (node.sizeOverride ?? node.content.length) : 0,
    };
  }

  async open(path: string) {
    const resolved = this.resolve(path, true);
    const node = this.nodes.get(resolved);
    if (node?.kind !== 'file') throw fsError('EISDIR');
    const content = node.content;
    return {
      read: async (buffer: Uint8Array, offset: number, length: number, position: number) => {
        this.readLengths.push(length);
        const slice = content.subarray(position, position + length);
        buffer.set(slice, offset);
        return { bytesRead: slice.length };
      },
      close: async () => undefined,
    };
  }

  async writeFile(path: string, data: string, options: { flag: string }): Promise<void> {
    if (this.failWrite) throw fsError('ENOSPC');
    const normalized = this.normalize(path);
    const resolved = this.resolve(posix.dirname(normalized), true);
    const target = posix.join(resolved, posix.basename(normalized));
    if (options.flag === 'wx' && this.nodes.has(target)) throw fsError('EEXIST');
    this.nodes.set(target, { kind: 'file', content: Buffer.from(data, 'utf8') });
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    if (this.failRename) throw fsError('EPERM');
    const from = this.normalize(oldPath);
    const node = this.nodes.get(from);
    if (node === undefined) throw fsError('ENOENT');
    this.nodes.delete(from);
    this.nodes.set(this.normalize(newPath), node);
  }

  async unlink(path: string): Promise<void> {
    const normalized = this.normalize(path);
    this.unlinked.push(normalized);
    if (!this.nodes.delete(normalized)) throw fsError('ENOENT');
  }
}

type DialogOutcome<T> = T | (() => Promise<T>);

interface Harness {
  fs: FakeFs;
  logs: ModulePackFilesLogEntry[];
  openOptions: ModulePackFileDialogOptions[];
  saveOptions: ModulePackFileDialogOptions[];
  openQueue: Array<DialogOutcome<{ canceled: boolean; filePaths: string[] }>>;
  saveQueue: Array<DialogOutcome<{ canceled: boolean; filePath?: string }>>;
  served: Set<string>;
  grants: Map<string, PackPermission[]>;
  advance(ms: number): void;
  operate(
    packId: string,
    moduleId: string,
    request: unknown,
  ): Promise<ModulePackFilesResult>;
  abortPack(packId: string): void;
  open(packId?: string, moduleId?: string): Promise<ModulePackFilesResult>;
  save(packId?: string, moduleId?: string): Promise<ModulePackFilesResult>;
}

function makeHarness(
  overrides: { platform?: NodeJS.Platform; protectedRoots?: string[] } = {},
): Harness {
  const fs = new FakeFs();
  const logs: ModulePackFilesLogEntry[] = [];
  const openOptions: ModulePackFileDialogOptions[] = [];
  const saveOptions: ModulePackFileDialogOptions[] = [];
  const openQueue: Harness['openQueue'] = [];
  const saveQueue: Harness['saveQueue'] = [];
  const served = new Set(['acme.files', 'acme.other']);
  const grants = new Map<string, PackPermission[]>([
    ['acme.files', ['files']],
    ['acme.other', ['files']],
  ]);
  let clock = 1_000_000;
  let counter = 0;
  const controller = createModulePackFiles({
    isServed: (packId) => served.has(packId),
    grantedPermissions: (packId) => grants.get(packId) ?? [],
    // Every module declares `files` except 'quiet' (M4b narrowing tests).
    modulePermissions: (_packId, moduleId) => (moduleId === 'quiet' ? [] : ['files']),
    showOpenDialog: async (options) => {
      openOptions.push(options);
      const next = openQueue.shift() ?? { canceled: true, filePaths: [] };
      return typeof next === 'function' ? next() : next;
    },
    showSaveDialog: async (options) => {
      saveOptions.push(options);
      const next = saveQueue.shift() ?? { canceled: true };
      return typeof next === 'function' ? next() : next;
    },
    fs,
    protectedRoots: overrides.protectedRoots ?? ['/data', '/app'],
    now: () => clock,
    randomBytes: (size) => {
      counter += 1;
      return Buffer.alloc(size, counter % 251);
    },
    log: (entry) => logs.push(entry),
    ...(overrides.platform === undefined ? {} : { platform: overrides.platform }),
  });
  const operate = (packId: string, moduleId: string, request: unknown) =>
    controller.operate(packId, moduleId, request);
  return {
    fs,
    logs,
    openOptions,
    saveOptions,
    openQueue,
    saveQueue,
    served,
    grants,
    advance: (ms) => {
      clock += ms;
    },
    operate,
    abortPack: (packId) => controller.abortPack(packId),
    open: (packId = 'acme.files', moduleId = 'panel') =>
      operate(packId, moduleId, { op: 'open' }),
    save: (packId = 'acme.files', moduleId = 'panel') =>
      operate(packId, moduleId, { op: 'save' }),
  };
}

function valueOf(result: ModulePackFilesResult): Record<string, unknown> {
  if (!result.ok) throw new Error(`expected ok, got ${result.reason}: ${result.message}`);
  return result.value as Record<string, unknown>;
}

function reasonOf(result: ModulePackFilesResult): string {
  if (result.ok) throw new Error(`expected failure, got ${JSON.stringify(result.value)}`);
  return result.reason;
}

async function openHandle(h: Harness, path = '/work/notes.txt'): Promise<string> {
  h.openQueue.push({ canceled: false, filePaths: [path] });
  return valueOf(await h.open())['handle'] as string;
}

async function saveHandle(h: Harness, path = '/work/out.txt'): Promise<string> {
  h.saveQueue.push({ canceled: false, filePath: path });
  return valueOf(await h.save())['handle'] as string;
}

describe('modulepack files (M3c-5)', () => {
  it('opens a chosen file, returns an opaque handle, and reads text', async () => {
    const h = makeHarness();
    h.fs.addFile('/work/notes.txt', 'hello\n');
    const handle = await openHandle(h);
    expect(handle).toMatch(/^fh_[A-Za-z0-9_-]{22}$/);
    const opened = valueOf(
      await (async () => {
        h.openQueue.push({ canceled: false, filePaths: ['/work/notes.txt'] });
        return h.open();
      })(),
    );
    expect(opened).toMatchObject({ name: 'notes.txt', size: 6 });
    expect(JSON.stringify(opened)).not.toContain('/work');
    const read = valueOf(await h.operate('acme.files', 'panel', { op: 'readText', handle }));
    expect(read).toEqual({ text: 'hello\n', size: 6 });
    expect(h.openOptions[0]?.properties).toEqual(['openFile']);
  });

  it('saves through a write handle with temp file + rename', async () => {
    const h = makeHarness();
    const handle = await saveHandle(h);
    const written = await h.operate('acme.files', 'panel', {
      op: 'writeText',
      handle,
      text: 'written\n',
    });
    expect(written).toEqual({ ok: true, value: null });
    expect(h.fs.content('/work/out.txt')).toBe('written\n');
    expect([...h.fs.nodes.keys()].some((path) => path.endsWith('.tmp'))).toBe(false);
    // Overwriting an existing chosen file works the same way.
    await h.operate('acme.files', 'panel', { op: 'writeText', handle, text: 'again' });
    expect(h.fs.content('/work/out.txt')).toBe('again');
  });

  it('cancelled dialogs resolve to null', async () => {
    const h = makeHarness();
    h.openQueue.push({ canceled: true, filePaths: [] });
    await expect(h.open()).resolves.toEqual({ ok: true, value: null });
    h.saveQueue.push({ canceled: true });
    await expect(h.save()).resolves.toEqual({ ok: true, value: null });
  });

  it('denies every operation without the permission or while not served', async () => {
    const h = makeHarness();
    h.fs.addFile('/work/notes.txt', 'x');
    const handle = await openHandle(h);
    const requests: unknown[] = [
      { op: 'open' },
      { op: 'save' },
      { op: 'readText', handle },
      { op: 'writeText', handle, text: 'x' },
      { op: 'release', handle },
    ];
    h.grants.set('acme.files', ['commands']);
    for (const request of requests) {
      expect(reasonOf(await h.operate('acme.files', 'panel', request))).toBe(
        'permission-denied',
      );
    }
    h.grants.set('acme.files', ['files']);
    h.served.delete('acme.files');
    for (const request of requests) {
      expect(reasonOf(await h.operate('acme.files', 'panel', request))).toBe(
        'permission-denied',
      );
    }
    // No dialog was shown for the denied open/save attempts.
    expect(h.openOptions).toHaveLength(1);
    expect(h.saveOptions).toHaveLength(0);
  });

  it('denies a module that does not declare files even when the pack is granted (M4b)', async () => {
    const h = makeHarness();
    h.fs.addFile('/work/notes.txt', 'x');
    h.openQueue.push({ canceled: false, filePaths: ['/work/notes.txt'] });
    // 'quiet' declares no permissions; no dialog is shown for it.
    expect(reasonOf(await h.operate('acme.files', 'quiet', { op: 'open' }))).toBe(
      'permission-denied',
    );
    expect(h.openOptions).toHaveLength(0);
    // The sibling module declaring `files` is unaffected.
    const opened = await h.open();
    expect(opened.ok).toBe(true);
    expect(h.openOptions).toHaveLength(1);
  });

  it('rejects handles of another pack or module and wrong-mode use', async () => {
    const h = makeHarness();
    h.fs.addFile('/work/notes.txt', 'x');
    const read = await openHandle(h);
    const write = await saveHandle(h);
    expect(
      reasonOf(await h.operate('acme.other', 'panel', { op: 'readText', handle: read })),
    ).toBe('invalid-handle');
    expect(
      reasonOf(await h.operate('acme.files', 'other', { op: 'readText', handle: read })),
    ).toBe('invalid-handle');
    expect(
      reasonOf(
        await h.operate('acme.files', 'panel', { op: 'writeText', handle: read, text: 'y' }),
      ),
    ).toBe('invalid-handle');
    expect(
      reasonOf(await h.operate('acme.files', 'panel', { op: 'readText', handle: write })),
    ).toBe('invalid-handle');
    expect(
      reasonOf(await h.operate('acme.files', 'panel', { op: 'readText', handle: 'fh_nope' })),
    ).toBe('invalid-handle');
    // Releasing another pack's handle fails and does not revoke it.
    expect(
      reasonOf(await h.operate('acme.other', 'panel', { op: 'release', handle: read })),
    ).toBe('invalid-handle');
    await expect(
      h.operate('acme.files', 'panel', { op: 'readText', handle: read }),
    ).resolves.toMatchObject({ ok: true });
  });

  it('release revokes a handle and succeeds when it does not exist', async () => {
    const h = makeHarness();
    h.fs.addFile('/work/notes.txt', 'x');
    const handle = await openHandle(h);
    await expect(
      h.operate('acme.files', 'panel', { op: 'release', handle }),
    ).resolves.toEqual({ ok: true, value: null });
    expect(
      reasonOf(await h.operate('acme.files', 'panel', { op: 'readText', handle })),
    ).toBe('invalid-handle');
    await expect(
      h.operate('acme.files', 'panel', { op: 'release', handle: 'fh_missing' }),
    ).resolves.toEqual({ ok: true, value: null });
  });

  it('refuses protected paths for read and write, including case variants', async () => {
    const h = makeHarness();
    h.fs.addFile('/data/secret.txt', 's');
    h.fs.addFile('/app/config.txt', 'c');
    h.openQueue.push({ canceled: false, filePaths: ['/data/secret.txt'] });
    expect(reasonOf(await h.open())).toBe('path-denied');
    h.openQueue.push({ canceled: false, filePaths: ['/app/config.txt'] });
    expect(reasonOf(await h.open())).toBe('path-denied');
    h.saveQueue.push({ canceled: false, filePath: '/data/new.txt' });
    expect(reasonOf(await h.save())).toBe('path-denied');
    // A sibling sharing a name prefix is not inside the protected root.
    h.fs.addDir('/database');
    h.fs.addFile('/database/ok.txt', 'ok');
    h.openQueue.push({ canceled: false, filePaths: ['/database/ok.txt'] });
    await expect(h.open()).resolves.toMatchObject({ ok: true });

    const mac = makeHarness({ platform: 'darwin' });
    mac.fs.addDir('/DATA');
    mac.fs.addFile('/DATA/secret.txt', 's');
    mac.openQueue.push({ canceled: false, filePaths: ['/DATA/secret.txt'] });
    expect(reasonOf(await mac.open())).toBe('path-denied');
  });

  it('refuses reads and writes under the executable and userData roots', async () => {
    const h = makeHarness({
      protectedRoots: ['/data', '/app', '/install', '/user-data'],
    });
    h.fs.addDir('/install');
    h.fs.addDir('/user-data');
    for (const root of ['/install', '/user-data']) {
      h.fs.addFile(`${root}/existing.txt`, 'x');
      h.openQueue.push({ canceled: false, filePaths: [`${root}/existing.txt`] });
      expect(reasonOf(await h.open()), root).toBe('path-denied');
      h.saveQueue.push({ canceled: false, filePath: `${root}/new.txt` });
      expect(reasonOf(await h.save()), root).toBe('path-denied');
      h.advance(7_000); // stay under the per-minute dialog budget
    }
  });

  it('refuses symlinks into protected roots and post-selection swaps', async () => {
    const h = makeHarness();
    h.fs.addFile('/data/secret.txt', 's');
    h.fs.addSymlink('/work/link.txt', '/data/secret.txt');
    h.openQueue.push({ canceled: false, filePaths: ['/work/link.txt'] });
    expect(reasonOf(await h.open())).toBe('path-denied');

    h.fs.addFile('/work/notes.txt', 'original');
    h.fs.addFile('/elsewhere/other.txt', 'other');
    const read = await openHandle(h);
    // The chosen file is replaced by a symlink after selection.
    h.fs.addSymlink('/work/notes.txt', '/elsewhere/other.txt');
    expect(
      reasonOf(await h.operate('acme.files', 'panel', { op: 'readText', handle: read })),
    ).toBe('path-denied');

    const write = await saveHandle(h);
    h.fs.addSymlink('/work/out.txt', '/elsewhere/other.txt');
    expect(
      reasonOf(
        await h.operate('acme.files', 'panel', { op: 'writeText', handle: write, text: 'y' }),
      ),
    ).toBe('path-denied');
    expect(h.fs.content('/elsewhere/other.txt')).toBe('other');

    // Choosing an existing symlink as the save target is refused outright.
    h.saveQueue.push({ canceled: false, filePath: '/work/link.txt' });
    expect(reasonOf(await h.save())).toBe('path-denied');
  });

  it('refuses a swapped parent directory on write', async () => {
    const h = makeHarness();
    const write = await saveHandle(h);
    h.fs.addSymlink('/work', '/elsewhere');
    expect(
      reasonOf(
        await h.operate('acme.files', 'panel', { op: 'writeText', handle: write, text: 'y' }),
      ),
    ).toBe('path-denied');
  });

  it('refuses directories and reports fs failures by code only', async () => {
    const h = makeHarness();
    h.openQueue.push({ canceled: false, filePaths: ['/work'] });
    expect(reasonOf(await h.open())).toBe('path-denied');
    h.saveQueue.push({ canceled: false, filePath: '/work' });
    expect(reasonOf(await h.save())).toBe('path-denied');
    h.openQueue.push({ canceled: false, filePaths: ['/work/missing.txt'] });
    const missing = await h.open();
    expect(reasonOf(missing)).toBe('file-error');
    if (!missing.ok) {
      expect(missing.message).toContain('ENOENT');
      expect(missing.message).not.toContain('/work');
    }
  });

  it('enforces the 1 MiB boundary for read and write', async () => {
    const h = makeHarness();
    h.fs.addFile('/work/exact.txt', Buffer.alloc(MIB, 0x61));
    const exact = await openHandle(h, '/work/exact.txt');
    const read = valueOf(await h.operate('acme.files', 'panel', { op: 'readText', handle: exact }));
    expect(read['size']).toBe(MIB);
    expect((read['text'] as string).length).toBe(MIB);

    h.fs.addFile('/work/over.txt', Buffer.alloc(MIB + 1, 0x61));
    const over = await openHandle(h, '/work/over.txt');
    expect(
      reasonOf(await h.operate('acme.files', 'panel', { op: 'readText', handle: over })),
    ).toBe('quota-exceeded');

    const write = await saveHandle(h);
    await expect(
      h.operate('acme.files', 'panel', {
        op: 'writeText',
        handle: write,
        text: 'a'.repeat(MIB),
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(
      reasonOf(
        await h.operate('acme.files', 'panel', {
          op: 'writeText',
          handle: write,
          text: 'a'.repeat(MIB + 1),
        }),
      ),
    ).toBe('quota-exceeded');
    // The cap is UTF-8 bytes, not characters.
    expect(
      reasonOf(
        await h.operate('acme.files', 'panel', {
          op: 'writeText',
          handle: write,
          text: 'あ'.repeat(400_000),
        }),
      ),
    ).toBe('quota-exceeded');
  });

  it('caps reads at limit + 1 bytes when the file grows after stat', async () => {
    const h = makeHarness();
    h.fs.addFile('/work/growing.txt', Buffer.alloc(MIB + 100, 0x61));
    const node = h.fs.nodes.get('/work/growing.txt');
    if (node?.kind === 'file') node.sizeOverride = 10;
    const handle = await openHandle(h, '/work/growing.txt');
    expect(
      reasonOf(await h.operate('acme.files', 'panel', { op: 'readText', handle })),
    ).toBe('quota-exceeded');
    const requested = h.fs.readLengths.reduce((sum, length) => sum + length, 0);
    expect(requested).toBeLessThanOrEqual(MIB + 1);
  });

  it('rejects invalid UTF-8 and strips a BOM', async () => {
    const h = makeHarness();
    h.fs.addFile('/work/binary.bin', Buffer.from([0x61, 0xff, 0x62]));
    const binary = await openHandle(h, '/work/binary.bin');
    expect(
      reasonOf(await h.operate('acme.files', 'panel', { op: 'readText', handle: binary })),
    ).toBe('invalid-encoding');

    h.fs.addFile(
      '/work/bom.txt',
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hi', 'utf8')]),
    );
    const bom = await openHandle(h, '/work/bom.txt');
    expect(valueOf(await h.operate('acme.files', 'panel', { op: 'readText', handle: bom }))).toEqual({
      text: 'hi',
      size: 5,
    });
  });

  it('removes the temp file and keeps the original when rename fails', async () => {
    const h = makeHarness();
    h.fs.addFile('/work/out.txt', 'original');
    const write = await saveHandle(h);
    h.fs.failRename = true;
    const result = await h.operate('acme.files', 'panel', {
      op: 'writeText',
      handle: write,
      text: 'new',
    });
    expect(reasonOf(result)).toBe('file-error');
    expect(h.fs.content('/work/out.txt')).toBe('original');
    expect([...h.fs.nodes.keys()].some((path) => path.endsWith('.tmp'))).toBe(false);
    expect(h.fs.unlinked.some((path) => path.endsWith('.tmp'))).toBe(true);
    expect(
      h.fs.unlinked.some((path) =>
        /^\.layoutapp-[0-9a-f]{16}\.tmp$/.test(path.split('/').at(-1) ?? ''),
      ),
    ).toBe(true);

    h.fs.failRename = false;
    h.fs.failWrite = true;
    expect(
      reasonOf(
        await h.operate('acme.files', 'panel', { op: 'writeText', handle: write, text: 'new' }),
      ),
    ).toBe('file-error');
    expect(h.fs.content('/work/out.txt')).toBe('original');
  });

  it('denies executable save extensions, ADS, trimmed and reserved names', async () => {
    const h = makeHarness();
    for (const name of [
      'evil.exe',
      'evil.EXE',
      'evil.txt.bat',
      'script.ps1',
      'link.lnk',
      '.bat',
      '.ps1',
      '.lnk',
      'module.psm1',
      'manifest.psd1',
      'format.ps1xml',
      'help.chm',
      'launch.jnlp',
      'patch.msp',
      'transform.mst',
      'deploy.application',
      'widget.gadget',
      'script.ws',
      'component.wsc',
      'scriptlet.sct',
      'addin.xll',
      'driver.sys',
      'driver.drv',
      'control.ocx',
      'a.txt:stream',
      'name.',
      'name ',
      // Windows reserved device names, with or without an extension.
      // CON.txt was observed saving successfully on a real machine
      // (2027-01-02 GUI check); the dialog does not refuse it.
      'CON',
      'CON.txt',
      'prn.md',
      'AUX',
      'nul.json',
      'COM1.txt',
      'com9',
      'LPT1.txt',
      'lpt9',
    ]) {
      h.saveQueue.push({ canceled: false, filePath: `/work/${name}` });
      expect(reasonOf(await h.save()), name).toBe('path-denied');
      h.advance(7_000); // stay under the per-minute dialog budget
    }
    for (const name of ['evil.exe.txt', 'a.txt', 'README', 'console.txt', 'COM10.txt', 'com0.txt']) {
      h.saveQueue.push({ canceled: false, filePath: `/work/${name}` });
      await expect(h.save(), name).resolves.toMatchObject({ ok: true });
      h.advance(7_000);
    }
  });

  it('rejects invalid suggestedName values without showing a dialog', async () => {
    const h = makeHarness();
    for (const suggestedName of [
      'a/b.txt',
      'a\\b.txt',
      'a:b.txt',
      'CON',
      'con.txt',
      'COM1',
      'lpt9.md',
      'name.',
      'name ',
      'a\nb.txt',
      '',
      'x'.repeat(129),
    ]) {
      const result = await h.operate('acme.files', 'panel', { op: 'save', suggestedName });
      expect(reasonOf(result), JSON.stringify(suggestedName)).toBe('invalid-params');
    }
    expect(h.saveOptions).toHaveLength(0);
    h.saveQueue.push({ canceled: false, filePath: '/work/COM10.txt' });
    await expect(
      h.operate('acme.files', 'panel', { op: 'save', suggestedName: 'COM10.txt' }),
    ).resolves.toMatchObject({ ok: true });
    expect(h.saveOptions[0]?.defaultPath).toBe('COM10.txt');
  });

  it('validates accept filters and maps them to dialog filters', async () => {
    const h = makeHarness();
    h.fs.addFile('/work/notes.txt', 'x');
    for (const accept of [
      [{ description: 'Text', extensions: ['.txt'] }],
      [{ description: 'Text', extensions: ['*'] }],
      [{ description: 'Text', extensions: ['TXT'] }],
      [{ description: 'x'.repeat(65), extensions: ['txt'] }],
      [{ description: 'Text', extensions: [] }],
      Array.from({ length: 9 }, () => ({ description: 'T', extensions: ['txt'] })),
      [{ description: 'Text', extensions: Array.from({ length: 17 }, () => 'txt') }],
      [{ description: 'Text', extensions: ['txt'], extra: true }],
    ]) {
      expect(reasonOf(await h.operate('acme.files', 'panel', { op: 'open', accept }))).toBe(
        'invalid-params',
      );
    }
    h.openQueue.push({ canceled: false, filePaths: ['/work/notes.txt'] });
    await h.operate('acme.files', 'panel', {
      op: 'open',
      accept: [{ description: 'Text', extensions: ['txt', 'md'] }],
    });
    expect(h.openOptions.at(-1)?.filters).toEqual([{ name: 'Text', extensions: ['txt', 'md'] }]);
  });

  it('sanitizes and truncates the host-built dialog title', async () => {
    const h = makeHarness();
    h.openQueue.push({ canceled: true, filePaths: [] });
    await h.operate('acme.files', 'panel', {
      op: 'open',
      dialogTitle: `Pack\u0000Name ${'x'.repeat(200)}`,
    });
    const title = h.openOptions[0]?.title ?? '';
    expect(title.startsWith('PackName ')).toBe(true);
    expect(title.length).toBe(120);
  });

  it('evicts the least recently used handle past 32 per pack', async () => {
    const h = makeHarness();
    h.fs.addFile('/work/notes.txt', 'x');
    const handles: string[] = [];
    for (let i = 0; i < 32; i += 1) {
      handles.push(await openHandle(h));
      h.advance(7_000);
    }
    // Touch the oldest so the second-oldest becomes the eviction victim.
    await h.operate('acme.files', 'panel', { op: 'readText', handle: handles[0] });
    const extra = await openHandle(h);
    expect(
      reasonOf(await h.operate('acme.files', 'panel', { op: 'readText', handle: handles[1] })),
    ).toBe('invalid-handle');
    await expect(
      h.operate('acme.files', 'panel', { op: 'readText', handle: handles[0] }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      h.operate('acme.files', 'panel', { op: 'readText', handle: extra }),
    ).resolves.toMatchObject({ ok: true });
  });

  it('abortPack revokes all handles of the pack only', async () => {
    const h = makeHarness();
    h.fs.addFile('/work/notes.txt', 'x');
    const mine = await openHandle(h);
    h.openQueue.push({ canceled: false, filePaths: ['/work/notes.txt'] });
    const theirs = valueOf(await h.open('acme.other'))['handle'] as string;
    h.abortPack('acme.files');
    expect(
      reasonOf(await h.operate('acme.files', 'panel', { op: 'readText', handle: mine })),
    ).toBe('invalid-handle');
    await expect(
      h.operate('acme.other', 'panel', { op: 'readText', handle: theirs }),
    ).resolves.toMatchObject({ ok: true });
  });

  it('discards the dialog result when the pack stops while it is open', async () => {
    const h = makeHarness();
    h.fs.addFile('/work/notes.txt', 'x');
    let resolveDialog: (value: { canceled: boolean; filePaths: string[] }) => void = () =>
      undefined;
    h.openQueue.push(
      () =>
        new Promise((resolve) => {
          resolveDialog = resolve;
        }),
    );
    const pending = h.open();
    h.served.delete('acme.files');
    resolveDialog({ canceled: false, filePaths: ['/work/notes.txt'] });
    expect(reasonOf(await pending)).toBe('disposed');

    // abortPack during the dialog discards the result the same way.
    h.served.add('acme.files');
    h.openQueue.push(
      () =>
        new Promise((resolve) => {
          resolveDialog = resolve;
        }),
    );
    const second = h.open();
    h.abortPack('acme.files');
    resolveDialog({ canceled: false, filePaths: ['/work/notes.txt'] });
    expect(reasonOf(await second)).toBe('disposed');
  });

  it('allows one dialog at a time across packs', async () => {
    const h = makeHarness();
    let resolveDialog: (value: { canceled: boolean; filePaths: string[] }) => void = () =>
      undefined;
    h.openQueue.push(
      () =>
        new Promise((resolve) => {
          resolveDialog = resolve;
        }),
    );
    const first = h.open();
    expect(reasonOf(await h.open('acme.other'))).toBe('rate-limited');
    expect(reasonOf(await h.save())).toBe('rate-limited');
    resolveDialog({ canceled: true, filePaths: [] });
    await expect(first).resolves.toEqual({ ok: true, value: null });
  });

  it('rate-limits after three consecutive cancels for 30 seconds', async () => {
    const h = makeHarness();
    h.fs.addFile('/work/notes.txt', 'x');
    for (let i = 0; i < 3; i += 1) {
      h.openQueue.push({ canceled: true, filePaths: [] });
      await expect(h.open()).resolves.toEqual({ ok: true, value: null });
    }
    h.openQueue.push({ canceled: false, filePaths: ['/work/notes.txt'] });
    expect(reasonOf(await h.open())).toBe('rate-limited');
    h.advance(30_000);
    await expect(h.open()).resolves.toMatchObject({ ok: true });

    // A successful selection resets the cancel streak.
    for (const outcome of ['cancel', 'cancel', 'ok', 'cancel', 'cancel', 'ok'] as const) {
      h.advance(7_000);
      h.openQueue.push(
        outcome === 'cancel'
          ? { canceled: true, filePaths: [] }
          : { canceled: false, filePaths: ['/work/notes.txt'] },
      );
      await expect(h.open()).resolves.toMatchObject({ ok: true });
    }
  });

  it('rate-limits dialogs to 10 per minute per pack', async () => {
    const h = makeHarness();
    h.fs.addFile('/work/notes.txt', 'x');
    for (let i = 0; i < 10; i += 1) {
      h.openQueue.push({ canceled: false, filePaths: ['/work/notes.txt'] });
      await expect(h.open()).resolves.toMatchObject({ ok: true });
    }
    expect(reasonOf(await h.open())).toBe('rate-limited');
    // Another pack has its own budget.
    h.openQueue.push({ canceled: false, filePaths: ['/work/notes.txt'] });
    await expect(h.open('acme.other')).resolves.toMatchObject({ ok: true });
    h.advance(61_000);
    h.openQueue.push({ canceled: false, filePaths: ['/work/notes.txt'] });
    await expect(h.open()).resolves.toMatchObject({ ok: true });
  });

  it('logs pack, op, handle prefix and bytes, never a path', async () => {
    const h = makeHarness();
    h.fs.addFile('/work/notes.txt', 'hello');
    const handle = await openHandle(h);
    await h.operate('acme.files', 'panel', { op: 'readText', handle });
    const serialized = JSON.stringify(h.logs);
    expect(serialized).not.toContain('/work');
    expect(serialized).not.toContain('notes.txt');
    expect(h.logs).toContainEqual({
      packId: 'acme.files',
      op: 'readText',
      handlePrefix: handle.slice(0, 6),
      bytes: 5,
    });
    for (const entry of h.logs) {
      expect(entry.handlePrefix === undefined || entry.handlePrefix.length <= 6).toBe(true);
    }
  });

  it('rejects malformed requests as invalid-params', async () => {
    const h = makeHarness();
    for (const request of [
      null,
      { op: 'open', path: '/etc/passwd' },
      { op: 'open', permissions: ['files'] },
      { op: 'readText' },
      { op: 'readText', handle: 'x', extra: 1 },
      { op: 'writeText', handle: 'x' },
      { op: 'delete', handle: 'x' },
    ]) {
      expect(reasonOf(await h.operate('acme.files', 'panel', request))).toBe('invalid-params');
    }
    expect(h.openOptions).toHaveLength(0);
  });
});
