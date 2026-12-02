// Own context menu: role=menu/menuitem, separators, keyboard ownership while open.
// Closes on outside pointerdown, window blur, resize, Escape and when an item runs.

import { acquireKeyboardOwner, overlayRoot, releaseKeyboardOwner } from './overlay';
import type { PopupKeyHandler } from './overlay';
import { captureFocusArea, restoreFocus as restoreOverlayFocus } from './focus-restore';
import { clampToViewport } from './popup-position';
import { findTypeAhead } from './type-ahead';

export interface MenuItem {
  label: string;
  run: () => void;
  disabled?: boolean;
  shortcutHint?: string;
}

/** null = separator. */
export type MenuEntry = MenuItem | null;

export interface MenuInstance {
  readonly el: HTMLElement;
  isOpen(): boolean;
  destroy(): void;
}

let nextMenuId = 0;

export function openMenu(
  entries: MenuEntry[],
  x: number,
  y: number,
  ariaLabel?: string,
  focusArea?: HTMLElement | null,
): MenuInstance {
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const previousArea = focusArea ?? captureFocusArea(previousFocus);
  const menu = document.createElement('div');
  menu.id = `ui-menu-${(nextMenuId += 1)}`;
  menu.className = 'ui-menu menu';
  menu.setAttribute('role', 'menu');
  menu.tabIndex = -1;
  if (ariaLabel !== undefined) menu.setAttribute('aria-label', ariaLabel);

  const itemEls: Array<HTMLElement | undefined> = [];
  const enabled: number[] = [];
  let active = -1;
  let typeBuffer = '';
  let typeAt = 0;
  let open = true;
  let destroyed = false;

  const setActive = (idx: number): void => {
    active = idx;
    for (let i = 0; i < itemEls.length; i += 1) itemEls[i]?.classList.toggle('is-active', i === idx);
    const el = itemEls[idx];
    if (idx >= 0 && el) menu.setAttribute('aria-activedescendant', el.id);
    else menu.removeAttribute('aria-activedescendant');
  };

  const run = (idx: number): void => {
    const item = entries[idx];
    if (!item || item.disabled) return;
    close(true);
    item.run();
  };

  entries.forEach((entry, idx) => {
    if (!entry) {
      const sep = document.createElement('div');
      sep.className = 'ui-menu-sep menu-sep';
      sep.setAttribute('role', 'separator');
      menu.append(sep);
      return;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = `${menu.id}-item-${idx}`;
    btn.className = 'ui-menu-item';
    btn.setAttribute('role', 'menuitem');
    btn.setAttribute('aria-disabled', String(entry.disabled ?? false));
    btn.tabIndex = -1;
    const label = document.createElement('span');
    label.className = 'ui-menu-label';
    label.textContent = entry.label;
    btn.append(label);
    if (entry.shortcutHint !== undefined) {
      const hint = document.createElement('span');
      hint.className = 'ui-menu-hint';
      hint.textContent = entry.shortcutHint;
      btn.append(hint);
    }
    btn.addEventListener('pointerenter', () => {
      if (!entry.disabled) setActive(idx);
    });
    btn.addEventListener('click', () => run(idx));
    menu.append(btn);
    itemEls[idx] = btn;
    if (!entry.disabled) enabled.push(idx);
  });

  overlayRoot().append(menu);
  const size = { w: menu.offsetWidth || 220, h: menu.offsetHeight || entries.length * 22 };
  const pos = clampToViewport(x, y, size, { w: window.innerWidth, h: window.innerHeight });
  menu.style.left = `${pos.left}px`;
  menu.style.top = `${pos.top}px`;

  const outsideDown = (e: Event): void => {
    const target = e.target;
    if (target instanceof Node && menu.contains(target)) return;
    close(false); // the user clicked elsewhere: do not steal that new focus
  };
  const onResize = (): void => close(false);
  const onBlur = (): void => close(false);

  function close(restoreFocus: boolean): void {
    if (!open) return;
    open = false;
    menu.remove();
    window.removeEventListener('pointerdown', outsideDown, true);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('blur', onBlur);
    releaseKeyboardOwner(owner);
    if (restoreFocus) restoreOverlayFocus(previousFocus, { area: previousArea, root: document.getElementById('screen') });
  }

  const move = (dir: number, edge: 'first' | 'last' | null): void => {
    if (enabled.length === 0) return;
    if (edge) setActive(edge === 'first' ? enabled[0] ?? -1 : enabled[enabled.length - 1] ?? -1);
    else {
      const at = enabled.indexOf(active);
      const step = at < 0 ? (dir > 0 ? 0 : enabled.length - 1) : (at + dir + enabled.length) % enabled.length;
      setActive(enabled[step] ?? -1);
    }
  };

  const onPopupKey: PopupKeyHandler = (e) => {
    if (e.key === 'Escape') {
      close(true);
      return true;
    }
    if (e.key === 'Tab') {
      close(true);
      return false;
    }
    if (e.key === 'ArrowDown') {
      move(1, null);
      return true;
    }
    if (e.key === 'ArrowUp') {
      move(-1, null);
      return true;
    }
    if (e.key === 'Home') {
      move(0, 'first');
      return true;
    }
    if (e.key === 'End') {
      move(0, 'last');
      return true;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      run(active);
      return true;
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
      const now = Date.now();
      if (now - typeAt > 700) typeBuffer = '';
      typeAt = now;
      typeBuffer += e.key.toLowerCase();
      const search = entries.map((entry, i) => ({ label: entry?.label ?? '', disabled: entry ? !!entry.disabled : true, index: i }));
      const found = findTypeAhead(search, typeBuffer, active);
      if (found >= 0) setActive(search[found]?.index ?? -1);
      return true;
    }
    return false;
  };
  const owner = { handler: onPopupKey, close: (): void => close(false) };

  acquireKeyboardOwner(owner);
  window.addEventListener('pointerdown', outsideDown, true);
  window.addEventListener('resize', onResize);
  window.addEventListener('blur', onBlur);
  move(1, 'first');
  menu.focus();

  return {
    el: menu,
    isOpen(): boolean {
      return open;
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      close(false);
    },
  };
}
