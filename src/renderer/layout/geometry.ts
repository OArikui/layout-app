import type { AreaNode, LNode, Rect } from './types';

export const EPS = 1e-6;
export const UNIT: Rect = { x: 0, y: 0, w: 1, h: 1 };

export const near = (a: number, b: number): boolean => Math.abs(a - b) < EPS;

export interface Computed {
  areas: Map<string, Rect>;
  splits: Map<string, Rect>;
}

/** 木から各エリア/分割の矩形(0..1の正規化座標)を計算する */
export function computeRects(root: LNode, bounds: Rect = UNIT): Computed {
  const areas = new Map<string, Rect>();
  const splits = new Map<string, Rect>();
  const walk = (n: LNode, r: Rect): void => {
    if (n.kind === 'area') {
      areas.set(n.id, r);
      return;
    }
    splits.set(n.id, r);
    if (n.dir === 'row') {
      const aw = r.w * n.ratio;
      walk(n.a, { x: r.x, y: r.y, w: aw, h: r.h });
      walk(n.b, { x: r.x + aw, y: r.y, w: r.w - aw, h: r.h });
    } else {
      const ah = r.h * n.ratio;
      walk(n.a, { x: r.x, y: r.y, w: r.w, h: ah });
      walk(n.b, { x: r.x, y: r.y + ah, w: r.w, h: r.h - ah });
    }
  };
  walk(root, bounds);
  return { areas, splits };
}

export function listAreas(root: LNode): AreaNode[] {
  const out: AreaNode[] = [];
  const walk = (n: LNode): void => {
    if (n.kind === 'area') out.push(n);
    else {
      walk(n.a);
      walk(n.b);
    }
  };
  walk(root);
  return out;
}

/** 2つの矩形が「辺を完全に共有」して隣接しているか */
export function shareFullEdge(a: Rect, b: Rect): boolean {
  const sameY = near(a.y, b.y) && near(a.h, b.h);
  const sameX = near(a.x, b.x) && near(a.w, b.w);
  if (sameY && (near(a.x + a.w, b.x) || near(b.x + b.w, a.x))) return true;
  if (sameX && (near(a.y + a.h, b.y) || near(b.y + b.h, a.y))) return true;
  return false;
}

export function unionRect(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    w: Math.max(a.x + a.w, b.x + b.w) - x,
    h: Math.max(a.y + a.h, b.y + b.h) - y,
  };
}

export interface Placed {
  area: AreaNode;
  rect: Rect;
}

function uniqueSorted(values: number[]): number[] {
  const sorted = [...values].sort((p, q) => p - q);
  const out: number[] = [];
  for (const v of sorted) {
    const last = out[out.length - 1];
    if (last === undefined || !near(last, v)) out.push(v);
  }
  return out;
}

/**
 * 矩形の集合から二分木を再構築する(ギロチン分割できる配置のみ)。
 * 結合(join)など、矩形を直接編集する操作の後処理に使う。
 * 組み立てられない配置(風車型など)の場合は null。
 */
export function buildTree(items: Placed[], bounds: Rect, newId: () => string): LNode | null {
  if (items.length === 0) return null;
  if (items.length === 1) return items[0]?.area ?? null;

  // 縦の切れ目(左右に分ける)
  for (const x of uniqueSorted(items.map((i) => i.rect.x))) {
    if (x <= bounds.x + EPS) continue;
    const left = items.filter((i) => i.rect.x + i.rect.w <= x + EPS);
    const right = items.filter((i) => i.rect.x >= x - EPS);
    if (left.length > 0 && right.length > 0 && left.length + right.length === items.length) {
      const a = buildTree(left, { x: bounds.x, y: bounds.y, w: x - bounds.x, h: bounds.h }, newId);
      const b = buildTree(
        right,
        { x, y: bounds.y, w: bounds.x + bounds.w - x, h: bounds.h },
        newId,
      );
      if (!a || !b) return null;
      return { kind: 'split', id: newId(), dir: 'row', ratio: (x - bounds.x) / bounds.w, a, b };
    }
  }
  // 横の切れ目(上下に分ける)
  for (const y of uniqueSorted(items.map((i) => i.rect.y))) {
    if (y <= bounds.y + EPS) continue;
    const top = items.filter((i) => i.rect.y + i.rect.h <= y + EPS);
    const bottom = items.filter((i) => i.rect.y >= y - EPS);
    if (top.length > 0 && bottom.length > 0 && top.length + bottom.length === items.length) {
      const a = buildTree(top, { x: bounds.x, y: bounds.y, w: bounds.w, h: y - bounds.y }, newId);
      const b = buildTree(
        bottom,
        { x: bounds.x, y, w: bounds.w, h: bounds.y + bounds.h - y },
        newId,
      );
      if (!a || !b) return null;
      return { kind: 'split', id: newId(), dir: 'col', ratio: (y - bounds.y) / bounds.h, a, b };
    }
  }
  return null;
}
