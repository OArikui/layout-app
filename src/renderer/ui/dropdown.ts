// Own dropdown: a trigger button plus a listbox popup in the shared overlay.
// Keyboard: Enter/Space/ArrowDown/ArrowUp open, arrows/Home/End move, type-ahead,
// Enter selects, Esc restores focus, Tab closes. ARIA follows the listbox pattern.

import { acquireKeyboardOwner, overlayRoot, releaseKeyboardOwner } from './overlay';
import type { PopupKeyHandler } from './overlay';
import { placeBelowOrAbove } from './popup-position';
import { findTypeAhead } from './type-ahead';

export interface DropdownOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface DropdownOptions {
  options: DropdownOption[];
  value?: string;
  /** Accessible name for the trigger (i18n string). */
  ariaLabel: string;
  /** Extra existing classes (e.g. `editor-select`). */
  className?: string;
  onChange?: (value: string) => void;
}

export interface Dropdown {
  readonly el: HTMLButtonElement;
  setOptions(options: DropdownOption[]): void;
  setValue(value: string): void;
  onChange(fn: (value: string) => void): void;
  isOpen(): boolean;
  destroy(): void;
}

let nextId = 0;

export function createDropdown(options: DropdownOptions): Dropdown {
  const listId = `ui-dropdown-${(nextId += 1)}`;
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = `ui-dropdown-trigger${options.className ? ` ${options.className}` : ''}`;
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', listId);
  trigger.setAttribute('aria-label', options.ariaLabel);

  let items = [...options.options];
  let value = options.value ?? items.find((o) => !o.disabled)?.value ?? '';
  let change = options.onChange;
  let popup: HTMLElement | null = null;
  let optionEls: HTMLElement[] = [];
  let active = -1;
  let typeBuffer = '';
  let typeAt = 0;
  let destroyed = false;

  const renderLabel = (): void => {
    trigger.textContent = items.find((o) => o.value === value)?.label ?? value;
  };
  renderLabel();

  const firstEnabled = (): number => items.findIndex((o) => !o.disabled);
  const lastEnabled = (): number => {
    for (let i = items.length - 1; i >= 0; i -= 1) if (!items[i]?.disabled) return i;
    return -1;
  };
  const nextEnabled = (from: number, dir: number): number => {
    if (items.length === 0) return -1;
    for (let step = 1; step <= items.length; step += 1) {
      let idx = (from + dir * step) % items.length;
      if (idx < 0) idx += items.length;
      if (!items[idx]?.disabled) return idx;
    }
    return -1;
  };

  const setActive = (idx: number): void => {
    active = idx;
    for (let i = 0; i < optionEls.length; i += 1) optionEls[i]?.classList.toggle('is-active', i === idx);
    if (popup && idx >= 0) {
      const el = optionEls[idx];
      if (el) popup.setAttribute('aria-activedescendant', el.id);
    }
  };

  const outsideDown = (e: Event): void => {
    const target = e.target;
    if (popup && target instanceof Node && (popup.contains(target) || trigger.contains(target))) return;
    close(false);
  };
  const onResize = (): void => close(false);

  const open = (initial: 'selected' | 'first' | 'last'): void => {
    if (popup || destroyed) return;
    const list = document.createElement('div');
    list.className = 'ui-dropdown-popup';
    list.id = listId;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', trigger.getAttribute('aria-label') ?? '');
    list.tabIndex = -1;
    optionEls = items.map((item, i) => {
      const el = document.createElement('div');
      el.className = 'ui-dropdown-option';
      el.id = `${listId}-opt-${i}`;
      el.dataset.value = item.value;
      el.setAttribute('role', 'option');
      el.setAttribute('aria-selected', String(item.value === value));
      if (item.disabled) el.setAttribute('aria-disabled', 'true');
      el.textContent = item.label;
      el.addEventListener('pointerdown', () => setActive(i));
      el.addEventListener('click', () => commit(i));
      list.append(el);
      return el;
    });
    overlayRoot().append(list);
    popup = list;

    const r = trigger.getBoundingClientRect();
    const size = { w: list.offsetWidth || 180, h: list.offsetHeight || items.length * 22 };
    const pos = placeBelowOrAbove(
      { x: r.left, y: r.top, h: r.height || 20 },
      size,
      { w: window.innerWidth, h: window.innerHeight },
    );
    list.style.left = `${pos.left}px`;
    list.style.top = `${pos.top}px`;
    list.classList.toggle('flip-above', pos.above);
    trigger.setAttribute('aria-expanded', 'true');

    const current = items.findIndex((o) => o.value === value && !o.disabled);
    const start = initial === 'first' ? firstEnabled() : initial === 'last' ? lastEnabled() : current >= 0 ? current : firstEnabled();
    setActive(start);
    acquireKeyboardOwner(owner);
    window.addEventListener('pointerdown', outsideDown, true);
    window.addEventListener('resize', onResize);
    list.focus();
    typeBuffer = '';
  };

  function close(restoreFocus: boolean): void {
    if (!popup) return;
    const wasOpen = popup;
    popup = null;
    optionEls = [];
    wasOpen.remove();
    trigger.setAttribute('aria-expanded', 'false');
    wasOpen.removeAttribute('aria-activedescendant');
    window.removeEventListener('pointerdown', outsideDown, true);
    window.removeEventListener('resize', onResize);
    releaseKeyboardOwner(owner);
    if (restoreFocus) trigger.focus();
  }

  function commit(idx: number): void {
    const item = items[idx];
    if (!item || item.disabled) return;
    close(true);
    if (item.value === value) return;
    value = item.value;
    renderLabel();
    change?.(value);
  }

  const onPopupKey: PopupKeyHandler = (e) => {
    if (e.key === 'Escape') {
      close(true);
      return true;
    }
    if (e.key === 'Tab') {
      // Close but keep the browser's native Tab focus movement.
      close(true);
      return false;
    }
    if (e.key === 'ArrowDown') {
      setActive(nextEnabled(active, 1));
      return true;
    }
    if (e.key === 'ArrowUp') {
      setActive(nextEnabled(active, -1));
      return true;
    }
    if (e.key === 'Home') {
      setActive(firstEnabled());
      return true;
    }
    if (e.key === 'End') {
      setActive(lastEnabled());
      return true;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      commit(active);
      return true;
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
      const now = Date.now();
      if (now - typeAt > 700) typeBuffer = '';
      typeAt = now;
      typeBuffer += e.key.toLowerCase();
      const hit = findTypeAhead(items, typeBuffer, active);
      if (hit >= 0) setActive(hit);
      return true;
    }
    return false;
  };
  const owner = { handler: onPopupKey, close: (): void => close(false) };

  const onTriggerKey = (e: KeyboardEvent): void => {
    if (e.isComposing) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      open('selected');
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      open('first');
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      open('last');
    }
  };
  const onClick = (): void => {
    if (popup) close(false);
    else open('selected');
  };
  trigger.addEventListener('keydown', onTriggerKey);
  trigger.addEventListener('click', onClick);

  return {
    el: trigger,
    setOptions(next: DropdownOption[]): void {
      close(false);
      items = [...next];
      renderLabel();
    },
    setValue(next: string): void {
      close(false);
      value = next;
      renderLabel();
    },
    onChange(fn: (value: string) => void): void {
      change = fn;
    },
    isOpen(): boolean {
      return popup !== null;
    },
    destroy(): void {
      if (destroyed) return;
      close(false);
      destroyed = true;
      trigger.removeEventListener('keydown', onTriggerKey);
      trigger.removeEventListener('click', onClick);
      trigger.remove();
    },
  };
}
