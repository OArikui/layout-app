// エディタ(窓の種類)のレジストリ。将来はプラグインがここに登録する。
import { t } from './i18n';
import type { Lang } from './layout/types';
import type { Palette } from './theme/palette';
import type { TimerScheduler } from './timers';

export interface EditorContext {
  areaId: string;
  state: unknown;
  /** Visibility-linked timers: paused while hidden, cleared when the editor is disposed. */
  timers: TimerScheduler;
  /** Current visibility of this editor's area (false for maximized-away/unmounted/hidden window). */
  isVisible(): boolean;
}

export interface EditorInstance {
  el: HTMLElement;
  dispose?: () => void;
  saveState?: () => unknown;
  onResize?: (w: number, h: number) => void;
  /** Called only on real visibility transitions (also with the initial state if mounted hidden). */
  onVisibilityChange?: (visible: boolean) => void;
  /** このエディタ固有のコマンド(キーマップから呼ばれる) */
  commands?: Record<string, () => void>;
}

export interface EditorKeyBinding {
  key: string;
  command: string; // EditorInstance.commands のキー
}

export interface EditorDef {
  id: string;
  title: Record<Lang, string>;
  /** カーソル下のエリアをこのエディタに切り替えるショートカット(例: 'shift+f1') */
  shortcut?: string;
  /** エディタ固有のキーマップ。カーソルが乗っているエリアにだけ効く */
  keymap?: EditorKeyBinding[];
  theme?: 'inherit' | 'custom' | 'none';
  themeOverrides?: Partial<Palette>;
  create: (ctx: EditorContext) => EditorInstance;
}

const registry = new Map<string, EditorDef>;

export function registerEditor(def: EditorDef): void {
  registry.set(def.id, def);
}

export function getEditor(id: string): EditorDef | undefined {
  return registry.get(id);
}

export function listEditors(): EditorDef[] {
  return [...registry.values()];
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
}

/** 未登録のエディタID用の代替表示(プラグインが無い場合でもレイアウトは壊さない) */
export function createMissingEditor(id: string): EditorInstance {
  const box = el('div', 'ed-placeholder');
  box.textContent = `${t('editor.missing')}: ${id}`;
  return { el: box };
}

export function registerBuiltinEditors(): void {
  registerEditor({
    id: 'note',
    title: { ja: 'メモ', en: 'Note' },
    shortcut: 'shift+f1',
    keymap: [{ key: 'ctrl+alt+d', command: 'insertDate' }],
    create: (ctx) => {
      const ta = el('textarea', 'ed-note');
      ta.placeholder = t('editor.noteHint');
      const st = ctx.state as { text?: string } | undefined;
      ta.value = st?.text ?? '';
      return {
        el: ta,
        saveState: () => ({ text: ta.value }),
        commands: {
          insertDate: () => {
            const text = new Date().toLocaleDateString();
            ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end');
            ta.focus();
          },
        },
      };
    },
  });

  registerEditor({
    id: 'clock',
    title: { ja: '時計', en: 'Clock' },
    shortcut: 'shift+f2',
    keymap: [{ key: 'space', command: 'toggle24h' }],
    create: (ctx) => {
      const box = el('div', 'ed-clock');
      const st = ctx.state as { h24?: boolean } | undefined;
      let h24 = st?.h24 ?? true;
      const tick = (): void => {
        box.textContent = new Date().toLocaleTimeString([], { hour12: !h24 });
      };
      tick();
      const timer = ctx.timers.setInterval(tick, 1000);
      return {
        el: box,
        dispose: () => ctx.timers.clear(timer),
        saveState: () => ({ h24 }),
        commands: {
          toggle24h: () => {
            h24 = !h24;
            tick();
          },
        },
      };
    },
  });

  registerEditor({
    id: 'info',
    title: { ja: '情報', en: 'Info' },
    shortcut: 'shift+f3',
    keymap: [{ key: 'r', command: 'refresh' }],
    create: (ctx) => {
      const box = el('div', 'ed-info');
      let size = '';
      let refreshed = 0;
      const draw = (): void => {
        box.textContent = `id: ${ctx.areaId}\n${t('editor.infoSize')}: ${size}\nrefresh: ${refreshed}`;
      };
      draw();
      return {
        el: box,
        onResize: (w, h) => {
          size = `${Math.round(w)} x ${Math.round(h)}`;
          draw();
        },
        commands: {
          refresh: () => {
            refreshed += 1;
            draw();
          },
        },
      };
    },
  });

  registerEditor({
    id: 'empty',
    title: { ja: '空', en: 'Empty' },
    shortcut: 'shift+f4',
    create: () => {
      const box = el('div', 'ed-placeholder');
      box.textContent = t('editor.empty');
      return { el: box };
    },
  });
}