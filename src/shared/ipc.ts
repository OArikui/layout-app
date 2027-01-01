/** IPC channel names shared by the preload bridge and the main process. */
export const IPC_CHANNELS = {
  load: 'host:load',
  save: 'host:save',
  remove: 'host:remove',
  list: 'host:list',
  dataPath: 'host:data-path',
  storageInfo: 'host:storage-info',
  previewStorage: 'host:storage-preview',
  setStorage: 'host:storage-set',
  pickFolder: 'host:storage-pick-folder',
  openFolder: 'host:storage-open-folder',
  restart: 'host:restart',
  listWindows: 'host:windows-list',
  openWindow: 'host:window-open',
  applyResources: 'host:resources-apply',
  appMetrics: 'host:resources-metrics',
  listModulePacks: 'host:modulepacks-list',
  setModulePackEnabled: 'host:modulepacks-set-enabled',
  setModulePackConsent: 'host:modulepacks-set-consent',
  prepareModulePackImport: 'host:modulepacks-import-prepare',
  confirmModulePackImport: 'host:modulepacks-import-confirm',
  cancelModulePackImport: 'host:modulepacks-import-cancel',
  uninstallModulePack: 'host:modulepacks-uninstall',
  modulePackStorage: 'host:modulepacks-storage',
  deleteModulePackData: 'host:modulepacks-delete-data',
  modulePackNetworkFetch: 'host:modulepacks-network-fetch',
  modulePackFiles: 'host:modulepacks-files',
  /** Main -> renderer: stop running instances of a pack now (M3c-1). */
  modulePackUnload: 'host:modulepacks-unload',
  setFullscreen: 'host:set-fullscreen',
  isFullscreen: 'host:is-fullscreen',
  beforeQuit: 'host:before-quit',
  /** Renderer -> main acknowledgement after all onBeforeQuit handlers settle. */
  beforeQuitDone: 'host:before-quit-done',
  /** Main -> renderer: save layouts before releaseWhenHidden destroys the window. */
  flush: 'host:flush',
  /** Renderer -> main: the flush finished (success is false when saving failed). */
  flushDone: 'host:flush-done',
  /** Main -> renderer: a status-bar notice (for example a failed layout restore). */
  notice: 'host:notice',
  quit: 'host:quit',
} as const;
