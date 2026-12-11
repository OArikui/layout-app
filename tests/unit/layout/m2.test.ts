// @vitest-environment jsdom
// M2 のロジックテスト(ヘッダー操作・キーマップ・保存データ検証)
import { expect, it, vi } from 'vitest';
import { Keymap, comboFromEvent, normalizeCombo } from '../../../src/renderer/keymap';
import { defaultState, parseState } from '../../../src/renderer/layout/store';
import { registerBuiltinEditors } from '../../../src/renderer/editors';
import { setLang, onLangChange, dicts } from '../../../src/renderer/i18n';
import { setEditor, findArea, findSplit, setHeader, splitArea, cloneWithNewIds, singleAreaRoot } from '../../../src/renderer/layout/ops';
import { listAreas } from '../../../src/renderer/layout/geometry';
import { createFakeHost } from '../fake-host';
import type { AreaNode, LNode } from '../../../src/renderer/layout/types';

const A = (id: string): AreaNode => ({ kind: 'area', id, editor: 'note', state: { text: 'hi' } });

// --- setEditor ---
it('setEditor changes editor and drops state, no-op when unchanged', () => {
  const root: LNode = { kind: 'split', id: 's', dir: 'row', ratio: 0.5, a: A('a'), b: A('b') };
  // Change editor, state should be dropped
  const out = setEditor(root, 'a', 'clock');
  expect(listAreas(out).find((x) => x.id === 'a')?.editor).toBe('clock');
  expect(listAreas(out).find((x) => x.id === 'a')?.state).toBeUndefined();
  // No-op when same editor
  expect(setEditor(root, 'a', 'note')).toBe(root);
});

// findArea / findSplit
it('findArea finds area by id', () => {
  const root: LNode = { kind: 'split', id: 's', dir: 'row', ratio: 0.5, a: A('a'), b: A('b') };
  const found = findArea(root, 'a');
  expect(found).not.toBeUndefined();
  expect(found?.id).toBe('a');
  expect(findArea(root, 'nonexistent')).toBeUndefined();
});

it('findSplit finds split by id', () => {
  const root: LNode = { kind: 'split', id: 's', dir: 'row', ratio: 0.5, a: A('a'), b: A('b') };
  const found = findSplit(root, 's');
  expect(found).not.toBeUndefined();
  expect(found?.id).toBe('s');
  expect(findSplit(root, 'nonexistent')).toBeUndefined();
});

// --- normalizeCombo / comboFromEvent ---
it('normalizeCombo / comboFromEvent', () => {
  expect(normalizeCombo('Shift+F1')).toBe('shift+f1');
  expect(normalizeCombo('Alt+Ctrl+Space')).toBe('ctrl+alt+space');
  expect(normalizeCombo('Control+PgUp')).toBe('ctrl+pageup');
  const ev = { code: 'KeyD', key: 'd', ctrlKey: true, altKey: true, shiftKey: false, metaKey: false };
  expect(comboFromEvent(ev)).toBe('ctrl+alt+d');
  expect(comboFromEvent({ ...ev, code: 'ControlLeft', key: 'Control' })).toBeNull();
});

// --- keymap: defaults, editor scope, user override and unbind ---
it('keymap: defaults, editor scope, user override and unbind', () => {
  registerBuiltinEditors();
  const km = new Keymap();
  km.rebuildDefaults();
  expect(km.lookup('global', 'ctrl+space')?.command).toBe('screen.maximizeArea');
  expect(km.lookup('global', 'shift+f2')?.args?.editor).toBe('clock');
  expect(km.lookup('editor:clock', 'space')?.command).toBe('toggle24h');
  expect(km.lookup('editor:info', 'space')).toBeUndefined();
  km.setUser([
    { key: 'f11', command: null },
    { key: 'ctrl+shift+1', command: 'screen.setEditor', args: { editor: 'info' } },
    { key: 'space', command: 'refresh', scope: 'editor:info' },
  ]);
  expect(km.lookup('global', 'f11')).toBeUndefined();
  expect(km.lookup('global', 'ctrl+shift+1')?.args?.editor).toBe('info');
  expect(km.lookup('editor:info', 'space')?.command).toBe('refresh');
});

// --- parseState: accepts valid data and rejects broken/duplicate-id data ---
it('parseState accepts valid data and rejects broken/duplicate-id data', () => {
  const s = defaultState();
  expect(parseState(JSON.stringify(s))).not.toBeNull();
  expect(parseState('{bad json')).toBeNull();
  expect(parseState(JSON.stringify({ ...s, workspaces: [] }))).toBeNull();
  const dup = JSON.stringify({ ...s, workspaces: [s.workspaces[0], s.workspaces[0]] });
  expect(parseState(dup)).toBeNull();
  const badHeader = JSON.parse(JSON.stringify(s));
  badHeader.workspaces[0].root.a.header = 'left';
  expect(parseState(JSON.stringify(badHeader))).toBeNull();
});

// --- i18n: ja/en key parity ---
it('i18n: ja/en key parity', () => {
  expect(Object.keys(dicts.ja).length).toBe(Object.keys(dicts.en).length);
  for (const key of Object.keys(dicts.ja)) {
    expect(dicts.en).toHaveProperty(key);
  }
  for (const key of Object.keys(dicts.en)) {
    expect(dicts.ja).toHaveProperty(key);
  }
});

// --- i18n: setLang / onLangChange ---
it('i18n: setLang / onLangChange', () => {
  const fn = vi.fn();
  onLangChange(fn);
  setLang('en');
  expect(fn).toHaveBeenCalled();
  expect(document.documentElement.lang).toBe('en');
  setLang('ja');
  expect(document.documentElement.lang).toBe('ja');
});

// --- keymap: "ctrl+/" survives loading ---
it('keymap: ctrl+/ survives loading', async () => {
  const fakeHost = createFakeHost({
    load: async () => JSON.stringify({ bindings: [{ key: 'ctrl+/', command: 'test.command' }] }),
  });
  const km = new Keymap();
  await km.load(fakeHost);
  expect(km.lookup('global', 'ctrl+/')?.command).toBe('test.command');
});

// --- header tests (from original m2.test.ts) ---
it('setHeader changes only the target and is a no-op when unchanged', () => {
  const root: LNode = { kind: 'split', id: 's', dir: 'row', ratio: 0.5, a: A('a'), b: A('b') };
  const out = setHeader(root, 'a', 'hidden');
  expect(listAreas(out).find((x) => x.id === 'a')?.header).toBe('hidden');
  expect(listAreas(out).find((x) => x.id === 'b')?.header).toBeUndefined();
  expect(setHeader(out, 'a', 'hidden')).toBe(out);
  expect(setHeader(root, 'a', 'top')).toBe(root);
});

it('header setting survives split and clone', () => {
  const a: AreaNode = { ...A('a'), header: 'bottom' };
  const res = splitArea(a, 'a', 'row', 0.5, false);
  expect(res).not.toBeNull();
  if (!res) throw new Error('splitArea returned null');
  expect(listAreas(res.root).every((x) => x.header === 'bottom')).toBe(true);
  expect(listAreas(cloneWithNewIds(res.root)).every((x) => x.header === 'bottom')).toBe(true);
});

it('singleAreaRoot copies editor/state with a new id (deep copy)', () => {
  const a = A('a');
  const c = singleAreaRoot(a);
  expect(c.id).not.toBe('a');
  expect(c.state).toEqual(a.state);
  expect(c.state).not.toBe(a.state);
});