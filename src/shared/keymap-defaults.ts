/**
 * Built-in keymap conflicts (global, tabs and built-in module shortcuts).
 * Shared with the main-process module pack loader so pack shortcut collision
 * checks use the same rules as the renderer keymap.
 */
export interface DefaultKeyBinding {
  key: string;
  command: string;
  scope?: string;
}

export const TAB_DEFAULTS: ReadonlyArray<DefaultKeyBinding> = [
  { key: 'left', command: 'workspace.tabFocusPrev', scope: 'tabs' },
  { key: 'right', command: 'workspace.tabFocusNext', scope: 'tabs' },
  { key: 'alt+left', command: 'workspace.tabMoveLeft', scope: 'tabs' },
  { key: 'alt+right', command: 'workspace.tabMoveRight', scope: 'tabs' },
  { key: 'shift+f10', command: 'workspace.tabMenu', scope: 'tabs' },
  { key: 'contextmenu', command: 'workspace.tabMenu', scope: 'tabs' },
];

export const GLOBAL_DEFAULTS: ReadonlyArray<DefaultKeyBinding> = [
  { key: 'ctrl+space', command: 'screen.maximizeArea' },
  { key: 'ctrl+shift+m', command: 'screen.maximizeArea' },
  { key: 'ctrl+alt+space', command: 'screen.fullscreenArea' },
  { key: 'f11', command: 'app.toggleWindowFullscreen' },
  { key: 'ctrl+z', command: 'app.undo' },
  { key: 'ctrl+shift+z', command: 'app.redo' },
  { key: 'ctrl+y', command: 'app.redo' },
  { key: 'ctrl+pageup', command: 'app.workspacePrev' },
  { key: 'ctrl+pagedown', command: 'app.workspaceNext' },
  { key: 'ctrl+shift+a', command: 'screen.areaMenu' },
  { key: 'shift+f10', command: 'screen.contextMenu' },
  { key: 'contextmenu', command: 'screen.contextMenu' },
  { key: 'ctrl+alt+h', command: 'screen.headerToggle' },
  { key: 'ctrl+alt+j', command: 'screen.headerFlip' },
  { key: 'ctrl+alt+n', command: 'screen.areaToWindow' },
  { key: 'ctrl+alt+t', command: 'app.cycleTheme' },
  { key: 'ctrl+shift+s', command: 'app.layoutDialog' },
  { key: 'ctrl+,', command: 'app.settings' },
  { key: 'ctrl+0', command: 'app.resetUiSize' },
  { key: 'ctrl+q', command: 'app.quit' },
];

/** Built-in module shortcuts (editors.ts uses these constants when registering). */
export const BUILTIN_MODULE_SHORTCUTS = {
  note: 'shift+f1',
  clock: 'shift+f2',
  info: 'shift+f3',
  empty: 'shift+f4',
} as const;
