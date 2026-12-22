// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { createFakeHost } from './fake-host';
import {
  BUILTIN_PACK_ID,
  clearModulePacksForTests,
  createMissingEditor,
  editorRef,
  getEditor,
  getPack,
  listEditors,
  listEditorsByPack,
  listPacks,
  qualifiedEditorId,
  registerBuiltinEditors,
  registerEditor,
  registerModulePackForTests,
  storedEditorId,
} from '../../src/renderer/editors';
import { Keymap } from '../../src/renderer/keymap';
import { Store, parseState } from '../../src/renderer/layout/store';
import type { AppState } from '../../src/renderer/layout/types';
import { collectEditorSections } from '../../src/renderer/settings/editor-settings';
import { SettingsStore } from '../../src/renderer/settings/store';

function registerTwoTestPacks(): void {
  registerModulePackForTests(
    { id: 'acme.tools', name: { ja: 'Acme ツール', en: 'Acme Tools' }, version: '1.0.0' },
    [
      {
        id: 'scratchpad',
        title: { ja: 'スクラッチパッド', en: 'Scratchpad' },
        shortcut: 'shift+f5',
        keymap: [{ key: 'r', command: 'refresh' }],
        settings: [
          {
            id: 'scratchpad',
            title: { ja: 'スクラッチパッド', en: 'Scratchpad' },
            fields: [
              {
                key: 'wrap',
                type: 'boolean',
                label: { ja: '折り返し', en: 'Wrap lines' },
                default: false,
              },
            ],
          },
        ],
      },
      { id: 'calendar', title: { ja: 'カレンダー', en: 'Calendar' } },
    ],
  );
  registerModulePackForTests(
    { id: 'example.notes', name: { ja: 'サンプルノート', en: 'Sample Notes' }, version: '0.1.0' },
    [
      {
        id: 'checklist',
        title: { ja: 'チェックリスト', en: 'Checklist' },
        shortcut: 'shift+f6',
      },
    ],
  );
}

afterEach(() => {
  clearModulePacksForTests();
});

describe('module pack registry', () => {
  it('registers the builtin pack first and groups modules by pack', () => {
    registerBuiltinEditors();
    registerTwoTestPacks();
    const packs = listPacks();
    expect(packs.map((p) => p.id)).toEqual([BUILTIN_PACK_ID, 'acme.tools', 'example.notes']);
    expect(packs[0]?.builtin).toBe(true);
    expect(packs[0]?.name).toEqual({ ja: '組み込み', en: 'Built-in' });
    expect(getPack('acme.tools')?.version).toBe('1.0.0');
    expect(getPack('missing.pack')).toBeUndefined();

    const grouped = listEditorsByPack();
    expect(grouped.map((g) => g.pack.id)).toEqual([BUILTIN_PACK_ID, 'acme.tools', 'example.notes']);
    expect(grouped[0]?.editors.map((d) => d.id)).toEqual(['note', 'clock', 'info', 'empty']);
    expect(grouped[1]?.editors.map((d) => d.id)).toEqual(['scratchpad', 'calendar']);
    expect(grouped[2]?.editors.map((d) => d.id)).toEqual(['checklist']);
    expect(listEditors().map((d) => d.id)).toEqual([
      'note',
      'clock',
      'info',
      'empty',
      'scratchpad',
      'calendar',
      'checklist',
    ]);
  });

  it('keeps builtin registration idempotent without dropping test packs or modules', () => {
    registerBuiltinEditors();
    registerTwoTestPacks();
    const before = listEditors().length;
    registerBuiltinEditors();
    registerBuiltinEditors();
    expect(listPacks().map((p) => p.id)).toEqual([BUILTIN_PACK_ID, 'acme.tools', 'example.notes']);
    expect(listEditors().length).toBe(before);
    expect(getEditor('acme.tools/scratchpad')?.title.en).toBe('Scratchpad');
    expect(collectEditorSections()['acme.tools/scratchpad']?.length).toBe(1);
  });

  it('clears only test packs and their modules', () => {
    registerBuiltinEditors();
    registerTwoTestPacks();
    clearModulePacksForTests();
    expect(listPacks().map((p) => p.id)).toEqual([BUILTIN_PACK_ID]);
    expect(listEditors().map((d) => d.id)).toEqual(['note', 'clock', 'info', 'empty']);
    expect(getEditor('acme.tools/scratchpad')).toBeUndefined();
    registerBuiltinEditors();
    expect(listEditors().map((d) => d.id)).toEqual(['note', 'clock', 'info', 'empty']);
  });

  it('resolves plain built-in ids and qualified ids, including duplicate local names', () => {
    registerBuiltinEditors();
    registerModulePackForTests(
      { id: 'acme.tools', name: { ja: 'Acme', en: 'Acme' } },
      [{ id: 'clock', title: { ja: '別時計', en: 'Other clock' } }],
    );
    expect(getEditor('clock')?.title.en).toBe('Clock');
    expect(getEditor('builtin/clock')?.title.en).toBe('Clock');
    expect(getEditor('acme.tools/clock')?.title.en).toBe('Other clock');
    expect(getEditor('acme.tools/clock')?.packId).toBe('acme.tools');
    expect(getEditor('acme.tools')).toBeUndefined();
  });

  it('defaults EditorDef.packId to builtin when registering directly', () => {
    registerBuiltinEditors();
    registerEditor({
      id: 'custom',
      title: { ja: 'カスタム', en: 'Custom' },
      create: () => createMissingEditor('custom'),
    });
    expect(getEditor('custom')?.packId).toBe(BUILTIN_PACK_ID);
    const custom = getEditor('custom');
    if (!custom) throw new Error('custom module missing');
    expect(editorRef(custom)).toBe('custom');
    expect(editorRef(getEditor('acme.tools/scratchpad') ?? { id: 'x', packId: 'acme.tools' })).toBe(
      'acme.tools/x',
    );
  });
});

describe('qualified module ids and persistence', () => {
  it('maps between qualified ids and stored/legacy forms', () => {
    expect(qualifiedEditorId('clock')).toBe('builtin/clock');
    expect(qualifiedEditorId('builtin/clock')).toBe('builtin/clock');
    expect(qualifiedEditorId('acme.tools/scratchpad')).toBe('acme.tools/scratchpad');
    expect(storedEditorId('clock')).toBe('clock');
    expect(storedEditorId('builtin/clock')).toBe('clock');
    expect(storedEditorId('acme.tools/scratchpad')).toBe('acme.tools/scratchpad');
    expect(editorRef({ id: 'note' })).toBe('note');
    expect(editorRef({ id: 'scratchpad', packId: 'acme.tools' })).toBe('acme.tools/scratchpad');
  });

  it('reads legacy plain and qualified built-in ids as builtin, keeps qualified non-builtins', () => {
    registerBuiltinEditors();
    const legacy = parseState(
      JSON.stringify({
        version: 1,
        activeId: 'w1',
        lang: 'ja',
        workspaces: [
          {
            id: 'w1',
            name: 'W',
            root: {
              kind: 'split',
              id: 's1',
              dir: 'row',
              ratio: 0.5,
              a: { kind: 'area', id: 'a1', editor: 'builtin/clock', state: { h24: true } },
              b: { kind: 'area', id: 'a2', editor: 'acme.tools/scratchpad', state: { text: 'hi' } },
            },
          },
        ],
      }),
    );
    expect(legacy).not.toBeNull();
    const root = legacy?.workspaces[0]?.root;
    if (root?.kind !== 'split') throw new Error('expected split');
    expect(root.a.kind === 'area' && root.a.editor).toBe('clock');
    expect(root.b.kind === 'area' && root.b.editor).toBe('acme.tools/scratchpad');
  });

  it('writes plain ids for builtins and qualified ids for other packs on save', async () => {
    registerBuiltinEditors();
    const saved: string[] = [];
    const initial: AppState = {
      version: 1,
      activeId: 'w1',
      lang: 'ja',
      workspaces: [
        {
          id: 'w1',
          name: 'W',
          root: {
            kind: 'split',
            id: 's1',
            dir: 'row',
            ratio: 0.5,
            a: { kind: 'area', id: 'a1', editor: 'builtin/note', state: undefined },
            b: { kind: 'area', id: 'a2', editor: 'acme.tools/scratchpad', state: { text: 'hi' } },
          },
        },
      ],
    };
    const host = createFakeHost({
      load: async (name) => (name === 'layout.test' ? JSON.stringify(initial) : null),
      save: async (_name, text) => {
        saved.push(text);
      },
    });
    const store = await Store.create(host, 'layout.test');
    const root = store.root;
    if (root.kind !== 'split') throw new Error('expected split');
    expect(root.a.kind === 'area' && root.a.editor).toBe('note');
    expect(root.b.kind === 'area' && root.b.editor).toBe('acme.tools/scratchpad');
    await store.saveNow();
    expect(saved.length).toBe(1);
    const written = JSON.parse(saved[0] ?? 'null') as {
      workspaces: Array<{
        root: { a: { editor: string }; b: { editor: string } };
      }>;
    };
    expect(written.workspaces[0]?.root.a.editor).toBe('note');
    expect(written.workspaces[0]?.root.b.editor).toBe('acme.tools/scratchpad');
  });
});

describe('module packs in keymap and settings', () => {
  it('uses stored built-in ids and qualified ids for shortcuts, scopes and settings keys', async () => {
    registerBuiltinEditors();
    registerTwoTestPacks();
    const keymap = new Keymap();
    await keymap.load(createFakeHost());
    expect(keymap.lookup('global', 'shift+f1')?.args).toEqual({ editor: 'note' });
    expect(keymap.lookup('global', 'shift+f2')?.args).toEqual({ editor: 'clock' });
    expect(keymap.lookup('global', 'shift+f5')?.args).toEqual({ editor: 'acme.tools/scratchpad' });
    expect(keymap.lookup('global', 'shift+f6')?.args).toEqual({ editor: 'example.notes/checklist' });
    expect(keymap.lookup('editor:clock', 'space')?.command).toBe('toggle24h');
    expect(keymap.lookup('editor:acme.tools/scratchpad', 'r')?.command).toBe('refresh');

    const sections = collectEditorSections();
    expect(Object.keys(sections)).toEqual(
      expect.arrayContaining(['clock', 'acme.tools/scratchpad']),
    );
    expect(sections['acme.tools/scratchpad']).toBeDefined();
    expect(sections['acme.tools/calendar']).toBeUndefined();

    const settings = await SettingsStore.create(createFakeHost(), [], sections);
    expect(settings.getEditor('acme.tools/scratchpad', 'wrap')).toBe(false);
    settings.setEditor('acme.tools/scratchpad', 'wrap', true);
    expect(settings.getEditor('acme.tools/scratchpad', 'wrap')).toBe(true);
    expect(settings.getEditor('clock', 'hour24')).toBe(true);
  });
});
