// レイアウトのデータモデル(二分木)
// row: a | b (左右に並ぶ) / col: a の下に b (上下に並ぶ)
export type Dir = 'row' | 'col';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type HeaderSide = 'top' | 'bottom';
export type HeaderMode = HeaderSide | 'hidden';

export interface AreaNode {
  kind: 'area';
  id: string;
  editor: string; // エディタ(窓の種類)ID。プラグインが登録する
  state: unknown; // エディタ固有の保存状態
  // ヘッダーの位置/表示(省略時は top)。
  // `| undefined` は exactOptionalPropertyTypes 対応(JSON ではキー欠落と同じ扱い)
  header?: HeaderMode | undefined;
  // 隠したヘッダーを再表示する側。古い保存データでは欠落(top として扱う)。
  headerSide?: HeaderSide | undefined;
}

export interface SplitNode {
  kind: 'split';
  id: string;
  dir: Dir;
  ratio: number; // a 側が占める割合 (0..1)
  a: LNode;
  b: LNode;
}

export type LNode = AreaNode | SplitNode;

export interface Workspace {
  id: string;
  name: string;
  root: LNode;
}

export type Side = 'left' | 'right' | 'up' | 'down';
export type Lang = 'ja' | 'en';

export interface AppState {
  version: 1;
  activeId: string;
  workspaces: Workspace[];
  lang: Lang;
}
