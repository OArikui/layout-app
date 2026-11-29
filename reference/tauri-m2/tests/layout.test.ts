// 実行: npx tsx --test tests/layout.test.ts   (または esbuild でバンドルして node --test)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeRects, listAreas, buildTree, UNIT } from '../src/layout/geometry';
import { clampRatio, joinAreas, neighbor, resizeSplit, splitArea, swapAreas } from '../src/layout/ops';
import type { AreaNode, LNode, SplitNode } from '../src/layout/types';

const A = (id: string, editor = 'note'): AreaNode => ({ kind: 'area', id, editor, state: undefined });
const S = (id: string, dir: 'row' | 'col', ratio: number, a: LNode, b: LNode): SplitNode => ({
  kind: 'split',
  id,
  dir,
  ratio,
  a,
  b,
});
const close = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 1e-9, `${a} !== ${b}`);

// A | (B / C)
const base = (): LNode => S('s1', 'row', 0.25, A('A'), S('s2', 'col', 0.5, A('B'), A('C')));

test('computeRects', () => {
  const { areas } = computeRects(base());
  assert.deepEqual(areas.get('A'), { x: 0, y: 0, w: 0.25, h: 1 });
  assert.deepEqual(areas.get('B'), { x: 0.25, y: 0, w: 0.75, h: 0.5 });
  assert.deepEqual(areas.get('C'), { x: 0.25, y: 0.5, w: 0.75, h: 0.5 });
});

test('split keeps editor/state and total area tiles the screen', () => {
  const res = splitArea(base(), 'C', 'row', 0.4, false);
  assert.ok(res);
  const { areas } = computeRects(res.root);
  assert.equal(areas.size, 4);
  const sum = [...areas.values()].reduce((s, r) => s + r.w * r.h, 0);
  close(sum, 1);
  assert.equal(listAreas(res.root).find((a) => a.id === res.newAreaId)?.editor, 'note');
});

test('join siblings: B removed, C expands to cover both', () => {
  const out = joinAreas(base(), 'B', 'C');
  assert.ok(out);
  const { areas } = computeRects(out);
  assert.equal(areas.size, 2);
  assert.deepEqual(areas.get('C'), { x: 0.25, y: 0, w: 0.75, h: 1 });
  assert.deepEqual(areas.get('A'), { x: 0, y: 0, w: 0.25, h: 1 });
});

test('join is rejected when edges do not match fully', () => {
  assert.equal(joinAreas(base(), 'A', 'B'), null); // A is full height, B is half
  assert.equal(joinAreas(base(), 'A', 'A'), null);
});

test('join in a 2x2 grid restructures the tree', () => {
  const grid = S('r', 'row', 0.5, S('c1', 'col', 0.5, A('A'), A('B')), S('c2', 'col', 0.5, A('C'), A('D')));
  const out = joinAreas(grid, 'A', 'C'); // A (top-left) closed, C (top-right) expands to top full width
  assert.ok(out);
  const { areas } = computeRects(out);
  assert.deepEqual(areas.get('C'), { x: 0, y: 0, w: 1, h: 0.5 });
  assert.deepEqual(areas.get('B'), { x: 0, y: 0.5, w: 0.5, h: 0.5 });
  assert.deepEqual(areas.get('D'), { x: 0.5, y: 0.5, w: 0.5, h: 0.5 });
});

test('split then join returns to the original geometry', () => {
  const res = splitArea(base(), 'A', 'col', 0.3, true);
  assert.ok(res);
  const back = joinAreas(res.root, res.newAreaId, 'A');
  assert.ok(back);
  const { areas } = computeRects(back);
  assert.deepEqual(areas.get('A'), { x: 0, y: 0, w: 0.25, h: 1 });
});

test('swap exchanges positions but keeps identities', () => {
  const out = swapAreas(base(), 'A', 'C');
  const { areas } = computeRects(out);
  assert.deepEqual(areas.get('C'), { x: 0, y: 0, w: 0.25, h: 1 });
  assert.deepEqual(areas.get('A'), { x: 0.25, y: 0.5, w: 0.75, h: 0.5 });
});

test('neighbor lookup', () => {
  assert.equal(neighbor(base(), 'B', 'down'), 'C');
  assert.equal(neighbor(base(), 'C', 'up'), 'B');
  assert.equal(neighbor(base(), 'B', 'left'), null); // A is full height: not a full-edge neighbor
  assert.equal(neighbor(base(), 'A', 'right'), null);
});

test('clampRatio respects minimum sizes', () => {
  const root = base();
  const v = clampRatio(root, 's1', 0.001, { w: 1000, h: 800 }, 90);
  close(v, 0.09);
  const w = clampRatio(root, 's1', 0.999, { w: 1000, h: 800 }, 90);
  close(w, 0.91);
  const r = resizeSplit(root, 's1', 0.5);
  close((r as SplitNode).ratio, 0.5);
  close((root as SplitNode).ratio, 0.25); // original untouched
});

test('buildTree rejects pinwheel layouts', () => {
  const items = [
    { area: A('p1'), rect: { x: 0, y: 0, w: 2 / 3, h: 1 / 3 } },
    { area: A('p2'), rect: { x: 2 / 3, y: 0, w: 1 / 3, h: 2 / 3 } },
    { area: A('p3'), rect: { x: 1 / 3, y: 2 / 3, w: 2 / 3, h: 1 / 3 } },
    { area: A('p4'), rect: { x: 0, y: 1 / 3, w: 1 / 3, h: 2 / 3 } },
    { area: A('p5'), rect: { x: 1 / 3, y: 1 / 3, w: 1 / 3, h: 1 / 3 } },
  ];
  assert.equal(buildTree(items, UNIT, () => 'x'), null);
});
