import { contextBridge } from 'electron';
import type { AppInfo, LayoutAppBridge } from '../shared/app';

const bridge: LayoutAppBridge = {
  getInfo: (): AppInfo => ({
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    platform: process.platform,
  }),
};

// Only this small, typed object is exposed to the renderer (no Node, no ipcRenderer).
contextBridge.exposeInMainWorld('layoutApp', bridge);
