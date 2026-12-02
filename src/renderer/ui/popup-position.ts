// Pure placement math for own popups. No DOM, so flipping/clamping is unit-testable.

export interface Viewport {
  w: number;
  h: number;
}

export interface PopupSize {
  w: number;
  h: number;
}

export interface PopupPosition {
  left: number;
  top: number;
  above: boolean;
}

export function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(value, Math.max(lo, hi)));
}

/** Clamps a popup that should appear at (x, y) so it stays fully inside the viewport. */
export function clampToViewport(
  x: number,
  y: number,
  size: PopupSize,
  viewport: Viewport,
  margin = 4,
): { left: number; top: number } {
  return {
    left: clamp(x, margin, viewport.w - size.w - margin),
    top: clamp(y, margin, viewport.h - size.h - margin),
  };
}

/**
 * Places a list popup below its trigger, flips above when there is not enough room below,
 * and clamps horizontally/vertically when neither side fits.
 */
export function placeBelowOrAbove(
  anchor: { x: number; y: number; h: number },
  size: PopupSize,
  viewport: Viewport,
  gap = 2,
  margin = 4,
): PopupPosition {
  const left = clamp(anchor.x, margin, viewport.w - size.w - margin);
  const below = anchor.y + anchor.h + gap;
  if (below + size.h + margin <= viewport.h) return { left, top: below, above: false };
  const above = anchor.y - size.h - gap;
  if (above >= margin) return { left, top: above, above: true };
  const clamped = clampToViewport(anchor.x, below, size, viewport, margin);
  return { left: clamped.left, top: clamped.top, above: false };
}
