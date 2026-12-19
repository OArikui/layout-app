// エディタ(窓の種類)のレジストリ。将来はプラグインがここに登録する。
import { dicts, onLangChange, t } from './i18n';
import type { Key } from './i18n';
import type { Lang } from './layout/types';
import type { SettingSection } from './settings/schema';
import type { Palette } from './theme/palette';
import type { TimerScheduler } from './timers';

/** Per editor TYPE settings (all areas with the same editor id see the same values). */
export interface EditorSettings {
  get(key: string): unknown;
  /** Returns an unsubscribe function; the Screen also removes it when the editor is disposed. */
  onChange(listener: (key: string, value: unknown) => void): () => void;
}

export interface EditorContext {
  areaId: string;
  state: unknown;
  /** Visibility-linked timers: paused while hidden, cleared when the editor is disposed. */
  timers: TimerScheduler;
  /** Current visibility of this editor's area (false for maximized-away/unmounted/hidden window). */
  isVisible(): boolean;
  /** Schema-driven settings shared by every area of this editor type. */
  settings: EditorSettings;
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
  /** Optional settings rendered by the Settings dialog, stored under editors.<id>. */
  settings?: SettingSection[];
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

/** Localized record from i18n for schema labels (plugin editors may pass literal records). */
function uiText(key: Key): Record<Lang, string> {
  return { ja: dicts.ja[key], en: dicts.en[key] };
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
    title: uiText('editor.title.note'),
    shortcut: 'shift+f1',
    keymap: [{ key: 'ctrl+alt+d', command: 'insertDate' }],
    create: (ctx) => {
      const ta = el('textarea', 'ed-note');
      ta.placeholder = t('editor.noteHint');
      const offLang = onLangChange(() => {
        ta.placeholder = t('editor.noteHint');
      });
      const st = ctx.state as { text?: string } | undefined;
      ta.value = st?.text ?? '';
      return {
        el: ta,
        saveState: () => ({ text: ta.value }),
        dispose: () => offLang(),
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
    title: uiText('editor.title.clock'),
    shortcut: 'shift+f2',
    keymap: [{ key: 'space', command: 'toggle24h' }],
    settings: [
      {
        id: 'clock',
        title: uiText('settings.editor.clock.title'),
        fields: [
          {
            key: 'hour24',
            type: 'boolean',
            label: uiText('settings.editor.clock.hour24'),
            description: uiText('settings.editor.clock.hour24Desc'),
            default: true,
          },
          {
            key: 'showSeconds',
            type: 'boolean',
            label: uiText('settings.editor.clock.showSeconds'),
            description: uiText('settings.editor.clock.showSecondsDesc'),
            default: false,
          },
        ],
      },
    ],
    create: (ctx) => {
      const box = el('div', 'ed-clock');
      let h24 = ctx.settings.get('hour24') !== false;
      let showSeconds = ctx.settings.get('showSeconds') === true;
      const tick = (): void => {
        const options: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit', hour12: !h24 };
        if (showSeconds) options.second = '2-digit';
        box.textContent = new Date().toLocaleTimeString([], options);
      };
      tick();
      const timer = ctx.timers.setInterval(tick, 1000);
      const offSettings = ctx.settings.onChange((key, value) => {
        if (key === 'hour24') h24 = value !== false;
        else if (key === 'showSeconds') showSeconds = value === true;
        else return;
        tick();
      });
      return {
        el: box,
        saveState: () => ({ h24 }),
        dispose: () => {
          offSettings();
          ctx.timers.clear(timer);
        },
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
    title: uiText('editor.title.info'),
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
    title: uiText('editor.title.empty'),
    shortcut: 'shift+f4',
    create: () => {
      const box = el('div', 'ed-placeholder');
      box.textContent = t('editor.empty');
      return { el: box };
    },
  });
}