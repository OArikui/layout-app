// @vitest-environment node
import { posix } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createModulePackDialogGuard } from '../../../src/main/modulepack-dialog-guard';
import { createModulePackFiles } from '../../../src/main/modulepack-files';
import type { ModulePackFilesFs } from '../../../src/main/modulepack-files';
import { createModulePackFolders } from '../../../src/main/modulepack-folders';
import type {
  ModulePackBroadFolderConfirmInfo,
  ModulePackFoldersFs,
  ModulePackFoldersLogEntry,
} from '../../../src/main/modulepack-folders';
import type { ModulePackDialogOptions } from '../../../src/main/modulepack-dialog-guard';
import type { ModulePackFoldersResult } from '../../../src/shared/modulepack-loader';
import type { PackPermission } from '../../../src/shared/modulepack';

const MIB = 1024 * 1024;

type FakeNode =
  | { kind: 'file'; content: Buffer }
  | { kind: 'dir' }
  | { kind: 'symlink'; target: string }
  | { kind: 'other' };

function fsError(code: string): Error & { code: string } {
  const error = new Error(code) as Error & { code: string };
  error.code = code;
  return error;
}

/**
 * In-memory fs with symlink-aware realpath; no real files are touched.
 * Paths are POSIX-shaped internally (Windows inputs are normalized to
 * `/`), mirroring the files test fake. With `caseInsensitive`, lookups
 * fall back to a case-insensitive key match like NTFS/APFS.
 */
class FakeFs implements ModulePackFoldersFs, ModulePackFilesFs {
  readonly nodes = new Map<string, FakeNode>([
    ['/', { kind: 'dir' }],
    ['/work', { kind: 'dir' }],
    ['/work/sub', { kind: 'dir' }],
    ['/data', { kind: 'dir' }],
    ['/app', { kind: 'dir' }],
    ['/elsewhere', { kind: 'dir' }],
  ]);

  constructor(private readonly caseInsensitive = false) {}

  private normalize(path: string): string {
    const normalized = path.replace(/\\/g, '/');
    if (/^[A-Za-z]:$/.test(normalized)) return `${normalized}/`;
    if (/^[A-Za-z]:\/$/.test(normalized)) return normalized;
    return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized;
  }

  private lookup(path: string): FakeNode | undefined {
    const exact = this.nodes.get(path);
    if (exact !== undefined || !this.caseInsensitive) return exact;
    const lower = path.toLowerCase();
    for (const [key, node] of this.nodes) {
      if (key.toLowerCase() === lower) return node;
    }
    return undefined;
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
    this.nodes.set(this.normalize(path), {
      kind: 'symlink',
      target: this.normalize(target),
    });
  }

  addOther(path: string): void {
    this.nodes.set(this.normalize(path), { kind: 'other' });
  }

  private resolve(rawPath: string, followFinal: boolean, depth = 0): string {
    if (depth > 16) throw fsError('ELOOP');
    const path = this.normalize(rawPath);
    if (path === '/' || /^[A-Za-z]:\/$/.test(path)) {
      if (this.lookup(path) === undefined) throw fsError('ENOENT');
      return path;
    }
    const parent = posix.dirname(path);
    const realParent = parent === path ? path : this.resolve(parent, true, depth + 1);
    const candidate = parent === path ? path : posix.join(realParent, posix.basename(path));
    const node = this.lookup(candidate);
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
    const node = this.lookup(resolved) as FakeNode;
    return {
      isFile: () => node.kind === 'file',
      isDirectory: () => node.kind === 'dir',
      isSymbolicLink: () => node.kind === 'symlink',
      size: node.kind === 'file' ? node.content.length : 0,
    };
  }

  async readdir(path: string): Promise<string[]> {
    const resolved = this.resolve(path, true);
    const node = this.lookup(resolved);
    if (node?.kind !== 'dir') throw fsError('ENOTDIR');
    const names: string[] = [];
    for (const key of this.nodes.keys()) {
      if (key === resolved) continue;
      const parent = posix.dirname(key);
      const sameParent = this.caseInsensitive
        ? parent.toLowerCase() === resolved.toLowerCase()
        : parent === resolved;
      if (sameParent) names.push(posix.basename(key));
    }
    return names;
  }

  async open(path: string) {
    const resolved = this.resolve(path, true);
    const node = this.lookup(resolved);
    if (node?.kind !== 'file') throw fsError('EISDIR');
    const content = node.content;
    return {
      read: async (buffer: Uint8Array, offset: number, length: number, position: number) => {
        const slice = content.subarray(position, position + length);
        buffer.set(slice, offset);
        return { bytesRead: slice.length };
      },
      close: async () => undefined,
    };
  }

  // ModulePackFilesFs remainder, only for the shared-dialog-budget test.
  async writeFile(path: string, data: string): Promise<void> {
    this.addFile(path, data);
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    const node = this.nodes.get(this.normalize(oldPath));
    if (node === undefined) throw fsError('ENOENT');
    this.nodes.delete(this.normalize(oldPath));
    this.nodes.set(this.normalize(newPath), node);
  }

  async unlink(path: string): Promise<void> {
    if (!this.nodes.delete(this.normalize(path))) throw fsError('ENOENT');
  }
}

type DialogOutcome =
  | { canceled: boolean; filePaths: string[] }
  | (() => Promise<{
      canceled: boolean;
      filePaths: string[];
    }>);

interface Harness {
  fs: FakeFs;
  logs: ModulePackFoldersLogEntry[];
  dialogOptions: ModulePackDialogOptions[];
  queue: DialogOutcome[];
  served: Set<string>;
  grants: Map<string, PackPermission[]>;
  protectedRoots: string[];
  /** Queued answers for the broad-folder confirmation; default refuse. */
  confirmAnswers: boolean[];
  confirmInfos: ModulePackBroadFolderConfirmInfo[];
  advance(ms: number): void;
  operate(packId: string, moduleId: string, request: unknown): Promise<ModulePackFoldersResult>;
  abortPack(packId: string): void;
  open(packId?: string, moduleId?: string): Promise<ModulePackFoldersResult>;
  openHandle(path?: string, packId?: string, moduleId?: string): Promise<string>;
}

function makeHarness(
  overrides: {
    platform?: NodeJS.Platform;
    protectedRoots?: string[];
    homeDir?: string;
    /** When false, no confirmation callback is wired (fail closed). */
    withConfirm?: boolean;
  } = {},
): Harness {
  const platform = overrides.platform;
  const fs = new FakeFs(platform === 'win32' || platform === 'darwin');
  const logs: ModulePackFoldersLogEntry[] = [];
  const dialogOptions: ModulePackDialogOptions[] = [];
  const queue: DialogOutcome[] = [];
  const served = new Set(['acme.folders', 'acme.other']);
  const grants = new Map<string, PackPermission[]>([
    ['acme.folders', ['folders']],
    ['acme.other', ['folders']],
  ]);
  const protectedRoots = overrides.protectedRoots ?? ['/data', '/app'];
  const confirmAnswers: boolean[] = [];
  const confirmInfos: ModulePackBroadFolderConfirmInfo[] = [];
  let clock = 1_000_000;
  let counter = 0;
  const controller = createModulePackFolders({
    isServed: (packId) => served.has(packId),
    grantedPermissions: (packId) => grants.get(packId) ?? [],
    // Every module declares `folders` except 'quiet' (M4b narrowing).
    modulePermissions: (_packId, moduleId) => (moduleId === 'quiet' ? [] : ['folders']),
    showOpenDialog: async (options) => {
      dialogOptions.push(options);
      const next = queue.shift() ?? { canceled: true, filePaths: [] };
      return typeof next === 'function' ? next() : next;
    },
    fs,
    protectedRoots,
    ...(overrides.homeDir === undefined ? {} : { homeDir: overrides.homeDir }),
    ...(overrides.withConfirm === false
      ? {}
      : {
          confirmBroadFolder: async (info: ModulePackBroadFolderConfirmInfo) => {
            confirmInfos.push(info);
            return confirmAnswers.shift() ?? false;
          },
        }),
    now: () => clock,
    randomBytes: (size) => {
      counter += 1;
      return Buffer.alloc(size, counter % 251);
    },
    log: (entry) => logs.push(entry),
    ...(platform === undefined ? {} : { platform }),
  });
  const operate = (packId: string, moduleId: string, request: unknown) =>
    controller.operate(packId, moduleId, request);
  const open = (packId = 'acme.folders', moduleId = 'panel') =>
    operate(packId, moduleId, { op: 'open' });
  return {
    fs,
    logs,
    dialogOptions,
    queue,
    served,
    grants,
    protectedRoots,
    confirmAnswers,
    confirmInfos,
    advance: (ms) => {
      clock += ms;
    },
    operate,
    abortPack: (packId) => controller.abortPack(packId),
    open,
    openHandle: async (path = '/work', packId = 'acme.folders', moduleId = 'panel') => {
      queue.push({ canceled: false, filePaths: [path] });
      const result = await open(packId, moduleId);
      if (!result.ok) throw new Error(`open failed: ${result.reason}`);
      return (result.value as { handle: string }).handle;
    },
  };
}

function valueOf(result: ModulePackFoldersResult): unknown {
  if (!result.ok) throw new Error(`expected ok, got ${result.reason}: ${result.message}`);
  return result.value;
}

function reasonOf(result: ModulePackFoldersResult): string {
  if (result.ok) throw new Error(`expected failure, got ${JSON.stringify(result.value)}`);
  return result.reason;
}

function seedWork(h: Harness): void {
  h.fs.addFile('/work/notes.txt', 'hello\n');
  h.fs.addFile('/work/sub/inner.txt', 'inner\n');
}

describe('modulepack folders (M4c)', () => {
  it('opens a chosen folder and lists/reads inside it', async () => {
    const h = makeHarness();
    seedWork(h);
    h.fs.addFile('/work/.env', 'SECRET=1');
    h.fs.addDir('/work/.ssh');
    h.fs.addSymlink('/work/link.txt', '/work/notes.txt');
    h.fs.addOther('/work/pipe');
    const handle = await h.openHandle();
    expect(handle).toMatch(/^fd_[A-Za-z0-9_-]{22}$/);
    expect(h.dialogOptions[0]?.properties).toEqual(['openDirectory']);

    const opened = valueOf(
      await (async () => {
        h.queue.push({ canceled: false, filePaths: ['/work'] });
        return h.operate('acme.folders', 'panel', {
          op: 'open',
          dialogTitle: 'Acme — Open a folder',
        });
      })(),
    ) as Record<string, unknown>;
    expect(opened['name']).toBe('work');
    expect(JSON.stringify(opened)).not.toContain('/work');
    expect(h.dialogOptions[1]?.title).toBe('Acme — Open a folder');

    // One level, sorted; size only for files; symlink/other excluded;
    // denylisted entries still show their kind (existence not hidden).
    expect(valueOf(await h.operate('acme.folders', 'panel', { op: 'list', handle }))).toEqual([
      { name: '.env', kind: 'file', size: 8 },
      { name: '.ssh', kind: 'dir' },
      { name: 'notes.txt', kind: 'file', size: 6 },
      { name: 'sub', kind: 'dir' },
    ]);
    expect(
      valueOf(await h.operate('acme.folders', 'panel', { op: 'list', handle, path: '' })),
    ).toHaveLength(4);
    expect(
      valueOf(await h.operate('acme.folders', 'panel', { op: 'list', handle, path: 'sub' })),
    ).toEqual([{ name: 'inner.txt', kind: 'file', size: 6 }]);
    expect(
      valueOf(
        await h.operate('acme.folders', 'panel', {
          op: 'readText',
          handle,
          path: 'sub/inner.txt',
        }),
      ),
    ).toEqual({ text: 'inner\n', size: 6 });
  });

  it('cancelled dialog resolves to null', async () => {
    const h = makeHarness();
    h.queue.push({ canceled: true, filePaths: [] });
    await expect(h.open()).resolves.toEqual({ ok: true, value: null });
  });

  it('denies every operation without pack grant, module declaration, or serving', async () => {
    const h = makeHarness();
    seedWork(h);
    const handle = await h.openHandle();
    const requests: unknown[] = [
      { op: 'open' },
      { op: 'list', handle },
      { op: 'readText', handle, path: 'notes.txt' },
      { op: 'release', handle },
    ];
    h.grants.set('acme.folders', ['files']);
    for (const request of requests) {
      expect(reasonOf(await h.operate('acme.folders', 'panel', request))).toBe('permission-denied');
    }
    h.grants.set('acme.folders', ['folders']);
    for (const request of requests) {
      expect(reasonOf(await h.operate('acme.folders', 'quiet', request))).toBe('permission-denied');
    }
    h.served.delete('acme.folders');
    for (const request of requests) {
      expect(reasonOf(await h.operate('acme.folders', 'panel', request))).toBe('permission-denied');
    }
    // Only the initial successful open showed a dialog.
    expect(h.dialogOptions).toHaveLength(1);
  });

  it('rejects handles of another pack or module; release mirrors files', async () => {
    const h = makeHarness();
    seedWork(h);
    const handle = await h.openHandle();
    expect(reasonOf(await h.operate('acme.other', 'panel', { op: 'list', handle }))).toBe(
      'invalid-handle',
    );
    expect(
      reasonOf(
        await h.operate('acme.folders', 'other', {
          op: 'readText',
          handle,
          path: 'notes.txt',
        }),
      ),
    ).toBe('invalid-handle');
    expect(reasonOf(await h.operate('acme.other', 'panel', { op: 'release', handle }))).toBe(
      'invalid-handle',
    );
    // The failed cross-owner release did not revoke it.
    await expect(h.operate('acme.folders', 'panel', { op: 'list', handle })).resolves.toMatchObject(
      { ok: true },
    );
    await expect(h.operate('acme.folders', 'panel', { op: 'release', handle })).resolves.toEqual({
      ok: true,
      value: null,
    });
    expect(reasonOf(await h.operate('acme.folders', 'panel', { op: 'list', handle }))).toBe(
      'invalid-handle',
    );
    await expect(
      h.operate('acme.folders', 'panel', { op: 'release', handle: 'fd_BBBBBBBBBBBBBBBBBBBBBB' }),
    ).resolves.toEqual({ ok: true, value: null });
  });

  it('rejects traversal and malformed relative paths as invalid-params', async () => {
    const h = makeHarness();
    seedWork(h);
    const handle = await h.openHandle();
    const badPaths = [
      '../data/secret.txt',
      'sub/../../data/secret.txt',
      '/etc/passwd',
      'sub//inner.txt',
      './notes.txt',
      'sub/./inner.txt',
      'sub\\inner.txt',
      'C:/windows/win.ini',
      'notes.txt:stream',
      'CON',
      'con.txt',
      'aux.md',
      'notes.txt.',
      'notes.txt ',
      'sub/',
      '/sub',
      'a'.repeat(256),
      Array.from({ length: 17 }, (_, i) => `d${i}`).join('/'),
      `${'a'.repeat(200)}/${'b'.repeat(200)}/${'c'.repeat(200)}`,
      'bad\u0001name.txt',
    ];
    for (const path of badPaths) {
      expect(
        reasonOf(await h.operate('acme.folders', 'panel', { op: 'readText', handle, path })),
        path,
      ).toBe('invalid-params');
      expect(
        reasonOf(await h.operate('acme.folders', 'panel', { op: 'list', handle, path })),
        path,
      ).toBe('invalid-params');
    }
    // readText path is required and non-empty; open takes no path at all.
    expect(
      reasonOf(await h.operate('acme.folders', 'panel', { op: 'readText', handle, path: '' })),
    ).toBe('invalid-params');
    expect(reasonOf(await h.operate('acme.folders', 'panel', { op: 'readText', handle }))).toBe(
      'invalid-params',
    );
    expect(reasonOf(await h.operate('acme.folders', 'panel', { op: 'open', path: '/work' }))).toBe(
      'invalid-params',
    );
    expect(
      reasonOf(
        await h.operate('acme.folders', 'panel', {
          op: 'list',
          handle,
          permissions: ['folders'],
        }),
      ),
    ).toBe('invalid-params');
  });

  it('refuses drive root, protected roots, and ancestors of protected roots', async () => {
    const h = makeHarness();
    h.fs.addDir('/data/sub');
    h.fs.addDir('/database');
    for (const selected of ['/', '/data', '/data/sub', '/app']) {
      h.queue.push({ canceled: false, filePaths: [selected] });
      expect(reasonOf(await h.open()), selected).toBe('path-denied');
      h.advance(7_000);
    }
    // A sibling sharing a name prefix is not inside the protected root.
    await expect(h.openHandle('/database')).resolves.toMatch(/^fd_/);

    const ancestor = makeHarness({ protectedRoots: ['/work/data', '/app'] });
    ancestor.fs.addDir('/work/data');
    ancestor.queue.push({ canceled: false, filePaths: ['/work'] });
    expect(reasonOf(await ancestor.open())).toBe('path-denied');
    ancestor.queue.push({ canceled: false, filePaths: ['/work/sub'] });
    await expect(ancestor.open()).resolves.toMatchObject({ ok: true });
  });

  it('allows a broad folder only after user confirmation (D10)', async () => {
    const h = makeHarness({ homeDir: '/home/user' });
    h.fs.addDir('/data/sub');
    h.fs.addFile('/data/notes.txt', 'protected notes\n');
    h.fs.addDir('/home');
    h.fs.addDir('/home/user');
    h.fs.addFile('/home/user/notes.txt', 'home notes\n');
    h.fs.addFile('/notes.txt', 'root notes\n');

    // Declining the confirmation keeps the old refusal.
    h.queue.push({ canceled: false, filePaths: ['/data'] });
    h.confirmAnswers.push(false);
    expect(reasonOf(await h.open())).toBe('path-denied');
    expect(h.confirmInfos.at(-1)).toMatchObject({ reason: 'protected' });
    h.advance(7_000);

    // Confirming a protected root grants a handle that can list/read
    // inside it (the confirmation is the user's, in main, not the pack's).
    h.queue.push({ canceled: false, filePaths: ['/data'] });
    h.confirmAnswers.push(true);
    const dataHandle = valueOf(await h.open()) as { handle: string };
    expect(
      valueOf(
        await h.operate('acme.folders', 'panel', {
          op: 'readText',
          handle: dataHandle.handle,
          path: 'notes.txt',
        }),
      ),
    ).toEqual({ text: 'protected notes\n', size: 16 });
    h.advance(7_000);

    // The home directory itself needs confirmation even though it is
    // not itself a protected root here.
    h.queue.push({ canceled: false, filePaths: ['/home/user'] });
    h.confirmAnswers.push(true);
    const homeHandle = valueOf(await h.open()) as { handle: string };
    expect(h.confirmInfos.at(-1)).toMatchObject({ reason: 'home' });
    expect(
      valueOf(
        await h.operate('acme.folders', 'panel', {
          op: 'readText',
          handle: homeHandle.handle,
          path: 'notes.txt',
        }),
      ),
    ).toEqual({ text: 'home notes\n', size: 11 });
    h.advance(7_000);

    // A drive root needs confirmation too.
    h.queue.push({ canceled: false, filePaths: ['/'] });
    h.confirmAnswers.push(true);
    const rootHandle = valueOf(await h.open()) as { handle: string };
    expect(h.confirmInfos.at(-1)).toMatchObject({ reason: 'drive-root' });
    expect(
      valueOf(
        await h.operate('acme.folders', 'panel', {
          op: 'readText',
          handle: rootHandle.handle,
          path: 'notes.txt',
        }),
      ),
    ).toEqual({ text: 'root notes\n', size: 11 });
    // The denylist still applies inside a confirmed broad folder.
    h.fs.addFile('/.env', 'SECRET=<redacted>');
    expect(
      reasonOf(
        await h.operate('acme.folders', 'panel', {
          op: 'readText',
          handle: rootHandle.handle,
          path: '.env',
        }),
      ),
    ).toBe('path-denied');
    expect(
      reasonOf(
        await h.operate('acme.folders', 'panel', {
          op: 'readText',
          handle: rootHandle.handle,
          path: 'data/.env',
        }),
      ),
    ).toBe('path-denied');
  });

  it('fails closed for broad folders when no confirmation is wired (D10)', async () => {
    const h = makeHarness({ withConfirm: false });
    h.queue.push({ canceled: false, filePaths: ['/data'] });
    expect(reasonOf(await h.open())).toBe('path-denied');
  });

  it('never asks to confirm a credential directory (D9 denylist stays)', async () => {
    const h = makeHarness();
    h.fs.addDir('/home');
    h.fs.addDir('/home/.ssh');
    h.queue.push({ canceled: false, filePaths: ['/home/.ssh'] });
    h.confirmAnswers.push(true);
    expect(reasonOf(await h.open())).toBe('path-denied');
    expect(h.confirmInfos).toHaveLength(0);
  });

  it('refuses symlink/junction routes and a swapped root, allows choosing a link', async () => {
    const h = makeHarness();
    seedWork(h);
    h.fs.addFile('/elsewhere/secret.txt', 'secret');
    h.fs.addSymlink('/work/linkdir', '/elsewhere');
    h.fs.addSymlink('/work/link.txt', '/elsewhere/secret.txt');
    const handle = await h.openHandle();
    expect(
      reasonOf(await h.operate('acme.folders', 'panel', { op: 'list', handle, path: 'linkdir' })),
    ).toBe('path-denied');
    expect(
      reasonOf(
        await h.operate('acme.folders', 'panel', {
          op: 'readText',
          handle,
          path: 'linkdir/secret.txt',
        }),
      ),
    ).toBe('path-denied');
    expect(
      reasonOf(
        await h.operate('acme.folders', 'panel', { op: 'readText', handle, path: 'link.txt' }),
      ),
    ).toBe('path-denied');

    // Choosing a symlink to a folder records its real target.
    h.fs.addSymlink('/linkwork', '/work');
    const linked = await h.openHandle('/linkwork');
    expect(
      valueOf(
        await h.operate('acme.folders', 'panel', {
          op: 'readText',
          handle: linked,
          path: 'notes.txt',
        }),
      ),
    ).toEqual({ text: 'hello\n', size: 6 });

    // Swapping the chosen root itself for a symlink is caught on use.
    h.fs.nodes.set('/work', { kind: 'symlink', target: '/elsewhere' });
    expect(reasonOf(await h.operate('acme.folders', 'panel', { op: 'list', handle }))).toBe(
      'path-denied',
    );
  });

  it('refuses denylisted segments on read and on descending, at any depth', async () => {
    const h = makeHarness();
    seedWork(h);
    for (const path of [
      '/work/.env',
      '/work/sub/.env.local',
      '/work/.envrc',
      '/work/cert.pem',
      '/work/sub/key.KEY',
      '/work/id_rsa',
      '/work/id_rsa.pub',
      '/work/vault.kdbx',
      '/work/notes.pem.txt',
    ]) {
      h.fs.addFile(path, 'x');
    }
    h.fs.addDir('/work/.ssh');
    h.fs.addFile('/work/.ssh/config', 'x');
    const handle = await h.openHandle();
    for (const path of [
      '.env',
      'sub/.env.local',
      '.envrc',
      '.ssh/config',
      '.aws/credentials',
      '.gnupg/private-keys',
      '.azure/accessTokens.json',
      '.kube/config',
      'cert.pem',
      'sub/key.KEY',
      'id_rsa',
      'id_rsa.pub',
      'vault.kdbx',
      'sub/.ssh/config',
    ]) {
      expect(
        reasonOf(await h.operate('acme.folders', 'panel', { op: 'readText', handle, path })),
        path,
      ).toBe('path-denied');
    }
    // Descending into a denylisted directory is refused too, while the
    // parent listing above already showed its kind.
    expect(
      reasonOf(await h.operate('acme.folders', 'panel', { op: 'list', handle, path: '.ssh' })),
    ).toBe('path-denied');
    // A denylisted extension in the middle of a name is not a match.
    expect(
      valueOf(
        await h.operate('acme.folders', 'panel', {
          op: 'readText',
          handle,
          path: 'notes.pem.txt',
        }),
      ),
    ).toEqual({ text: 'x', size: 1 });
  });

  it('always refuses modulepack.secrets.* entries, even in a confirmed broad folder', async () => {
    const h = makeHarness();
    seedWork(h);
    h.fs.addFile('/work/modulepack.secrets.acme.tools.json', 'ciphertext');
    h.fs.addFile('/work/ModulePack.Secrets.Other.JSON', 'ciphertext');
    h.fs.addFile('/work/modulepack.data.acme.tools.json', '{"version":1}');
    h.fs.addDir('/work/modulepack.secrets.dir');
    h.fs.addFile('/work/modulepack.secrets.dir/inner.txt', 'x');
    const handle = await h.openHandle();
    // The parent listing still shows the entry (existence is not
    // hidden, like the rest of the denylist), but neither reading it
    // nor descending into a directory of that name is allowed.
    const names = (
      valueOf(await h.operate('acme.folders', 'panel', { op: 'list', handle })) as Array<{
        name: string;
      }>
    ).map((entry) => entry.name);
    expect(names).toContain('modulepack.secrets.acme.tools.json');
    for (const path of [
      'modulepack.secrets.acme.tools.json',
      'ModulePack.Secrets.Other.JSON',
      'modulepack.secrets.dir/inner.txt',
    ]) {
      expect(
        reasonOf(await h.operate('acme.folders', 'panel', { op: 'readText', handle, path })),
        path,
      ).toBe('path-denied');
    }
    expect(
      reasonOf(
        await h.operate('acme.folders', 'panel', {
          op: 'list',
          handle,
          path: 'modulepack.secrets.dir',
        }),
      ),
    ).toBe('path-denied');
    // A sibling data file is not a secrets file and stays readable.
    expect(
      valueOf(
        await h.operate('acme.folders', 'panel', {
          op: 'readText',
          handle,
          path: 'modulepack.data.acme.tools.json',
        }),
      ),
    ).toEqual({ text: '{"version":1}', size: 13 });
    // Choosing such a directory as the root is refused outright, with
    // no confirmation offered.
    h.queue.push({ canceled: false, filePaths: ['/work/modulepack.secrets.dir'] });
    h.confirmAnswers.push(true);
    expect(reasonOf(await h.open())).toBe('path-denied');
    expect(h.confirmInfos).toHaveLength(0);

    // allowProtected (confirmed broad folder) does not lift this: the
    // app's own secrets files stay unreadable through a confirmed
    // handle on an ancestor of the data directory.
    h.fs.addDir('/data/modulepacks');
    h.fs.addFile('/data/modulepacks/modulepack.secrets.acme.tools.json', 'ciphertext');
    h.fs.addDir('/data/modulepacks/modulepack.secrets.dir');
    h.queue.push({ canceled: false, filePaths: ['/data'] });
    h.confirmAnswers.push(true);
    const broad = valueOf(await h.open()) as { handle: string };
    expect(
      reasonOf(
        await h.operate('acme.folders', 'panel', {
          op: 'readText',
          handle: broad.handle,
          path: 'modulepacks/modulepack.secrets.acme.tools.json',
        }),
      ),
    ).toBe('path-denied');
    expect(
      reasonOf(
        await h.operate('acme.folders', 'panel', {
          op: 'list',
          handle: broad.handle,
          path: 'modulepacks/modulepack.secrets.dir',
        }),
      ),
    ).toBe('path-denied');
  });

  it('refuses targets that become protected after the folder was chosen', async () => {
    const h = makeHarness();
    seedWork(h);
    h.fs.addDir('/work/secret');
    h.fs.addFile('/work/secret/x.txt', 'x');
    const handle = await h.openHandle();
    h.protectedRoots.push('/work/secret');
    expect(
      reasonOf(await h.operate('acme.folders', 'panel', { op: 'list', handle, path: 'secret' })),
    ).toBe('path-denied');
    expect(
      reasonOf(
        await h.operate('acme.folders', 'panel', {
          op: 'readText',
          handle,
          path: 'secret/x.txt',
        }),
      ),
    ).toBe('path-denied');
    const root = valueOf(
      await h.operate('acme.folders', 'panel', { op: 'list', handle }),
    ) as Array<{ name: string }>;
    expect(root.map((entry) => entry.name)).toContain('secret');
  });

  it('caps listings at 1000 entries without truncating', async () => {
    const h = makeHarness();
    for (let i = 0; i < 1001; i += 1) {
      h.fs.addFile(`/work/sub/f${String(i).padStart(4, '0')}.txt`, 'x');
    }
    const handle = await h.openHandle();
    const listSub = () => h.operate('acme.folders', 'panel', { op: 'list', handle, path: 'sub' });
    expect(reasonOf(await listSub())).toBe('quota-exceeded');
    h.fs.nodes.delete('/work/sub/f1000.txt');
    const entries = valueOf(await listSub()) as unknown[];
    expect(entries).toHaveLength(1000);
  });

  it('readText enforces 1 MiB, UTF-8, BOM, and regular-file rules', async () => {
    const h = makeHarness();
    seedWork(h);
    h.fs.addFile('/work/big.txt', Buffer.alloc(MIB + 1, 0x61));
    h.fs.addFile('/work/binary.bin', Buffer.from([0xff, 0xfe, 0x00]));
    h.fs.addFile(
      '/work/bom.txt',
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hi')]),
    );
    const handle = await h.openHandle();
    const read = (path: string) =>
      h.operate('acme.folders', 'panel', { op: 'readText', handle, path });
    expect(reasonOf(await read('big.txt'))).toBe('quota-exceeded');
    expect(reasonOf(await read('binary.bin'))).toBe('invalid-encoding');
    expect(valueOf(await read('bom.txt'))).toEqual({ text: 'hi', size: 5 });
    expect(reasonOf(await read('sub'))).toBe('path-denied');
    const missing = await read('missing.txt');
    expect(reasonOf(missing)).toBe('file-error');
    if (!missing.ok) expect(missing.message).not.toContain('missing');
    expect(
      reasonOf(await h.operate('acme.folders', 'panel', { op: 'list', handle, path: 'notes.txt' })),
    ).toBe('path-denied');
  });

  it('limits read volume to 32 MiB per minute per pack', async () => {
    const h = makeHarness();
    h.fs.addFile('/work/big.txt', Buffer.alloc(MIB, 0x61));
    const handle = await h.openHandle();
    const read = () =>
      h.operate('acme.folders', 'panel', { op: 'readText', handle, path: 'big.txt' });
    for (let i = 0; i < 32; i += 1) {
      expect((await read()).ok, `read ${i + 1}`).toBe(true);
    }
    expect(reasonOf(await read())).toBe('rate-limited');
    // Another pack has its own budget.
    const other = await h.openHandle('/work', 'acme.other');
    await expect(
      h.operate('acme.other', 'panel', { op: 'readText', handle: other, path: 'big.txt' }),
    ).resolves.toMatchObject({ ok: true });
    h.advance(60_001);
    expect((await read()).ok).toBe(true);
  });

  it('reserves read volume up front so concurrent reads cannot overshoot', async () => {
    const h = makeHarness();
    h.fs.addFile('/work/big.txt', Buffer.alloc(MIB, 0x61));
    const handle = await h.openHandle();
    const read = () =>
      h.operate('acme.folders', 'panel', { op: 'readText', handle, path: 'big.txt' });
    for (let i = 0; i < 31; i += 1) {
      expect((await read()).ok).toBe(true);
    }
    // One MiB of headroom left: of two concurrent reads, exactly one wins.
    const [first, second] = await Promise.all([read(), read()]);
    expect([first.ok, second.ok].sort()).toEqual([false, true]);
    expect(reasonOf(first.ok ? second : first)).toBe('rate-limited');
  });

  it('evicts least-recently-used handles past 8 per pack', async () => {
    const h = makeHarness();
    seedWork(h);
    const handles: string[] = [];
    for (let i = 0; i < 9; i += 1) {
      handles.push(await h.openHandle());
      h.advance(1);
    }
    expect(
      reasonOf(await h.operate('acme.folders', 'panel', { op: 'list', handle: handles[0] })),
    ).toBe('invalid-handle');
    // Touch the second-oldest, then open one more: the third is evicted.
    await h.operate('acme.folders', 'panel', { op: 'list', handle: handles[1] });
    h.advance(1);
    handles.push(await h.openHandle());
    expect(
      reasonOf(await h.operate('acme.folders', 'panel', { op: 'list', handle: handles[2] })),
    ).toBe('invalid-handle');
    await expect(
      h.operate('acme.folders', 'panel', { op: 'list', handle: handles[1] }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      h.operate('acme.folders', 'panel', { op: 'list', handle: handles[9] }),
    ).resolves.toMatchObject({ ok: true });
  });

  it('unload revokes handles and discards a dialog result', async () => {
    const h = makeHarness();
    seedWork(h);
    const handle = await h.openHandle();
    h.abortPack('acme.folders');
    expect(reasonOf(await h.operate('acme.folders', 'panel', { op: 'list', handle }))).toBe(
      'invalid-handle',
    );

    let resolveDialog: ((value: { canceled: boolean; filePaths: string[] }) => void) | undefined;
    h.queue.push(
      () =>
        new Promise((resolve) => {
          resolveDialog = resolve;
        }),
    );
    const pending = h.open();
    h.abortPack('acme.folders');
    resolveDialog?.({ canceled: false, filePaths: ['/work'] });
    expect(reasonOf(await pending)).toBe('disposed');

    // Losing the grant mid-dialog discards the selection the same way.
    h.queue.push(async () => {
      h.grants.set('acme.folders', []);
      return { canceled: false, filePaths: ['/work'] };
    });
    h.grants.set('acme.folders', ['folders']);
    expect(reasonOf(await h.open())).toBe('disposed');
  });

  it('judges Windows paths with the win32 grammar and case-insensitively', async () => {
    const h = makeHarness({ platform: 'win32', protectedRoots: ['C:\\data'] });
    h.fs.addDir('C:/work');
    h.fs.addDir('C:/work/sub');
    h.fs.addFile('C:/work/notes.txt', 'hello\n');
    h.fs.addFile('C:/work/sub/inner.txt', 'inner\n');
    h.fs.addDir('C:/');
    h.fs.addDir('C:/DATA');
    const handle = await h.openHandle('C:\\work');
    expect(
      valueOf(
        await h.operate('acme.folders', 'panel', {
          op: 'readText',
          handle,
          path: 'sub/inner.txt',
        }),
      ),
    ).toEqual({ text: 'inner\n', size: 6 });
    // Case-different entry name resolves on a case-insensitive volume.
    expect(
      valueOf(
        await h.operate('acme.folders', 'panel', {
          op: 'readText',
          handle,
          path: 'NOTES.TXT',
        }),
      ),
    ).toEqual({ text: 'hello\n', size: 6 });
    h.queue.push({ canceled: false, filePaths: ['C:\\'] });
    expect(reasonOf(await h.open())).toBe('path-denied');
    h.advance(7_000);
    h.queue.push({ canceled: false, filePaths: ['c:\\DATA'] });
    expect(reasonOf(await h.open())).toBe('path-denied');

    const ancestor = makeHarness({
      platform: 'win32',
      protectedRoots: ['C:\\Users\\data'],
    });
    ancestor.fs.addDir('C:/');
    ancestor.fs.addDir('C:/Users');
    ancestor.fs.addDir('C:/Users/data');
    ancestor.queue.push({ canceled: false, filePaths: ['C:\\Users'] });
    expect(reasonOf(await ancestor.open())).toBe('path-denied');
  });

  it('compares protected roots case-insensitively on macOS', async () => {
    const h = makeHarness({ platform: 'darwin' });
    h.fs.addDir('/DATA');
    h.queue.push({ canceled: false, filePaths: ['/DATA'] });
    expect(reasonOf(await h.open())).toBe('path-denied');
  });

  it('logs only pack, op, handle prefix, and bytes', async () => {
    const h = makeHarness();
    seedWork(h);
    const handle = await h.openHandle();
    await h.operate('acme.folders', 'panel', { op: 'list', handle });
    await h.operate('acme.folders', 'panel', { op: 'readText', handle, path: 'notes.txt' });
    await h.operate('acme.folders', 'panel', { op: 'readText', handle, path: 'missing.txt' });
    const serialized = JSON.stringify(h.logs);
    expect(serialized).not.toContain('/work');
    expect(serialized).not.toContain('notes');
    for (const entry of h.logs) {
      expect(Object.keys(entry).sort()).toEqual(expect.arrayContaining(['bytes', 'op', 'packId']));
      if (entry.handlePrefix !== undefined) expect(entry.handlePrefix).toHaveLength(6);
    }
    expect(h.logs.at(-2)).toMatchObject({ op: 'readText', bytes: 6 });
  });

  it('refuses choosing a credential directory itself or a folder inside one (M4d)', async () => {
    const h = makeHarness();
    h.fs.addDir('/home');
    h.fs.addDir('/home/.ssh');
    h.fs.addDir('/home/.ssh/keys');
    h.fs.addDir('/home/.SSH');
    h.fs.addDir('/home/ssh-notes');
    h.fs.addDir('/home/.env.d');
    for (const selected of ['/home/.ssh', '/home/.ssh/keys', '/home/.SSH']) {
      h.queue.push({ canceled: false, filePaths: [selected] });
      expect(reasonOf(await h.open()), selected).toBe('path-denied');
      h.advance(7_000);
    }
    // Similar names and `.env*` ancestors are not refused at the root:
    // only the credential directory names apply to ancestors.
    await expect(h.openHandle('/home/ssh-notes')).resolves.toMatch(/^fd_/);
    await expect(h.openHandle('/home/.env.d')).resolves.toMatch(/^fd_/);
  });

  it('rejects malformed folder handles as invalid-params (M4d)', async () => {
    const h = makeHarness();
    seedWork(h);
    for (const handle of ['fd_x', 'fd_missing', 'fh_' + 'A'.repeat(22), 'fd_' + 'A'.repeat(21)]) {
      expect(
        reasonOf(await h.operate('acme.folders', 'panel', { op: 'list', handle })),
        handle,
      ).toBe('invalid-params');
      expect(
        reasonOf(await h.operate('acme.folders', 'panel', { op: 'release', handle })),
        handle,
      ).toBe('invalid-params');
    }
  });

  it('returns disposed when permission is lost mid-read, bytes stay charged (M4d)', async () => {
    const h = makeHarness();
    h.fs.addFile('/work/big.txt', Buffer.alloc(MIB, 0x61));
    const handle = await h.openHandle();
    const originalOpen = h.fs.open.bind(h.fs);
    h.fs.open = async (path: string) => {
      const file = await originalOpen(path);
      return {
        read: async (buffer: Uint8Array, offset: number, length: number, position: number) => {
          const result = await file.read(buffer, offset, length, position);
          h.grants.set('acme.folders', []);
          return result;
        },
        close: () => file.close(),
      };
    };
    expect(
      reasonOf(
        await h.operate('acme.folders', 'panel', { op: 'readText', handle, path: 'big.txt' }),
      ),
    ).toBe('disposed');
    h.fs.open = originalOpen;
    h.grants.set('acme.folders', ['folders']);
    // The disposed read consumed 1 MiB of the 32 MiB budget.
    const read = () =>
      h.operate('acme.folders', 'panel', { op: 'readText', handle, path: 'big.txt' });
    for (let i = 0; i < 31; i += 1) {
      expect((await read()).ok, `read ${i + 1}`).toBe(true);
    }
    expect(reasonOf(await read())).toBe('rate-limited');
  });

  it('abortPack drops the read-volume window (M4d)', async () => {
    const h = makeHarness();
    h.fs.addFile('/work/big.txt', Buffer.alloc(MIB, 0x61));
    const handle = await h.openHandle();
    const read = () =>
      h.operate('acme.folders', 'panel', { op: 'readText', handle, path: 'big.txt' });
    for (let i = 0; i < 32; i += 1) {
      expect((await read()).ok).toBe(true);
    }
    expect(reasonOf(await read())).toBe('rate-limited');
    h.abortPack('acme.folders');
    const reopened = await h.openHandle();
    await expect(
      h.operate('acme.folders', 'panel', { op: 'readText', handle: reopened, path: 'big.txt' }),
    ).resolves.toMatchObject({ ok: true });
  });

  it('shares one dialog budget and the single-dialog rule with files', async () => {
    const fs = new FakeFs();
    fs.addFile('/work/notes.txt', 'hello\n');
    let clock = 1_000_000;
    let counter = 0;
    const guard = createModulePackDialogGuard({ now: () => clock });
    const common = {
      isServed: () => true,
      grantedPermissions: () => ['files', 'folders'] as PackPermission[],
      modulePermissions: () => ['files', 'folders'] as PackPermission[],
      fs,
      protectedRoots: ['/data'],
      now: () => clock,
      randomBytes: (size: number) => {
        counter += 1;
        return Buffer.alloc(size, counter % 251);
      },
      log: () => undefined,
      dialogGuard: guard,
    };
    const folders = createModulePackFolders({
      ...common,
      showOpenDialog: async () => ({ canceled: false, filePaths: ['/work'] }),
    });
    const files = createModulePackFiles({
      ...common,
      showOpenDialog: async () => ({ canceled: false, filePaths: ['/work/notes.txt'] }),
      showSaveDialog: async () => ({ canceled: true }),
    });
    for (let i = 0; i < 5; i += 1) {
      await expect(folders.operate('acme.both', 'panel', { op: 'open' })).resolves.toMatchObject({
        ok: true,
      });
      await expect(files.operate('acme.both', 'panel', { op: 'open' })).resolves.toMatchObject({
        ok: true,
      });
    }
    // The 11th dialog inside the minute is refused whichever API asks.
    const eleventh = await folders.operate('acme.both', 'panel', { op: 'open' });
    expect(eleventh).toMatchObject({ ok: false, reason: 'rate-limited' });
    const eleventhFiles = await files.operate('acme.both', 'panel', { op: 'open' });
    expect(eleventhFiles).toMatchObject({ ok: false, reason: 'rate-limited' });

    // A dialog already open blocks the other API globally.
    clock += 61_000;
    let resolveDialog: ((value: { canceled: boolean; filePaths: string[] }) => void) | undefined;
    const slowFolders = createModulePackFolders({
      ...common,
      showOpenDialog: () =>
        new Promise((resolve) => {
          resolveDialog = resolve;
        }),
    });
    const pending = slowFolders.operate('acme.both', 'panel', { op: 'open' });
    const blocked = await files.operate('acme.other', 'panel', { op: 'open' });
    expect(blocked).toMatchObject({ ok: false, reason: 'rate-limited' });
    resolveDialog?.({ canceled: true, filePaths: [] });
    await expect(pending).resolves.toEqual({ ok: true, value: null });
  });
});
