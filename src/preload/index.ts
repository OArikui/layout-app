import { contextBridge, ipcRenderer } from 'electron';
import type { HostAPI } from '../shared/host';
import { IPC_CHANNELS } from '../shared/ipc';
import type {
  StorageChangeResult,
  StorageInfo,
  StoragePreview,
} from '../shared/storage';
import { windowLabelFromArgs } from '../shared/window-label';

/** The main process passes the label via `webPreferences.additionalArguments`. */
function readWindowLabel(): string {
  const argv: readonly string[] =
    typeof process === 'undefined' || !Array.isArray(process.argv) ? [] : process.argv;
  return windowLabelFromArgs(argv);
}

const beforeQuitHandlers: Array<() => Promise<void> | void> = [];

// One listener for all registrations: main waits for a single acknowledgement
// after every handler has settled, not one acknowledgement per handler.
ipcRenderer.on(IPC_CHANNELS.beforeQuit, () => {
  void Promise.all(
    beforeQuitHandlers.map((handler) =>
      Promise.resolve()
        .then(handler)
        .catch((error: unknown) => {
          console.error('before-quit handler failed', error);
        }),
    ),
  ).then(() => {
    ipcRenderer.send(IPC_CHANNELS.beforeQuitDone);
  });
});

const host: HostAPI = {
  kind: 'electron',
  windowLabel: readWindowLabel(),

  load: (name) => ipcRenderer.invoke(IPC_CHANNELS.load, name) as Promise<string | null>,
  save: (name, text) => ipcRenderer.invoke(IPC_CHANNELS.save, name, text) as Promise<void>,
  remove: (name) => ipcRenderer.invoke(IPC_CHANNELS.remove, name) as Promise<void>,
  list: (prefix) => ipcRenderer.invoke(IPC_CHANNELS.list, prefix) as Promise<string[]>,

  dataPath: () => ipcRenderer.invoke(IPC_CHANNELS.dataPath) as Promise<string>,

  storageInfo: () => ipcRenderer.invoke(IPC_CHANNELS.storageInfo) as Promise<StorageInfo>,
  previewStorage: (request) =>
    ipcRenderer.invoke(IPC_CHANNELS.previewStorage, request) as Promise<StoragePreview>,
  setStorage: (request, options) =>
    ipcRenderer.invoke(IPC_CHANNELS.setStorage, request, options) as Promise<StorageChangeResult>,
  pickFolder: (defaultPath) =>
    ipcRenderer.invoke(IPC_CHANNELS.pickFolder, defaultPath) as Promise<string | null>,
  openFolder: (path) => ipcRenderer.invoke(IPC_CHANNELS.openFolder, path) as Promise<void>,
  restart: () => ipcRenderer.invoke(IPC_CHANNELS.restart) as Promise<void>,

  listWindows: () => ipcRenderer.invoke(IPC_CHANNELS.listWindows) as Promise<string[]>,
  openWindow: (label, title) =>
    ipcRenderer.invoke(IPC_CHANNELS.openWindow, label, title) as Promise<void>,

  setTrayOptions: (options) =>
    ipcRenderer.invoke(IPC_CHANNELS.setTrayOptions, options) as Promise<void>,

  setFullscreen: (on) => ipcRenderer.invoke(IPC_CHANNELS.setFullscreen, on) as Promise<void>,
  isFullscreen: () => ipcRenderer.invoke(IPC_CHANNELS.isFullscreen) as Promise<boolean>,

  onBeforeQuit: (handler) => {
    beforeQuitHandlers.push(handler);
  },

  quit: () => ipcRenderer.invoke(IPC_CHANNELS.quit) as Promise<void>,
};

// Only this small, typed object is exposed to the renderer (no Node, no ipcRenderer).
contextBridge.exposeInMainWorld('layoutHost', host);
