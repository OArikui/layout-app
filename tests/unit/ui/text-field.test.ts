// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTextField } from '../../../src/renderer/ui/text-field';
import { keyEvent } from './helpers';

describe('TextField widget', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('emits onSubmit/onCancel/onInput and stops shortcuts from reaching the window', () => {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    const onInput = vi.fn();
    const f = createTextField({
      ariaLabel: 'Preset name',
      placeholder: 'Name',
      onSubmit,
      onCancel,
      onInput,
    });
    document.body.append(f.el);
    f.focus();
    f.input.value = 'my preset';
    f.input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onInput).toHaveBeenCalledWith('my preset');

    const globalKey = vi.fn();
    window.addEventListener('keydown', globalKey);
    f.input.dispatchEvent(keyEvent('Enter'));
    expect(onSubmit).toHaveBeenCalledWith('my preset');
    f.input.dispatchEvent(keyEvent('Escape'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(globalKey).not.toHaveBeenCalled();
    window.removeEventListener('keydown', globalKey);
    f.destroy();
  });

  it('ignores Enter/Escape during IME composition', () => {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    const f = createTextField({ ariaLabel: 'Name', onSubmit, onCancel });
    document.body.append(f.el);
    f.input.dispatchEvent(keyEvent('Enter', { isComposing: true }));
    expect(onSubmit).not.toHaveBeenCalled();
    f.input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    f.input.dispatchEvent(keyEvent('Escape'));
    expect(onCancel).not.toHaveBeenCalled();
    f.input.dispatchEvent(keyEvent('Enter'));
    expect(onSubmit).not.toHaveBeenCalled();
    f.input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    f.input.dispatchEvent(keyEvent('Enter'));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    f.destroy();
  });

  it('commits on blur and steps with ArrowUp/ArrowDown, ignoring IME composition', () => {
    const onBlur = vi.fn();
    const onStep = vi.fn();
    const f = createTextField({ ariaLabel: 'Size', value: '12', onBlur, onStep });
    document.body.append(f.el);
    f.focus();
    f.input.value = '2';
    const globalKey = vi.fn();
    window.addEventListener('keydown', globalKey);

    f.input.dispatchEvent(keyEvent('ArrowUp'));
    expect(onStep).toHaveBeenLastCalledWith(1, '2');
    f.input.dispatchEvent(keyEvent('ArrowDown'));
    expect(onStep).toHaveBeenLastCalledWith(-1, '2');
    expect(globalKey).not.toHaveBeenCalled();

    // IME composition must not trigger stepping.
    onStep.mockClear();
    f.input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    f.input.dispatchEvent(keyEvent('ArrowUp'));
    expect(onStep).not.toHaveBeenCalled();
    f.input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));

    f.input.blur();
    expect(onBlur).toHaveBeenCalledWith('2');
    window.removeEventListener('keydown', globalKey);

    // Detached fields no longer receive blur callbacks.
    onBlur.mockClear();
    f.destroy();
    f.input.blur();
    expect(onBlur).not.toHaveBeenCalled();
  });

  it('styles invalid state, selects all on focus when asked, and cleans up on destroy', () => {
    const f = createTextField({ ariaLabel: 'Name', value: 'abc', invalid: true, selectAllOnFocus: true });
    document.body.append(f.el);
    expect(f.el.classList.contains('is-invalid')).toBe(true);
    expect(f.input.getAttribute('aria-invalid')).toBe('true');
    f.focus();
    expect(f.input.selectionStart).toBe(0);
    expect(f.input.selectionEnd).toBe(3);
    f.setInvalid(false);
    expect(f.input.getAttribute('aria-invalid')).toBe('false');
    f.setValue('xyz');
    expect(f.getValue()).toBe('xyz');
    f.destroy();
    expect(document.body.contains(f.el)).toBe(false);
    f.destroy(); // idempotent
  });
});
