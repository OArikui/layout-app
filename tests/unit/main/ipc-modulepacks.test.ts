// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { ModulePackLoadResult } from '../../../src/shared/modulepack-loader';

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
  errors: [],
  warnings: [],
};

describe('IPC listModulePacks handler', () => {
  const listModulePacks = vi.fn(async () => [SAMPLE_RESULT]);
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
    listModulePacks,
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
  const trusted = { senderFrame: { url: FILE_URL }, sender: {} };
  const untrusted = { senderFrame: { url: 'http://evil.example/' }, sender: {} };

  it('registers the channel and returns the loader result shape', async () => {
    expect(handler).toBeTypeOf('function');
    const result = await handler?.(trusted);
    expect(result).toEqual([SAMPLE_RESULT]);
    expect(listModulePacks).toHaveBeenCalledTimes(1);
    expect(listModulePacks).toHaveBeenCalledWith();
    expect(Object.keys(SAMPLE_RESULT).sort()).toEqual([
      'dirName',
      'errors',
      'manifest',
      'status',
      'warnings',
    ]);
  });

  it('rejects untrusted senders before calling the loader', async () => {
    expect(() => handler?.(untrusted)).toThrow('IPC sender is not the app page');
    expect(listModulePacks).not.toHaveBeenCalled();
  });

  it('rejects unexpected arguments', async () => {
    expect(() => handler?.(trusted, 'extra')).toThrow(TypeError);
    expect(listModulePacks).not.toHaveBeenCalled();
  });
});
