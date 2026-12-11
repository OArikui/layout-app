// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDropdown } from '../../../src/renderer/ui/dropdown';
import type { Dropdown } from '../../../src/renderer/ui/dropdown';
import { overlayRoot } from '../../../src/renderer/ui/overlay';
import { keyEvent, pointerEvent } from './helpers';

const options = [
  { value: 'note', label: 'Note' },
  { value: 'disabled', label: 'Disabled editor', disabled: true },
  { value: 'clock', label: 'Clock' },
  { value: 'info', label: 'Info' },
];

function mount(onChange?: (value: string) => void): Dropdown {
  const dropdown = createDropdown({
    options,
    value: 'note',
    ariaLabel: 'Select editor',
    ...(onChange ? { onChange } : {}),
  });
  document.body.append(dropdown.el);
  return dropdown;
}

describe('Dropdown widget', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('exposes listbox ARIA on the trigger and popup', () => {
    const d = mount();
    expect(d.el.getAttribute('aria-haspopup')).toBe('listbox');
    expect(d.el.getAttribute('aria-expanded')).toBe('false');
    expect(d.el.getAttribute('aria-label')).toBe('Select editor');
    expect(d.el.textContent).toBe('Note');

    d.el.dispatchEvent(keyEvent('Enter'));
    const list = document.querySelector('[role="listbox"]') as HTMLElement;
    expect(list).not.toBeNull();
    expect(d.el.getAttribute('aria-expanded')).toBe('true');
    expect(list.getAttribute('aria-label')).toBe('Select editor');
    expect(list.querySelectorAll('[role="option"]').length).toBe(4);
    const selected = list.querySelector('[aria-selected="true"]') as HTMLElement;
    expect(selected.textContent).toBe('Note');
    expect(list.getAttribute('aria-activedescendant')).toBe(selected.id);
    expect(document.activeElement).toBe(list);
    d.destroy();
  });

  it('opens with Enter/Space/ArrowDown/ArrowUp at the right initial item', () => {
    const d = mount();
    d.el.dispatchEvent(keyEvent(' '));
    expect((document.querySelector('[role="listbox"]') as HTMLElement).getAttribute('aria-activedescendant')).toContain('-opt-0');
    window.dispatchEvent(keyEvent('Escape'));

    d.el.dispatchEvent(keyEvent('ArrowDown'));
    expect((document.querySelector('[role="listbox"]') as HTMLElement).getAttribute('aria-activedescendant')).toContain('-opt-0');
    window.dispatchEvent(keyEvent('Escape'));

    d.el.dispatchEvent(keyEvent('ArrowUp'));
    expect((document.querySelector('[role="listbox"]') as HTMLElement).getAttribute('aria-activedescendant')).toContain('-opt-3');
    window.dispatchEvent(keyEvent('Escape'));
    expect(d.isOpen()).toBe(false);
    d.destroy();
  });

  it('moves with arrows/Home/End, skips disabled items and supports type-ahead', () => {
    const d = mount();
    d.el.click();
    const active = (): string | null =>
      (document.querySelector('[role="listbox"]') as HTMLElement | null)?.getAttribute('aria-activedescendant') ?? null;
    window.dispatchEvent(keyEvent('ArrowDown'));
    expect(active()).toContain('-opt-2'); // disabled option skipped
    window.dispatchEvent(keyEvent('ArrowDown'));
    expect(active()).toContain('-opt-3');
    window.dispatchEvent(keyEvent('ArrowDown'));
    expect(active()).toContain('-opt-0'); // wraps
    window.dispatchEvent(keyEvent('ArrowUp'));
    expect(active()).toContain('-opt-3');
    window.dispatchEvent(keyEvent('Home'));
    expect(active()).toContain('-opt-0');
    window.dispatchEvent(keyEvent('End'));
    expect(active()).toContain('-opt-3');
    window.dispatchEvent(keyEvent('c'));
    expect(active()).toContain('-opt-2');
    window.dispatchEvent(keyEvent('i'));
    expect(active()).toContain('-opt-3');
    d.destroy();
  });

  it('Enter selects and fires onChange once; Esc and Tab close and restore focus', () => {
    const onChange = vi.fn();
    const d = mount(onChange);
    d.el.focus();
    d.el.dispatchEvent(keyEvent('ArrowDown'));
    window.dispatchEvent(keyEvent('ArrowDown')); // to Clock
    window.dispatchEvent(keyEvent('Enter'));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('clock');
    expect(d.el.textContent).toBe('Clock');
    expect(d.el.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(d.el);

    d.el.dispatchEvent(keyEvent('Enter'));
    window.dispatchEvent(keyEvent('Escape'));
    expect(onChange).toHaveBeenCalledTimes(1); // selecting the current value is a no-op
    expect(d.isOpen()).toBe(false);
    expect(document.activeElement).toBe(d.el);

    d.el.dispatchEvent(keyEvent('Enter'));
    const blocked = vi.fn();
    window.addEventListener('keydown', blocked);
    window.dispatchEvent(keyEvent('Tab'));
    expect(d.isOpen()).toBe(false);
    expect(blocked).not.toHaveBeenCalled(); // popup owns the keyboard in capture phase
    window.removeEventListener('keydown', blocked);
    d.destroy();
  });

  it('closes on outside pointerdown and resize, and updates options/value', () => {
    const d = mount();
    d.el.click();
    expect(d.isOpen()).toBe(true);
    pointerEvent('pointerdown', document.body);
    expect(d.isOpen()).toBe(false);
    d.el.click();
    window.dispatchEvent(new Event('resize'));
    expect(d.isOpen()).toBe(false);
    d.setOptions([{ value: 'x', label: 'X editor' }]);
    expect(d.el.textContent).toBe('note'); // stale value has no matching option
    d.setValue('x');
    expect(d.el.textContent).toBe('X editor');
    d.destroy();
  });

  it('destroy removes popup DOM, listeners and leaves no overlay nodes', () => {
    const d = mount();
    const overlay = overlayRoot();
    for (let i = 0; i < 10; i += 1) {
      d.el.click();
      expect(overlay.children.length).toBe(1);
      window.dispatchEvent(keyEvent('Escape'));
      expect(overlay.children.length).toBe(0);
    }
    d.destroy();
    expect(document.body.contains(d.el)).toBe(false);
    d.el.dispatchEvent(keyEvent('Enter')); // removed listener must not reopen
    expect(overlay.children.length).toBe(0);
  });
});
