import { describe, expect, it } from 'vitest';
import {
  geometryDataName,
  parseWindowGeometry,
  sanitizeWindowGeometry,
  windowLabelFromGeometryName,
} from '../../../src/main/window-logic';
import type { WindowGeometry } from '../../../src/main/window-logic';

const FULL_HD = { x: 0, y: 0, width: 1920, height: 1080 };
const SECOND = { x: 1920, y: 0, width: 1280, height: 1024 };

function geometry(overrides: Partial<WindowGeometry['bounds']> = {}): WindowGeometry {
  return {
    bounds: { x: 100, y: 80, width: 1280, height: 800, ...overrides },
    maximized: false,
    fullscreen: false,
  };
}

describe('window geometry data names', () => {
  it('maps main and extra windows round-trip', () => {
    expect(geometryDataName('main')).toBe('window.main');
    expect(windowLabelFromGeometryName('window.main')).toBe('main');
    expect(windowLabelFromGeometryName(geometryDataName('win-a'))).toBe('win-a');
  });

  it('rejects names that are not window geometry or invalid labels', () => {
    expect(windowLabelFromGeometryName('layout.main')).toBeNull();
    expect(windowLabelFromGeometryName('window.')).toBeNull();
    expect(windowLabelFromGeometryName('window...')).toBeNull();
  });
});

describe('parseWindowGeometry', () => {
  it('parses a saved file and ignores corrupt input', () => {
    expect(parseWindowGeometry(JSON.stringify({ version: 1, ...geometry() }))).toEqual(
      geometry(),
    );
    expect(parseWindowGeometry(null)).toBeNull();
    expect(parseWindowGeometry('not json')).toBeNull();
    expect(parseWindowGeometry(JSON.stringify({ version: 2, bounds: {} }))).toBeNull();
    expect(
      parseWindowGeometry(JSON.stringify({ version: 1, bounds: { x: '1', y: 2, width: 3, height: 4 } })),
    ).toBeNull();
  });
});

describe('sanitizeWindowGeometry', () => {
  const fallback = { width: 1280, height: 800 };

  it('keeps a rectangle that is on a connected display', () => {
    const restored = sanitizeWindowGeometry(geometry(), [FULL_HD], fallback);
    expect(restored).toEqual({
      x: 100,
      y: 80,
      width: 1280,
      height: 800,
      maximized: false,
      fullscreen: false,
    });
  });

  it('accepts a window on a second display', () => {
    const restored = sanitizeWindowGeometry(geometry({ x: 2000 }), [FULL_HD, SECOND], fallback);
    expect(restored.x).toBe(2000);
  });

  it('falls back when the monitor was unplugged', () => {
    const restored = sanitizeWindowGeometry(geometry({ x: 5000 }), [FULL_HD], fallback);
    expect(restored).toEqual({
      x: null,
      y: null,
      width: 1280,
      height: 800,
      maximized: false,
      fullscreen: false,
    });
  });

  it('falls back when the window barely overlaps a display', () => {
    // Only 40x40 px visible: not enough to grab the title bar.
    const restored = sanitizeWindowGeometry(geometry({ x: 1880, y: 1040 }), [FULL_HD], fallback);
    expect(restored.x).toBeNull();
  });

  it('rejects impossible sizes and non-integer coordinates', () => {
    expect(sanitizeWindowGeometry(geometry({ width: 100 }), [FULL_HD], fallback).x).toBeNull();
    expect(sanitizeWindowGeometry(geometry({ height: 20_000 }), [FULL_HD], fallback).x).toBeNull();
    expect(sanitizeWindowGeometry(geometry({ x: 10.5 }), [FULL_HD], fallback).x).toBeNull();
  });

  it('keeps the stored rectangle when displays cannot be enumerated', () => {
    const restored = sanitizeWindowGeometry(geometry(), [], fallback);
    expect(restored.x).toBe(100);
  });

  it('restores maximized/fullscreen only with a valid rectangle', () => {
    const restored = sanitizeWindowGeometry(
      { ...geometry(), maximized: true, fullscreen: true },
      [FULL_HD],
      fallback,
    );
    expect(restored.maximized).toBe(true);
    expect(restored.fullscreen).toBe(true);

    const offscreen = sanitizeWindowGeometry(
      { ...geometry({ x: 99_999 }), maximized: true },
      [FULL_HD],
      fallback,
    );
    expect(offscreen.maximized).toBe(false);
    expect(offscreen.x).toBeNull();
  });

  it('uses the caller fallback for a missing file', () => {
    expect(sanitizeWindowGeometry(null, [FULL_HD], { width: 1000, height: 700 })).toEqual({
      x: null,
      y: null,
      width: 1000,
      height: 700,
      maximized: false,
      fullscreen: false,
    });
  });
});
