// 画面(エリアの描画と、Blender風のマウス操作)
import { getCommand, registerCommand } from './commands';
import {
  createMissingEditor,
  editorRef,
  getEditor,
  listEditors,
  listEditorsByPack,
  listPacks,
  storedEditorId,
} from './editors';
import type { EditorInstance } from './editors';
import { createEditorSettings } from './settings/editor-settings';
import type { EditorSettingsHandle } from './settings/editor-settings';
import { uiRowHeight } from './settings/apply';
import type { SettingsStore } from './settings/store';
import { createTimerScheduler } from './timers';
import type { TimerDeps, TimerScheduler } from './timers';
import { timerVisibleFor } from '../shared/resources';
import type { BackgroundEditors } from '../shared/resources';
import { computeVisibleAreas } from './visibility';
import type { AreaSize } from './visibility';
import type { HostAPI } from '../shared/host';
import { t, getLang } from './i18n';
import type { Key } from './i18n';
import type { Keymap } from './keymap';
import { comboFromEvent } from './keymap';
import { isForwardedModuleKeyEvent } from './modulepack-runtime';
import { FORWARDED_KEY_COMMANDS } from '../shared/keymap-defaults';
import { computeRects, listAreas } from './layout/geometry';
import { areaDisplayNames } from './layout/area-names';
import {
  clampRatio,
  findArea,
  findSplit,
  flipHeader,
  genId,
  joinAreas,
  neighbor,
  resizeSplit,
  revealHeader,
  setEditor,
  setHeader,
  singleAreaRoot,
  splitArea,
  swapAreas,
} from './layout/ops';
import type { Store } from './layout/store';
import type { AppState, Dir, HeaderMode, HeaderSide, LNode, Rect, Side } from './layout/types';
import { createButton } from './ui/button';
import type { ButtonWidget } from './ui/button';
import { createDropdown } from './ui/dropdown';
import type { Dropdown, DropdownGroup, DropdownOption } from './ui/dropdown';
import { effectiveModuleGrouping, MODULE_GROUPING_KEY } from './settings/module-grouping';
import { openMenu } from './ui/menu';
import type { MenuEntry } from './ui/menu';

const MIN_PX = 90; // エリアの最小サイズ
const GAP = 4; // エリア間の隙間
const EDGE = 8; // 境界のつかみ幅
const DRAG_MIN = 8; // 角ドラッグが「操作」と認識される最小距離
const DEFAULT_UI_FONT_SIZE = 12;
const SNAPS = [1 / 4, 1 / 3, 1 / 2, 2 / 3, 3 / 4];
const SNAP_PX = 6;

interface AreaView {
  id: string;
  el: HTMLElement;
  editorSelect: Dropdown;
  hideBtn: ButtonWidget;
  reveal: ButtonWidget;
  body: HTMLElement;
  editorId: string | null;
  inst: EditorInstance | null;
  /** Scheduler for the mounted editor; disposed together with it. */
  timers: TimerScheduler | null;
  /** Per-editor-type settings subscription; disposed together with the editor. */
  settingsHandle: EditorSettingsHandle | null;
  /** Last visibility actually delivered to onVisibilityChange (de-duplication). */
  notifiedVisible: boolean;
  /** Own widgets whose listeners must be released when the area disappears. */
  widgets: Array<{ destroy: () => void }>;
}

type ModalKind = 'split' | 'join' | 'swap';

type CornerMode =
  | { type: 'split'; dir: Dir; ratio: number; newFirst: boolean }
  | { type: 'join'; removeId: string }
  | { type: 'swap'; otherId: string };

function div(cls: string): HTMLDivElement {
  const d = document.createElement('div');
  d.className = cls;
  return d;
}

function setRect(el: HTMLElement, r: Rect): void {
  el.style.left = `${r.x}px`;
  el.style.top = `${r.y}px`;
  el.style.width = `${r.w}px`;
  el.style.height = `${r.h}px`;
}

export class Screen {
  private views = new Map<string, AreaView>();
  private edges = new Map<string, HTMLElement>();
  private overlay: HTMLElement;
  private hoveredId: string | null = null;
  private maximizedId: string | null = null;
  private fullscreen = false;
  private cancelOp: (() => void) | null = null;
  private backBtn: HTMLButtonElement;
  private toastEl: HTMLElement;
  private toastTimer: number | undefined;
  private lastPointer = { x: 0, y: 0 };
  private host: HTMLElement;
  private store: Store;
  private status: HTMLElement;
  private appHost: HostAPI;
  private keymap: Keymap;
  private settings: SettingsStore | null;
  private visibilityUpdating = false;
  private visibilityPending = false;
  /** T16: 'run' keeps editor timers alive while the window is merely hidden. */
  private backgroundEditors: BackgroundEditors = 'pause';

  constructor(
    host: HTMLElement,
    store: Store,
    status: HTMLElement,
    appHost: HostAPI,
    keymap: Keymap,
    settings?: SettingsStore | null,
  ) {
    this.host = host;
    this.store = store;
    this.status = status;
    this.appHost = appHost;
    this.keymap = keymap;
    this.settings = settings ?? null;
    host.classList.add('screen');
    host.tabIndex = -1; // focus fallback when an overlay's remembered element disappears
    this.overlay = div('overlay');
    this.backBtn = document.createElement('button');
    this.backBtn.className = 'back-btn';
    this.backBtn.textContent = t('btn.back');
    this.backBtn.addEventListener('click', () => this.exitFullscreen());
    this.toastEl = div('toast');
    host.append(this.overlay, this.backBtn, this.toastEl);

    store.beforeSerialize = () => this.syncStates();
    store.subscribe(() => this.render());
    new ResizeObserver(() => this.layout()).observe(host);
    window.addEventListener('keydown', (e) => this.onKey(e));
    window.addEventListener('pointermove', (e) => {
      this.lastPointer = { x: e.clientX, y: e.clientY };
    });
    // A minimized window reports visibilityState 'hidden' as well; pause its editors.
    document.addEventListener('visibilitychange', () => this.updateVisibility());
    this.registerCommands();
    this.render();
  }

  // ---------------- コマンド ----------------

  private registerCommands(): void {
    const hov = (): string | null => this.hoveredId;
    registerCommand({ id: 'screen.maximizeArea', whileTyping: true, run: (c) => this.toggleMaximize(c.areaId ?? hov()) });
    registerCommand({ id: 'screen.fullscreenArea', whileTyping: true, run: (c) => this.toggleFullscreen(c.areaId ?? hov()) });
    registerCommand({
      id: 'screen.setEditor',
      needsArea: true,
      run: (ctx) => {
        const editor = ctx.args?.editor;
        if (ctx.areaId && typeof editor === 'string' && getEditor(editor)) {
          this.store.commit(setEditor(this.store.root, ctx.areaId, storedEditorId(editor)));
        }
      },
    });
    registerCommand({ id: 'screen.splitRow', needsArea: true, run: (c) => this.startModal('split', c.areaId, 'row') });
    registerCommand({ id: 'screen.splitCol', needsArea: true, run: (c) => this.startModal('split', c.areaId, 'col') });
    registerCommand({ id: 'screen.joinInteractive', needsArea: true, run: (c) => this.startModal('join', c.areaId) });
    registerCommand({ id: 'screen.swapInteractive', needsArea: true, run: (c) => this.startModal('swap', c.areaId) });
    registerCommand({
      id: 'screen.areaMenu',
      needsArea: true,
      run: (c) => {
        if (c.areaId) this.showAreaMenu(c.areaId, this.lastPointer.x, this.lastPointer.y);
      },
    });
    registerCommand({
      // Shift+F10 / ContextMenu: hovered area, else keyboard-focused area, else the first one.
      // `whileTyping` keeps it available from the layout dialog's text field.
      id: 'screen.contextMenu',
      whileTyping: true,
      run: (ctx) => {
        const id =
          ctx.areaId ?? this.hoveredId ?? this.focusedAreaId() ?? listAreas(this.store.root)[0]?.id ?? null;
        if (!id) return;
        const view = this.views.get(id);
        const anchor = view?.el.querySelector('.area-header, .header-reveal') ?? view?.el;
        const r = anchor?.getBoundingClientRect();
        this.showAreaMenu(id, r?.left ?? this.lastPointer.x, r?.top ?? this.lastPointer.y);
      },
    });
    registerCommand({
      id: 'screen.headerToggle',
      needsArea: true,
      run: (c) => {
        if (!c.areaId) return;
        const cur = findArea(this.store.root, c.areaId)?.header ?? 'top';
        this.store.commit(
          cur === 'hidden'
            ? revealHeader(this.store.root, c.areaId)
            : setHeader(this.store.root, c.areaId, 'hidden'),
        );
      },
    });
    registerCommand({
      id: 'screen.headerFlip',
      needsArea: true,
      run: (c) => {
        if (!c.areaId) return;
        this.store.commit(flipHeader(this.store.root, c.areaId));
      },
    });
    registerCommand({ id: 'screen.areaToWindow', needsArea: true, run: (c) => this.areaToWindow(c.areaId) });
  }

  toast(text: string): void {
    this.toastEl.textContent = text;
    this.toastEl.classList.add('show');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toastEl.classList.remove('show'), 2200);
  }

  /** エリアを新しいウィンドウに複製する(元のエリアは残る) */
  async areaToWindow(areaId: string | null): Promise<void> {
    if (!areaId) return;
    this.syncStates();
    const area = findArea(this.store.root, areaId);
    if (!area) return;
    const label = `win-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const state: AppState = {
      version: 1,
      activeId: genId('w'),
      workspaces: [],
      lang: this.store.state.lang,
    };
    state.workspaces.push({ id: state.activeId, name: 'Window', root: singleAreaRoot(area) });
    try {
      await this.appHost.save(`layout.${label}`, JSON.stringify(state));
      await this.appHost.openWindow(label, `${t('app.title')} - ${label}`);
      this.toast(t('msg.windowOpened'));
    } catch (err) {
      console.warn('area-to-window failed', err);
      this.toast(t('msg.windowOpenFailed'));
    }
  }

  // ---------------- 描画 ----------------

  private size(): { w: number; h: number } {
    return { w: this.host.clientWidth, h: this.host.clientHeight };
  }

  /** 各エディタの状態をレイアウトの木へ書き戻す(保存・履歴の直前) */
  syncStates(): void {
    for (const a of listAreas(this.store.root)) {
      const v = this.views.get(a.id);
      if (v?.inst?.saveState) a.state = v.inst.saveState();
    }
  }

  refreshLabels(): void {
    for (const v of this.views.values()) {
      this.fillSelect(v, v.editorId);
      v.reveal.el.title = `${t('menu.headerShow')} (${t('shortcut.headerToggle')})`;
      v.reveal.el.setAttribute('aria-label', t('menu.headerShow'));
      v.hideBtn.el.title = `${t('menu.headerHide')} (${t('shortcut.headerToggle')})`;
      v.hideBtn.el.setAttribute('aria-label', t('menu.headerHide'));
    }
    this.backBtn.textContent = t('btn.back');
    this.applyAreaNames();
    this.updateStatus();
  }

  /**
   * Unique area names in headers (v0.5.0): module name, duplicates
   * numbered (2), (3)... within the workspace, renumbered on close.
   * Derived from the tree + current language; never persisted.
   */
  private applyAreaNames(): void {
    const lang = getLang();
    const names = areaDisplayNames(
      listAreas(this.store.root).map((area) => {
        const editorId = storedEditorId(area.editor);
        const def = getEditor(editorId);
        return { id: area.id, baseLabel: def ? def.title[lang] : `⚠ ${editorId}` };
      }),
    );
    for (const [id, view] of this.views) {
      const name = names.get(id);
      if (name !== undefined) {
        view.editorSelect.setDisplayLabel(name);
        view.el.dataset.areaName = name;
      }
    }
  }

  /**
   * Live pack apply (v0.5.0): remount areas showing this pack with the
   * newly registered editors and refresh every picker.
   */
  remountPack(packId: string): void {
    this.syncStates();
    const visibility = this.currentVisibility();
    for (const area of listAreas(this.store.root)) {
      const view = this.views.get(area.id);
      if (!view) continue;
      const editorId = storedEditorId(area.editor);
      if (editorId.startsWith(`${packId}/`)) {
        this.mountEditor(view, editorId, area.state, visibility.get(area.id) ?? false);
      } else {
        this.fillSelect(view, view.editorId);
      }
    }
    this.applyAreaNames();
    this.layout();
  }

  render(): void {
    const root = this.store.root;
    const areas = listAreas(root);
    const ids = new Set(areas.map((a) => a.id));

    for (const [id, v] of this.views) {
      if (!ids.has(id)) {
        this.disposeEditor(v);
        for (const w of v.widgets) w.destroy();
        v.el.remove();
        this.views.delete(id);
        if (this.hoveredId === id) this.hoveredId = null;
      }
    }
    if (this.maximizedId && !ids.has(this.maximizedId)) {
      this.maximizedId = null;
      this.setFullscreenFlag(false);
    }

    for (const a of areas) {
      let v = this.views.get(a.id);
      if (!v) {
        v = this.createView(a.id);
        this.views.set(a.id, v);
      }
      const targetEditor = storedEditorId(a.editor);
      if (v.editorId !== targetEditor) {
        const initial = this.currentVisibility().get(a.id) ?? false;
        this.mountEditor(v, targetEditor, a.state, initial);
      }
    }
    this.applyAreaNames();
    this.layout();
  }

  /** Dispose the editor, its timers and its settings listeners; keep the area element itself. */
  private disposeEditor(v: AreaView): void {
    const inst = v.inst;
    const timers = v.timers;
    const settingsHandle = v.settingsHandle;
    v.inst = null; // never notify after dispose, even if a callback triggers a render
    v.timers = null;
    v.settingsHandle = null;
    inst?.dispose?.();
    settingsHandle?.dispose();
    timers?.dispose();
  }

  private createView(id: string): AreaView {
    const el = div('area');
    el.dataset.areaId = id;
    el.tabIndex = -1; // programmatic focus fallback (dialog/menu close)
    const header = div('area-header');
    const editorSelect = createDropdown({
      options: [],
      ariaLabel: t('ui.editorSelect'),
      className: 'editor-select',
    });
    editorSelect.el.dataset.areaId = id; // convenient target for keyboard-driven E2E
    editorSelect.onChange((value) =>
      this.store.commit(setEditor(this.store.root, id, storedEditorId(value))),
    );
    const spacer = div('spacer');
    const hideBtn = createButton({
      // Points toward the edge the header collapses to; layout() flips it for a bottom header.
      label: '▴',
      variant: 'icon',
      className: 'icon-btn header-hide',
      ariaLabel: t('menu.headerHide'),
      title: `${t('menu.headerHide')} (${t('shortcut.headerToggle')})`,
      onClick: () => {
        const cur = findArea(this.store.root, id)?.header ?? 'top';
        if (cur === 'hidden') return;
        this.store.commit(setHeader(this.store.root, id, 'hidden'));
        // The reveal control replaces the hidden header; keep keyboard focus predictable.
        this.views.get(id)?.reveal.el.focus();
      },
    });
    const maxBtn = createButton({
      label: '⤢',
      variant: 'icon',
      className: 'icon-btn header-max',
      ariaLabel: t('btn.maximize'),
      title: t('btn.maximize'),
      onClick: () => this.toggleMaximize(id),
    });
    const reveal = createButton({
      label: '▾',
      className: 'header-reveal',
      ariaLabel: t('menu.headerShow'),
      title: `${t('menu.headerShow')} (${t('shortcut.headerToggle')})`,
      onClick: () => {
        this.store.commit(revealHeader(this.store.root, id));
        this.views.get(id)?.editorSelect.el.focus();
      },
    });
    const body = div('area-body');
    header.append(editorSelect.el, spacer, hideBtn.el, maxBtn.el);
    el.append(header, body, reveal.el);

    for (const c of ['tl', 'tr', 'bl', 'br'] as const) {
      const corner = div(`corner ${c}`);
      corner.addEventListener('pointerdown', (e) => this.startCorner(id, c, e));
      el.append(corner);
    }

    const view: AreaView = {
      id,
      el,
      editorSelect,
      hideBtn,
      reveal,
      body,
      editorId: null,
      inst: null,
      timers: null,
      settingsHandle: null,
      notifiedVisible: true,
      widgets: [editorSelect, hideBtn, maxBtn, reveal],
    };
    header.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.showAreaMenu(id, e.clientX, e.clientY);
    });
    reveal.el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.showAreaMenu(id, e.clientX, e.clientY);
    });
    el.addEventListener('pointerenter', () => {
      this.hoveredId = id;
      this.updateStatus();
    });
    el.addEventListener('pointerleave', () => {
      if (this.hoveredId === id) this.hoveredId = null;
      this.updateStatus();
    });
    this.host.append(el);
    return view;
  }

  private fillSelect(v: AreaView, editorId: string | null): void {
    const lang = getLang();
    const options: DropdownOption[] = listEditors().map((d) => ({
      value: editorRef(d),
      label: d.title[lang],
    }));
    const missing = editorId !== null && !options.some((o) => o.value === editorId);
    const warning: DropdownOption | null =
      missing && editorId ? { value: editorId, label: `⚠ ${editorId}` } : null;
    const grouping = effectiveModuleGrouping(
      this.settings?.get(MODULE_GROUPING_KEY),
      listPacks().length,
    );
    if (grouping === 'by-pack') {
      const groups: DropdownGroup[] = listEditorsByPack()
        .filter((group) => group.editors.length > 0)
        .map((group) => ({
          label: group.pack.name[lang],
          options: group.editors.map((d) => ({
            value: editorRef(d),
            label: d.title[lang],
          })),
        }));
      // A missing module is not part of any registered pack, so it always gets its own
      // trailing group. Filing it under the last pack heading would misrepresent it.
      if (warning) groups.push({ label: t('editor.missing'), options: [warning] });
      v.editorSelect.setOptions(options, groups);
    } else {
      if (warning) options.push(warning);
      v.editorSelect.setOptions(options);
    }
    if (editorId) v.editorSelect.setValue(editorId);
  }

  /** Browser timer functions, injected into the pure scheduler (no DOM import there). */
  private timerDeps(): TimerDeps {
    const win = window;
    return {
      now: () => Date.now(),
      setTimeout: (fn, ms) => win.setTimeout(fn, ms),
      clearTimeout: (handle) => win.clearTimeout(handle as number),
      requestAnimationFrame: (fn) => win.requestAnimationFrame(fn),
      cancelAnimationFrame: (handle) => win.cancelAnimationFrame(handle as number),
    };
  }

  private mountEditor(v: AreaView, editorId: string, state: unknown, initialVisible: boolean): void {
    this.disposeEditor(v);
    v.body.textContent = '';
    const timers = createTimerScheduler(this.timerDeps(), initialVisible);
    v.timers = timers;
    const def = getEditor(editorId);
    const settingsHandle = createEditorSettings(this.settings, editorId, def?.settings);
    v.settingsHandle = settingsHandle;
    let inst: EditorInstance;
    try {
      inst = def
        ? def.create({
            areaId: v.id,
            state,
            timers,
            isVisible: () => timers.isVisible(),
            settings: settingsHandle.api,
          })
        : createMissingEditor(editorId);
    } catch (err) {
      // 1つのエディタの失敗でアプリ全体を落とさない
      inst = createMissingEditor(editorId);
      inst.el.textContent = `${editorId}: ${String(err)}`;
    }
    v.inst = inst;
    v.editorId = editorId;
    v.notifiedVisible = initialVisible;
    v.body.append(inst.el);
    if (def?.theme === 'custom' && def.themeOverrides) {
      // The scoped selector in theme.css recomputes --c-* from the local --p-* values.
      inst.el.setAttribute('data-theme-scope', '');
      for (const [role, color] of Object.entries(def.themeOverrides)) {
        if (typeof color === 'string') inst.el.style.setProperty(`--p-${role}`, color);
      }
    }
    this.fillSelect(v, editorId);
    // Mounted while hidden: the initial state is a transition the editor must see.
    if (!initialVisible) this.notifyVisibility(v, false);
  }

  private notifyVisibility(v: AreaView, visible: boolean): void {
    const inst = v.inst;
    if (!inst) return;
    try {
      inst.onVisibilityChange?.(visible);
    } catch (err) {
      console.warn('onVisibilityChange failed', err);
    }
  }

  /** Pure visibility computation for the current store, views, maximize and window state. */
  private currentVisibility(): ReadonlyMap<string, boolean> {
    const { w, h } = this.size();
    const rects = computeRects(this.store.root).areas;
    const sizes = new Map<string, AreaSize>();
    for (const [id, r] of rects) sizes.set(id, { w: r.w * w, h: r.h * h });
    return computeVisibleAreas({
      workspaceAreaIds: [...rects.keys()],
      mountedAreaIds: [...this.views.keys()],
      maximizedId: this.maximizedId,
      sizes,
      windowVisible: document.visibilityState === 'visible',
    });
  }

  /** T16: applied live when the Resources settings change. */
  setBackgroundEditors(mode: BackgroundEditors): void {
    if (mode === this.backgroundEditors) return;
    this.backgroundEditors = mode;
    this.updateVisibility();
  }

  /** Called after render/layout/maximize/workspace switch/resize/window visibilitychange. */
  private updateVisibility(): void {
    if (this.visibilityUpdating) {
      this.visibilityPending = true;
      return;
    }
    this.visibilityUpdating = true;
    let passes = 0;
    try {
      do {
        this.visibilityPending = false;
        const visibility = this.currentVisibility();
        const windowVisible = document.visibilityState === 'visible';
        for (const v of this.views.values()) {
          const next = visibility.get(v.id) ?? false;
          v.timers?.setVisible(timerVisibleFor(next, windowVisible, this.backgroundEditors));
          if (v.inst && v.notifiedVisible !== next) {
            v.notifiedVisible = next;
            this.notifyVisibility(v, next);
          }
        }
        passes += 1;
      } while (this.visibilityPending && passes < 4);
    } finally {
      this.visibilityUpdating = false;
    }
  }

  /** Header row height follows the UI font size so large text is not clipped. */
  private headerHeight(): number {
    const raw = this.settings?.get('uiFontSize');
    const size = typeof raw === 'number' && Number.isFinite(raw) ? raw : DEFAULT_UI_FONT_SIZE;
    return uiRowHeight(size);
  }

  /** 木の矩形 → ピクセル配置。ドラッグ中は store を触らず previewRoot だけを使う */
  layout(rootOverride?: LNode): void {
    const root = rootOverride ?? this.store.root;
    const { w: W, h: H } = this.size();
    const { areas, splits } = computeRects(root);
    const nodes = new Map(listAreas(root).map((a) => [a.id, a]));
    const max = this.maximizedId;
    const headerHeight = this.headerHeight();

    for (const [id, v] of this.views) {
      const r = areas.get(id);
      if (!r) continue;
      if (max && id !== max) {
        v.el.style.display = 'none';
        continue;
      }
      v.el.style.display = '';
      v.el.classList.toggle('maximized', id === max);
      const node = nodes.get(id);
      const mode: HeaderMode = node?.header ?? 'top';
      // A hidden header keeps the side it will return to; use it for the reveal control.
      const side: HeaderSide = mode === 'hidden' ? (node?.headerSide ?? 'top') : mode;
      v.el.classList.toggle('hdr-bottom', side === 'bottom');
      v.el.classList.toggle('hdr-hidden', mode === 'hidden');
      v.hideBtn.setLabel(mode === 'bottom' ? '▾' : '▴');
      v.reveal.setLabel(side === 'bottom' ? '▴' : '▾');
      const px: Rect = max
        ? { x: 0, y: 0, w: W, h: H }
        : {
            x: Math.round(r.x * W) + GAP / 2,
            y: Math.round(r.y * H) + GAP / 2,
            w: Math.max(0, Math.round((r.x + r.w) * W) - Math.round(r.x * W) - GAP),
            h: Math.max(0, Math.round((r.y + r.h) * H) - Math.round(r.y * H) - GAP),
          };
      setRect(v.el, px);
      const hh = mode === 'hidden' ? 0 : headerHeight;
      v.inst?.onResize?.(px.w, Math.max(0, px.h - hh));
    }

    // 境界(つかみ領域)
    for (const [id, e] of this.edges) {
      if (!splits.has(id)) {
        e.remove();
        this.edges.delete(id);
      }
    }
    for (const [id, r] of splits) {
      const node = findSplit(root, id);
      if (!node) continue;
      let e = this.edges.get(id);
      if (!e) {
        e = div('edge');
        e.addEventListener('pointerdown', (ev) => this.startEdge(id, ev));
        e.addEventListener('contextmenu', (ev) => this.onEdgeContext(id, ev));
        this.host.append(e);
        this.edges.set(id, e);
      }
      e.classList.toggle('row', node.dir === 'row'); // row = 縦の境界線
      e.classList.toggle('col', node.dir === 'col');
      e.style.display = max ? 'none' : '';
      if (node.dir === 'row') {
        const x = (r.x + r.w * node.ratio) * W;
        setRect(e, { x: x - EDGE / 2, y: r.y * H, w: EDGE, h: r.h * H });
      } else {
        const y = (r.y + r.h * node.ratio) * H;
        setRect(e, { x: r.x * W, y: y - EDGE / 2, w: r.w * W, h: EDGE });
      }
    }
    this.host.classList.toggle('has-max', !!max);
    this.updateVisibility();
  }

  private updateStatus(): void {
    this.status.textContent = `${t('hint')}${this.hoveredId ? `  |  ${t('status.hover')}: ${this.hoveredId}` : ''}`;
  }

  // ---------------- ヘルパー ----------------

  private pointInHost(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = this.host.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private areaRectsPx(): Map<string, Rect> {
    const { w, h } = this.size();
    const out = new Map<string, Rect>();
    for (const [id, r] of computeRects(this.store.root).areas) {
      out.set(id, { x: r.x * w, y: r.y * h, w: r.w * w, h: r.h * h });
    }
    return out;
  }

  private areaAt(px: number, py: number): string | null {
    for (const [id, r] of this.areaRectsPx()) {
      if (px >= r.x && px < r.x + r.w && py >= r.y && py < r.y + r.h) return id;
    }
    return null;
  }

  /** Area containing the keyboard focus (used by Shift+F10 when nothing is hovered). */
  private focusedAreaId(): string | null {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return null;
    const owner = active.closest('[data-area-id]');
    return owner instanceof HTMLElement ? owner.dataset.areaId ?? null : null;
  }

  private beginOp(cancel: () => void, cursor: string): () => void {
    this.cancelOp?.();
    document.body.classList.add(cursor);
    const end = (): void => {
      document.body.classList.remove(cursor);
      this.clearOverlay();
      this.cancelOp = null;
    };
    this.cancelOp = () => {
      cancel();
      end();
    };
    return end;
  }

  /** モーダル操作の確定クリックが、下のボタン等に伝わらないようにする */
  private swallowClick(): void {
    const stop = (e: Event): void => {
      e.stopPropagation();
      e.preventDefault();
    };
    const remove = (): void => {
      window.removeEventListener('click', stop, { capture: true });
      window.removeEventListener('pointerup', onUp, { capture: true });
    };
    // 確定した押下に対応する click(pointerup の直後)だけを止める
    const onUp = (): void => {
      window.setTimeout(remove, 0);
    };
    window.addEventListener('click', stop, { capture: true });
    window.addEventListener('pointerup', onUp, { capture: true });
    window.setTimeout(remove, 400); // pointerup が来なかった場合の保険
  }

  // ---------------- 境界ドラッグ(リサイズ) / 右クリック ----------------

  private startEdge(splitId: string, ev: PointerEvent): void {
    if (ev.button !== 0 || this.maximizedId) return;
    ev.preventDefault();
    const startRoot = this.store.root;
    const node = findSplit(startRoot, splitId);
    const rect = computeRects(startRoot).splits.get(splitId);
    if (!node || !rect) return;
    const startRatio = node.ratio;
    let previewRoot: LNode = startRoot;
    let changed = false;
    let cancelled = false;
    let rafId = 0;
    let rafPending = false;

    const cancelRaf = (): void => {
      if (rafPending) window.cancelAnimationFrame(rafId);
      rafPending = false;
    };
    const end = this.beginOp(
      () => {
        cancelled = true;
        cancelRaf();
        this.layout(startRoot); // cancel never writes to the store
      },
      node.dir === 'row' ? 'cur-col' : 'cur-row',
    );

    const move = (e: PointerEvent): void => {
      const { w: W, h: H } = this.size();
      const p = this.pointInHost(e);
      const total = node.dir === 'row' ? rect.w * W : rect.h * H;
      let ratio = node.dir === 'row' ? (p.x - rect.x * W) / total : (p.y - rect.y * H) / total;
      if (!e.altKey) {
        for (const s of SNAPS) if (Math.abs(ratio - s) * total < SNAP_PX) ratio = s;
      }
      ratio = clampRatio(startRoot, splitId, ratio, { w: W, h: H }, MIN_PX);
      if (Math.abs(ratio - startRatio) > 1e-9) changed = true;
      previewRoot = resizeSplit(startRoot, splitId, ratio);
      // Coalesce moves to one layout/onResize pass per frame; no store write until pointerup.
      if (rafPending) return;
      rafPending = true;
      rafId = window.requestAnimationFrame(() => {
        rafPending = false;
        if (cancelled) return;
        this.layout(previewRoot);
      });
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancelDrag);
      this.cancelOp = null;
      cancelRaf();
      end();
      if (changed) this.store.commit(previewRoot);
    };
    const cancelDrag = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancelDrag);
      this.cancelOp?.();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancelDrag);
    const baseCancel = this.cancelOp;
    this.cancelOp = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancelDrag);
      baseCancel?.();
    };
  }

  /** 境界の右クリック:Blender の「エリアオプション」(縦/横分割・結合・入れ替え) */
  private onEdgeContext(splitId: string, ev: MouseEvent): void {
    ev.preventDefault();
    if (this.maximizedId) return;
    const node = findSplit(this.store.root, splitId);
    if (!node) return;
    const p = this.pointInHost(ev);
    // 境界のすぐ両側のうち、a 側(左/上)のエリアを操作対象にする
    const probe = node.dir === 'row' ? { x: p.x - EDGE * 2, y: p.y } : { x: p.x, y: p.y - EDGE * 2 };
    const areaId = this.areaAt(probe.x, probe.y) ?? this.areaAt(p.x + EDGE * 2, p.y + EDGE * 2);
    if (!areaId) return;
    openMenu(
      [
        { label: t('menu.splitRow'), run: () => this.startModal('split', areaId, 'row') },
        { label: t('menu.splitCol'), run: () => this.startModal('split', areaId, 'col') },
        null,
        { label: t('menu.join'), run: () => this.startModal('join', areaId) },
        { label: t('menu.swap'), run: () => this.startModal('swap', areaId) },
      ],
      ev.clientX,
      ev.clientY,
      t('ui.menu'),
      this.views.get(areaId)?.el,
    );
  }

  // ---------------- モーダル操作(メニューから開始 → クリックで確定) ----------------

  private startModal(kind: ModalKind, areaId: string | null, dir: Dir = 'row'): void {
    if (!areaId || this.maximizedId) return;
    const root = this.store.root;
    if (!findArea(root, areaId)) return;
    this.toast(t(`modal.${kind}` as Key));
    let pending: (() => void) | null = null;

    const update = (e: { clientX: number; clientY: number; altKey?: boolean }): void => {
      this.clearOverlay();
      pending = null;
      const p = this.pointInHost(e);
      const rects = this.areaRectsPx();
      const hit = this.areaAt(p.x, p.y);
      if (!hit) return;
      const r = rects.get(hit);
      if (!r) return;
      if (kind === 'split') {
        const total = dir === 'row' ? r.w : r.h;
        const lo = MIN_PX / total;
        if (lo >= 0.5) return;
        const raw = dir === 'row' ? (p.x - r.x) / total : (p.y - r.y) / total;
        let ratio = Math.min(1 - lo, Math.max(lo, raw));
        if (!e.altKey) for (const s of SNAPS) if (Math.abs(ratio - s) * total < SNAP_PX) ratio = s;
        ratio = Math.min(1 - lo, Math.max(lo, ratio));
        this.showSplit(r, dir, ratio);
        pending = () => {
          const res = splitArea(root, hit, dir, ratio, false);
          if (res) this.store.commit(res.root);
        };
      } else if (hit !== areaId) {
        const me = rects.get(areaId);
        if (!me) return;
        if (kind === 'join') {
          const joined = joinAreas(root, hit, areaId);
          const cx = r.x + r.w / 2 - (me.x + me.w / 2);
          const cy = r.y + r.h / 2 - (me.y + me.h / 2);
          const arrow = Math.abs(cx) > Math.abs(cy) ? (cx > 0 ? '▶' : '◀') : cy > 0 ? '▼' : '▲';
          this.showJoin(r, joined !== null, arrow);
          if (joined) pending = () => this.store.commit(joined);
        } else {
          this.showSwap(me, r);
          pending = () => this.store.commit(swapAreas(root, areaId, hit));
        }
      } else if (kind === 'join' || kind === 'swap') {
        // 起点エリアを示す
        const box = div('ov-src');
        setRect(box, r);
        this.overlay.append(box);
      }
    };

    const detach = (): void => {
      window.removeEventListener('pointermove', update);
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('contextmenu', ctx, true);
      this.toastEl.classList.remove('show');
    };
    const down = (e: PointerEvent): void => {
      e.preventDefault();
      e.stopPropagation();
      update(e);
      const run = e.button === 0 ? pending : null;
      detach();
      this.cancelOp = null;
      document.body.classList.remove('cur-cross');
      this.clearOverlay();
      this.swallowClick();
      run?.();
      // Join also works with a plain click (behavior unchanged), but the gesture is a drag:
      // point the user at it with a short hint toast.
      if (e.button === 0 && kind === 'join') this.toast(t('toast.joinHint'));
    };
    const ctx = (e: Event): void => e.preventDefault();

    this.beginOp(detach, 'cur-cross');
    window.addEventListener('pointermove', update);
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('contextmenu', ctx, true);
    update({ clientX: this.lastPointer.x, clientY: this.lastPointer.y });
  }

  // ---------------- 角ドラッグ(分割 / 結合 / 入れ替え) ----------------

  private startCorner(areaId: string, corner: 'tl' | 'tr' | 'bl' | 'br', ev: PointerEvent): void {
    if (ev.button !== 0 || this.maximizedId) return;
    ev.preventDefault();
    ev.stopPropagation();
    const root = this.store.root;
    const start = this.pointInHost(ev);
    let mode: CornerMode | null = null;

    const end = this.beginOp(() => undefined, 'cur-cross');

    const move = (e: PointerEvent): void => {
      const p = this.pointInHost(e);
      const dx = p.x - start.x;
      const dy = p.y - start.y;
      this.clearOverlay();
      mode = null;
      if (Math.hypot(dx, dy) < DRAG_MIN) return;

      const rects = this.areaRectsPx();
      const me = rects.get(areaId);
      const hit = this.areaAt(p.x, p.y);
      if (!me) return;

      if (hit && hit !== areaId) {
        const other = rects.get(hit);
        if (!other) return;
        if (e.ctrlKey) {
          mode = { type: 'swap', otherId: hit };
          this.showSwap(me, other);
        } else {
          const ok = joinAreas(root, hit, areaId) !== null;
          if (ok) mode = { type: 'join', removeId: hit };
          const cx = other.x + other.w / 2 - (me.x + me.w / 2);
          const cy = other.y + other.h / 2 - (me.y + me.h / 2);
          const arrow = Math.abs(cx) > Math.abs(cy) ? (cx > 0 ? '▶' : '◀') : cy > 0 ? '▼' : '▲';
          this.showJoin(other, ok, arrow);
        }
      } else if (hit === areaId) {
        const horizontal = Math.abs(dx) >= Math.abs(dy);
        const dir: Dir = horizontal ? 'row' : 'col';
        const total = horizontal ? me.w : me.h;
        const lo = MIN_PX / total;
        if (lo >= 0.5) return;
        const raw = horizontal ? (p.x - me.x) / total : (p.y - me.y) / total;
        const ratio = Math.min(1 - lo, Math.max(lo, raw));
        const newFirst = horizontal ? corner.endsWith('l') : corner.startsWith('t');
        mode = { type: 'split', dir, ratio, newFirst };
        this.showSplit(me, dir, ratio);
      }
    };

    const detach = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    const up = (): void => {
      detach();
      const m = mode;
      this.cancelOp = null;
      end();
      if (!m) {
        // A plain click on a corner is not a drag; point the user at the join gesture.
        this.toast(t('toast.joinHint'));
        return;
      }
      if (m.type === 'split') {
        const res = splitArea(root, areaId, m.dir, m.ratio, m.newFirst);
        if (res) this.store.commit(res.root);
      } else if (m.type === 'join') {
        const res = joinAreas(root, m.removeId, areaId);
        if (res) this.store.commit(res);
      } else {
        this.store.commit(swapAreas(root, areaId, m.otherId));
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    const baseCancel = this.cancelOp;
    this.cancelOp = () => {
      detach();
      baseCancel?.();
    };
  }

  // ---------------- オーバーレイ(操作のプレビュー) ----------------

  private clearOverlay(): void {
    this.overlay.textContent = '';
  }

  private showSplit(r: Rect, dir: Dir, ratio: number): void {
    const line = div('ov-line');
    if (dir === 'row') setRect(line, { x: r.x + r.w * ratio - 1, y: r.y, w: 2, h: r.h });
    else setRect(line, { x: r.x, y: r.y + r.h * ratio - 1, w: r.w, h: 2 });
    this.overlay.append(line);
  }

  private showJoin(target: Rect, ok: boolean, arrow: string): void {
    const box = div(ok ? 'ov-join hot' : 'ov-join bad');
    setRect(box, target);
    box.textContent = ok ? arrow : '✕';
    this.overlay.append(box);
  }

  private showSwap(a: Rect, b: Rect): void {
    for (const r of [a, b]) {
      const box = div('ov-swap');
      setRect(box, r);
      box.textContent = '⇄';
      this.overlay.append(box);
    }
  }

  // ---------------- 最大化 / フルスクリーン ----------------

  toggleMaximize(id: string | null): void {
    if (this.fullscreen) {
      this.exitFullscreen();
      return;
    }
    if (this.maximizedId) this.maximizedId = null;
    else if (id) this.maximizedId = id;
    this.layout();
  }

  private setFullscreenFlag(on: boolean): void {
    this.fullscreen = on;
    document.body.classList.toggle('chrome-hidden', on);
  }

  /** エリアフルスクリーン:上部バー/ステータスバーも隠して 1 エリアだけ表示 */
  toggleFullscreen(id: string | null): void {
    if (this.fullscreen) {
      this.exitFullscreen();
      return;
    }
    const target = this.maximizedId ?? id;
    if (!target) return;
    this.maximizedId = target;
    this.setFullscreenFlag(true);
    this.layout();
  }

  exitFullscreen(): void {
    this.maximizedId = null;
    this.setFullscreenFlag(false);
    this.layout();
  }

  get isAreaFullscreen(): boolean {
    return this.fullscreen;
  }

  // ---------------- メニュー ----------------

  private showAreaMenu(areaId: string, x: number, y: number): void {
    const root = this.store.root;
    const node = findArea(root, areaId);
    const mode: HeaderMode = node?.header ?? 'top';
    const items: MenuEntry[] = [
      { label: t('menu.splitRow'), run: () => this.startModal('split', areaId, 'row') },
      { label: t('menu.splitCol'), run: () => this.startModal('split', areaId, 'col') },
      { label: t('menu.join'), run: () => this.startModal('join', areaId) },
      { label: t('menu.swap'), run: () => this.startModal('swap', areaId) },
      null,
      {
        label: t('menu.maximize'),
        shortcutHint: t('shortcut.maximize'),
        run: () => this.toggleMaximize(areaId),
      },
      {
        label: t('menu.fullscreen'),
        shortcutHint: t('shortcut.fullscreen'),
        run: () => this.toggleFullscreen(areaId),
      },
      null,
      {
        label: mode === 'hidden' ? t('menu.headerShow') : t('menu.headerHide'),
        run: () =>
          this.store.commit(
            mode === 'hidden'
              ? revealHeader(this.store.root, areaId)
              : setHeader(this.store.root, areaId, 'hidden'),
          ),
      },
      {
        label: t('menu.headerFlip'),
        run: () => this.store.commit(flipHeader(this.store.root, areaId)),
      },
      null,
      { label: t('menu.toWindow'), run: () => void this.areaToWindow(areaId) },
    ];
    const sides: Array<[Side, 'menu.joinLeft' | 'menu.joinRight' | 'menu.joinUp' | 'menu.joinDown']> = [
      ['left', 'menu.joinLeft'],
      ['right', 'menu.joinRight'],
      ['up', 'menu.joinUp'],
      ['down', 'menu.joinDown'],
    ];
    const joins: MenuEntry[] = [];
    for (const [side, key] of sides) {
      const nid = neighbor(root, areaId, side);
      if (!nid) continue;
      const joined = joinAreas(root, nid, areaId);
      if (joined) joins.push({ label: t(key), run: () => this.store.commit(joined) });
    }
    if (joins.length) items.push(null, ...joins);
    openMenu(items, x, y, t('ui.menu'), this.views.get(areaId)?.el);
  }

  // ---------------- キー ----------------

  private onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      if (this.cancelOp) {
        this.cancelOp();
        this.toastEl.classList.remove('show');
        e.preventDefault();
        return;
      }
      if (this.fullscreen) {
        this.exitFullscreen();
        return;
      }
      return;
    }
    if (this.cancelOp || e.isComposing) return; // 操作中・IME変換中は何もしない

    const combo = comboFromEvent(e);
    if (!combo) return;
    const target = e.target;
    const typing =
      target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA)$/.test(target.tagName));
    // 文字入力中は、Ctrl/Alt/Meta 付きか F キーだけをショートカットとして扱う
    if (typing && !e.ctrlKey && !e.altKey && !e.metaKey && !/^f\d+$/.test(combo.split('+').pop() ?? '')) return;

    // 0) ワークスペースタブにフォーカスがある間だけ有効なスコープ。
    //    ここで先に処理することで、矢印キーがエディタや入力欄を壊さない。
    //    タブ名の編集中(contenteditable)は Alt+←/→ も文字移動に譲る。
    if (target instanceof HTMLElement && target.closest('[role="tablist"]') && !target.isContentEditable) {
      const tabBinding = this.keymap.lookup('tabs', combo);
      if (tabBinding?.command) {
        const tabCmd = getCommand(tabBinding.command);
        if (tabCmd) {
          e.preventDefault();
          void tabCmd.run(
            tabBinding.args !== undefined ? { areaId: null, args: tabBinding.args } : { areaId: null },
          );
          return;
        }
      }
    }

    // Keys forwarded from a sandboxed module iframe are untrusted input
    // (pack code can forge them): they only ever target the sending
    // module's own area — never the hovered one — and below, only that
    // module's keymap plus allowlisted host commands may run.
    const forwarded = isForwardedModuleKeyEvent(e);
    const targetAreaId =
      target instanceof HTMLElement
        ? target.closest('.area')?.getAttribute('data-area-id')
        : null;
    const areaId = forwarded ? (targetAreaId ?? null) : (this.hoveredId ?? targetAreaId ?? null);
    // 1) カーソル下エリアのエディタ固有キーマップ
    if (areaId) {
      const v = this.views.get(areaId);
      if (v?.editorId) {
        const b = this.keymap.lookup(`editor:${v.editorId}`, combo);
        if (b?.command) {
          const fn = v.inst?.commands?.[b.command];
          if (fn) {
            e.preventDefault();
            fn();
            return;
          }
        }
      }
    }
    // 2) グローバル
    const g = this.keymap.lookup('global', combo);
    if (!g?.command) return;
    if (forwarded && !FORWARDED_KEY_COMMANDS.has(g.command)) return;
    const cmd = getCommand(g.command);
    if (!cmd) return;
    if (typing && !cmd.whileTyping) return;
    if (cmd.needsArea && !areaId) return;
    e.preventDefault();
    void cmd.run(g.args !== undefined ? { areaId, args: g.args } : { areaId });
  }
}
