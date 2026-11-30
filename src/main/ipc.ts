/**
 * IPC handlers for `HostAPI`. Every argument is validated here (never trust the
 * renderer); names are validated again by data.ts before a path is built.
 */
import { app, BrowserWindow, ipcMain } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { assertValidDataName } from '../shared/data-name';
import { IPC_CHANNELS } from '../shared/ipc';
import type { DataStore } from './data';

/** Windows are implemented in T06; until then the renderer must see a clear error. */
const WINDOWS_NOT_IMPLEMENTED =
  'extra windows are not implemented yet (task T06); openWindow/listWindows are unavailable';

function requireString(value: unknown, what: string): string {
  if (typeof value !== 'string') throw new TypeError(`${what} must be a string`);
  return value;
}

function requireBoolean(value: unknown, what: string): boolean {
  if (typeof value !== 'boolean') throw new TypeError(`${what} must be a boolean`);
  return value;
}

function requireWindowLabel(value: unknown): string {
  const label = requireString(value, 'label');
  // Same rule as the Tauri prototype: only 'win-' + ASCII letters/digits/dashes.
  if (!/^win-[A-Za-z0-9-]{1,36}$/.test(label)) {
    throw new Error(`invalid window label: ${label}`);
  }
  return label;
}

function senderWindow(event: IpcMainInvokeEvent): BrowserWindow {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window) throw new Error('IPC sender has no BrowserWindow');
  return window;
}

let registered = false;

export function registerIpcHandlers(store: DataStore): void {
  if (registered) return;
  registered = true;

  ipcMain.handle(IPC_CHANNELS.load, (_event, name: unknown) =>
    store.load(assertValidDataName(name)),
  );

  ipcMain.handle(IPC_CHANNELS.save, (_event, name: unknown, text: unknown) =>
    store.save(assertValidDataName(name), requireString(text, 'text')),
  );

  ipcMain.handle(IPC_CHANNELS.remove, (_event, name: unknown) =>
    store.remove(assertValidDataName(name)),
  );

  ipcMain.handle(IPC_CHANNELS.list, (_event, prefix: unknown) =>
    store.list(requireString(prefix, 'prefix')),
  );

  ipcMain.handle(IPC_CHANNELS.dataPath, async () => {
    await store.ensure();
    return store.dir;
  });

  ipcMain.handle(IPC_CHANNELS.listWindows, () => {
    throw new Error(WINDOWS_NOT_IMPLEMENTED);
  });

  ipcMain.handle(IPC_CHANNELS.openWindow, (_event, label: unknown, title: unknown) => {
    requireWindowLabel(label);
    requireString(title, 'title');
    throw new Error(WINDOWS_NOT_IMPLEMENTED);
  });

  ipcMain.handle(IPC_CHANNELS.setFullscreen, (event, on: unknown) => {
    senderWindow(event).setFullScreen(requireBoolean(on, 'on'));
    return Promise.resolve();
  });

  ipcMain.handle(IPC_CHANNELS.isFullscreen, (event) => Promise.resolve(senderWindow(event).isFullScreen()));

  ipcMain.handle(IPC_CHANNELS.quit, () => {
    app.quit();
  });
}
