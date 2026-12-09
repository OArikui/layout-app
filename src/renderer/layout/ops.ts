// レイアウト操作(純関数)。すべて「新しい木」を返し、元の木は変更しない。
import {
  UNIT,
  buildTree,
  computeRects,
  listAreas,
  near,
  shareFullEdge,
  unionRect,
} from './geometry';
import type { Placed } from './geometry';
import type { AreaNode, Dir, HeaderMode, HeaderSide, LNode, Side, SplitNode } from './types';

let counter = 0;
export function genId(prefix: string): string {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

function cloneState(s: unknown): unknown {
  return s === undefined ? undefined : structuredClone(s);
}

export function findArea(root: LNode, id: string): AreaNode | undefined {
  return listAreas(root).find((a) => a.id === id);
}

export function findSplit(root: LNode, id: string): SplitNode | undefined {
  const walk = (n: LNode): SplitNode | undefined => {
    if (n.kind === 'area') return undefined;
    if (n.id === id) return n;
    return walk(n.a) ?? walk(n.b);
  };
  return walk(root);
}

/** 分割。ratio は a 側(左/上)が占める割合。newFirst=true なら新エリアが a 側。 */
export function splitArea(
  root: LNode,
  areaId: string,
  dir: Dir,
  ratio: number,
  newFirst: boolean,
): { root: LNode; newAreaId: string } | null {
  let newAreaId = '';
  const walk = (n: LNode): LNode => {
    if (n.kind === 'area') {
      if (n.id !== areaId) return n;
      newAreaId = genId('a');
      const fresh: AreaNode = {
        kind: 'area',
        id: newAreaId,
        editor: n.editor,
        state: cloneState(n.state),
        header: n.header,
        headerSide: n.headerSide,
      };
      const r = clamp(ratio, 0.02, 0.98);
      return newFirst
        ? { kind: 'split', id: genId('s'), dir, ratio: r, a: fresh, b: n }
        : { kind: 'split', id: genId('s'), dir, ratio: r, a: n, b: fresh };
    }
    const a = walk(n.a);
    const b = walk(n.b);
    return a === n.a && b === n.b ? n : { ...n, a, b };
  };
  const out = walk(root);
  return newAreaId ? { root: out, newAreaId } : null;
}

/**
 * 結合。removeId を消し、keepId がその領域まで広がる。
 * 2つが辺を完全に共有していない、または結果が二分木で表せない場合は null。
 */
export function joinAreas(root: LNode, removeId: string, keepId: string): LNode | null {
  if (removeId === keepId) return null;
  const { areas } = computeRects(root);
  const rr = areas.get(removeId);
  const kr = areas.get(keepId);
  if (!rr || !kr || !shareFullEdge(rr, kr)) return null;
  const items: Placed[] = [];
  for (const a of listAreas(root)) {
    if (a.id === removeId) continue;
    const rect = a.id === keepId ? unionRect(rr, kr) : areas.get(a.id);
    if (!rect) return null;
    items.push({ area: a, rect });
  }
  return buildTree(items, UNIT, () => genId('s'));
}

/** 2つのエリアの位置を入れ替える(エディタ/状態ごと) */
export function swapAreas(root: LNode, aId: string, bId: string): LNode {
  if (aId === bId) return root;
  const a = findArea(root, aId);
  const b = findArea(root, bId);
  if (!a || !b) return root;
  const walk = (n: LNode): LNode => {
    if (n.kind === 'area') return n.id === aId ? b : n.id === bId ? a : n;
    const x = walk(n.a);
    const y = walk(n.b);
    return x === n.a && y === n.b ? n : { ...n, a: x, b: y };
  };
  return walk(root);
}

/** エリアのエディタを切り替える(状態は破棄) */
export function setEditor(root: LNode, areaId: string, editor: string): LNode {
  const walk = (n: LNode): LNode => {
    if (n.kind === 'area')
      return n.id === areaId && n.editor !== editor ? { ...n, editor, state: undefined } : n;
    const a = walk(n.a);
    const b = walk(n.b);
    return a === n.a && b === n.b ? n : { ...n, a, b };
  };
  return walk(root);
}

export function resizeSplit(root: LNode, splitId: string, ratio: number): LNode {
  const walk = (n: LNode): LNode => {
    if (n.kind === 'area') return n;
    if (n.id === splitId) return { ...n, ratio };
    const a = walk(n.a);
    const b = walk(n.b);
    return a === n.a && b === n.b ? n : { ...n, a, b };
  };
  return walk(root);
}

function minExtent(n: LNode, dir: Dir, minPx: number): number {
  if (n.kind === 'area') return minPx;
  const ea = minExtent(n.a, dir, minPx);
  const eb = minExtent(n.b, dir, minPx);
  return n.dir === dir ? ea + eb : Math.max(ea, eb);
}

/** 各エリアが minPx 未満にならないよう、分割比を制限する */
export function clampRatio(
  root: LNode,
  splitId: string,
  ratio: number,
  size: { w: number; h: number },
  minPx: number,
): number {
  const s = findSplit(root, splitId);
  const r = computeRects(root).splits.get(splitId);
  if (!s || !r) return ratio;
  const total = s.dir === 'row' ? r.w * size.w : r.h * size.h;
  if (total <= 0) return ratio;
  const lo = minExtent(s.a, s.dir, minPx) / total;
  const hi = 1 - minExtent(s.b, s.dir, minPx) / total;
  if (lo > hi) return s.ratio;
  return clamp(ratio, lo, hi);
}

/** 指定方向に辺を完全共有して隣接するエリアのID */
export function neighbor(root: LNode, id: string, side: Side): string | null {
  const { areas } = computeRects(root);
  const me = areas.get(id);
  if (!me) return null;
  for (const [oid, r] of areas) {
    if (oid === id || !shareFullEdge(me, r)) continue;
    const ok =
      side === 'left'
        ? near(r.x + r.w, me.x)
        : side === 'right'
          ? near(me.x + me.w, r.x)
          : side === 'up'
            ? near(r.y + r.h, me.y)
            : near(me.y + me.h, r.y);
    if (ok) return oid;
  }
  return null;
}

/**
 * ワークスペース複製用:ID を振り直したディープコピー。
 * `idFactory` を渡すと Store の注入可能な ID 生成器をそのまま使える(テストで決定的)。
 */
export function cloneWithNewIds(root: LNode, idFactory: (prefix: string) => string = genId): LNode {
  const walk = (n: LNode): LNode =>
    n.kind === 'area'
      ? {
          kind: 'area',
          id: idFactory('a'),
          editor: n.editor,
          state: cloneState(n.state),
          header: n.header,
          headerSide: n.headerSide,
        }
      : {
          kind: 'split',
          id: idFactory('s'),
          dir: n.dir,
          ratio: n.ratio,
          a: walk(n.a),
          b: walk(n.b),
        };
  return walk(root);
}

/** ヘッダーの位置/表示を変更する。隠すときは現在の側を headerSide に覚える。 */
export function setHeader(root: LNode, areaId: string, mode: HeaderMode): LNode {
  const walk = (n: LNode): LNode => {
    if (n.kind !== 'area' || n.id !== areaId) {
      if (n.kind === 'area') return n;
      const a = walk(n.a);
      const b = walk(n.b);
      return a === n.a && b === n.b ? n : { ...n, a, b };
    }
    const cur: HeaderMode = n.header ?? 'top';
    if (mode === 'hidden') {
      // hidden -> hidden keeps the remembered side.
      if (cur === 'hidden') return n;
      return { ...n, header: 'hidden', headerSide: cur };
    }
    // Shown modes keep headerSide in sync. A legacy area whose header/modifier is
    // already the requested side stays untouched (no need to add the field).
    if (cur === mode && (n.headerSide ?? mode) === mode) return n;
    return { ...n, header: mode, headerSide: mode };
  };
  return walk(root);
}

/** 隠れたヘッダーを headerSide(なければ top)で再表示する。表示中は何もしない。 */
export function revealHeader(root: LNode, areaId: string): LNode {
  const walk = (n: LNode): LNode => {
    if (n.kind === 'area') {
      if (n.id !== areaId || (n.header ?? 'top') !== 'hidden') return n;
      return { ...n, header: n.headerSide ?? 'top' };
    }
    const a = walk(n.a);
    const b = walk(n.b);
    return a === n.a && b === n.b ? n : { ...n, a, b };
  };
  return walk(root);
}

/**
 * ヘッダーを上下反転する。隠れている間は記憶している側だけを変え、隠したままにする
 * (再表示したときにユーザーの選んだ側へ戻す)。
 */
export function flipHeader(root: LNode, areaId: string): LNode {
  const walk = (n: LNode): LNode => {
    if (n.kind === 'area') {
      if (n.id !== areaId) return n;
      const cur: HeaderMode = n.header ?? 'top';
      if (cur === 'hidden') {
        const side: HeaderSide = n.headerSide ?? 'top';
        return { ...n, headerSide: side === 'top' ? 'bottom' : 'top' };
      }
      return setHeader(n, areaId, cur === 'top' ? 'bottom' : 'top');
    }
    const a = walk(n.a);
    const b = walk(n.b);
    return a === n.a && b === n.b ? n : { ...n, a, b };
  };
  return walk(root);
}

/** 別ウィンドウへ複製するための、単一エリアだけの木(ID は新規) */
export function singleAreaRoot(area: AreaNode): AreaNode {
  return {
    kind: 'area',
    id: genId('a'),
    editor: area.editor,
    state: cloneState(area.state),
    header: area.header,
    headerSide: area.headerSide,
  };
}
