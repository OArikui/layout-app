import type { HostAPI } from '../../shared/host';
import type { AppState, AreaNode, Dir, HeaderMode, Lang, LNode, SplitNode, Workspace } from './types';
import { genId, cloneWithNewIds } from './ops';

const MAX_HISTORY = 100;
const HEADER_MODES: HeaderMode[] = ['top', 'bottom', 'hidden'];

export type IdFactory = (prefix: string) => string;

function area(editor: string, idFactory: IdFactory): AreaNode {
  return { kind: 'area', id: idFactory('a'), editor, state: undefined };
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
    return isState(parsed) ? parsed : null;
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
  private undoStack: string[] = [];
  private redoStack: string[] = [];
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
    return JSON.stringify(this.state.workspaces);
  }

  /** 履歴に積まない即時反映(ドラッグ中のプレビュー用) */
  setRootLive(root: LNode): void {
    this.active.root = root;
    this.emit();
  }

  pushUndo(before: string): void {
    this.undoStack.push(before);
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

  private restore(json: string): void {
    this.state.workspaces = JSON.parse(json) as Workspace[];
    if (!this.state.workspaces.some((w) => w.id === this.state.activeId)) {
      this.state.activeId = this.state.workspaces[0]!.id;
    }
  }

  undo(): void {
    const prev = this.undoStack.pop();
    if (prev === undefined) return;
    this.redoStack.push(this.snapshot());
    this.restore(prev);
    this.emit();
  }

  redo(): void {
    const next = this.redoStack.pop();
    if (next === undefined) return;
    this.undoStack.push(this.snapshot());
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