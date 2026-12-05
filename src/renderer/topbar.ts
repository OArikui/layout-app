// 上部バー:ワークスペースのタブ / 元に戻す / 初期化 / 言語
//
// Tabs are a real tablist: roving tabindex, arrow-key focus movement and Alt+Arrow reordering
// (commands in the `tabs` keymap scope, so keymap.json can override them). Right-click / Shift+F10
// opens a workspace menu. Pointer dragging reorders without HTML5 draggable (which breaks IME and
// focus handling in Electron). A drag commits exactly one store change (one undo step).
import { registerCommand } from './commands';
import { showLayoutDialog } from './dialog';
import { showSettingsDialog } from './settings';
import type { HostAPI } from '../shared/host';
import { getLang, onLangChange, setLang, t } from './i18n';
import type { Store } from './layout/store';
import type { Lang } from './layout/types';
import { createButton } from './ui/button';
import type { ButtonWidget } from './ui/button';
import { showConfirm } from './ui/confirm';
import { createDropdown } from './ui/dropdown';
import { openMenu } from './ui/menu';
import type { MenuEntry } from './ui/menu';

const DRAG_THRESHOLD = 4;
const AUTOSCROLL_EDGE = 24;
const AUTOSCROLL_STEP = 10;

export function mountTopbar(
  host: HTMLElement,
  store: Store,
  appHost: HostAPI,
  onLang: () => void,
): void {
  let resetArmed = false;
  let resetTimer: number | undefined;
  let widgets: Array<{ destroy: () => void }> = [];
  let focusedWsId: string | null = null;
  let renaming: { id: string; original: string } | null = null;
  let suppressClickUntil = 0;

  host.textContent = '';
  const title = document.createElement('span');
  title.className = 'app-title';
  const tabs = document.createElement('div');
  tabs.className = 'tabs';
  tabs.setAttribute('role', 'tablist');
  const toolbar = document.createElement('div');
  toolbar.className = 'topbar-actions';
  host.append(title, tabs, toolbar);

  // The strip is horizontally scrollable; a plain wheel scrolls it sideways when tabs overflow.
  tabs.addEventListener(
    'wheel',
    (e) => {
      if (tabs.scrollWidth <= tabs.clientWidth) return;
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      e.preventDefault();
      tabs.scrollLeft += e.deltaY;
    },
    { passive: false },
  );

  // A completed drag must not turn into a click on the (possibly rebuilt) tab.
  tabs.addEventListener(
    'click',
    (e) => {
      if (Date.now() >= suppressClickUntil) return;
      e.preventDefault();
      e.stopPropagation();
    },
    true,
  );

  const tabEls = (): HTMLElement[] => [...tabs.querySelectorAll<HTMLElement>('[role="tab"]')];
  const tabFor = (id: string): HTMLElement | null =>
    tabEls().find((el) => el.dataset.wsId === id) ?? null;
  const wsIndex = (id: string): number => store.state.workspaces.findIndex((w) => w.id === id);

  const focusedTab = (): HTMLElement | null => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) {
      const tab = active.closest<HTMLElement>('[role="tab"]');
      if (tab && tabs.contains(tab)) return tab;
    }
    return focusedWsId ? tabFor(focusedWsId) : null;
  };

  const setRoving = (id: string): void => {
    for (const el of tabEls()) el.tabIndex = el.dataset.wsId === id ? 0 : -1;
  };

  const focusTab = (id: string): void => {
    focusedWsId = id;
    const el = tabFor(id);
    if (!el) return;
    setRoving(id);
    el.focus();
  };

  tabs.addEventListener('focusin', (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    const tab = target.closest<HTMLElement>('[role="tab"]');
    const id = tab?.dataset.wsId;
    if (!id) return;
    focusedWsId = id;
    setRoving(id);
  });

  // ---------------- rename (shared by double click and the context menu) ----------------

  const startRename = (id: string): void => {
    const ws = store.state.workspaces.find((w) => w.id === id);
    const tab = tabFor(id);
    if (!ws || !tab || renaming) return;
    renaming = { id, original: ws.name };
    tab.contentEditable = 'true';
    tab.classList.add('is-renaming');
    tab.focus();
    setRoving(id);
    const range = document.createRange();
    range.selectNodeContents(tab);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    const finish = (commit: boolean): void => {
      if (!renaming || renaming.id !== id) return;
      renaming = null;
      tab.contentEditable = 'false';
      tab.classList.remove('is-renaming');
      const next = (tab.textContent ?? '').trim();
      // Empty names are rejected: restore the previous name instead.
      if (!commit || !next) {
        tab.textContent = ws.name;
        focusTab(id);
        return;
      }
      if (next !== ws.name) store.renameWorkspace(id, next);
      else tab.textContent = ws.name;
      focusTab(id);
    };

    tab.addEventListener('keydown', (e) => {
      // Enter during IME composition commits the composition, not the rename.
      if (e.isComposing) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        finish(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      }
    });
    tab.addEventListener('blur', () => finish(true), { once: true });
  };

  // ---------------- workspace operations ----------------

  const moveWorkspaceBy = (id: string, delta: number): void => {
    const idx = wsIndex(id);
    if (idx < 0) return;
    const to = idx + delta;
    if (to < 0 || to >= store.state.workspaces.length) return;
    focusedWsId = id;
    if (store.moveWorkspace(id, to)) focusTab(id);
  };

  const focusRelative = (delta: number): void => {
    const list = store.state.workspaces;
    if (list.length === 0) return;
    const current = focusedWsId ?? store.state.activeId;
    let idx = list.findIndex((w) => w.id === current);
    if (idx < 0) idx = 0;
    const next = list[(idx + delta + list.length) % list.length];
    if (next) focusTab(next.id);
  };

  const addWorkspace = (): void => {
    store.addWorkspace();
    focusTab(store.state.activeId);
  };

  const confirmDelete = async (id: string): Promise<void> => {
    const ws = store.state.workspaces.find((w) => w.id === id);
    if (!ws) return;
    const ok = await showConfirm({
      title: t('tab.deleteTitle'),
      message: `${ws.name}\n${t('tab.deleteMessage')}`,
      confirmLabel: t('tab.deleteConfirm'),
      cancelLabel: t('tab.cancel'),
      danger: true,
    });
    if (!ok) return;
    store.deleteWorkspace(id);
    focusTab(store.state.activeId);
  };

  const duplicateWorkspace = (id: string): void => {
    const source = store.state.workspaces.find((w) => w.id === id);
    if (!source) return;
    const newId = store.duplicateWorkspace(id, `${source.name}${t('tab.copySuffix')}`);
    if (newId) focusTab(newId);
  };

  const showTabMenu = (id: string, x: number, y: number, anchor: HTMLElement | null): void => {
    const idx = wsIndex(id);
    const count = store.state.workspaces.length;
    if (idx < 0) return;
    const items: MenuEntry[] = [
      { label: t('tab.rename'), run: () => startRename(id) },
      { label: t('tab.duplicate'), run: () => duplicateWorkspace(id) },
      null,
      { label: t('tab.moveLeft'), disabled: idx <= 0, run: () => moveWorkspaceBy(id, -1) },
      {
        label: t('tab.moveRight'),
        disabled: idx >= count - 1,
        run: () => moveWorkspaceBy(id, 1),
      },
      null,
      {
        label: t('tab.delete'),
        disabled: count <= 1,
        run: () => void confirmDelete(id),
      },
      null,
      { label: t('tab.new'), run: addWorkspace },
    ];
    openMenu(items, x, y, t('tab.menu'), anchor ?? tabs);
  };

  const showNewWorkspaceMenu = (x: number, y: number): void => {
    openMenu([{ label: t('tab.new'), run: addWorkspace }], x, y, t('tab.menu'), tabs);
  };

  // Empty part of the strip (and the + button) only offers "New workspace".
  tabs.addEventListener('contextmenu', (e) => {
    const target = e.target;
    if (target instanceof HTMLElement && target.closest('[role="tab"]')) return;
    e.preventDefault();
    showNewWorkspaceMenu(e.clientX, e.clientY);
  });

  // ---------------- pointer drag reordering ----------------

  const swallowNextClick = (): void => {
    const stop = (e: Event): void => {
      e.preventDefault();
      e.stopPropagation();
      window.removeEventListener('click', stop, true);
    };
    window.addEventListener('click', stop, true);
    window.setTimeout(() => window.removeEventListener('click', stop, true), 400);
  };

  const startTabDrag = (id: string, tab: HTMLElement, ev: PointerEvent): void => {
    if (ev.button !== 0 || renaming) return;
    const startX = ev.clientX;
    const startY = ev.clientY;
    let active = false;
    let cancelled = false;
    let dropIndex = -1;
    let ghost: HTMLElement | null = null;
    let indicator: HTMLElement | null = null;
    let lastX = startX;
    let scrollRaf = 0;

    const autoScroll = (): boolean => {
      if (tabs.scrollWidth <= tabs.clientWidth) return false;
      const r = tabs.getBoundingClientRect();
      if (lastX < r.left + AUTOSCROLL_EDGE) {
        tabs.scrollLeft -= AUTOSCROLL_STEP;
        return true;
      }
      if (lastX > r.right - AUTOSCROLL_EDGE) {
        tabs.scrollLeft += AUTOSCROLL_STEP;
        return true;
      }
      return false;
    };

    const tick = (): void => {
      if (!active) return;
      if (autoScroll()) updateIndicator(dropIndex);
      scrollRaf = window.requestAnimationFrame(tick);
    };

    const tabRects = (): Array<{ el: HTMLElement; left: number; right: number }> =>
      tabEls().map((el) => {
        const r = el.getBoundingClientRect();
        return { el, left: r.left, right: r.right };
      });

    const computeDrop = (x: number): number => {
      const rects = tabRects();
      for (let i = 0; i < rects.length; i += 1) {
        const r = rects[i]!;
        if (x < r.left + (r.right - r.left) / 2) return i;
      }
      return rects.length;
    };

    const updateIndicator = (idx: number): void => {
      if (!indicator) return;
      const rects = tabRects();
      const tabsRect = tabs.getBoundingClientRect();
      if (rects.length === 0) {
        indicator.style.display = 'none';
        return;
      }
      indicator.style.display = '';
      const clamped = Math.max(0, Math.min(idx, rects.length));
      const edge =
        clamped >= rects.length
          ? (rects[rects.length - 1]?.right ?? tabsRect.left)
          : (rects[clamped]?.left ?? tabsRect.right);
      indicator.style.left = `${Math.round(edge - tabsRect.left + tabs.scrollLeft)}px`;
    };

    const cleanup = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', cancel);
      document.documentElement.removeEventListener('pointerleave', cancel);
      window.cancelAnimationFrame(scrollRaf);
      tab.classList.remove('is-dragging');
      document.body.classList.remove('tab-dragging');
      ghost?.remove();
      ghost = null;
      indicator?.remove();
      indicator = null;
      try {
        tab.releasePointerCapture(ev.pointerId);
      } catch {
        /* capture may not have been taken (jsdom) */
      }
    };

    const cancel = (): void => {
      // Releasing after Escape/window-leave must not turn into a tab click.
      if (active) {
        suppressClickUntil = Date.now() + 350;
        swallowNextClick();
      }
      cancelled = true;
      cleanup();
    };

    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      cancel();
    };

    const begin = (): void => {
      active = true;
      document.body.classList.add('tab-dragging');
      tab.classList.add('is-dragging');
      ghost = document.createElement('div');
      ghost.className = 'tab-drag-ghost';
      ghost.textContent = tab.textContent ?? '';
      document.body.append(ghost);
      indicator = document.createElement('div');
      indicator.className = 'tab-drop';
      tabs.append(indicator);
      window.addEventListener('keydown', onKey, true);
      window.addEventListener('blur', cancel);
      document.documentElement.addEventListener('pointerleave', cancel);
      scrollRaf = window.requestAnimationFrame(tick);
    };

    const move = (e: PointerEvent): void => {
      lastX = e.clientX;
      if (!active) {
        if (Math.hypot(e.clientX - startX, e.clientY - startY) < DRAG_THRESHOLD) return;
        begin();
      }
      e.preventDefault();
      if (ghost) {
        ghost.style.left = `${e.clientX + 10}px`;
        ghost.style.top = `${e.clientY + 10}px`;
      }
      autoScroll();
      dropIndex = computeDrop(e.clientX);
      updateIndicator(dropIndex);
    };

    const up = (): void => {
      const wasActive = active;
      const from = wsIndex(id);
      const insert = dropIndex;
      cleanup();
      if (!wasActive || cancelled) return;
      suppressClickUntil = Date.now() + 350;
      swallowNextClick();
      if (insert < 0 || from < 0) return;
      let to = insert;
      if (to > from) to -= 1; // insertion index -> final index after removing the dragged tab
      if (to === from) return;
      focusedWsId = id;
      store.moveWorkspace(id, to);
      focusTab(id);
    };

    try {
      tab.setPointerCapture(ev.pointerId);
    } catch {
      /* jsdom */
    }
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
  };

  // ---------------- keyboard commands (scope `tabs`) ----------------

  registerCommand({ id: 'workspace.tabFocusPrev', run: () => focusRelative(-1) });
  registerCommand({ id: 'workspace.tabFocusNext', run: () => focusRelative(1) });
  registerCommand({
    id: 'workspace.tabMoveLeft',
    run: () => {
      const tab = focusedTab();
      if (tab?.dataset.wsId) moveWorkspaceBy(tab.dataset.wsId, -1);
    },
  });
  registerCommand({
    id: 'workspace.tabMoveRight',
    run: () => {
      const tab = focusedTab();
      if (tab?.dataset.wsId) moveWorkspaceBy(tab.dataset.wsId, 1);
    },
  });
  registerCommand({
    id: 'workspace.tabMenu',
    run: () => {
      const tab = focusedTab();
      if (!tab?.dataset.wsId) return;
      const r = tab.getBoundingClientRect();
      showTabMenu(tab.dataset.wsId, r.left, r.bottom, tab);
    },
  });

  // ---------------- drawing ----------------

  const draw = (): void => {
    for (const w of widgets) w.destroy();
    widgets = [];
    renaming = null; // the inline editor belongs to the old DOM
    title.textContent = t('app.title');
    tabs.setAttribute('aria-label', t('tab.list'));
    tabs.textContent = '';
    toolbar.textContent = '';

    const list = store.state.workspaces;
    if (!focusedWsId || !list.some((w) => w.id === focusedWsId)) focusedWsId = store.state.activeId;

    for (const ws of list) {
      const active = ws.id === store.state.activeId;
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = `tab${active ? ' active' : ''}`;
      tab.dataset.wsId = ws.id;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = ws.id === focusedWsId ? 0 : -1;
      tab.textContent = ws.name;
      tab.addEventListener('click', () => {
        if (Date.now() < suppressClickUntil) return;
        focusedWsId = ws.id;
        const changed = ws.id !== store.state.activeId;
        store.switchWorkspace(ws.id);
        if (changed) focusTab(ws.id);
      });
      tab.addEventListener('dblclick', () => startRename(ws.id));
      tab.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        focusedWsId = ws.id;
        setRoving(ws.id);
        showTabMenu(ws.id, e.clientX, e.clientY, tab);
      });
      tab.addEventListener('pointerdown', (e) => startTabDrag(ws.id, tab, e));
      tabs.append(tab);
    }

    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'tab add';
    add.textContent = '+';
    add.title = t('tab.add');
    add.setAttribute('aria-label', t('tab.add'));
    add.addEventListener('click', () => {
      if (Date.now() < suppressClickUntil) return;
      addWorkspace();
    });
    tabs.append(add);

    const mk = (label: string, enabled: boolean, run: () => void): ButtonWidget => {
      const b = createButton({ label, className: 'btn', disabled: !enabled, onClick: run });
      widgets.push(b);
      return b;
    };
    toolbar.append(mk(t('btn.layout'), true, () => void showLayoutDialog(appHost, store)).el);
    toolbar.append(mk(`⚙ ${t('btn.settings')}`, true, () => void showSettingsDialog(appHost)).el);
    toolbar.append(
      mk(`↶ ${t('btn.undo')}`, store.canUndo, () => store.undo()).el,
      mk(`↷ ${t('btn.redo')}`, store.canRedo, () => store.redo()).el,
    );

    const reset = mk(resetArmed ? t('btn.resetConfirm') : t('btn.reset'), true, () => {
      if (!resetArmed) {
        resetArmed = true;
        resetTimer = window.setTimeout(() => {
          resetArmed = false;
          draw();
        }, 3000);
        draw();
      } else {
        window.clearTimeout(resetTimer);
        resetArmed = false;
        store.reset();
      }
    });
    toolbar.append(reset.el);

    const langSelect = createDropdown({
      options: [
        { value: 'ja', label: t('lang.ja') },
        { value: 'en', label: t('lang.en') },
      ],
      value: getLang(),
      ariaLabel: t('ui.languageSelect'),
      className: 'lang-select',
      onChange: (value) => {
        if (value !== 'ja' && value !== 'en') return;
        const lang: Lang = value;
        setLang(lang);
        store.setLang(lang);
      },
    });
    widgets.push(langSelect);
    toolbar.append(langSelect.el);
  };

  store.subscribe(draw);
  onLangChange(() => {
    draw();
    onLang();
  });
  draw();
}
