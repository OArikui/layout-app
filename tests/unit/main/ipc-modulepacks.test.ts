// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type {
  ModulePackLoadResult,
  ModulePackScanResult,
  ModulePackSetConsentResult,
  ModulePackSetEnabledResult,
} from '../../../src/shared/modulepack-loader';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  listeners: new Map<string, (event: unknown, ...args: unknown[]) => void>(),
}));

vi.mock('electron', () => ({
  app: { relaunch: () => undefined, quit: () => undefined },
  BrowserWindow: { fromWebContents: () => null },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
      harness.handlers.set(channel, fn);
    },
    on: (channel: string, fn: (event: unknown, ...args: unknown[]) => void) => {
      harness.listeners.set(channel, fn);
    },
  },
  shell: { openPath: async () => '' },
}));

import { registerIpcHandlers } from '../../../src/main/ipc';
import { IPC_CHANNELS } from '../../../src/shared/ipc';

const FILE_URL = 'file:///C:/apps/layout-app/resources/renderer/index.html';

const SAMPLE_RESULT: ModulePackLoadResult = {
  dirName: 'acme.tools',
  enabled: true,
  consent: 'granted',
  servedThisLaunch: true,
  status: 'ok',
  manifest: {
    id: 'acme.tools',
    name: { ja: 'Acme ツール', en: 'Acme Tools' },
    version: '1.0.0',
    apiVersion: 1,
    modules: [
      {
        id: 'scratchpad',
        title: { ja: 'スクラッチパッド', en: 'Scratchpad' },
        entry: 'modules/scratchpad.js',
        shortcut: 'shift+f5',
        keymap: [{ key: 'r', command: 'refresh' }],
      },
    ],
  },
  permissions: ['commands'],
  assetCount: 2,
  errors: [],
  warnings: [],
};

describe('IPC listModulePacks handler', () => {
  const SAMPLE_SCAN: ModulePackScanResult = {
    packs: [SAMPLE_RESULT],
    warnings: ['state warning'],
  };
  const listModulePacks = vi.fn(async () => SAMPLE_SCAN);
  const setModulePackEnabled = vi.fn(
    async (packId: string, enabled: boolean): Promise<ModulePackSetEnabledResult> =>
      packId === 'acme.tools' && enabled ? { ok: true } : { ok: false, reason: 'unknown-pack' },
  );
  const setModulePackConsent = vi.fn(
    async (
      packId: string,
      granted: boolean,
      _expected?: unknown,
    ): Promise<ModulePackSetConsentResult> =>
      packId === 'acme.tools' && granted ? { ok: true } : { ok: false, reason: 'unknown-pack' },
  );
  const modulePackNetworkFetch = vi.fn(async (packId: string, _moduleId: string, request: unknown) => ({
    ok: true as const,
    value: {
      status: 200,
      statusText: 'OK',
      headers: {},
      body: `${packId}:${JSON.stringify(request)}`,
      url: 'https://api.example.com/',
    },
  }));
  registerIpcHandlers({
    store: {} as never,
    storage: {} as never,
    senderPolicy: {
      devOrigin: undefined,
      fileUrl: FILE_URL,
    },
    listWindows: async () => [],
    openWindow: () => undefined,
    applyResources: () => undefined,
  applyNetworkSettings: () => undefined,
    listModulePacks,
    setModulePackEnabled,
    setModulePackConsent,
    setModulePackModulePermissions: async () => ({ ok: true as const }),
    modulePackStorage: async (packId: string, moduleId: string, request: unknown) => ({
      ok: true as const,
      value: { packId, moduleId, request },
    }),
    deleteModulePackData: async () => ({ ok: true as const }),
    modulePackNetworkFetch,
    modulePackSecretStatus: async (packId: string) => ({
      ok: true as const,
      secrets: [{ id: 'api_key', set: packId === 'acme.tools' }],
    }),
    modulePackSecretSet: async () => ({ ok: true as const }),
    modulePackSecretClear: async () => ({ ok: true as const }),
    modulePackSecretHas: async (packId: string, _moduleId: string, secretId: string) =>
      secretId === 'api_key'
        ? { ok: true as const, value: packId === 'acme.tools' }
        : {
            ok: false as const,
            reason: 'invalid-params' as const,
            message: 'secret is not declared by this pack',
          },
    modulePackFiles: async (
      packId: string,
      moduleId: string,
      request: unknown,
      parent: unknown,
    ) => ({ ok: true as const, value: { packId, moduleId, request, parent } }),
    modulePackFolders: async (
      packId: string,
      moduleId: string,
      request: unknown,
      parent: unknown,
    ) => ({ ok: true as const, value: { packId, moduleId, request, parent } }),
    getAppMetrics: () => ({
      available: false,
      at: 0,
      processes: [],
      totalWorkingSetMb: 0,
      totalCpuPercent: 0,
      windowsReleased: false,
    }),
    ackQuitFrom: () => undefined,
    ackFlushFrom: () => undefined,
    isDiscardingSender: () => false,
  });

  const handler = harness.handlers.get(IPC_CHANNELS.listModulePacks);
  const setEnabledHandler = harness.handlers.get(IPC_CHANNELS.setModulePackEnabled);
  const setConsentHandler = harness.handlers.get(IPC_CHANNELS.setModulePackConsent);
  const storageHandler = harness.handlers.get(IPC_CHANNELS.modulePackStorage);
  const deleteDataHandler = harness.handlers.get(IPC_CHANNELS.deleteModulePackData);
  const networkHandler = harness.handlers.get(IPC_CHANNELS.modulePackNetworkFetch);
  const filesHandler = harness.handlers.get(IPC_CHANNELS.modulePackFiles);
  const foldersHandler = harness.handlers.get(IPC_CHANNELS.modulePackFolders);
  const secretStatusHandler = harness.handlers.get(IPC_CHANNELS.modulePackSecretStatus);
  const secretSetHandler = harness.handlers.get(IPC_CHANNELS.modulePackSecretSet);
  const secretClearHandler = harness.handlers.get(IPC_CHANNELS.modulePackSecretClear);
  const secretHasHandler = harness.handlers.get(IPC_CHANNELS.modulePackSecretHas);
  const trusted = { senderFrame: { url: FILE_URL }, sender: {} };
  const untrusted = { senderFrame: { url: 'http://evil.example/' }, sender: {} };

  it('registers the channel and returns the loader result shape', async () => {
    expect(handler).toBeTypeOf('function');
    const result = await handler?.(trusted);
    expect(result).toEqual(SAMPLE_SCAN);
    expect(listModulePacks).toHaveBeenCalledTimes(1);
    expect(listModulePacks).toHaveBeenCalledWith();
    expect(Object.keys(SAMPLE_RESULT).sort()).toEqual([
      'assetCount',
      'consent',
      'dirName',
      'enabled',
      'errors',
      'manifest',
      'permissions',
      'servedThisLaunch',
      'status',
      'warnings',
    ]);
  });

  it('validates setModulePackEnabled arguments and delegates to the controller', async () => {
    expect(setEnabledHandler).toBeTypeOf('function');
    await expect(setEnabledHandler?.(trusted, 'acme.tools', true)).resolves.toEqual({ ok: true });
    expect(setModulePackEnabled).toHaveBeenCalledWith('acme.tools', true);
    await expect(setEnabledHandler?.(trusted, 'missing.pack', false)).resolves.toEqual({
      ok: false,
      reason: 'unknown-pack',
    });
    expect(() => setEnabledHandler?.(trusted, 'acme.tools', 'yes')).toThrow(TypeError);
    expect(() => setEnabledHandler?.(trusted, 42, true)).toThrow(TypeError);
    expect(() => setEnabledHandler?.(untrusted, 'acme.tools', true)).toThrow(
      'IPC sender is not the app page',
    );
    expect(setModulePackEnabled).toHaveBeenCalledTimes(2);
  });

  it('validates setModulePackConsent expected and extra arguments (M3c-4 A0)', async () => {
    expect(setConsentHandler).toBeTypeOf('function');
    const expected = {
      version: '1.0.0',
      permissions: ['commands'],
      networkHosts: [],
      secrets: [],
    };
    await expect(
      setConsentHandler?.(trusted, 'acme.tools', true, expected),
    ).resolves.toEqual({ ok: true });
    expect(setModulePackConsent).toHaveBeenCalledWith('acme.tools', true, expected);
    // Granting without the dialog snapshot is rejected at the boundary.
    expect(() => setConsentHandler?.(trusted, 'acme.tools', true)).toThrow(TypeError);
    expect(() =>
      setConsentHandler?.(trusted, 'acme.tools', true, { ...expected, extra: 1 }),
    ).toThrow(TypeError);
    expect(() =>
      setConsentHandler?.(trusted, 'acme.tools', true, {
        ...expected,
        permissions: ['root-shell'],
      }),
    ).toThrow(TypeError);
    expect(() =>
      setConsentHandler?.(trusted, 'acme.tools', true, {
        ...expected,
        networkHosts: ['*.example.com'],
        secrets: [],
      }),
    ).toThrow(TypeError);
    expect(() =>
      setConsentHandler?.(trusted, 'acme.tools', true, {
        ...expected,
        secrets: [{ id: 'Bad Id', hosts: ['a.example.com'] }],
      }),
    ).toThrow(TypeError);
    expect(() =>
      setConsentHandler?.(trusted, 'acme.tools', true, {
        ...expected,
        secrets: [{ id: 'api_key', hosts: ['*.example.com'] }],
      }),
    ).toThrow(TypeError);
    expect(() =>
      setConsentHandler?.(trusted, 'acme.tools', true, {
        ...expected,
        secrets: [{ id: 'api_key', hosts: ['a.example.com'], extra: 1 }],
      }),
    ).toThrow(TypeError);
    // Revoke takes no expected.
    expect(() => setConsentHandler?.(trusted, 'acme.tools', false, expected)).toThrow(
      TypeError,
    );
    await expect(setConsentHandler?.(trusted, 'missing.pack', false)).resolves.toEqual({
      ok: false,
      reason: 'unknown-pack',
    });
    expect(() => setConsentHandler?.(trusted, 'acme.tools', 'yes')).toThrow(TypeError);
    expect(() => setConsentHandler?.(trusted, 42, true)).toThrow(TypeError);
    expect(() => setConsentHandler?.(untrusted, 'acme.tools', true, expected)).toThrow(
      'IPC sender is not the app page',
    );
    expect(setModulePackConsent).toHaveBeenCalledTimes(2);
  });

  it('rejects untrusted senders before calling the loader', async () => {
    expect(() => handler?.(untrusted)).toThrow('IPC sender is not the app page');
    expect(listModulePacks).not.toHaveBeenCalled();
  });

  it('rejects unexpected arguments', async () => {
    expect(() => handler?.(trusted, 'extra')).toThrow(TypeError);
    expect(listModulePacks).not.toHaveBeenCalled();
  });

  it('validates storage requests strictly (M3c-2)', async () => {
    await expect(
      storageHandler?.(trusted, 'acme.tools', 'panel', { op: 'set', key: 'a', value: 1 }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      storageHandler?.(trusted, 'acme.tools', 'panel', { op: 'keys' }),
    ).resolves.toMatchObject({ ok: true });
    expect(() =>
      storageHandler?.(trusted, 'acme.tools', 'panel', { op: 'get', key: 'a', extra: 1 }),
    ).toThrow(TypeError);
    expect(() =>
      storageHandler?.(trusted, 'acme.tools', 'panel', { op: 'get', key: 'bad key' }),
    ).toThrow(TypeError);
    expect(() =>
      storageHandler?.(trusted, 'acme.tools', 'panel', { op: 'keys' }, 'extra'),
    ).toThrow(TypeError);
    expect(() => storageHandler?.(untrusted, 'acme.tools', 'panel', { op: 'keys' })).toThrow(
      'IPC sender is not the app page',
    );
    await expect(deleteDataHandler?.(trusted, 'acme.tools')).resolves.toEqual({ ok: true });
    expect(() => deleteDataHandler?.(trusted, 'acme.tools', 'extra')).toThrow(TypeError);
  });
  it('validates network fetch requests strictly (M3c-4)', async () => {
    expect(networkHandler).toBeTypeOf('function');
    await expect(
      networkHandler?.(trusted, 'acme.network', 'panel', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: true });
    expect(modulePackNetworkFetch).toHaveBeenCalledWith('acme.network', 'panel', {
      url: 'https://api.example.com/',
    });
    expect(() =>
      networkHandler?.(trusted, 'acme.network', 'panel', {
        url: 'https://api.example.com/',
        headers: { Cookie: 'a=b' },
      }),
    ).toThrow(TypeError);
    expect(() =>
      networkHandler?.(trusted, 'acme.network', 'panel', { url: 'https://api.example.com/' }, 'extra'),
    ).toThrow(TypeError);
    expect(() =>
      networkHandler?.(untrusted, 'acme.network', 'panel', { url: 'https://api.example.com/' }),
    ).toThrow('IPC sender is not the app page');
    expect(modulePackNetworkFetch).toHaveBeenCalledTimes(1);
  });
  it('validates files requests strictly (M3c-5)', async () => {
    expect(filesHandler).toBeTypeOf('function');
    // The dialog title is host-built and allowed over IPC; the parent
    // window is resolved from the sender (null in this harness).
    await expect(
      filesHandler?.(trusted, 'acme.files', 'panel', {
        op: 'open',
        accept: [{ description: 'Text', extensions: ['txt'] }],
        dialogTitle: 'Acme — Open a file',
      }),
    ).resolves.toMatchObject({
      ok: true,
      value: { packId: 'acme.files', moduleId: 'panel', parent: null },
    });
    await expect(
      Promise.resolve(
        filesHandler?.(trusted, 'acme.files', 'panel', {
          op: 'writeText',
          handle: 'fh_x',
          text: 'x'.repeat(1024 * 1024 + 1),
        }),
      ),
    ).resolves.toMatchObject({ ok: false, reason: 'quota-exceeded' });
    for (const request of [
      { op: 'open', path: '/etc/passwd' },
      { op: 'open', permissions: ['files'] },
      { op: 'save', defaultPath: '/tmp/x.txt' },
      { op: 'save', suggestedName: '../x.txt' },
      { op: 'readText', handle: 'fh_x', extra: 1 },
      { op: 'writeText', handle: 'fh_x' },
    ]) {
      expect(() => filesHandler?.(trusted, 'acme.files', 'panel', request)).toThrow(TypeError);
    }
    expect(() =>
      filesHandler?.(trusted, 'acme.files', 'panel', { op: 'open' }, 'extra'),
    ).toThrow(TypeError);
    expect(() => filesHandler?.(untrusted, 'acme.files', 'panel', { op: 'open' })).toThrow(
      'IPC sender is not the app page',
    );
  });

  it('validates folders requests strictly (M4c)', async () => {
    expect(foldersHandler).toBeTypeOf('function');
    await expect(
      foldersHandler?.(trusted, 'acme.folders', 'panel', {
        op: 'open',
        dialogTitle: 'Acme — Open a folder',
      }),
    ).resolves.toMatchObject({
      ok: true,
      value: { packId: 'acme.folders', moduleId: 'panel', parent: null },
    });
    await expect(
      foldersHandler?.(trusted, 'acme.folders', 'panel', {
        op: 'readText',
        handle: 'fd_AAAAAAAAAAAAAAAAAAAAAA',
        path: 'sub/notes.txt',
      }),
    ).resolves.toMatchObject({ ok: true });
    for (const request of [
      { op: 'open', path: '/home/user' },
      { op: 'open', permissions: ['folders'] },
      { op: 'list', handle: 'fd_AAAAAAAAAAAAAAAAAAAAAA', path: '../secret' },
      { op: 'list', handle: 'fd_AAAAAAAAAAAAAAAAAAAAAA', path: '/etc' },
      { op: 'readText', handle: 'fd_AAAAAAAAAAAAAAAAAAAAAA', path: '' },
      { op: 'readText', handle: 'fd_AAAAAAAAAAAAAAAAAAAAAA' },
      { op: 'release', handle: 'fd_AAAAAAAAAAAAAAAAAAAAAA', extra: 1 },
      { op: 'writeText', handle: 'fd_AAAAAAAAAAAAAAAAAAAAAA', path: 'x.txt', text: 'y' },
    ]) {
      expect(() => foldersHandler?.(trusted, 'acme.folders', 'panel', request)).toThrow(TypeError);
    }
    expect(() =>
      foldersHandler?.(trusted, 'acme.folders', 'panel', { op: 'open' }, 'extra'),
    ).toThrow(TypeError);
    expect(() => foldersHandler?.(untrusted, 'acme.folders', 'panel', { op: 'open' })).toThrow(
      'IPC sender is not the app page',
    );
  });

  it('validates secret management IPC and never returns values (M4a-1)', async () => {
    expect(secretStatusHandler).toBeTypeOf('function');
    const status = await secretStatusHandler?.(trusted, 'acme.tools');
    expect(status).toEqual({ ok: true, secrets: [{ id: 'api_key', set: true }] });
    expect(JSON.stringify(status)).not.toContain('sk-');
    await expect(secretSetHandler?.(trusted, 'acme.tools', 'api_key', 'sk-1')).resolves.toEqual({
      ok: true,
    });
    await expect(secretClearHandler?.(trusted, 'acme.tools', 'api_key')).resolves.toEqual({
      ok: true,
    });
    expect(() => secretStatusHandler?.(trusted, 'acme.tools', 'extra')).toThrow(TypeError);
    expect(() => secretSetHandler?.(trusted, 'acme.tools', 'Bad Id', 'sk-1')).toThrow(TypeError);
    expect(() => secretSetHandler?.(trusted, 'acme.tools', 'api_key', 42)).toThrow(TypeError);
    expect(() => secretSetHandler?.(trusted, 'acme.tools', 'api_key', 'x'.repeat(8193))).toThrow(
      TypeError,
    );
    expect(() => secretSetHandler?.(trusted, 'acme.tools', 'api_key', 'sk-1', 'extra')).toThrow(
      TypeError,
    );
    expect(() => secretClearHandler?.(trusted, 'acme.tools')).toThrow(TypeError);
    expect(() => secretStatusHandler?.(untrusted, 'acme.tools')).toThrow(
      'IPC sender is not the app page',
    );
    expect(() => secretSetHandler?.(untrusted, 'acme.tools', 'api_key', 'sk-1')).toThrow(
      'IPC sender is not the app page',
    );
  });

  it('validates secret presence IPC and auth fetch IPC (M4a-2)', async () => {
    expect(secretHasHandler).toBeTypeOf('function');
    await expect(secretHasHandler?.(trusted, 'acme.tools', 'panel', 'api_key')).resolves.toEqual({
      ok: true,
      value: true,
    });
    await expect(secretHasHandler?.(trusted, 'acme.tools', 'panel', 'nope')).resolves.toMatchObject({
      ok: false,
      reason: 'invalid-params',
    });
    expect(() => secretHasHandler?.(trusted, 'acme.tools', 'panel', 'Bad Id')).toThrow(TypeError);
    expect(() => secretHasHandler?.(trusted, 'acme.tools', 'panel', 'api_key', 'extra')).toThrow(TypeError);
    expect(() => secretHasHandler?.(untrusted, 'acme.tools', 'panel', 'api_key')).toThrow(
      'IPC sender is not the app page',
    );
    // Auth is validated again at the IPC boundary (exact fields, denylist,
    // collision); only id/header/prefix reach main's network controller.
    const auth = { secret: 'api_key', header: 'Authorization', prefix: 'Bearer ' };
    await expect(
      networkHandler?.(trusted, 'acme.tools', 'panel', { url: 'https://api.example.com/', auth }),
    ).resolves.toMatchObject({ ok: true });
    expect(modulePackNetworkFetch).toHaveBeenLastCalledWith('acme.tools', 'panel', {
      url: 'https://api.example.com/',
      auth,
    });
    for (const request of [
      { url: 'https://api.example.com/', auth: { ...auth, value: 'sk-1' } },
      { url: 'https://api.example.com/', auth: { secret: 'api_key', header: 'Cookie' } },
      {
        url: 'https://api.example.com/',
        headers: { authorization: 'Bearer <redacted>' },
        auth,
      },
    ]) {
      expect(() => networkHandler?.(trusted, 'acme.tools', 'panel', request)).toThrow(TypeError);
    }
  });
});
