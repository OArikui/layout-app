import { contextBridge, ipcRenderer } from 'electron';
import type { HostAPI } from '../shared/host';
import { IPC_CHANNELS } from '../shared/ipc';

const WINDOW_LABEL_ARG = '--layoutapp-window=';

/** The main process passes the label via `webPreferences.additionalArguments`. */
function readWindowLabel(): string {
  const argv: readonly string[] =
    typeof process === 'undefined' || !Array.isArray(process.argv) ? [] : process.argv;
  const arg = argv.find((value) => value.startsWith(WINDOW_LABEL_ARG));
  const label = arg?.slice(WINDOW_LABEL_ARG.length);
  return label !== undefined && /^[A-Za-z0-9-]{1,40}$/.test(label) ? label : 'main';
}

const host: HostAPI = {
  kind: 'electron',
  windowLabel: readWindowLabel(),

  load: (name) => ipcRenderer.invoke(IPC_CHANNELS.load, name) as Promise<string | null>,
  save: (name, text) => ipcRenderer.invoke(IPC_CHANNELS.save, name, text) as Promise<void>,
  remove: (name) => ipcRenderer.invoke(IPC_CHANNELS.remove, name) as Promise<void>,
  list: (prefix) => ipcRenderer.invoke(IPC_CHANNELS.list, prefix) as Promise<string[]>,

  dataPath: () => ipcRenderer.invoke(IPC_CHANNELS.dataPath) as Promise<string>,

  listWindows: () => ipcRenderer.invoke(IPC_CHANNELS.listWindows) as Promise<string[]>,
  openWindow: (label, title) =>
    ipcRenderer.invoke(IPC_CHANNELS.openWindow, label, title) as Promise<void>,

  setFullscreen: (on) => ipcRenderer.invoke(IPC_CHANNELS.setFullscreen, on) as Promise<void>,
  isFullscreen: () => ipcRenderer.invoke(IPC_CHANNELS.isFullscreen) as Promise<boolean>,

  onBeforeQuit: (handler) => {
    // NOTE: the main process does not emit this yet. T06 wires app 'before-quit'
    // to host:before-quit and waits (max 1.5 s) before quitting. Until then this
    // handler is registered but never called in Electron.
    ipcRenderer.on(IPC_CHANNELS.beforeQuit, () => {
      void Promise.resolve()
        .then(handler)
        .catch((error: unknown) => console.error('before-quit handler failed', error));
    });
  },

  quit: () => ipcRenderer.invoke(IPC_CHANNELS.quit) as Promise<void>,
};

// Only this small, typed object is exposed to the renderer (no Node, no ipcRenderer).
contextBridge.exposeInMainWorld('layoutHost', host);
