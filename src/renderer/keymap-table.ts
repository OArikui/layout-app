// README keyboard-shortcuts table generated from the real default keymap (docs test keeps it in sync).
import { registerBuiltinEditors } from './editors';
import { Keymap } from './keymap';
import type { Binding } from './keymap';

/** Modifier keys, printed with conventional capitalization. */
const MOD_DISPLAY: Record<string, string> = {
  ctrl: 'Ctrl',
  alt: 'Alt',
  shift: 'Shift',
  meta: 'Meta',
};

/** Non-modifier keys, printed in a readable form. */
const KEY_DISPLAY: Record<string, string> = {
  space: 'Space',
  escape: 'Escape',
  enter: 'Enter',
  tab: 'Tab',
  backspace: 'Backspace',
  delete: 'Delete',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  home: 'Home',
  end: 'End',
  left: 'Left',
  right: 'Right',
  up: 'Up',
  down: 'Down',
  contextmenu: 'ContextMenu',
};

/** Render one normalized combo (`ctrl+alt+shift+meta+<key>` order) for humans. */
export function renderCombo(combo: string): string {
  const parts = combo.toLowerCase().split('+').filter(Boolean);
  if (parts.length === 0) return '';
  const key = parts[parts.length - 1] ?? '';
  const mods = parts.slice(0, -1);
  const renderedMods = mods.map((m) => MOD_DISPLAY[m] ?? m);
  let renderedKey = KEY_DISPLAY[key] ?? key;
  const fKey = /^f([1-9]|1[0-9]|2[0-4])$/.exec(key);
  if (fKey) renderedKey = `F${fKey[1]}`;
  else if (renderedKey.length === 1) renderedKey = renderedKey.toUpperCase();
  return [...renderedMods, renderedKey].join('+');
}

function renderRow(b: Binding): string {
  const scope = b.scope ?? 'global';
  const key = renderCombo(b.key);
  const command = b.command ?? '';
  const args = b.args ? JSON.stringify(b.args) : '';
  const cells = [scope, key, command ? `\`${command}\`` : '', args ? `\`${args}\`` : ''];
  return `| ${cells.join(' | ')} |`;
}

/** Full Markdown table for every default binding (global + tab + per-editor scopes). */
export function renderKeymapTable(): string {
  registerBuiltinEditors();
  const keymap = new Keymap();
  keymap.rebuildDefaults();
  const rows = keymap.allDefaults().map(renderRow);
  const header = ['| スコープ | ショートカット | コマンド | 引数 |', '|---|---|---|---|', ...rows];
  return header.join('\n');
}

export const KEYMAP_TABLE_START = '<!-- keymap:start -->';
export const KEYMAP_TABLE_END = '<!-- keymap:end -->';
