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
  setTrayOptions: 'host:tray-options',
  setFullscreen: 'host:set-fullscreen',
  isFullscreen: 'host:is-fullscreen',
  beforeQuit: 'host:before-quit',
  /** Renderer -> main acknowledgement after all onBeforeQuit handlers settle. */
  beforeQuitDone: 'host:before-quit-done',
  quit: 'host:quit',
} as const;
