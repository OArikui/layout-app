// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import sdkSource from '../../src/main/modulepack-sdk.js?raw';

/**
 * Runs the embedded SDK in a plain Node child process (so its dynamic
 * import() behaves like a browser's) against a fake window/document and a
 * real MessageChannel, with the module entry as a real file resolved
 * through the SDK's token URL against a file: base. This pins the
 * wire format the host bridge expects without needing Electron; the real
 * sandboxed-iframe behavior is covered by the runtime e2e.
 */
const HARNESS = `
import { readFileSync } from 'node:fs';
const sdkSource = readFileSync(process.argv[2], 'utf8');
const entryDir = process.argv[3];
const root = { dataset: {} };
const listeners = new Map();
const parent = { name: 'host' };
const styleProps = new Map();
globalThis.window = {
  parent,
  location: { href: 'file:///' },
  setTimeout,
  clearTimeout,
  addEventListener: (type, fn) => {
    const list = listeners.get(type) ?? [];
    list.push(fn);
    listeners.set(type, list);
  },
};
globalThis.document = {
  // The token slot carries the temp dir path (no leading slash) so the
  // SDK's /<token>/<entry> URL resolves to the real entry file on disk.
  querySelector: () => ({ getAttribute: () => entryDir.replace(/^\\//, '') }),
  getElementById: () => root,
  documentElement: {
    lang: '',
    style: { setProperty: (name, value) => styleProps.set(name, value) },
  },
};
await import('data:text/javascript,' + encodeURIComponent(sdkSource));
const channel = new MessageChannel();
const received = [];
channel.port1.addEventListener('message', (event) => {
  const message = event.data;
  received.push(message);
  if (message.kind === 'request') {
    channel.port1.postMessage({
      v: 1,
      id: message.id,
      kind: 'response',
      method: message.method,
      result: message.method === 'settings.get' ? { wrap: true } : message.method === 'storage.get' ? 5 : message.method === 'storage.keys' ? ['count'] : message.method === 'secrets.has' ? true : message.method === 'network.fetch' ? { status: 201, statusText: 'Created', headers: {}, body: '{"ok":true}', url: message.params.url } : message.method === 'files.open' ? { handle: 'fh_read', name: 'notes.txt', size: 5 } : message.method === 'files.save' ? { handle: 'fh_write', name: 'out.txt' } : message.method === 'files.readText' ? { text: 'hello', size: 5 } : message.method === 'folders.open' ? { handle: 'fd_CCCCCCCCCCCCCCCCCCCCCC', name: 'work' } : message.method === 'folders.list' ? [{ name: 'notes.txt', kind: 'file', size: 5 }] : message.method === 'folders.readText' ? { text: 'hello', size: 5 } : null,
    });
  }
});
channel.port1.start();
const entry = 'panel.js';
const init = {
  data: {
    type: 'lm:init',
    protocol: 1,
    packId: 'acme.tools',
    moduleId: 'panel',
    entry,
    lang: 'en',
    theme: { bg: '#111111' },
  },
  source: parent,
  ports: [channel.port2],
};
for (const fn of listeners.get('message') ?? []) {
  fn({ ...init, source: { name: 'attacker' } });
}
const forgedReceived = received.length;
for (const fn of listeners.get('message') ?? []) fn(init);
const waitFor = async (predicate) => {
  for (let i = 0; i < 200; i += 1) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return false;
};
const ready = await waitFor(() =>
  received.some((m) => m.kind === 'event' && m.method === 'lifecycle.ready'),
);
channel.port1.postMessage({
  v: 1, id: null, kind: 'event', method: 'command.invoke', params: { id: 'toggle' },
});
await waitFor(() => root.dataset.toggled === 'yes');
channel.port1.postMessage({
  v: 1, id: 77, kind: 'request', method: 'lifecycle.ping', params: {},
});
await waitFor(() => received.some((m) => m.kind === 'response' && m.id === 77));
console.log(JSON.stringify({
  forgedReceived,
  ready,
  dataset: root.dataset,
  themeBg: styleProps.get('--lm-bg') ?? null,
  received,
  globalLm: typeof globalThis.lm,
}));
process.exit(0);
`;

describe('module pack SDK', () => {
  it('exposes nothing globally and speaks bridge protocol v1', () => {
    const dir = mkdtempSync(join(tmpdir(), 'layoutapp-sdk-'));
    const sdkPath = join(dir, 'sdk.js');
    const harnessPath = join(dir, 'harness.mjs');
    writeFileSync(sdkPath, sdkSource, 'utf8');
    writeFileSync(harnessPath, HARNESS, 'utf8');
    writeFileSync(
      join(dir, 'panel.js'),
      [
        'export async function activate(api) {',
        '  api.root.dataset.pack = api.packId;',
        "  api.root.dataset.asset = api.assetUrl('assets/icon.png');",
        "  await api.commands.register('toggle', () => {",
        "    api.root.dataset.toggled = 'yes';",
        '  });',
        '  const values = await api.settings.get();',
        '  api.root.dataset.wrap = String(values.wrap);',
        "  api.root.dataset.count = String(await api.storage.get('count'));",
        "  await api.storage.set('count', 6);",
        "  api.root.dataset.keys = (await api.storage.keys()).join(',');",
        "  await api.storage.remove('count');",
        "  api.root.dataset.hasSecret = String(await api.secrets.has('api_key'));",
        "  const res = await api.network.fetch('https://api.example.com/items', { method: 'POST', body: '{}', timeoutMs: 5000, auth: { secret: 'api_key', header: 'Authorization', prefix: 'Bearer ' } });",
        '  api.root.dataset.netStatus = String(res.status);',
        '  api.root.dataset.netOk = String(res.ok);',
        '  api.root.dataset.netJson = String(res.json().ok);',
        "  const opened = await api.files.open({ accept: [{ description: 'Text', extensions: ['txt'] }] });",
        '  api.root.dataset.fileName = opened.name;',
        '  const read = await api.files.readText(opened.handle);',
        '  api.root.dataset.fileText = read.text;',
        "  const saved = await api.files.save({ suggestedName: 'out.txt' });",
        "  await api.files.writeText(saved.handle, 'written');",
        '  await api.files.release(saved.handle);',
        '  await api.files.release(opened.handle);',
        '  const folder = await api.folders.open();',
        '  api.root.dataset.folderName = folder.name;',
        '  const entries = await api.folders.list(folder.handle);',
        "  api.root.dataset.folderEntries = entries.map((entry) => entry.name).join(',');",
        "  const folderRead = await api.folders.readText(folder.handle, 'notes.txt');",
        '  api.root.dataset.folderText = folderRead.text;',
        '  await api.folders.release(folder.handle);',
        '}',
        '',
      ].join('\n'),
      'utf8',
    );
    const stdout = execFileSync(process.execPath, [harnessPath, sdkPath, dir], {
      encoding: 'utf8',
      timeout: 20_000,
    });
    const result = JSON.parse(stdout.trim().split('\n').at(-1) ?? '{}') as {
      forgedReceived: number;
      ready: boolean;
      dataset: Record<string, string>;
      themeBg: string | null;
      received: Array<Record<string, unknown>>;
      globalLm: string;
    };
    expect(result.globalLm).toBe('undefined');
    expect(result.forgedReceived).toBe(0);
    expect(result.ready).toBe(true);
    expect(result.dataset['pack']).toBe('acme.tools');
    expect(result.dataset['wrap']).toBe('true');
    expect(result.dataset['count']).toBe('5');
    expect(result.dataset['keys']).toBe('count');
    expect(result.dataset['hasSecret']).toBe('true');
    expect(result.dataset['netStatus']).toBe('201');
    expect(result.dataset['netOk']).toBe('true');
    expect(result.dataset['netJson']).toBe('true');
    expect(result.dataset['fileName']).toBe('notes.txt');
    expect(result.dataset['fileText']).toBe('hello');
    expect(result.dataset['folderName']).toBe('work');
    expect(result.dataset['folderEntries']).toBe('notes.txt');
    expect(result.dataset['folderText']).toBe('hello');
    for (const method of [
      'storage.get',
      'storage.set',
      'storage.keys',
      'storage.remove',
      'network.fetch',
      'secrets.has',
      'files.open',
      'files.save',
      'files.readText',
      'files.writeText',
      'files.release',
      'folders.open',
      'folders.list',
      'folders.readText',
      'folders.release',
    ]) {
      expect(result.received.some((message) => message['method'] === method)).toBe(true);
    }
    expect(decodeURIComponent(result.dataset['asset'] ?? '')).toBe(
      decodeURIComponent(pathToFileURL(join(dir, 'assets', 'icon.png')).href),
    );
    expect(result.dataset['toggled']).toBe('yes');
    expect(result.themeBg).toBe('#111111');
    expect(
      result.received.some(
        (message) =>
          message['method'] === 'commands.register' &&
          (message['params'] as Record<string, unknown>)['id'] === 'toggle',
      ),
    ).toBe(true);
    expect(
      result.received.some((message) => message['kind'] === 'response' && message['id'] === 77),
    ).toBe(true);
    // Wire params carry no path and no dialog title (host-built in main).
    const openParams = result.received.find(
      (message) => message['method'] === 'files.open',
    )?.['params'] as Record<string, unknown>;
    expect(openParams).toEqual({
      accept: [{ description: 'Text', extensions: ['txt'] }],
    });
    // Auth carries only the id/header/prefix; no value crosses the bridge.
    const fetchParams = result.received.find(
      (message) => message['method'] === 'network.fetch',
    )?.['params'] as Record<string, unknown>;
    expect(fetchParams['auth']).toEqual({
      secret: 'api_key',
      header: 'Authorization',
      prefix: 'Bearer ',
    });
    const hasParams = result.received.find(
      (message) => message['method'] === 'secrets.has',
    )?.['params'] as Record<string, unknown>;
    expect(hasParams).toEqual({ id: 'api_key' });
    const saveParams = result.received.find(
      (message) => message['method'] === 'files.save',
    )?.['params'] as Record<string, unknown>;
    expect(saveParams).toEqual({ suggestedName: 'out.txt' });
    // Folders wire params carry only the handle and a relative path.
    const folderOpenParams = result.received.find(
      (message) => message['method'] === 'folders.open',
    )?.['params'] as Record<string, unknown>;
    expect(folderOpenParams).toEqual({});
    const folderReadParams = result.received.find(
      (message) => message['method'] === 'folders.readText',
    )?.['params'] as Record<string, unknown>;
    expect(folderReadParams).toEqual({ handle: 'fd_CCCCCCCCCCCCCCCCCCCCCC', path: 'notes.txt' });
  });

  it('uses a 10-minute timeout for dialog calls and the default elsewhere', async () => {
    interface SdkFilesApi {
      files: {
        open(): Promise<unknown>;
        save(): Promise<unknown>;
        readText(handle: string): Promise<unknown>;
      };
      folders: {
        open(): Promise<unknown>;
        list(handle: string): Promise<unknown>;
      };
    }
    const dir = mkdtempSync(join(tmpdir(), 'layoutapp-sdk-timeout-'));
    writeFileSync(
      join(dir, 'panel.js'),
      'export function activate(api) { globalThis.__layoutAppSdkApi = api; }\n',
      'utf8',
    );
    const listeners = new Map<string, Array<(event: unknown) => void>>();
    const parent = { name: 'host' };
    const globals = globalThis as Record<string, unknown>;
    const previousWindow = globals['window'];
    const previousDocument = globals['document'];
    const previousApi = globals['__layoutAppSdkApi'];
    globals['window'] = {
      parent,
      location: { href: 'file:///' },
      setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
      clearTimeout: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
    };
    globals['document'] = {
      querySelector: () => ({ getAttribute: () => dir.replace(/^\//, '') }),
      getElementById: () => ({ dataset: {} }),
      documentElement: {
        lang: '',
        style: { setProperty: () => undefined },
      },
    };
    const channel = new MessageChannel();
    try {
      await import(
        /* @vite-ignore */ `data:text/javascript,${encodeURIComponent(`${sdkSource}\n// files-timeout-test`)}`
      );
      channel.port1.start();
      const init = {
        data: {
          type: 'lm:init',
          protocol: 1,
          packId: 'acme.files',
          moduleId: 'panel',
          entry: 'panel.js',
          lang: 'en',
          theme: {},
        },
        source: parent,
        ports: [channel.port2],
      };
      for (const fn of listeners.get('message') ?? []) fn(init);
      for (let i = 0; i < 200 && globals['__layoutAppSdkApi'] === undefined; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const api = globals['__layoutAppSdkApi'] as SdkFilesApi | undefined;
      if (api === undefined) throw new Error('SDK did not activate the test module');

      vi.useFakeTimers();
      const settled = {
        open: false,
        save: false,
        readText: false,
        folderOpen: false,
        folderList: false,
      };
      const errors: Record<string, unknown> = {};
      const watch = (name: keyof typeof settled, promise: Promise<unknown>): void => {
        void promise.then(
          () => {
            settled[name] = true;
          },
          (error: unknown) => {
            settled[name] = true;
            errors[name] = error;
          },
        );
      };
      watch('open', api.files.open());
      watch('save', api.files.save());
      watch('readText', api.files.readText('fh_test'));
      watch('folderOpen', api.folders.open());
      watch('folderList', api.folders.list('fd_DDDDDDDDDDDDDDDDDDDDDD'));

      await vi.advanceTimersByTimeAsync(9_000);
      expect(settled).toEqual({
        open: false,
        save: false,
        readText: false,
        folderOpen: false,
        folderList: false,
      });
      await vi.advanceTimersByTimeAsync(2_000);
      expect(settled).toEqual({
        open: false,
        save: false,
        readText: true,
        folderOpen: false,
        folderList: true,
      });
      expect(errors['readText']).toMatchObject({ code: 'timeout' });
      expect(errors['folderList']).toMatchObject({ code: 'timeout' });

      await vi.advanceTimersByTimeAsync(588_000); // 599 s after the calls
      expect(settled.open).toBe(false);
      expect(settled.save).toBe(false);
      expect(settled.folderOpen).toBe(false);
      await vi.advanceTimersByTimeAsync(2_000); // 601 s after the calls
      expect(settled.open).toBe(true);
      expect(settled.save).toBe(true);
      expect(settled.folderOpen).toBe(true);
      expect(errors['open']).toMatchObject({ code: 'timeout' });
      expect(errors['save']).toMatchObject({ code: 'timeout' });
      expect(errors['folderOpen']).toMatchObject({ code: 'timeout' });
    } finally {
      vi.useRealTimers();
      channel.port1.close();
      channel.port2.close();
      globals['window'] = previousWindow;
      globals['document'] = previousDocument;
      globals['__layoutAppSdkApi'] = previousApi;
    }
  });
});
