// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { closeLayoutDialog, showLayoutDialog } from '../../../src/renderer/dialog';
import { Store } from '../../../src/renderer/layout/store';
import { createFakeHost } from '../fake-host';
import { keyEvent } from './helpers';

describe('layout dialog keyboard-only flow', () => {
  beforeEach(() => {
    closeLayoutDialog();
    document.body.innerHTML = '';
  });

  it('traps Tab, submits with Enter, ignores IME Enter, closes on Esc and restores focus', async () => {
    const trigger = document.createElement('button');
    document.body.append(trigger);
    trigger.focus();
    const save = vi.fn(async () => undefined);
    const host = createFakeHost({ save });
    const store = await Store.create(host, 'layout.main');

    await showLayoutDialog(host, store);
    const input = document.querySelector('.dlg-input input') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
    expect(document.querySelector('select')).toBeNull();

    input.value = 'my preset';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(keyEvent('Enter'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('preset.my preset', expect.any(String));

    input.value = 'ime preset';
    input.dispatchEvent(keyEvent('Enter', { isComposing: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(save).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const focusables = [...document.querySelectorAll('.dlg input, .dlg button')] as HTMLElement[];
    const last = focusables[focusables.length - 1] as HTMLElement;
    last.focus();
    last.dispatchEvent(keyEvent('Tab'));
    expect(document.activeElement).toBe(focusables[0]);

    input.dispatchEvent(keyEvent('Escape'));
    expect(document.querySelector('.dlg')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('falls back to the focused area when the remembered element was removed', async () => {
    const area = document.createElement('div');
    area.className = 'area';
    area.dataset.areaId = 'a1';
    area.tabIndex = -1;
    const trigger = document.createElement('button');
    area.append(trigger);
    document.body.append(area);
    trigger.focus();

    const host = createFakeHost();
    const store = await Store.create(host, 'layout.main');
    await showLayoutDialog(host, store);
    trigger.remove();
    closeLayoutDialog();

    expect(document.activeElement).toBe(area);
  });

  it('falls back to the focused area when the remembered element is hidden', async () => {
    const area = document.createElement('div');
    area.className = 'area';
    area.dataset.areaId = 'a1';
    area.tabIndex = -1;
    const trigger = document.createElement('button');
    area.append(trigger);
    document.body.append(area);
    trigger.focus();

    const host = createFakeHost();
    const store = await Store.create(host, 'layout.main');
    await showLayoutDialog(host, store);
    trigger.style.display = 'none';
    closeLayoutDialog();

    expect(document.activeElement).toBe(area);
  });

  it('falls back to #screen when both the remembered element and its area are gone', async () => {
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

    const host = createFakeHost();
    const store = await Store.create(host, 'layout.main');
    await showLayoutDialog(host, store);
    area.remove();
    closeLayoutDialog();

    expect(document.activeElement).toBe(screen);
  });
});
