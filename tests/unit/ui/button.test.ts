// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createButton } from '../../../src/renderer/ui/button';

describe('Button widget', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('renders variants, accessible name and disabled state', () => {
    const b = createButton({ label: 'Save', variant: 'primary', ariaLabel: 'Save layout', title: 'Save now' });
    document.body.append(b.el);
    expect(b.el.tagName).toBe('BUTTON');
    expect(b.el.className).toContain('ui-btn--primary');
    expect(b.el.getAttribute('aria-label')).toBe('Save layout');
    expect(b.el.title).toBe('Save now');
    b.setDisabled(true);
    expect(b.el.disabled).toBe(true);
    b.setLabel('Saved');
    expect(b.el.textContent).toBe('Saved');
    b.destroy();
  });

  it('supports icon and danger variants with extra classes', () => {
    const icon = createButton({ label: '⤢', variant: 'icon', className: 'icon-btn' });
    const danger = createButton({ label: 'Delete', variant: 'danger' });
    expect(icon.el.className).toContain('ui-btn--icon');
    expect(icon.el.className).toContain('icon-btn');
    expect(danger.el.className).toContain('ui-btn--danger');
    icon.destroy();
    danger.destroy();
  });

  it('calls onClick and removes listeners/DOM on destroy', () => {
    const onClick = vi.fn();
    const b = createButton({ label: 'Click', onClick });
    document.body.append(b.el);
    b.el.click();
    expect(onClick).toHaveBeenCalledTimes(1);
    b.destroy();
    expect(document.body.contains(b.el)).toBe(false);
    b.el.click();
    expect(onClick).toHaveBeenCalledTimes(1);
    b.destroy(); // idempotent
  });
});
