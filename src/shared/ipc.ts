/** IPC channel names shared by the preload bridge and the main process. */
export const IPC_CHANNELS = {
  load: 'host:load',
  save: 'host:save',
  remove: 'host:remove',
  list: 'host:list',
  dataPath: 'host:data-path',
  listWindows: 'host:windows-list',
  openWindow: 'host:window-open',
  setFullscreen: 'host:set-fullscreen',
  isFullscreen: 'host:is-fullscreen',
  beforeQuit: 'host:before-quit',
  quit: 'host:quit',
} as const;
