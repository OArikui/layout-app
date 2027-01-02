// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type {
  ModulePackImportCancelResult,
  ModulePackImportConfirmResult,
  ModulePackImportPrepareResult,
  ModulePackUninstallResult,
} from '../../../src/shared/modulepack-loader';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  listeners: new Map<string, (event: unknown, ...args: unknown[]) => void>(),
  showOpenDialog: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { relaunch: () => undefined, quit: () => undefined },
  BrowserWindow: { fromWebContents: () => null },
  dialog: { showOpenDialog: harness.showOpenDialog },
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
import type { IpcDependencies } from '../../../src/main/ipc';
import { IPC_CHANNELS } from '../../../src/shared/ipc';

const FILE_URL = 'file:///C:/apps/layout-app/resources/renderer/index.html';

const SUMMARY = {
  token: 'one-time-token',
  packId: 'acme.tools',
  name: { ja: 'Acme ツール', en: 'Acme Tools' },
  version: '1.0.0',
  author: 'Acme',
  moduleCount: 2,
  permissions: ['commands'] as ('commands' | 'settings')[],
  networkHosts: [],
  secrets: [],
  replacesExisting: false,
  existingVersion: null,
  downgrade: false,
};

const prepareModulePackImport = vi.fn(
  async (_path: string): Promise<ModulePackImportPrepareResult> => ({
    ok: true,
    summary: SUMMARY,
  }),
);
const confirmModulePackImport = vi.fn(
  async (_token: string): Promise<ModulePackImportConfirmResult> => ({
    ok: true,
    packId: 'acme.tools',
    replacesExisting: false,
  }),
);
const cancelModulePackImport = vi.fn(
  async (_token: string): Promise<ModulePackImportCancelResult> => ({ ok: true }),
);
const uninstallModulePack = vi.fn(async (packId: string): Promise<ModulePackUninstallResult> => ({
  ok: true,
  packId,
}));

const deps: IpcDependencies = {
  store: {} as never,
  storage: {} as never,
  senderPolicy: { devOrigin: undefined, fileUrl: FILE_URL },
  listWindows: async () => [],
  openWindow: () => undefined,
  applyResources: () => undefined,
  applyNetworkSettings: () => undefined,
  listModulePacks: async () => ({ packs: [], warnings: [] }),
  setModulePackEnabled: async () => ({ ok: true }),
  setModulePackConsent: async () => ({ ok: true }),
    setModulePackModulePermissions: async () => ({ ok: true }),
  prepareModulePackImport,
  confirmModulePackImport,
  cancelModulePackImport,
  uninstallModulePack,
  e2e: true,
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
};

registerIpcHandlers(deps);

const trusted = { senderFrame: { url: FILE_URL }, sender: {} };
const untrusted = { senderFrame: { url: 'http://evil.example/' }, sender: {} };

function handler(channel: string): (event: unknown, ...args: unknown[]) => unknown {
  const found = harness.handlers.get(channel);
  if (!found) throw new Error(`missing handler ${channel}`);
  return found;
}

describe('module pack import/uninstall IPC handlers', () => {
  it('opens a filtered archive dialog or a folder dialog and passes only the selected path', async () => {
    const prepare = handler(IPC_CHANNELS.prepareModulePackImport);
    harness.showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: ['C:\\packs\\acme.lmpack'],
    });
    await expect(prepare(trusted, 'archive')).resolves.toEqual({ ok: true, summary: SUMMARY });
    expect(prepareModulePackImport).toHaveBeenLastCalledWith('C:\\packs\\acme.lmpack');
    expect(harness.showOpenDialog).toHaveBeenLastCalledWith({
      properties: ['openFile'],
      filters: [{ name: 'Module pack', extensions: ['lmpack'] }],
    });

    harness.showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: ['C:\\packs\\acme-folder'],
    });
    await expect(prepare(trusted, 'folder')).resolves.toMatchObject({ ok: true });
    expect(prepareModulePackImport).toHaveBeenLastCalledWith('C:\\packs\\acme-folder');
    expect(harness.showOpenDialog).toHaveBeenLastCalledWith({ properties: ['openDirectory'] });

    harness.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    const before = prepareModulePackImport.mock.calls.length;
    await expect(prepare(trusted, 'archive')).resolves.toEqual({
      ok: false,
      reason: 'cancelled',
    });
    expect(prepareModulePackImport).toHaveBeenCalledTimes(before);
  });

  it('uses the E2E override path only for E2E launches and skips the dialog', async () => {
    const prepare = handler(IPC_CHANNELS.prepareModulePackImport);
    process.env['LAYOUTAPP_E2E_MODULEPACK_IMPORT'] = 'C:\\fixtures\\e2e.lmpack';
    try {
      harness.showOpenDialog.mockClear();
      await expect(prepare(trusted, 'archive')).resolves.toMatchObject({ ok: true });
      expect(prepareModulePackImport).toHaveBeenLastCalledWith('C:\\fixtures\\e2e.lmpack');
      expect(harness.showOpenDialog).not.toHaveBeenCalled();
    } finally {
      delete process.env['LAYOUTAPP_E2E_MODULEPACK_IMPORT'];
    }
  });

  it('delegates confirm, cancel and uninstall with validated string arguments', async () => {
    const confirm = handler(IPC_CHANNELS.confirmModulePackImport);
    const cancel = handler(IPC_CHANNELS.cancelModulePackImport);
    const uninstall = handler(IPC_CHANNELS.uninstallModulePack);
    await expect(confirm(trusted, 'token-1')).resolves.toMatchObject({ ok: true });
    expect(confirmModulePackImport).toHaveBeenLastCalledWith('token-1');
    await expect(cancel(trusted, 'token-2')).resolves.toEqual({ ok: true });
    expect(cancelModulePackImport).toHaveBeenLastCalledWith('token-2');
    await expect(uninstall(trusted, 'acme.tools')).resolves.toEqual({
      ok: true,
      packId: 'acme.tools',
    });
    expect(uninstallModulePack).toHaveBeenLastCalledWith('acme.tools');

    expect(() => confirm(trusted, '')).toThrow(TypeError);
    expect(() => confirm(trusted, 3)).toThrow(TypeError);
    expect(() => confirm(trusted, 'x'.repeat(257))).toThrow(TypeError);
    expect(() => cancel(trusted, null)).toThrow(TypeError);
    expect(() => uninstall(trusted, 5)).toThrow(TypeError);
    expect(() => confirm(trusted, 'token', 'extra')).toThrow(TypeError);
    expect(() => cancel(trusted, 'token', 'extra')).toThrow(TypeError);
    expect(() => uninstall(trusted, 'acme.tools', 'extra')).toThrow(TypeError);
    await expect(handler(IPC_CHANNELS.prepareModulePackImport)(trusted, 'zip')).rejects.toThrow(
      TypeError,
    );
    await expect(
      handler(IPC_CHANNELS.prepareModulePackImport)(trusted, 'archive', 'extra'),
    ).rejects.toThrow(TypeError);
  });

  it('rejects untrusted senders before touching arguments or callbacks', async () => {
    expect(() => handler(IPC_CHANNELS.confirmModulePackImport)(untrusted, 'token')).toThrow(
      'IPC sender is not the app page',
    );
    expect(() => handler(IPC_CHANNELS.cancelModulePackImport)(untrusted, 'token')).toThrow(
      'IPC sender is not the app page',
    );
    expect(() => handler(IPC_CHANNELS.uninstallModulePack)(untrusted, 'acme.tools')).toThrow(
      'IPC sender is not the app page',
    );
    expect(() => handler(IPC_CHANNELS.prepareModulePackImport)(untrusted, 'archive')).toThrow(
      'IPC sender is not the app page',
    );
  });

  it('ignores the E2E override path when e2e mode is off', async () => {
    process.env['LAYOUTAPP_E2E_MODULEPACK_IMPORT'] = 'C:\\fixtures\\e2e.lmpack';
    try {
      // Handlers register once and read deps live, so flip the flag on the
      // same object the registered handler closes over.
      (deps as { e2e?: boolean }).e2e = false;
      const prepare = handler(IPC_CHANNELS.prepareModulePackImport);
      harness.showOpenDialog.mockClear();
      harness.showOpenDialog.mockResolvedValueOnce({
        canceled: false,
        filePaths: ['C:\\packs\\dialog.lmpack'],
      });
      await expect(prepare(trusted, 'archive')).resolves.toMatchObject({ ok: true });
      // The native dialog ran and its path was used, not the env override.
      expect(harness.showOpenDialog).toHaveBeenCalled();
      expect(prepareModulePackImport).toHaveBeenLastCalledWith('C:\\packs\\dialog.lmpack');
    } finally {
      delete process.env['LAYOUTAPP_E2E_MODULEPACK_IMPORT'];
      (deps as { e2e?: boolean }).e2e = true;
    }
  });
});
