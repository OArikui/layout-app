// M2 のロジックテスト(ヘッダー操作・キーマップ・保存データ検証)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keymap, comboFromEvent, normalizeCombo } from '../src/keymap';
import { cloneWithNewIds, setHeader, singleAreaRoot, splitArea } from '../src/layout/ops';
import { defaultState, parseState } from '../src/layout/store';
import { listAreas } from '../src/layout/geometry';
import { registerBuiltinEditors } from '../src/editors';
import type { AreaNode, LNode } from '../src/layout/types';

const A = (id: string): AreaNode => ({ kind: 'area', id, editor: 'note', state: { text: 'hi' } });

test('setHeader changes only the target and is a no-op when unchanged', () => {
  const root: LNode = { kind: 'split', id: 's', dir: 'row', ratio: 0.5, a: A('a'), b: A('b') };
  const out = setHeader(root, 'a', 'hidden');
  assert.equal(listAreas(out).find((x) => x.id === 'a')?.header, 'hidden');
  assert.equal(listAreas(out).find((x) => x.id === 'b')?.header, undefined);
  assert.equal(setHeader(out, 'a', 'hidden'), out);
  assert.equal(setHeader(root, 'a', 'top'), root);
});

test('header setting survives split and clone', () => {
  const a: AreaNode = { ...A('a'), header: 'bottom' };
  const res = splitArea(a, 'a', 'row', 0.5, false);
  assert.ok(res);
  assert.ok(listAreas(res.root).every((x) => x.header === 'bottom'));
  assert.ok(listAreas(cloneWithNewIds(res.root)).every((x) => x.header === 'bottom'));
});

test('singleAreaRoot copies editor/state with a new id (deep copy)', () => {
  const a = A('a');
  const c = singleAreaRoot(a);
  assert.notEqual(c.id, 'a');
  assert.deepEqual(c.state, a.state);
  assert.notEqual(c.state, a.state);
});

test('normalizeCombo / comboFromEvent', () => {
  assert.equal(normalizeCombo('Shift+F1'), 'shift+f1');
  assert.equal(normalizeCombo('Alt+Ctrl+Space'), 'ctrl+alt+space');
  assert.equal(normalizeCombo('Control+PgUp'), 'ctrl+pageup');
  const ev = { code: 'KeyD', key: 'd', ctrlKey: true, altKey: true, shiftKey: false, metaKey: false };
  assert.equal(comboFromEvent(ev), 'ctrl+alt+d');
  assert.equal(comboFromEvent({ ...ev, code: 'ControlLeft', key: 'Control' }), null);
});

test('keymap: defaults, editor scope, user override and unbind', () => {
  registerBuiltinEditors();
  const km = new Keymap();
  km.rebuildDefaults();
  assert.equal(km.lookup('global', 'ctrl+space')?.command, 'screen.maximizeArea');
  assert.equal(km.lookup('global', 'shift+f2')?.args?.editor, 'clock');
  assert.equal(km.lookup('editor:clock', 'space')?.command, 'toggle24h');
  assert.equal(km.lookup('editor:info', 'space'), undefined);
  km.setUser([
    { key: 'f11', command: null },
    { key: 'ctrl+shift+1', command: 'screen.setEditor', args: { editor: 'info' } },
    { key: 'space', command: 'refresh', scope: 'editor:info' },
  ]);
  assert.equal(km.lookup('global', 'f11'), undefined);
  assert.equal(km.lookup('global', 'ctrl+shift+1')?.args?.editor, 'info');
  assert.equal(km.lookup('editor:info', 'space')?.command, 'refresh');
});

test('parseState accepts valid data and rejects broken/duplicate-id data', () => {
  const s = defaultState();
  assert.ok(parseState(JSON.stringify(s)));
  assert.equal(parseState('{bad json'), null);
  assert.equal(parseState(JSON.stringify({ ...s, workspaces: [] })), null);
  const dup = JSON.stringify({ ...s, workspaces: [s.workspaces[0], s.workspaces[0]] });
  assert.equal(parseState(dup), null);
  const badHeader = JSON.parse(JSON.stringify(s));
  badHeader.workspaces[0].root.a.header = 'left';
  assert.equal(parseState(JSON.stringify(badHeader)), null);
});
