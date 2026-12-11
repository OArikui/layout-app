// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createToggle } from '../../../src/renderer/ui/toggle';
import { keyEvent } from './helpers';

describe('Toggle widget', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('exposes role=switch and aria-checked', () => {
    const t = createToggle({ label: '24-hour clock', checked: true, ariaLabel: 'Use 24-hour clock' });
    document.body.append(t.el);
    expect(t.el.getAttribute('role')).toBe('switch');
    expect(t.el.getAttribute('aria-checked')).toBe('true');
    expect(t.el.getAttribute('aria-label')).toBe('Use 24-hour clock');
    t.setChecked(false);
    expect(t.isChecked()).toBe(false);
    expect(t.el.getAttribute('aria-checked')).toBe('false');
    t.destroy();
  });

  it('toggles with Space, Enter and click, and reports changes', () => {
    const onChange = vi.fn();
    const t = createToggle({ label: 'Enabled', onChange });
    document.body.append(t.el);
    t.el.dispatchEvent(keyEvent(' '));
    expect(t.isChecked()).toBe(true);
    expect(onChange).toHaveBeenCalledWith(true);
    t.el.dispatchEvent(keyEvent('Enter'));
    expect(t.isChecked()).toBe(false);
    t.el.click();
    expect(t.isChecked()).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(3);
    t.destroy();
  });

  it('respects disabled and removes listeners/DOM on destroy', () => {
    const onChange = vi.fn();
    const t = createToggle({ label: 'Locked', disabled: true, onChange });
    document.body.append(t.el);
    t.el.click();
    t.el.dispatchEvent(keyEvent(' '));
    expect(onChange).not.toHaveBeenCalled();
    t.destroy();
    expect(document.body.contains(t.el)).toBe(false);
  });
});
