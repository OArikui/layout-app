// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { getEditor, listEditors, registerBuiltinEditors } from '../../src/renderer/editors';
import { dicts, setLang } from '../../src/renderer/i18n';
import type { EditorContext } from '../../src/renderer/editors';

afterEach(() => {
  setLang('ja');
});

describe('builtin editors i18n parity', () => {
  it('every built-in editor title and setting has ja and en text', () => {
    registerBuiltinEditors();
    const editors = listEditors();
    expect(editors.map((def) => def.id)).toEqual(
      expect.arrayContaining(['note', 'clock', 'info', 'empty']),
    );
    for (const def of editors) {
      expect(Object.keys(def.title).sort()).toEqual(['en', 'ja']);
      expect(def.title.ja.trim().length).toBeGreaterThan(0);
      expect(def.title.en.trim().length).toBeGreaterThan(0);
      for (const section of def.settings ?? []) {
        expect(section.title.ja.trim().length).toBeGreaterThan(0);
        expect(section.title.en.trim().length).toBeGreaterThan(0);
        for (const field of section.fields) {
          expect(field.label.ja.trim().length).toBeGreaterThan(0);
          expect(field.label.en.trim().length).toBeGreaterThan(0);
          if (field.description) {
            expect(field.description.ja.trim().length).toBeGreaterThan(0);
            expect(field.description.en.trim().length).toBeGreaterThan(0);
          }
        }
      }
    }
  });

  it('memo placeholder follows the UI language and cleans up on dispose', () => {
    registerBuiltinEditors();
    const note = getEditor('note');
    if (!note) throw new Error('note editor missing');
    const ctx = {
      areaId: 'a',
      state: { text: '' },
      settings: { get: () => undefined, onChange: () => () => undefined },
    } as unknown as EditorContext;
    setLang('en');
    const instance = note.create(ctx);
    const ta = instance.el as HTMLTextAreaElement;
    expect(ta.placeholder).toBe(dicts.en['editor.noteHint']);
    setLang('ja');
    expect(ta.placeholder).toBe(dicts.ja['editor.noteHint']);
    instance.dispose?.();
    // Changing language after disposal must not touch the removed editor.
    ta.placeholder = 'sentinel';
    setLang('en');
    expect(ta.placeholder).toBe('sentinel');
  });
});
