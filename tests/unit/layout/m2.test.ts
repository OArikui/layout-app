// M2 のレイアウト関連テスト(reference/tauri-m2/tests/m2.test.ts のうちヘッダーと単一エリアのみ)
// keymap と parseState のテストは T04 で追加する。
import { expect, it } from 'vitest';
import { listAreas } from '../../../src/renderer/layout/geometry';
import {
  cloneWithNewIds,
  setHeader,
  singleAreaRoot,
  splitArea,
} from '../../../src/renderer/layout/ops';
import type { AreaNode, LNode } from '../../../src/renderer/layout/types';

const A = (id: string): AreaNode => ({ kind: 'area', id, editor: 'note', state: { text: 'hi' } });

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
