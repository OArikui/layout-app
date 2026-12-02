import { describe, expect, it } from 'vitest';
import { clamp, clampToViewport, placeBelowOrAbove } from '../../../src/renderer/ui/popup-position';
import { findTypeAhead } from '../../../src/renderer/ui/type-ahead';

describe('popup placement (pure)', () => {
  const viewport = { w: 1000, h: 600 };

  it('clamps values and popup origins to the viewport', () => {
    expect(clamp(20, 4, 10)).toBe(10);
    expect(clamp(-3, 4, 10)).toBe(4);
    expect(clampToViewport(980, 590, { w: 220, h: 100 }, viewport)).toEqual({
      left: 776,
      top: 496,
    });
    expect(clampToViewport(-20, -30, { w: 220, h: 100 }, viewport)).toEqual({ left: 4, top: 4 });
  });

  it('places below when there is room and flips above near the bottom edge', () => {
    expect(placeBelowOrAbove({ x: 40, y: 100, h: 22 }, { w: 180, h: 80 }, viewport)).toEqual({
      left: 40,
      top: 124,
      above: false,
    });
    expect(placeBelowOrAbove({ x: 40, y: 560, h: 22 }, { w: 180, h: 80 }, viewport)).toEqual({
      left: 40,
      top: 478,
      above: true,
    });
  });

  it('clamps when neither side fits and clamps horizontally', () => {
    const small = { w: 1000, h: 110 };
    const pos = placeBelowOrAbove({ x: 40, y: 30, h: 22 }, { w: 180, h: 80 }, small);
    expect(pos.above).toBe(false);
    expect(pos.top).toBe(26);
    expect(placeBelowOrAbove({ x: 990, y: 100, h: 22 }, { w: 180, h: 80 }, viewport).left).toBe(816);
  });

  it('finds type-ahead matches, skipping disabled items and wrapping', () => {
    const items = [
      { label: 'Alpha' },
      { label: 'Beta' },
      { label: 'Boulder', disabled: true },
      { label: 'Bravo' },
    ];
    expect(findTypeAhead(items, 'b', 0)).toBe(1);
    expect(findTypeAhead(items, 'br', 1)).toBe(3);
    expect(findTypeAhead(items, 'a', 3)).toBe(0);
    expect(findTypeAhead(items, 'z', 0)).toBe(-1);
  });
});
