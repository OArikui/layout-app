// i18n: 日本語/English の辞書と現在の言語状態
import type { Lang } from './layout/types';

const ja = {
  'app.title': 'レイアウトアプリ',
  'tab.add': 'ワークスペースを追加',
  'btn.undo': '元に戻す',
  'btn.redo': 'やり直す',
  'btn.reset': '初期化',
  'btn.resetConfirm': 'もう一度押すと初期化',
  'btn.maximize': '最大化 / 戻す (Ctrl+Space)',
  'menu.splitRow': '左右に分割…',
  'menu.splitCol': '上下に分割…',
  'menu.maximize': '最大化 / 戻す',
  'menu.joinLeft': '左のエリアを閉じて広げる',
  'menu.joinRight': '右のエリアを閉じて広げる',
  'menu.joinUp': '上のエリアを閉じて広げる',
  'menu.joinDown': '下のエリアを閉じて広げる',
  'hint':
    '角をドラッグ=分割 / 隣へドラッグ=結合 / Ctrl+角ドラッグ=入れ替え / 境界ドラッグ=リサイズ(Altでスナップ無効) / Ctrl+Space=最大化 / Ctrl+Alt+Space=フルスクリーン / Shift+F1〜F4=エディタ切替 / 境界・ヘッダー右クリック・Shift+F10=メニュー',
  'status.hover': 'カーソル下のエリア',
  'editor.missing': 'エディタが見つかりません(プラグイン未導入?)',
  'editor.empty': '空のエディタ',
  'editor.noteHint': 'ここにメモを書けます',
  'editor.infoSize': 'サイズ',
  'menu.join': '結合…',
  'menu.swap': '入れ替え…',
  'menu.fullscreen': 'エリアをフルスクリーン',
  'menu.toWindow': '別ウィンドウに複製',
  'menu.headerShow': 'ヘッダーを表示',
  'menu.headerHide': 'ヘッダーを隠す',
  'menu.headerFlip': 'ヘッダーを上下反転',
  'msg.noJoin': '結合できるエリアがありません',
  'msg.windowOpened': '別ウィンドウを開きました',
  'msg.windowOpenFailed': '別ウィンドウを開けませんでした',
  'modal.split': 'クリックで分割位置を確定 / Esc・右クリックで取消',
  'modal.join': '広げたい方向の矢印をクリック / Esc・右クリックで取消',
  'modal.swap': '入れ替える相手のエリアをクリック / Esc・右クリックで取消',
  'btn.back': '↩ 元の表示に戻る',
  'btn.layout': 'レイアウト…',
  'layout.title': 'レイアウトの保存と読込',
  'layout.name': 'プリセット名',
  'layout.save': '現在のレイアウトを保存',
  'layout.load': '読込',
  'layout.delete': '削除',
  'layout.none': '保存されたプリセットはありません',
  'layout.dataPath': '保存先',
  'layout.close': '閉じる',
  'layout.saved': '保存しました',
  'layout.loaded': '読み込みました',
  'layout.invalid': '読み取れないプリセットです',
  'layout.confirmDelete': 'もう一度押すと削除',
  'ui.editorSelect': 'エディタを選択',
  'ui.languageSelect': '表示言語',
  'ui.menu': 'エリアメニュー',
  'ui.presetName': 'プリセット名',
  'lang.ja': '日本語',
  'lang.en': 'English',
  'shortcut.maximize': 'Ctrl+Space',
  'shortcut.fullscreen': 'Ctrl+Alt+Space',
  'shortcut.contextMenu': 'Shift+F10',
} as const;

export type Key = keyof typeof ja;

const en: Record<Key, string> = {
  'app.title': 'Layout App',
  'tab.add': 'Add workspace',
  'btn.undo': 'Undo',
  'btn.redo': 'Redo',
  'btn.reset': 'Reset',
  'btn.resetConfirm': 'Click again to reset',
  'btn.maximize': 'Maximize / Restore (Ctrl+Space)',
  'menu.splitRow': 'Vertical Split…',
  'menu.splitCol': 'Horizontal Split…',
  'menu.maximize': 'Maximize / Restore',
  'menu.joinLeft': 'Close left area and expand',
  'menu.joinRight': 'Close right area and expand',
  'menu.joinUp': 'Close upper area and expand',
  'menu.joinDown': 'Close lower area and expand',
  'hint':
    'Drag corner=split / drag into neighbor=join / Ctrl+drag corner=swap / drag edge=resize (Alt: no snap) / Ctrl+Space=maximize / Ctrl+Alt+Space=fullscreen / Shift+F1-F4=editor type / right-click edge or header, or Shift+F10=menu',
  'status.hover': 'Area under cursor',
  'editor.missing': 'Editor not found (plugin not installed?)',
  'editor.empty': 'Empty editor',
  'editor.noteHint': 'Write notes here',
  'editor.infoSize': 'Size',
  'menu.join': 'Join Areas…',
  'menu.swap': 'Swap Areas…',
  'menu.fullscreen': 'Fullscreen Area',
  'menu.toWindow': 'Duplicate Area into New Window',
  'menu.headerShow': 'Show Header',
  'menu.headerHide': 'Hide Header',
  'menu.headerFlip': 'Flip Header Position',
  'msg.noJoin': 'No area can be joined here',
  'msg.windowOpened': 'Opened a new window',
  'msg.windowOpenFailed': 'Could not open a new window',
  'modal.split': 'Click to place the split / Esc or right-click to cancel',
  'modal.join': 'Click the arrow for the direction to expand / Esc or right-click to cancel',
  'modal.swap': 'Click the area to swap with / Esc or right-click to cancel',
  'btn.back': '↩ Back to previous',
  'btn.layout': 'Layout…',
  'layout.title': 'Save / Load Layout',
  'layout.name': 'Preset name',
  'layout.save': 'Save current layout',
  'layout.load': 'Load',
  'layout.delete': 'Delete',
  'layout.none': 'No saved presets',
  'layout.dataPath': 'Data folder',
  'layout.close': 'Close',
  'layout.saved': 'Saved',
  'layout.loaded': 'Loaded',
  'layout.invalid': 'Invalid preset',
  'layout.confirmDelete': 'Click again to delete',
  'ui.editorSelect': 'Select editor',
  'ui.languageSelect': 'Display language',
  'ui.menu': 'Area menu',
  'ui.presetName': 'Preset name',
  'lang.ja': '日本語',
  'lang.en': 'English',
  'shortcut.maximize': 'Ctrl+Space',
  'shortcut.fullscreen': 'Ctrl+Alt+Space',
  'shortcut.contextMenu': 'Shift+F10',
};

export const dicts: Record<Lang, Record<Key, string>> = { ja, en };

let current: Lang = 'ja';
const listeners = new Set<() => void>();

export function getLang(): Lang {
  return current;
}

export function setLang(lang: Lang): void {
  if (lang === current) return;
  current = lang;
  document.documentElement.lang = lang;
  for (const fn of listeners) fn();
}

export function onLangChange(fn: () => void): void {
  listeners.add(fn);
}

export function t(key: Key): string {
  return dicts[current][key];
}