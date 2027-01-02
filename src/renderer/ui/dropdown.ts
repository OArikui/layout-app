// Own dropdown: a trigger button plus a listbox popup in the shared overlay.
// Keyboard: Enter/Space/ArrowDown/ArrowUp open, arrows/Home/End move, type-ahead,
// Enter selects, Esc restores focus, Tab closes. ARIA follows the listbox pattern;
// optional groups render non-selectable role=group headings that navigation skips.

import { acquireKeyboardOwner, overlayRoot, releaseKeyboardOwner } from './overlay';
import type { PopupKeyHandler } from './overlay';
import { placeBelowOrAbove } from './popup-position';
import { findTypeAhead } from './type-ahead';

export interface DropdownOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface DropdownGroup {
  /** Localized non-selectable group heading. */
  label: string;
  options: DropdownOption[];
}

export interface DropdownOptions {
  options?: DropdownOption[];
  /** When present, options are rendered under group headings instead of flat. */
  groups?: DropdownGroup[];
  value?: string;
  /** Accessible name for the trigger (i18n string). */
  ariaLabel: string;
  /** Extra existing classes (e.g. `editor-select`). */
  className?: string;
  onChange?: (value: string) => void;
}

export interface Dropdown {
  readonly el: HTMLButtonElement;
  /** Replace options. Passing `groups` switches to grouped rendering; omitting it is flat. */
  setOptions(options: DropdownOption[], groups?: DropdownGroup[]): void;
  setValue(value: string): void;
  /**
   * Overrides only the trigger text (area unique names, v0.5.0); option
   * labels stay plain. Null clears. Survives setOptions/setValue.
   */
  setDisplayLabel(label: string | null): void;
  onChange(fn: (value: string) => void): void;
  isOpen(): boolean;
  destroy(): void;
}

interface DropdownEntry {
  label: string;
  disabled: boolean;
  header: boolean;
  /** Index into the flat selectable-option array; -1 for a header. */
  optionIndex: number;
}

interface DropdownModel {
  options: DropdownOption[];
  entries: DropdownEntry[];
}

function flatModel(options: DropdownOption[]): DropdownModel {
  const entries: DropdownEntry[] = options.map((option, optionIndex) => ({
    label: option.label,
    disabled: option.disabled === true,
    header: false,
    optionIndex,
  }));
  return { options: [...options], entries };
}

function groupedModel(groups: ReadonlyArray<DropdownGroup>): DropdownModel {
  const options: DropdownOption[] = [];
  const entries: DropdownEntry[] = [];
  for (const group of groups) {
    if (group.options.length === 0) continue;
    entries.push({ label: group.label, disabled: true, header: true, optionIndex: -1 });
    for (const option of group.options) {
      const optionIndex = options.length;
      options.push(option);
      entries.push({
        label: option.label,
        disabled: option.disabled === true,
        header: false,
        optionIndex,
      });
    }
  }
  return { options, entries };
}

function modelFor(
  options: ReadonlyArray<DropdownOption> | undefined,
  groups: ReadonlyArray<DropdownGroup> | undefined,
): DropdownModel {
  return groups !== undefined ? groupedModel(groups) : flatModel(options ? [...options] : []);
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

  let model = modelFor(options.options, options.groups);
  let value = options.value ?? model.options.find((o) => !o.disabled)?.value ?? '';
  let change = options.onChange;
  let popup: HTMLElement | null = null;
  let optionEls: HTMLElement[] = [];
  let active = -1;
  let typeBuffer = '';
  let typeAt = 0;
  let destroyed = false;
  let displayLabel: string | null = null;

  const renderLabel = (): void => {
    trigger.textContent =
      displayLabel ?? model.options.find((o) => o.value === value)?.label ?? value;
  };
  renderLabel();

  const firstEnabled = (): number => model.options.findIndex((o) => !o.disabled);
  const lastEnabled = (): number => {
    for (let i = model.options.length - 1; i >= 0; i -= 1) {
      if (!model.options[i]?.disabled) return i;
    }
    return -1;
  };
  const nextEnabled = (from: number, dir: number): number => {
    const count = model.options.length;
    if (count === 0) return -1;
    for (let step = 1; step <= count; step += 1) {
      let idx = (from + dir * step) % count;
      if (idx < 0) idx += count;
      if (!model.options[idx]?.disabled) return idx;
    }
    return -1;
  };

  const setActive = (idx: number): void => {
    active = idx;
    for (let i = 0; i < optionEls.length; i += 1) optionEls[i]?.classList.toggle('is-active', i === idx);
    if (popup) {
      const el = idx >= 0 ? optionEls[idx] : undefined;
      if (el) popup.setAttribute('aria-activedescendant', el.id);
      else popup.removeAttribute('aria-activedescendant');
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

    const els: HTMLElement[] = [];
    let currentGroup: HTMLElement = list;
    let groupIndex = 0;
    for (const entry of model.entries) {
      if (entry.header) {
        const group = document.createElement('div');
        group.className = 'ui-dropdown-group';
        group.setAttribute('role', 'group');
        const headerId = `${listId}-group-${groupIndex}`;
        groupIndex += 1;
        group.setAttribute('aria-labelledby', headerId);
        const heading = document.createElement('div');
        heading.className = 'ui-dropdown-group-label';
        heading.id = headerId;
        heading.textContent = entry.label;
        group.append(heading);
        list.append(group);
        currentGroup = group;
        continue;
      }
      const item = model.options[entry.optionIndex];
      if (!item) continue;
      const optionIndex = entry.optionIndex;
      const el = document.createElement('div');
      el.className = 'ui-dropdown-option';
      el.id = `${listId}-opt-${optionIndex}`;
      el.dataset.value = item.value;
      el.setAttribute('role', 'option');
      el.setAttribute('aria-selected', String(item.value === value));
      if (item.disabled) el.setAttribute('aria-disabled', 'true');
      el.textContent = item.label;
      el.addEventListener('pointerdown', () => setActive(optionIndex));
      el.addEventListener('click', () => commit(optionIndex));
      currentGroup.append(el);
      els[optionIndex] = el;
    }
    optionEls = els;
    overlayRoot().append(list);
    popup = list;

    const r = trigger.getBoundingClientRect();
    const size = { w: list.offsetWidth || 180, h: list.offsetHeight || model.entries.length * 22 };
    const pos = placeBelowOrAbove(
      { x: r.left, y: r.top, h: r.height || 20 },
      size,
      { w: window.innerWidth, h: window.innerHeight },
    );
    list.style.left = `${pos.left}px`;
    list.style.top = `${pos.top}px`;
    list.classList.toggle('flip-above', pos.above);
    trigger.setAttribute('aria-expanded', 'true');

    const current = model.options.findIndex((o) => o.value === value && !o.disabled);
    const start =
      initial === 'first'
        ? firstEnabled()
        : initial === 'last'
          ? lastEnabled()
          : current >= 0
            ? current
            : firstEnabled();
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
    const item = model.options[idx];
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
      const activeEntry = model.entries.findIndex(
        (entry) => !entry.header && entry.optionIndex === active,
      );
      const hit = findTypeAhead(model.entries, typeBuffer, activeEntry);
      const hitOption = hit >= 0 ? (model.entries[hit]?.optionIndex ?? -1) : -1;
      if (hitOption >= 0) setActive(hitOption);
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
    setOptions(next: DropdownOption[], groups?: DropdownGroup[]): void {
      close(false);
      model = modelFor(next, groups);
      renderLabel();
    },
    setDisplayLabel(label: string | null): void {
      displayLabel = label;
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
