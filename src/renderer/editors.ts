// モジュール(窓の種類)のレジストリ。モジュールパックがここに登録する。
import { dicts, getLang, onLangChange, t } from './i18n';
import type { Key } from './i18n';
import type { Lang } from './layout/types';
import { BUILTIN_PACK_ID, editorPackId as sharedEditorPackId, editorRef as sharedEditorRef, qualifiedEditorId, storedEditorId } from './module-id';
import {
  BUILTIN_MODULE_SHORTCUTS,
  GLOBAL_DEFAULTS,
  TAB_DEFAULTS,
} from '../shared/keymap-defaults';
import { normalizeCombo } from '../shared/modulepack';
import type {
  ModulePackManifest,
  ModulePackModule,
  ModuleSettingField,
  ModuleSettingSection,
} from '../shared/modulepack';
import type { SettingField, SettingOption, SettingSection } from './settings/schema';
import type { Palette } from './theme/palette';
import type { TimerScheduler } from './timers';
import { missingModuleMessage } from './modulepack-status';

/** Registered pack metadata. The built-in pack is always registered first. */
export interface ModulePackDef {
  id: string;
  name: Record<Lang, string>;
  version?: string;
  builtin?: boolean;
}

export { BUILTIN_PACK_ID, qualifiedEditorId, storedEditorId };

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
  /** Local module id within its pack (e.g. `clock`). */
  id: string;
  /** Owning pack id; omitted means the built-in pack. */
  packId?: string;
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

const registry = new Map<string, EditorDef>();
const packs = new Map<string, ModulePackDef>();

/** Stored id for an editor definition (used in layouts, settings keys and scopes). */
export function editorRef(def: Pick<EditorDef, 'id' | 'packId'>): string {
  return sharedEditorRef(def);
}

export function editorPackId(def: Pick<EditorDef, 'packId'>): string {
  return sharedEditorPackId(def);
}

export function registerPack(def: ModulePackDef): void {
  packs.set(def.id, { ...def });
}

export function getPack(id: string): ModulePackDef | undefined {
  return packs.get(id);
}

export function listPacks(): ModulePackDef[] {
  return [...packs.values()].sort((a, b) => {
    if (a.id === BUILTIN_PACK_ID) return -1;
    if (b.id === BUILTIN_PACK_ID) return 1;
    return 0;
  });
}

export function registerEditor(def: EditorDef): void {
  const packId = def.packId ?? BUILTIN_PACK_ID;
  const normalized: EditorDef = { ...def, packId };
  registry.set(qualifiedEditorId(`${packId}/${def.id}`), normalized);
}

/** Removes every editor and the pack record for one pack (live apply, v0.5.0). */
export function unregisterPack(packId: string): void {
  for (const [key, def] of [...registry]) {
    if (editorPackId(def) === packId) registry.delete(key);
  }
  packs.delete(packId);
}

export function getEditor(id: string): EditorDef | undefined {
  return registry.get(qualifiedEditorId(id));
}

export function listEditors(): EditorDef[] {
  return [...registry.values()].sort((a, b) => {
    const aBuiltin = editorPackId(a) === BUILTIN_PACK_ID;
    const bBuiltin = editorPackId(b) === BUILTIN_PACK_ID;
    if (aBuiltin && !bBuiltin) return -1;
    if (!aBuiltin && bBuiltin) return 1;
    return 0;
  });
}

export interface EditorPackGroup {
  pack: ModulePackDef;
  editors: EditorDef[];
}

/** Every registered pack in display order, with the modules belonging to it. */
export function listEditorsByPack(): EditorPackGroup[] {
  const editors = listEditors();
  const groups = listPacks().map((pack) => ({
    pack,
    editors: editors.filter((def) => editorPackId(def) === pack.id),
  }));
  // A module registered without registering its pack must not disappear from pickers.
  const known = new Set(groups.map((group) => group.pack.id));
  for (const def of editors) {
    const packId = editorPackId(def);
    if (known.has(packId)) continue;
    known.add(packId);
    groups.push({
      pack: { id: packId, name: { ja: packId, en: packId } },
      editors: editors.filter((editor) => editorPackId(editor) === packId),
    });
  }
  return groups;
}

/** Minimal module description accepted by the test-only registration hook. */
export interface TestModuleDef {
  id: string;
  title: Record<Lang, string>;
  shortcut?: string;
  keymap?: EditorKeyBinding[];
  settings?: SettingSection[];
  create?: (ctx: EditorContext) => EditorInstance;
}

/**
 * Test-only pack/module hook. Not a plugin loader: no code is read from disk or
 * the network. Tests call `clearModulePacksForTests()` to stay isolated.
 */
export function registerModulePackForTests(
  pack: ModulePackDef,
  modules: ReadonlyArray<TestModuleDef>,
): void {
  registerPack(pack);
  for (const mod of modules) {
    registerEditor({
      id: mod.id,
      packId: pack.id,
      title: mod.title,
      ...(mod.shortcut !== undefined ? { shortcut: mod.shortcut } : {}),
      ...(mod.keymap !== undefined ? { keymap: mod.keymap } : {}),
      ...(mod.settings !== undefined ? { settings: mod.settings } : {}),
      create:
        mod.create ??
        (() => {
          const box = el('div', 'ed-placeholder ed-test-module');
          box.dataset.moduleId = `${pack.id}/${mod.id}`;
          box.textContent = mod.title[getLang()];
          return { el: box };
        }),
    });
  }
}

function convertSettingField(field: ModuleSettingField): SettingField {
  const out: SettingField = {
    key: field.key,
    type: field.type,
    label: { ja: field.label.ja, en: field.label.en },
    default: field.default,
  };
  if (field.description) {
    out.description = { ja: field.description.ja, en: field.description.en };
  }
  if (field.options) {
    out.options = field.options.map(
      (option): SettingOption => ({
        value: option.value,
        label: { ja: option.label.ja, en: option.label.en },
      }),
    );
  }
  if (field.min !== undefined) out.min = field.min;
  if (field.max !== undefined) out.max = field.max;
  if (field.step !== undefined) out.step = field.step;
  if (field.restartRequired !== undefined) out.restartRequired = field.restartRequired;
  return out;
}

/** Converts manifest `SettingSection[]` records into renderer schema sections. */
export function convertSettingSections(
  sections: ReadonlyArray<ModuleSettingSection>,
): SettingSection[] {
  return sections.map((section) => ({
    id: section.id,
    title: { ja: section.title.ja, en: section.title.en },
    fields: section.fields.map(convertSettingField),
  }));
}

function addMetaRow(list: HTMLElement, label: string, value: string): void {
  const row = el('div', 'ed-declarative-row');
  const dt = el('dt');
  dt.textContent = label;
  const dd = el('dd');
  dd.textContent = value;
  row.append(dt, dd);
  list.append(row);
}

function createDeclarativePlaceholder(
  manifest: ModulePackManifest,
  mod: ModulePackModule,
  reason: 'consent' | 'restart' = 'consent',
): () => EditorInstance {
  return () => {
    const root = el('div', 'ed-placeholder ed-declarative-pack');
    root.dataset.packId = manifest.id;
    root.dataset.packVersion = manifest.version;
    root.dataset.moduleId = `${manifest.id}/${mod.id}`;
    const render = (): void => {
      const lang = getLang();
      root.replaceChildren();
      const title = el('div', 'ed-declarative-title');
      title.textContent = mod.title[lang];
      const meta = el('dl', 'ed-declarative-meta');
      addMetaRow(meta, t('editor.packLabel'), manifest.name[lang]);
      addMetaRow(meta, t('editor.packVersionLabel'), manifest.version);
      addMetaRow(meta, t('editor.packModuleIdLabel'), `${manifest.id}/${mod.id}`);
      if (manifest.description !== undefined) {
        const description = manifest.description;
        addMetaRow(
          meta,
          t('editor.packDescriptionLabel'),
          description === undefined
            ? t('editor.packNoDescription')
            : typeof description === 'string'
              ? description
              : description[lang],
        );
      }
      const notice = el('div', 'ed-declarative-notice');
      notice.textContent = t(
        reason === 'restart' ? 'editor.packRestartPlaceholder' : 'editor.packPlaceholder',
      );
      root.append(title, meta, notice);
    };
    render();
    const offLang = onLangChange(render);
    return { el: root, dispose: () => offLang() };
  };
}

/**
 * Registers a validated pack that may not run yet (consent required, M3b-2).
 * No pack code is loaded or executed; each module gets a declaration-only
 * placeholder editor and `keymap[]` entries stay unregistered. Consented
 * packs are registered by the boot path with the sandboxed runtime instead.
 */
export function registerDeclarativePack(
  manifest: ModulePackManifest,
  reason: 'consent' | 'restart' = 'consent',
): void {
  registerPack({
    id: manifest.id,
    name: { ja: manifest.name.ja, en: manifest.name.en },
    version: manifest.version,
  });
  // Main already stripped colliding shortcuts; repeat the check defensively so a
  // pack can never shadow a built-in/global shortcut or an earlier module.
  const used = new Set<string>();
  for (const binding of GLOBAL_DEFAULTS) used.add(normalizeCombo(binding.key));
  for (const binding of TAB_DEFAULTS) used.add(normalizeCombo(binding.key));
  for (const combo of Object.values(BUILTIN_MODULE_SHORTCUTS)) used.add(normalizeCombo(combo));
  for (const def of registry.values()) {
    if (def.shortcut) used.add(normalizeCombo(def.shortcut));
  }
  for (const mod of manifest.modules) {
    const settings = mod.settings ? convertSettingSections(mod.settings) : undefined;
    let shortcut: string | undefined;
    if (mod.shortcut !== undefined) {
      const normalized = normalizeCombo(mod.shortcut);
      if (!used.has(normalized)) {
        shortcut = mod.shortcut;
        used.add(normalized);
      }
    }
    registerEditor({
      id: mod.id,
      packId: manifest.id,
      title: { ja: mod.title.ja, en: mod.title.en },
      ...(shortcut !== undefined ? { shortcut } : {}),
      ...(settings !== undefined ? { settings } : {}),
      create: createDeclarativePlaceholder(manifest, mod, reason),
    });
  }
}

/** Removes registrations made through the test hook, keeping built-ins intact. */
export function clearModulePacksForTests(): void {
  for (const [key, def] of [...registry]) {
    if (editorPackId(def) !== BUILTIN_PACK_ID) registry.delete(key);
  }
  for (const id of [...packs.keys()]) {
    if (id !== BUILTIN_PACK_ID) packs.delete(id);
  }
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

/** 未登録のモジュールID用の代替表示(パックが無い場合でもレイアウトは壊さない) */
export function createMissingEditor(id: string): EditorInstance {
  const box = el('div', 'ed-placeholder');
  box.dataset.missingModuleId = id;
  box.textContent = missingModuleMessage(id);
  return { el: box };
}

export function registerBuiltinEditors(): void {
  registerPack({
    id: BUILTIN_PACK_ID,
    name: { ja: '組み込み', en: 'Built-in' },
    builtin: true,
  });
  registerEditor({
    id: 'note',
    title: uiText('editor.title.note'),
    shortcut: BUILTIN_MODULE_SHORTCUTS.note,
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
    shortcut: BUILTIN_MODULE_SHORTCUTS.clock,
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
    shortcut: BUILTIN_MODULE_SHORTCUTS.info,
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
    shortcut: BUILTIN_MODULE_SHORTCUTS.empty,
    create: () => {
      const box = el('div', 'ed-placeholder');
      box.textContent = t('editor.empty');
      return { el: box };
    },
  });
}