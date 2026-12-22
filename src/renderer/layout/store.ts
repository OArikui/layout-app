import type { HostAPI } from '../../shared/host';
import type { AppState, AreaNode, Dir, HeaderMode, HeaderSide, Lang, LNode, SplitNode, Workspace } from './types';
import { genId, cloneWithNewIds } from './ops';
import { storedEditorId } from '../module-id';

const MAX_HISTORY = 100;
const HEADER_MODES: HeaderMode[] = ['top', 'bottom', 'hidden'];
const HEADER_SIDES: HeaderSide[] = ['top', 'bottom'];

export type IdFactory = (prefix: string) => string;

/**
 * 履歴エントリ。`activeId: null` は旧来の「木だけを戻す」スナップショット
 * (ワークスペース切替を undo で巻き戻さない)。ワークスペース操作だけは
 * `activeId` も保存し、削除/複製の undo で選択中タブまで戻す。
 */
interface HistoryEntry {
  json: string;
  activeId: string | null;
}

function area(editor: string, idFactory: IdFactory): AreaNode {
  return { kind: 'area', id: idFactory('a'), editor: storedEditorId(editor), state: undefined };
}

/** Normalize legacy/qualified built-in editor ids to their stored form. */
function normalizeEditorIds(root: LNode): void {
  if (root.kind === 'area') {
    root.editor = storedEditorId(root.editor);
    return;
  }
  normalizeEditorIds(root.a);
  normalizeEditorIds(root.b);
}

function normalizeStateEditors(state: AppState): void {
  for (const ws of state.workspaces) normalizeEditorIds(ws.root);
}
function split(dir: Dir, ratio: number, a: LNode, b: LNode, idFactory: IdFactory): SplitNode {
  return { kind: 'split', id: idFactory('s'), dir, ratio, a, b };
}

export function defaultState(idFactory: IdFactory = genId): AppState {
  const layout: Workspace = {
    id: idFactory('w'),
    name: 'Layout',
    root: split('row', 0.22, area('info', idFactory), split('col', 0.7, area('note', idFactory), area('clock', idFactory), idFactory), idFactory),
  };
  const debug: Workspace = {
    id: idFactory('w'),
    name: 'Debug',
    root: split('col', 0.5, split('row', 0.5, area('note', idFactory), area('info', idFactory), idFactory), area('clock', idFactory), idFactory),
  };
  return { version: 1, activeId: layout.id, workspaces: [layout, debug], lang: 'ja' };
}

function isNode(x: unknown, seen: Set<string>): x is LNode {
  if (typeof x !== 'object' || x === null) return false;
  const n = x as Record<string, unknown>;
  if (typeof n.id !== 'string' || seen.has(n.id)) return false;
  seen.add(n.id);
  if (n.kind === 'area') {
    // 不明な headerSide は捨てる(古い/壊れた保存データでもレイアウト全体は失わない)。
    if (n.headerSide !== undefined && !HEADER_SIDES.includes(n.headerSide as HeaderSide)) {
      delete n.headerSide;
    }
    return (
      typeof n.editor === 'string' &&
      (n.header === undefined || HEADER_MODES.includes(n.header as HeaderMode))
    );
  }
  if (n.kind === 'split') {
    return (
      (n.dir === 'row' || n.dir === 'col') &&
      typeof n.ratio === 'number' &&
      n.ratio > 0 &&
      n.ratio < 1 &&
      isNode(n.a, seen) &&
      isNode(n.b, seen)
    );
  }
  return false;
}

function isState(x: unknown): x is AppState {
  if (typeof x !== 'object' || x === null) return false;
  const s = x as Record<string, unknown>;
  if (s.version !== 1 || typeof s.activeId !== 'string' || !Array.isArray(s.workspaces)) return false;
  if (s.workspaces.length === 0) return false;
  const seen = new Set<string>();
  for (const w of s.workspaces as unknown[]) {
    if (typeof w !== 'object' || w === null) return false;
    const ws = w as Record<string, unknown>;
    if (typeof ws.id !== 'string' || typeof ws.name !== 'string' || !isNode(ws.root, seen)) return false;
  }
  if (s.lang !== 'ja' && s.lang !== 'en') (s as { lang: Lang }).lang = 'ja';
  return true;
}

/** 保存テキストを検証して AppState にする。不正なら null */
export function parseState(text: string): AppState | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isState(parsed)) return null;
    normalizeStateEditors(parsed);
    return parsed;
  } catch {
    return null;
  }
}

export interface StoreConstructorOptions {
  host: HostAPI;
  key: string;
  idFactory?: IdFactory;
}

/** Store takes an injectable id factory (default genId) so tests can use deterministic ids. */
export class Store {
  state: AppState;
  /** Called before serialize/save; each editor's state is written back to the layout */
  beforeSerialize: () => void = () => undefined;

  private host: HostAPI;
  private key: string;
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private listeners = new Set<() => void>();
  private saveTimer: number | undefined;
  private idFactory: IdFactory;
  private saveInFlight: Promise<void> | null = null;
  private savePending = false;

  private constructor(host: HostAPI, key: string, idFactory: IdFactory, initialState: AppState) {
    this.host = host;
    this.key = key;
    this.idFactory = idFactory;
    this.state = initialState;
  }

  /** 保存済みレイアウトを読み込んで Store を作る(なければ既定) */
  static async create(host: HostAPI, key: string, options: { idFactory?: IdFactory } = {}): Promise<Store> {
    const { idFactory: defaultIdFactory = genId } = options;
    let state: AppState | null = null;
    try {
      const text = await host.load(key);
      if (text) state = parseState(text);
    } catch {
      /* 読めなければ既定 */
    }
    const initial: AppState = state ?? defaultState(defaultIdFactory);
    return new Store(host, key, defaultIdFactory, initial);
  }

  get active(): Workspace {
    const found = this.state.workspaces.find((w) => w.id === this.state.activeId);
    if (found) return found;
    return this.state.workspaces[0]!;
  }

  get root(): LNode {
    return this.active.root;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }
  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  subscribe(fn: () => void): void {
    this.listeners.add(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
    this.scheduleSave();
  }

  /** 履歴用スナップショット(ワークスペースの名前と木のみ) */
  snapshot(): string {
    this.beforeSerialize();
    normalizeStateEditors(this.state);
    return JSON.stringify(this.state.workspaces);
  }

  /** 履歴に積まない即時反映(ドラッグ中のプレビュー用) */
  setRootLive(root: LNode): void {
    this.active.root = root;
    this.emit();
  }

  pushUndo(before: string): void {
    this.pushEntry({ json: before, activeId: null });
  }

  /** ワークスペース操作の履歴:選択中タブも undo/redo で戻す */
  private pushWorkspaceUndo(before: string, activeBefore: string): void {
    this.pushEntry({ json: before, activeId: activeBefore });
  }

  private pushEntry(entry: HistoryEntry): void {
    this.undoStack.push(entry);
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    this.redoStack = [];
    this.emit();
  }

  /** 履歴付きで確定 */
  commit(root: LNode): void {
    const before = this.snapshot();
    this.active.root = root;
    this.pushUndo(before);
  }

  private restore(entry: HistoryEntry): void {
    this.state.workspaces = JSON.parse(entry.json) as Workspace[];
    normalizeStateEditors(this.state);
    if (entry.activeId !== null) {
      this.state.activeId = entry.activeId;
    }
    if (!this.state.workspaces.some((w) => w.id === this.state.activeId)) {
      this.state.activeId = this.state.workspaces[0]!.id;
    }
  }

  undo(): void {
    const prev = this.undoStack.pop();
    if (prev === undefined) return;
    // 旧来のスナップショット(activeId: null)はタブ選択を巻き戻さない。
    this.redoStack.push({
      json: this.snapshot(),
      activeId: prev.activeId === null ? null : this.state.activeId,
    });
    this.restore(prev);
    this.emit();
  }

  redo(): void {
    const next = this.redoStack.pop();
    if (next === undefined) return;
    this.undoStack.push({
      json: this.snapshot(),
      activeId: next.activeId === null ? null : this.state.activeId,
    });
    this.restore(next);
    this.emit();
  }

  switchWorkspace(id: string): void {
    if (id === this.state.activeId || !this.state.workspaces.some((w) => w.id === id)) return;
    this.beforeSerialize();
    this.state.activeId = id;
    this.emit();
  }

  /** delta=+1 で次、-1 で前のワークスペース(端でループ) */
  cycleWorkspace(delta: number): void {
    const list = this.state.workspaces;
    const i = list.findIndex((w) => w.id === this.state.activeId);
    const next = list[(i + delta + list.length) % list.length];
    this.switchWorkspace(next!.id);
  }

  /** ワークスペースを `toIndex` へ移動する(範囲外は端に丸める)。変化なしは false。 */
  moveWorkspace(id: string, toIndex: number): boolean {
    const list = this.state.workspaces;
    const from = list.findIndex((w) => w.id === id);
    if (from < 0 || !Number.isFinite(toIndex)) return false;
    const to = Math.max(0, Math.min(list.length - 1, Math.trunc(toIndex)));
    if (to === from) return false;
    const activeBefore = this.state.activeId;
    const before = this.snapshot();
    const [ws] = list.splice(from, 1);
    if (!ws) return false;
    list.splice(to, 0, ws);
    this.pushWorkspaceUndo(before, activeBefore);
    return true;
  }

  /**
   * ワークスペースを削除する。最後の 1 つは削除しない。
   * 選択中を消した場合は同じ位置の次のタブ(なければ前)を選択する。
   */
  deleteWorkspace(id: string): boolean {
    const list = this.state.workspaces;
    if (list.length <= 1) return false;
    const idx = list.findIndex((w) => w.id === id);
    if (idx < 0) return false;
    const activeBefore = this.state.activeId;
    const before = this.snapshot();
    const wasActive = activeBefore === id;
    list.splice(idx, 1);
    if (wasActive) {
      const next = list[Math.min(idx, list.length - 1)];
      if (next) this.state.activeId = next.id;
    }
    this.pushWorkspaceUndo(before, activeBefore);
    return true;
  }

  /**
   * ワークスペースをディープコピーする(エリア/分割 ID は新しい ID)。
   * 元の直後に挿入し、コピーを選択する。`name` は呼び出し側でローカライズする。
   * 返り値は新しいワークスペース ID(失敗時 null)。
   */
  duplicateWorkspace(id: string, name?: string): string | null {
    const list = this.state.workspaces;
    const idx = list.findIndex((w) => w.id === id);
    const source = idx >= 0 ? list[idx] : undefined;
    if (!source) return null;
    const activeBefore = this.state.activeId;
    const before = this.snapshot();
    const copyName = name?.trim() || `${source.name} copy`;
    const ws: Workspace = {
      id: this.idFactory('w'),
      name: copyName,
      root: cloneWithNewIds(source.root, this.idFactory),
    };
    list.splice(idx + 1, 0, ws);
    this.state.activeId = ws.id;
    this.pushWorkspaceUndo(before, activeBefore);
    return ws.id;
  }

  addWorkspace(): void {
    const before = this.snapshot();
    const ws: Workspace = {
      id: this.idFactory('w'),
      name: `Workspace ${this.state.workspaces.length + 1}`,
      root: cloneWithNewIds(this.root),
    };
    this.state.workspaces.push(ws);
    this.state.activeId = ws.id;
    this.pushUndo(before);
  }

  renameWorkspace(id: string, name: string): void {
    const ws = this.state.workspaces.find((w) => w.id === id);
    const trimmed = name.trim();
    if (!ws || !trimmed || ws.name === trimmed) return;
    const before = this.snapshot();
    ws.name = trimmed;
    this.pushUndo(before);
  }

  /** プリセット読込など:全ワークスペースを置き換える(元に戻せる) */
  replaceWorkspaces(workspaces: Workspace[]): void {
    if (workspaces.length === 0) return;
    const before = this.snapshot();
    this.state.workspaces = workspaces;
    this.state.activeId = workspaces[0]!.id;
    this.pushUndo(before);
  }

  setLang(lang: Lang): void {
    this.state.lang = lang;
    this.emit();
  }

  reset(): void {
    this.state = defaultState(this.idFactory);
    this.undoStack = [];
    this.redoStack = [];
    this.emit();
  }

  // ---- 永続化(HostAPI 経由。Tauri ではデータフォルダのファイル、ブラウザでは localStorage) ----
  async saveNow(): Promise<void> {
    window.clearTimeout(this.saveTimer);
    if (this.saveInFlight) {
      this.savePending = true;
      await this.saveInFlight;
      if (this.savePending) {
        return this.saveNow();
      }
      return;
    }
    this.saveInFlight = this.runSaveLoop();
    try {
      await this.saveInFlight;
    } finally {
      this.saveInFlight = null;
    }
  }

  private async runSaveLoop(): Promise<void> {
    do {
      this.savePending = false;
      try {
        this.beforeSerialize();
        normalizeStateEditors(this.state);
        await this.host.save(this.key, JSON.stringify(this.state));
      } catch (err) {
        console.warn('layout save failed', err);
      }
    } while (this.savePending);
    // Clear while still in the final synchronous step so a call arriving
    // in the same microtask window starts a fresh save instead of being lost.
    this.saveInFlight = null;
  }

  private scheduleSave(): void {
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      void this.saveNow();
    }, 300);
  }
}