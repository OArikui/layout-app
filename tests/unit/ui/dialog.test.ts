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
});
