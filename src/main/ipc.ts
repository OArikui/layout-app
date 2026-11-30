/**
 * IPC handlers for `HostAPI`. Every call must come from the app's own page and
 * every argument is validated here (never trust the renderer); names are
 * validated again by data.ts before a path is built.
 */
import { app, BrowserWindow, ipcMain } from 'electron';
import type { IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron';
import { assertValidDataName } from '../shared/data-name';
import { IPC_CHANNELS } from '../shared/ipc';
import { requireExtraWindowLabel } from '../shared/window-label';
import type { DataStore } from './data';
import { requireTrustedSender, runIfTrustedSender } from './sender';
import type { SenderPolicy } from './sender';

function requireString(value: unknown, what: string): string {
  if (typeof value !== 'string') throw new TypeError(`${what} must be a string`);
  return value;
}

function requireBoolean(value: unknown, what: string): boolean {
  if (typeof value !== 'boolean') throw new TypeError(`${what} must be a boolean`);
  return value;
}

export interface IpcDependencies {
  readonly store: DataStore;
  readonly senderPolicy: SenderPolicy;
  readonly listWindows: () => Promise<string[]>;
  readonly openWindow: (label: string, title: string) => void;
  readonly ackQuitFrom: (sender: WebContents) => void;
  readonly isDiscardingSender: (sender: WebContents) => boolean;
}

let registered = false;

export function registerIpcHandlers(deps: IpcDependencies): void {
  if (registered) return;
  registered = true;

  /** All handlers go through the same sender check before touching arguments. */
  function handle(
    channel: string,
    fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown,
  ): void {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      requireTrustedSender(event, deps.senderPolicy);
      return fn(event, ...args);
    });
  }

  function on(channel: string, fn: (event: IpcMainEvent) => void): void {
    ipcMain.on(channel, (event) => {
      // Never throw here: ipcMain.on has no promise to reject, and an uncaught
      // exception in main can pop up an Electron error dialog.
      runIfTrustedSender(event, deps.senderPolicy, fn);
    });
  }

  handle(IPC_CHANNELS.load, (_event, name) => deps.store.load(assertValidDataName(name)));

  handle(IPC_CHANNELS.save, (event, name, text) => {
    const validatedName = assertValidDataName(name);
    if (deps.isDiscardingSender(event.sender)) return; // its layout is being discarded
    return deps.store.save(validatedName, requireString(text, 'text'));
  });

  handle(IPC_CHANNELS.remove, (_event, name) => deps.store.remove(assertValidDataName(name)));

  handle(IPC_CHANNELS.list, (_event, prefix) => deps.store.list(requireString(prefix, 'prefix')));

  handle(IPC_CHANNELS.dataPath, async () => {
    await deps.store.ensure();
    return deps.store.dir;
  });

  handle(IPC_CHANNELS.listWindows, () => deps.listWindows());

  handle(IPC_CHANNELS.openWindow, (_event, label, title) => {
    deps.openWindow(requireExtraWindowLabel(label), requireString(title, 'title'));
  });

  handle(IPC_CHANNELS.setFullscreen, (event, on) => {
    senderWindow(event).setFullScreen(requireBoolean(on, 'on'));
  });

  handle(IPC_CHANNELS.isFullscreen, (event) => senderWindow(event).isFullScreen());

  handle(IPC_CHANNELS.quit, () => {
    app.quit();
  });

  on(IPC_CHANNELS.beforeQuitDone, (event) => {
    deps.ackQuitFrom(event.sender);
  });
}

function senderWindow(event: IpcMainInvokeEvent): BrowserWindow {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window) throw new Error('IPC sender has no BrowserWindow');
  return window;
}
