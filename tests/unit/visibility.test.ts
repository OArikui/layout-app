import { describe, expect, it } from 'vitest';
import { computeVisibleAreas } from '../../src/renderer/visibility';
import type { VisibilityInput } from '../../src/renderer/visibility';

function input(overrides: Partial<VisibilityInput> = {}): VisibilityInput {
  return {
    workspaceAreaIds: ['a', 'b'],
    mountedAreaIds: ['a', 'b'],
    maximizedId: null,
    sizes: new Map([
      ['a', { w: 300, h: 200 }],
      ['b', { w: 700, h: 200 }],
    ]),
    windowVisible: true,
    ...overrides,
  };
}

const flags = (value: ReadonlyMap<string, boolean>): Record<string, boolean> =>
  Object.fromEntries(value);

describe('pure visibility computation', () => {
  it('reports both areas visible in the normal state', () => {
    expect(flags(computeVisibleAreas(input()))).toEqual({ a: true, b: true });
  });

  it('maximize hides siblings and restore shows them again', () => {
    expect(flags(computeVisibleAreas(input({ maximizedId: 'a' })))).toEqual({ a: true, b: false });
    expect(flags(computeVisibleAreas(input()))).toEqual({ a: true, b: true });
  });

  it('workspace switch hides areas that are no longer in the active workspace', () => {
    const sizes = new Map([
      ...input().sizes,
      ['c', { w: 100, h: 100 }],
    ]);
    expect(
      flags(
        computeVisibleAreas(input({ workspaceAreaIds: ['c'], mountedAreaIds: ['a', 'b', 'c'], sizes })),
      ),
    ).toEqual({ a: false, b: false, c: true });
    // Unmounted is hidden too, even if the id exists in the active tree.
    expect(flags(computeVisibleAreas(input({ workspaceAreaIds: ['c'], mountedAreaIds: [], sizes })))).toEqual({
      c: false,
    });
  });

  it('a zero-size area is hidden and becomes visible again after resize', () => {
    const zero = new Map([
      ['a', { w: 300, h: 200 }],
      ['b', { w: 0, h: 200 }],
    ]);
    expect(flags(computeVisibleAreas(input({ sizes: zero })))).toEqual({ a: true, b: false });
    expect(flags(computeVisibleAreas(input()))).toEqual({ a: true, b: true });
  });

  it('a hidden window (including a minimized one) hides every area', () => {
    expect(flags(computeVisibleAreas(input({ windowVisible: false })))).toEqual({ a: false, b: false });
    expect(flags(computeVisibleAreas(input()))).toEqual({ a: true, b: true });
  });

  it('an area with no measured size is hidden', () => {
    expect(flags(computeVisibleAreas(input({ sizes: new Map() })))).toEqual({ a: false, b: false });
  });
});
