import { contextBridge, ipcRenderer } from 'electron';
import type { HostAPI } from '../shared/host';
import { IPC_CHANNELS } from '../shared/ipc';
import type {
  ModulePackImportCancelResult,
  ModulePackImportConfirmResult,
  ModulePackImportPrepareResult,
  ModulePackScanResult,
  ModulePackSetConsentResult,
  ModulePackSetModulePermissionsResult,
  ModulePackSetEnabledResult,
  ModulePackUninstallResult,
  ModulePackDeleteDataResult,
  ModulePackNetworkFetchResult,
  ModulePackFilesResult,
  ModulePackFoldersResult,
  ModulePackStorageResult,
  ModulePackApplyEvent,
  ModulePackUnloadEvent,
  ModulePackUnloadReason,
  ModulePackSecretHasResult,
  ModulePackSecretStatusResult,
  ModulePackSecretWriteResult,
} from '../shared/modulepack-loader';
import type { NetworkSettingsValues } from '../shared/network-settings';
import type { AppMetrics, ResourcesRuntimePolicy } from '../shared/resources';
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
const flushHandlers: Array<() => Promise<void> | void> = [];
const noticeHandlers: Array<(message: string) => void> = [];
const modulePackUnloadHandlers: Array<(event: ModulePackUnloadEvent) => void> = [];
const modulePackApplyHandlers: Array<(event: ModulePackApplyEvent) => void> = [];

const MODULEPACK_UNLOAD_REASONS: readonly ModulePackUnloadReason[] = [
  'revoked',
  'disabled',
  'uninstalled',
  'replaced',
];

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

// Release-before-destroy: report failure to main so it keeps the windows.
ipcRenderer.on(IPC_CHANNELS.flush, () => {
  void Promise.all(
    flushHandlers.map((handler) =>
      Promise.resolve()
        .then(handler)
        .then(() => true)
        .catch((error: unknown) => {
          console.error('flush handler failed', error);
          return false;
        }),
    ),
  ).then((results) => {
    ipcRenderer.send(IPC_CHANNELS.flushDone, results.every(Boolean));
  });
});

ipcRenderer.on(IPC_CHANNELS.notice, (_event, message: unknown) => {
  if (typeof message !== 'string') return;
  for (const handler of noticeHandlers) {
    try {
      handler(message);
    } catch (error) {
      console.error('notice handler failed', error);
    }
  }
});

ipcRenderer.on(IPC_CHANNELS.modulePackUnload, (_event, payload: unknown) => {
  if (typeof payload !== 'object' || payload === null) return;
  const record = payload as Record<string, unknown>;
  const packId = record['packId'];
  const reason = record['reason'];
  if (typeof packId !== 'string' || packId.length === 0 || packId.length > 128) return;
  if (
    typeof reason !== 'string' ||
    !(MODULEPACK_UNLOAD_REASONS as readonly string[]).includes(reason)
  ) {
    return;
  }
  const unloadEvent: ModulePackUnloadEvent = {
    packId,
    reason: reason as ModulePackUnloadReason,
  };
  for (const handler of modulePackUnloadHandlers) {
    try {
      handler(unloadEvent);
    } catch (error) {
      console.error('module pack unload handler failed', error);
    }
  }
});

ipcRenderer.on(IPC_CHANNELS.modulePackApply, (_event, payload: unknown) => {
  if (typeof payload !== 'object' || payload === null) return;
  const record = payload as Record<string, unknown>;
  const packId = record['packId'];
  if (typeof packId !== 'string' || packId.length === 0 || packId.length > 128) return;
  const pack = record['pack'];
  if (pack !== null && (typeof pack !== 'object' || pack === undefined)) return;
  const applyEvent = { packId, pack } as ModulePackApplyEvent;
  for (const handler of modulePackApplyHandlers) {
    try {
      handler(applyEvent);
    } catch (error) {
      console.error('module pack apply handler failed', error);
    }
  }
});

const host: HostAPI = {
  kind: 'electron',
  windowLabel: readWindowLabel(),

  load: (name) => ipcRenderer.invoke(IPC_CHANNELS.load, name) as Promise<string | null>,
  save: (name, text) => ipcRenderer.invoke(IPC_CHANNELS.save, name, text) as Promise<void>,
  remove: (name) => ipcRenderer.invoke(IPC_CHANNELS.remove, name) as Promise<void>,
  list: (prefix) => ipcRenderer.invoke(IPC_CHANNELS.list, prefix) as Promise<string[]>,

  dataPath: () => ipcRenderer.invoke(IPC_CHANNELS.dataPath) as Promise<string>,

  listModulePacks: () =>
    ipcRenderer.invoke(IPC_CHANNELS.listModulePacks) as Promise<ModulePackScanResult>,
  setModulePackEnabled: (packId, enabled) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.setModulePackEnabled,
      packId,
      enabled,
    ) as Promise<ModulePackSetEnabledResult>,
  setModulePackConsent: (packId, granted, expected) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.setModulePackConsent,
      packId,
      granted,
      expected,
    ) as Promise<ModulePackSetConsentResult>,
  setModulePackModulePermissions: (packId, moduleId, permissions) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.setModulePackModulePermissions,
      packId,
      moduleId,
      permissions,
    ) as Promise<ModulePackSetModulePermissionsResult>,
  prepareModulePackImport: (kind) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.prepareModulePackImport,
      kind,
    ) as Promise<ModulePackImportPrepareResult>,
  confirmModulePackImport: (token) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.confirmModulePackImport,
      token,
    ) as Promise<ModulePackImportConfirmResult>,
  cancelModulePackImport: (token) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.cancelModulePackImport,
      token,
    ) as Promise<ModulePackImportCancelResult>,
  uninstallModulePack: (packId) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.uninstallModulePack,
      packId,
    ) as Promise<ModulePackUninstallResult>,
  modulePackStorage: (packId, moduleId, request) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.modulePackStorage,
      packId,
      moduleId,
      request,
    ) as Promise<ModulePackStorageResult>,
  deleteModulePackData: (packId) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.deleteModulePackData,
      packId,
    ) as Promise<ModulePackDeleteDataResult>,
  modulePackNetworkFetch: (packId, moduleId, request) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.modulePackNetworkFetch,
      packId,
      moduleId,
      request,
    ) as Promise<ModulePackNetworkFetchResult>,
  modulePackFiles: (packId, moduleId, request) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.modulePackFiles,
      packId,
      moduleId,
      request,
    ) as Promise<ModulePackFilesResult>,
  modulePackFolders: (packId, moduleId, request) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.modulePackFolders,
      packId,
      moduleId,
      request,
    ) as Promise<ModulePackFoldersResult>,

  modulePackSecretStatus: (packId) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.modulePackSecretStatus,
      packId,
    ) as Promise<ModulePackSecretStatusResult>,
  modulePackSecretSet: (packId, secretId, value) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.modulePackSecretSet,
      packId,
      secretId,
      value,
    ) as Promise<ModulePackSecretWriteResult>,
  modulePackSecretClear: (packId, secretId) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.modulePackSecretClear,
      packId,
      secretId,
    ) as Promise<ModulePackSecretWriteResult>,
  modulePackSecretHas: (packId, moduleId, secretId) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.modulePackSecretHas,
      packId,
      moduleId,
      secretId,
    ) as Promise<ModulePackSecretHasResult>,

  onModulePackUnload: (handler) => {
    modulePackUnloadHandlers.push(handler);
  },
  onModulePackApply: (handler) => {
    modulePackApplyHandlers.push(handler);
  },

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

  applyResources: (policy: ResourcesRuntimePolicy) =>
    ipcRenderer.invoke(IPC_CHANNELS.applyResources, policy) as Promise<void>,

  applyNetworkSettings: (settings: NetworkSettingsValues) =>
    ipcRenderer.invoke(IPC_CHANNELS.applyNetworkSettings, settings) as Promise<void>,

  appMetrics: () => ipcRenderer.invoke(IPC_CHANNELS.appMetrics) as Promise<AppMetrics>,

  setFullscreen: (on) => ipcRenderer.invoke(IPC_CHANNELS.setFullscreen, on) as Promise<void>,
  isFullscreen: () => ipcRenderer.invoke(IPC_CHANNELS.isFullscreen) as Promise<boolean>,

  onBeforeQuit: (handler) => {
    beforeQuitHandlers.push(handler);
  },

  onFlush: (handler) => {
    flushHandlers.push(handler);
  },

  onNotice: (handler) => {
    noticeHandlers.push(handler);
  },

  quit: () => ipcRenderer.invoke(IPC_CHANNELS.quit) as Promise<void>,
};

// Only this small, typed object is exposed to the renderer (no Node, no ipcRenderer).
contextBridge.exposeInMainWorld('layoutHost', host);
