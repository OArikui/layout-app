// @vitest-environment node
/**
 * Real-filesystem integration tests for the folders controller (M4d,
 * M4c review R1). The FakeFs unit tests cannot prove agreement with the
 * real `fs.realpath.native`; these run the production fs against a
 * temporary directory tree. Symlink/junction creation may be refused
 * (Windows without Developer Mode for symlinks); those items skip.
 */
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createModulePackFolders } from '../../../src/main/modulepack-folders';
import type { ModulePackFoldersResult } from '../../../src/shared/modulepack-loader';

interface RealHarness {
  base: string;
  work: string;
  outside: string;
  queue: string[];
  operate(request: unknown): Promise<ModulePackFoldersResult>;
  openHandle(path: string): Promise<string>;
}

function valueOf(result: ModulePackFoldersResult): unknown {
  if (!result.ok) throw new Error(`expected ok, got ${result.reason}: ${result.message}`);
  return result.value;
}

function reasonOf(result: ModulePackFoldersResult): string {
  if (result.ok) throw new Error(`expected failure, got ${JSON.stringify(result.value)}`);
  return result.reason;
}

/** Creates a symlink (junction for directories on Windows); false if refused. */
function tryLink(target: string, path: string, directory: boolean): boolean {
  try {
    symlinkSync(target, path, directory && process.platform === 'win32' ? 'junction' : undefined);
    return true;
  } catch {
    return false;
  }
}

describe('modulepack folders on the real filesystem (M4d)', () => {
  let h: RealHarness;

  beforeEach(() => {
    const base = mkdtempSync(join(tmpdir(), 'layoutapp-folders-'));
    const work = join(base, 'work');
    const outside = join(base, 'outside');
    mkdirSync(join(work, 'sub'), { recursive: true });
    mkdirSync(join(work, '.ssh'));
    mkdirSync(outside);
    mkdirSync(join(base, 'protected'));
    writeFileSync(join(work, 'notes.txt'), 'hello\n');
    writeFileSync(join(work, 'sub', 'inner.txt'), 'inner\n');
    writeFileSync(join(work, '.env'), 'SECRET=1');
    writeFileSync(join(work, '.ssh', 'config'), 'Host x\n');
    writeFileSync(join(work, 'cert.pem'), 'pem\n');
    writeFileSync(join(outside, 'secret.txt'), 'secret\n');
    const queue: string[] = [];
    const controller = createModulePackFolders({
      isServed: () => true,
      grantedPermissions: () => ['folders'],
      modulePermissions: () => ['folders'],
      showOpenDialog: async () => {
        const next = queue.shift();
        return next === undefined
          ? { canceled: true, filePaths: [] }
          : { canceled: false, filePaths: [next] };
      },
      // No fs injection: the production fs (realpath.native) is the point.
      protectedRoots: [join(base, 'protected')],
      log: () => undefined,
    });
    const operate = (request: unknown) => controller.operate('acme.folders', 'panel', request);
    h = {
      base,
      work,
      outside,
      queue,
      operate,
      openHandle: async (path: string) => {
        queue.push(path);
        const result = await operate({ op: 'open' });
        return (valueOf(result) as { handle: string }).handle;
      },
    };
  });

  afterEach(() => {
    rmSync(h.base, { recursive: true, force: true });
  });

  it('lists and reads real files; denylist refuses .env, .ssh/config, *.pem', async () => {
    const handle = await h.openHandle(h.work);
    const entries = valueOf(await h.operate({ op: 'list', handle })) as Array<{
      name: string;
      kind: string;
    }>;
    expect(entries.map((entry) => entry.name)).toEqual([
      '.env',
      '.ssh',
      'cert.pem',
      'notes.txt',
      'sub',
    ]);
    expect(
      valueOf(await h.operate({ op: 'readText', handle, path: 'sub/inner.txt' })),
    ).toEqual({ text: 'inner\n', size: 6 });
    for (const path of ['.env', '.ssh/config', 'cert.pem']) {
      expect(reasonOf(await h.operate({ op: 'readText', handle, path })), path).toBe(
        'path-denied',
      );
    }
    expect(reasonOf(await h.operate({ op: 'list', handle, path: '.ssh' }))).toBe('path-denied');
  });

  it('refuses symlink routes and excludes links/special files from listings (skips if links cannot be created)', async (ctx) => {
    if (
      !tryLink(h.outside, join(h.work, 'linkdir'), true) ||
      !tryLink(join(h.outside, 'secret.txt'), join(h.work, 'link.txt'), false)
    ) {
      ctx.skip('symlink/junction creation not permitted in this environment');
    }
    // A FIFO is a special file; only attempted where mkfifo exists.
    let fifoMade = false;
    if (process.platform !== 'win32') {
      try {
        execFileSync('mkfifo', [join(h.work, 'pipe')]);
        fifoMade = true;
      } catch {
        fifoMade = false;
      }
    }
    const handle = await h.openHandle(h.work);
    expect(reasonOf(await h.operate({ op: 'list', handle, path: 'linkdir' }))).toBe(
      'path-denied',
    );
    expect(
      reasonOf(await h.operate({ op: 'readText', handle, path: 'linkdir/secret.txt' })),
    ).toBe('path-denied');
    expect(reasonOf(await h.operate({ op: 'readText', handle, path: 'link.txt' }))).toBe(
      'path-denied',
    );
    const names = (
      valueOf(await h.operate({ op: 'list', handle })) as Array<{ name: string }>
    ).map((entry) => entry.name);
    expect(names).not.toContain('linkdir');
    expect(names).not.toContain('link.txt');
    if (fifoMade) expect(names).not.toContain('pipe');
  });

  it('choosing a link to a folder records its real target (skips if links cannot be created)', async (ctx) => {
    const link = join(h.base, 'linkwork');
    if (!tryLink(h.work, link, true)) {
      ctx.skip('symlink/junction creation not permitted in this environment');
    }
    h.queue.push(link);
    const opened = valueOf(await h.operate({ op: 'open' })) as {
      handle: string;
      name: string;
    };
    expect(opened.name).toBe('work');
    expect(
      valueOf(await h.operate({ op: 'readText', handle: opened.handle, path: 'notes.txt' })),
    ).toEqual({ text: 'hello\n', size: 6 });
  });

  it('refuses use after the chosen root is swapped for a link (skips if links cannot be created)', async (ctx) => {
    const handle = await h.openHandle(h.work);
    renameSync(h.work, join(h.base, 'work-real'));
    if (!tryLink(h.outside, h.work, true)) {
      ctx.skip('symlink/junction creation not permitted in this environment');
    }
    expect(reasonOf(await h.operate({ op: 'list', handle }))).toBe('path-denied');
    expect(reasonOf(await h.operate({ op: 'readText', handle, path: 'secret.txt' }))).toBe(
      'path-denied',
    );
  });

  it('refuses choosing ~/.ssh-style credential directories on the real fs', async () => {
    h.queue.push(join(h.work, '.ssh'));
    expect(reasonOf(await h.operate({ op: 'open' }))).toBe('path-denied');
  });
});
