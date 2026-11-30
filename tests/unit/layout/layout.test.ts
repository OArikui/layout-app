// レイアウト操作のロジックテスト(reference/tauri-m2/tests/layout.test.ts を vitest へ移植)
import { expect, it } from 'vitest';
import { UNIT, buildTree, computeRects, listAreas } from '../../../src/renderer/layout/geometry';
import {
  clampRatio,
  joinAreas,
  neighbor,
  resizeSplit,
  splitArea,
  swapAreas,
} from '../../../src/renderer/layout/ops';
import type { AreaNode, LNode, SplitNode } from '../../../src/renderer/layout/types';

const A = (id: string, editor = 'note'): AreaNode => ({
  kind: 'area',
  id,
  editor,
  state: undefined,
});
const S = (id: string, dir: 'row' | 'col', ratio: number, a: LNode, b: LNode): SplitNode => ({
  kind: 'split',
  id,
  dir,
  ratio,
  a,
  b,
});
const close = (a: number, b: number): void => {
  expect(Math.abs(a - b)).toBeLessThan(1e-9);
};

/** null チェック(元の `assert.ok` 相当)。TS の絞り込みも兼ねる。 */
function defined<T>(input: T | null | undefined): T {
  if (input === null || input === undefined) throw new Error('expected a value');
  return input;
}

// A | (B / C)
const base = (): LNode => S('s1', 'row', 0.25, A('A'), S('s2', 'col', 0.5, A('B'), A('C')));

it('computeRects', () => {
  const { areas } = computeRects(base());
  expect(areas.get('A')).toEqual({ x: 0, y: 0, w: 0.25, h: 1 });
  expect(areas.get('B')).toEqual({ x: 0.25, y: 0, w: 0.75, h: 0.5 });
  expect(areas.get('C')).toEqual({ x: 0.25, y: 0.5, w: 0.75, h: 0.5 });
});

it('split keeps editor/state and total area tiles the screen', () => {
  const res = defined(splitArea(base(), 'C', 'row', 0.4, false));
  const { areas } = computeRects(res.root);
  expect(areas.size).toBe(4);
  const sum = [...areas.values()].reduce((s, r) => s + r.w * r.h, 0);
  close(sum, 1);
  expect(listAreas(res.root).find((a) => a.id === res.newAreaId)?.editor).toBe('note');
});

it('join siblings: B removed, C expands to cover both', () => {
  const out = defined(joinAreas(base(), 'B', 'C'));
  const { areas } = computeRects(out);
  expect(areas.size).toBe(2);
  expect(areas.get('C')).toEqual({ x: 0.25, y: 0, w: 0.75, h: 1 });
  expect(areas.get('A')).toEqual({ x: 0, y: 0, w: 0.25, h: 1 });
});

it('join is rejected when edges do not match fully', () => {
  expect(joinAreas(base(), 'A', 'B')).toBeNull(); // A is full height, B is half
  expect(joinAreas(base(), 'A', 'A')).toBeNull();
});

it('join in a 2x2 grid restructures the tree', () => {
  const grid = S(
    'r',
    'row',
    0.5,
    S('c1', 'col', 0.5, A('A'), A('B')),
    S('c2', 'col', 0.5, A('C'), A('D')),
  );
  const out = defined(joinAreas(grid, 'A', 'C')); // A (top-left) closed, C (top-right) expands to top full width
  const { areas } = computeRects(out);
  expect(areas.get('C')).toEqual({ x: 0, y: 0, w: 1, h: 0.5 });
  expect(areas.get('B')).toEqual({ x: 0, y: 0.5, w: 0.5, h: 0.5 });
  expect(areas.get('D')).toEqual({ x: 0.5, y: 0.5, w: 0.5, h: 0.5 });
});

it('split then join returns to the original geometry', () => {
  const res = defined(splitArea(base(), 'A', 'col', 0.3, true));
  const back = defined(joinAreas(res.root, res.newAreaId, 'A'));
  const { areas } = computeRects(back);
  expect(areas.get('A')).toEqual({ x: 0, y: 0, w: 0.25, h: 1 });
});

it('swap exchanges positions but keeps identities', () => {
  const out = swapAreas(base(), 'A', 'C');
  const { areas } = computeRects(out);
  expect(areas.get('C')).toEqual({ x: 0, y: 0, w: 0.25, h: 1 });
  expect(areas.get('A')).toEqual({ x: 0.25, y: 0.5, w: 0.75, h: 0.5 });
});

it('neighbor lookup', () => {
  expect(neighbor(base(), 'B', 'down')).toBe('C');
  expect(neighbor(base(), 'C', 'up')).toBe('B');
  expect(neighbor(base(), 'B', 'left')).toBeNull(); // A is full height: not a full-edge neighbor
  expect(neighbor(base(), 'A', 'right')).toBeNull();
});

it('clampRatio respects minimum sizes', () => {
  const root = base();
  const v = clampRatio(root, 's1', 0.001, { w: 1000, h: 800 }, 90);
  close(v, 0.09);
  const w = clampRatio(root, 's1', 0.999, { w: 1000, h: 800 }, 90);
  close(w, 0.91);
  const r = resizeSplit(root, 's1', 0.5);
  close((r as SplitNode).ratio, 0.5);
  close((root as SplitNode).ratio, 0.25); // original untouched
});

it('buildTree rejects pinwheel layouts', () => {
  const items = [
    { area: A('p1'), rect: { x: 0, y: 0, w: 2 / 3, h: 1 / 3 } },
    { area: A('p2'), rect: { x: 2 / 3, y: 0, w: 1 / 3, h: 2 / 3 } },
    { area: A('p3'), rect: { x: 1 / 3, y: 2 / 3, w: 2 / 3, h: 1 / 3 } },
    { area: A('p4'), rect: { x: 0, y: 1 / 3, w: 1 / 3, h: 2 / 3 } },
    { area: A('p5'), rect: { x: 1 / 3, y: 1 / 3, w: 1 / 3, h: 1 / 3 } },
  ];
  expect(buildTree(items, UNIT, () => 'x')).toBeNull();
});
