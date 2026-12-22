// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createFakeHost } from './fake-host';
import type { ModulePackManifest } from '../../src/shared/modulepack';
import {
  clearModulePacksForTests,
  getEditor,
  getPack,
  listEditorsByPack,
  registerBuiltinEditors,
  registerDeclarativePack,
} from '../../src/renderer/editors';
import type { EditorContext } from '../../src/renderer/editors';
import { Keymap } from '../../src/renderer/keymap';
import { Store } from '../../src/renderer/layout/store';
import type { AppState } from '../../src/renderer/layout/types';
import { Screen } from '../../src/renderer/screen';
import { dicts, setLang } from '../../src/renderer/i18n';
import { buildAppSections, storedAppSections } from '../../src/renderer/settings/app-sections';
import { collectEditorSections } from '../../src/renderer/settings/editor-settings';
import { closeSettingsDialog, showSettingsDialog } from '../../src/renderer/settings';
import { SettingsStore } from '../../src/renderer/settings/store';

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    class RO {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.ResizeObserver = RO as unknown as typeof ResizeObserver;
  }
});

beforeEach(() => {
  closeSettingsDialog();
  document.body.innerHTML = '';
  setLang('ja');
  document.documentElement.lang = 'ja';
  clearModulePacksForTests();
  registerBuiltinEditors();
});

afterEach(() => {
  closeSettingsDialog();
  clearModulePacksForTests();
  setLang('ja');
});

function fixtureManifest(): ModulePackManifest {
  return {
    id: 'acme.tools',
    name: { ja: 'Acme ツール', en: 'Acme Tools' },
    version: '1.2.3',
    apiVersion: 1,
    description: { ja: 'メモと予定表', en: 'Notes and calendar' },
    modules: [
      {
        id: 'scratchpad',
        title: { ja: 'スクラッチパッド', en: 'Scratchpad' },
        entry: 'modules/scratchpad.js',
        shortcut: 'shift+f5',
        keymap: [{ key: 'r', command: 'refresh' }],
        settings: [
          {
            id: 'scratchpad',
            title: { ja: 'スクラッチパッド設定', en: 'Scratchpad settings' },
            fields: [
              {
                key: 'wrap',
                type: 'boolean',
                label: { ja: '折り返し', en: 'Wrap lines' },
                description: { ja: '行を折り返します', en: 'Wrap long lines' },
                default: false,
              },
              {
                key: 'mode',
                type: 'enum',
                label: { ja: 'モード', en: 'Mode' },
                default: 'plain',
                options: [
                  { value: 'plain', label: { ja: '標準', en: 'Plain' } },
                  { value: 'rich', label: { ja: 'リッチ', en: 'Rich' } },
                ],
              },
            ],
          },
        ],
      },
      {
        id: 'calendar',
        title: { ja: 'カレンダー', en: 'Calendar' },
        entry: 'modules/calendar.js',
      },
    ],
  };
}

const fakeCtx = {
  areaId: 'a1',
  state: undefined,
  settings: { get: () => undefined, onChange: () => () => undefined },
  timers: {
    setInterval: () => 1,
    setTimeout: () => 1,
    requestAnimationFrame: () => 1,
    clear: () => undefined,
    dispose: () => undefined,
  },
  isVisible: () => true,
} as unknown as EditorContext;

describe('registerDeclarativePack', () => {
  it('registers pack metadata, modules, converted settings and shortcut, but not keymap[]', async () => {
    registerDeclarativePack(fixtureManifest());

    expect(getPack('acme.tools')).toEqual({
      id: 'acme.tools',
      name: { ja: 'Acme ツール', en: 'Acme Tools' },
      version: '1.2.3',
    });
    const groups = listEditorsByPack();
    const acme = groups.find((group) => group.pack.id === 'acme.tools');
    expect(acme?.editors.map((def) => def.id)).toEqual(['scratchpad', 'calendar']);

    const scratchpad = getEditor('acme.tools/scratchpad');
    expect(scratchpad?.packId).toBe('acme.tools');
    expect(scratchpad?.title).toEqual({ ja: 'スクラッチパッド', en: 'Scratchpad' });
    expect(scratchpad?.shortcut).toBe('shift+f5');
    // modules[].keymap[] must not be registered in M2a.
    expect(scratchpad?.keymap).toBeUndefined();
    expect(scratchpad?.settings).toEqual([
      {
        id: 'scratchpad',
        title: { ja: 'スクラッチパッド設定', en: 'Scratchpad settings' },
        fields: [
          {
            key: 'wrap',
            type: 'boolean',
            label: { ja: '折り返し', en: 'Wrap lines' },
            description: { ja: '行を折り返します', en: 'Wrap long lines' },
            default: false,
          },
          {
            key: 'mode',
            type: 'enum',
            label: { ja: 'モード', en: 'Mode' },
            default: 'plain',
            options: [
              { value: 'plain', label: { ja: '標準', en: 'Plain' } },
              { value: 'rich', label: { ja: 'リッチ', en: 'Rich' } },
            ],
          },
        ],
      },
    ]);

    const sections = collectEditorSections();
    expect(sections['acme.tools/scratchpad']).toHaveLength(1);
    expect(sections['acme.tools/calendar']).toBeUndefined();

    const host = createFakeHost();
    const keymap = new Keymap();
    await keymap.load(host);
    expect(keymap.lookup('global', 'shift+f5')?.command).toBe('screen.setEditor');
    expect(keymap.lookup('global', 'shift+f5')?.args).toEqual({
      editor: 'acme.tools/scratchpad',
    });
    expect(keymap.lookup('editor:acme.tools/scratchpad', 'r')).toBeUndefined();
    // Declared keymap[] commands are ignored, so no unknown-command warning is produced.
    expect(keymap.diagnostics().issues).toEqual([]);

    const settings = await SettingsStore.create(host, [], sections);
    expect(settings.getEditor('acme.tools/scratchpad', 'wrap')).toBe(false);
    expect(settings.getEditor('acme.tools/scratchpad', 'mode')).toBe('plain');
    settings.setEditor('acme.tools/scratchpad', 'wrap', true);
    expect(settings.getEditor('acme.tools/scratchpad', 'wrap')).toBe(true);
  });

  it('adds each module with settings as a per-module category in the settings dialog', async () => {
    registerDeclarativePack(fixtureManifest());
    const host = createFakeHost();
    const keymap = new Keymap();
    await keymap.load(host);
    const layoutStore = await Store.create(host, 'layout.declarative-settings');
    const appSections = buildAppSections([]);
    const settings = await SettingsStore.create(
      host,
      storedAppSections(appSections),
      collectEditorSections(),
    );
    const trigger = document.createElement('button');
    document.body.append(trigger);
    trigger.focus();
    await showSettingsDialog(host, { settings, layoutStore, keymap });
    const category = document.querySelector<HTMLElement>(
      '[data-category-id="editor:acme.tools/scratchpad"]',
    );
    expect(category?.textContent).toContain('スクラッチパッド');
    expect(document.querySelector('[data-category-id="editor:acme.tools/calendar"]')).toBeNull();
    category?.click();
    expect(document.querySelector('[data-setting-key="wrap"]')).not.toBeNull();
    expect(document.querySelector('[data-setting-key="mode"]')).not.toBeNull();
  });

  it('creates a declaration-only placeholder with pack metadata and ja/en notice', () => {
    registerDeclarativePack(fixtureManifest());
    const def = getEditor('acme.tools/scratchpad');
    if (!def) throw new Error('declarative editor missing');
    const instance = def.create(fakeCtx);
    const el = instance.el;
    expect(el.dataset.moduleId).toBe('acme.tools/scratchpad');
    expect(el.dataset.packId).toBe('acme.tools');
    expect(el.dataset.packVersion).toBe('1.2.3');
    expect(el.textContent).toContain('スクラッチパッド');
    expect(el.textContent).toContain('Acme ツール');
    expect(el.textContent).toContain('1.2.3');
    expect(el.textContent).toContain('acme.tools/scratchpad');
    expect(el.textContent).toContain('メモと予定表');
    expect(el.textContent).toContain('このモジュールのコード実行は未対応です(今後対応予定)');

    setLang('en');
    expect(el.textContent).toContain('Acme Tools');
    expect(el.textContent).toContain('Notes and calendar');
    expect(el.textContent).toContain(dicts.en['editor.packPlaceholder']);

    // Dispose detaches from language changes (same contract as built-in editors).
    instance.dispose?.();
    setLang('ja');
    expect(el.textContent).toContain(dicts.en['editor.packPlaceholder']);
  });

  it('falls back to the existing missing placeholder without rewriting saved layout ids', async () => {
    const initial: AppState = {
      version: 1,
      activeId: 'w1',
      lang: 'ja',
      workspaces: [
        {
          id: 'w1',
          name: 'W',
          root: {
            kind: 'area',
            id: 'a1',
            editor: 'acme.tools/scratchpad',
            state: undefined,
          },
        },
      ],
    };
    let saved: string | null = null;
    const host = createFakeHost({
      load: async (name) => {
        if (name === 'layout.missing-pack') return JSON.stringify(initial);
        return null;
      },
      save: async (name, text) => {
        if (name === 'layout.missing-pack') saved = text;
      },
    });
    document.body.innerHTML = '<div id="screen"></div><div id="statusbar"></div>';
    const screenEl = document.getElementById('screen') as HTMLElement;
    Object.defineProperty(screenEl, 'clientWidth', { value: 1000, configurable: true });
    Object.defineProperty(screenEl, 'clientHeight', { value: 700, configurable: true });
    screenEl.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        right: 1000,
        bottom: 700,
        width: 1000,
        height: 700,
        x: 0,
        y: 0,
        toJSON() {},
      }) as DOMRect;
    const keymap = new Keymap();
    await keymap.load(host);
    const store = await Store.create(host, 'layout.missing-pack');
    const settings = await SettingsStore.create(host, [], collectEditorSections());
    new Screen(
      screenEl,
      store,
      document.getElementById('statusbar') as HTMLElement,
      host,
      keymap,
      settings,
    );
    const placeholder = screenEl.querySelector('.ed-placeholder');
    expect(placeholder?.textContent).toContain(dicts.ja['editor.missing']);
    expect(placeholder?.textContent).toContain('acme.tools/scratchpad');
    const select = screenEl.querySelector('.editor-select');
    expect(select?.textContent).toContain('⚠');
    expect(store.root.kind === 'area' && store.root.editor).toBe('acme.tools/scratchpad');
    await store.saveNow();
    expect(saved).not.toBeNull();
    const written = JSON.parse(saved ?? 'null') as AppState;
    const root = written.workspaces[0]?.root;
    expect(root?.kind === 'area' && root.editor).toBe('acme.tools/scratchpad');
  });
});
