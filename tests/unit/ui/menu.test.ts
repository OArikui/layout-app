// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openMenu } from '../../../src/renderer/ui/menu';
import { overlayRoot } from '../../../src/renderer/ui/overlay';
import type { MenuInstance } from '../../../src/renderer/ui/menu';
import { keyEvent, pointerEvent } from './helpers';

const runFirst = vi.fn();
const runLast = vi.fn();
const entries = [
  { label: 'Split', run: runFirst, shortcutHint: 'Ctrl+1' },
  null,
  { label: 'Unavailable', run: vi.fn(), disabled: true },
  { label: 'Swap', run: runLast },
];

function mount(x = 40, y = 40): MenuInstance {
  return openMenu(entries, x, y, 'Area menu');
}

describe('Menu widget', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    runFirst.mockClear();
    runLast.mockClear();
  });

  it('renders role=menu/menuitem, separators, hints and disabled items', () => {
    const m = mount();
    expect(m.el.getAttribute('role')).toBe('menu');
    expect(m.el.getAttribute('aria-label')).toBe('Area menu');
    const items = [...m.el.querySelectorAll('[role="menuitem"]')] as HTMLElement[];
    expect(items.length).toBe(3);
    expect(items[0]?.textContent).toBe('SplitCtrl+1');
    expect(items[0]?.getAttribute('aria-disabled')).toBe('false');
    expect(items[1]?.getAttribute('aria-disabled')).toBe('true');
    expect(m.el.querySelectorAll('[role="separator"]').length).toBe(1);
    expect(m.el.getAttribute('aria-activedescendant')).toBe(items[0]?.id);
    m.destroy();
  });

  it('moves with arrows/Home/End, skips disabled items and keeps hover in sync', () => {
    const m = mount();
    const active = (): string | null => m.el.getAttribute('aria-activedescendant');
    const items = [...m.el.querySelectorAll('[role="menuitem"]')] as HTMLElement[];
    expect(active()).toBe(items[0]?.id);
    window.dispatchEvent(keyEvent('ArrowDown'));
    expect(active()).toBe(items[2]?.id); // disabled item skipped
    window.dispatchEvent(keyEvent('ArrowDown'));
    expect(active()).toBe(items[0]?.id); // wraps
    window.dispatchEvent(keyEvent('ArrowUp'));
    expect(active()).toBe(items[2]?.id);
    window.dispatchEvent(keyEvent('Home'));
    expect(active()).toBe(items[0]?.id);
    window.dispatchEvent(keyEvent('End'));
    expect(active()).toBe(items[2]?.id);
    pointerEvent('pointerenter', items[0] as HTMLElement);
    expect(active()).toBe(items[0]?.id);
    window.dispatchEvent(keyEvent('ArrowDown'));
    expect(active()).toBe(items[2]?.id); // navigation continues from hovered item
    m.destroy();
  });

  it('supports first-letter type-ahead and runs the highlighted item with Enter/Space', () => {
    const m = mount();
    window.dispatchEvent(keyEvent('s'));
    expect(m.el.getAttribute('aria-activedescendant')).toContain('-item-3');
    window.dispatchEvent(keyEvent('Enter'));
    expect(runLast).toHaveBeenCalledTimes(1);
    expect(m.isOpen()).toBe(false);

    const second = mount();
    window.dispatchEvent(keyEvent(' '));
    expect(runFirst).toHaveBeenCalledTimes(1);
    expect(second.isOpen()).toBe(false);
  });

  it('Escape closes, Tab closes and the popup owns the keyboard', () => {
    const trigger = document.createElement('button');
    document.body.append(trigger);
    trigger.focus();
    const m = mount();
    const blocked = vi.fn();
    window.addEventListener('keydown', blocked);
    window.dispatchEvent(keyEvent('Escape'));
    expect(m.isOpen()).toBe(false);
    expect(document.activeElement).toBe(trigger);
    expect(blocked).not.toHaveBeenCalled();

    const second = mount();
    window.dispatchEvent(keyEvent('Tab'));
    expect(second.isOpen()).toBe(false);
    window.removeEventListener('keydown', blocked);
  });

  it('closes on outside pointerdown, blur and resize; clamps to the viewport', () => {
    const m = mount(window.innerWidth - 10, window.innerHeight - 10);
    const left = Number.parseFloat(m.el.style.left);
    const top = Number.parseFloat(m.el.style.top);
    expect(left + 220).toBeLessThanOrEqual(window.innerWidth);
    expect(top + 88).toBeLessThanOrEqual(window.innerHeight);
    pointerEvent('pointerdown', document.body);
    expect(m.isOpen()).toBe(false);

    const second = mount();
    window.dispatchEvent(new Event('blur'));
    expect(second.isOpen()).toBe(false);
    const third = mount();
    window.dispatchEvent(new Event('resize'));
    expect(third.isOpen()).toBe(false);
  });

  it('destroy removes DOM and listeners with no overlay leak after repeated opens', () => {
    const overlay = overlayRoot();
    for (let i = 0; i < 10; i += 1) {
      const m = mount();
      expect(overlay.children.length).toBe(1);
      m.destroy();
      expect(overlay.children.length).toBe(0);
      window.dispatchEvent(keyEvent('Escape')); // released owner must not throw
    }
  });

  it('restores focus to the area when the remembered trigger was removed or hidden', () => {
    const area = document.createElement('div');
    area.className = 'area';
    area.dataset.areaId = 'a1';
    area.tabIndex = -1;
    document.body.append(area);

    const trigger = document.createElement('button');
    area.append(trigger);
    trigger.focus();
    const removed = mount();
    trigger.remove();
    window.dispatchEvent(keyEvent('Escape'));
    expect(removed.isOpen()).toBe(false);
    expect(document.activeElement).toBe(area);

    const hiddenTrigger = document.createElement('button');
    area.append(hiddenTrigger);
    hiddenTrigger.focus();
    const hidden = mount();
    hiddenTrigger.style.display = 'none';
    window.dispatchEvent(keyEvent('Escape'));
    expect(hidden.isOpen()).toBe(false);
    expect(document.activeElement).toBe(area);
  });

  it('falls back to #screen when the remembered element and its area are gone', () => {
    const screen = document.createElement('div');
    screen.id = 'screen';
    screen.tabIndex = -1;
    document.body.append(screen);

    const area = document.createElement('div');
    area.className = 'area';
    area.dataset.areaId = 'a1';
    area.tabIndex = -1;
    const trigger = document.createElement('button');
    area.append(trigger);
    document.body.append(area);
    trigger.focus();

    const m = mount();
    area.remove();
    window.dispatchEvent(keyEvent('Escape'));
    expect(m.isOpen()).toBe(false);
    expect(document.activeElement).toBe(screen);
  });
});
