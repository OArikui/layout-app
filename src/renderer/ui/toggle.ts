// Own switch for editor settings (schema-driven settings UI in v0.2+). role=switch.

export interface ToggleOptions {
  /** Visible label; callers pass an i18n string. */
  label: string;
  ariaLabel?: string;
  checked?: boolean;
  disabled?: boolean;
  className?: string;
  onChange?: (checked: boolean) => void;
}

export interface ToggleWidget {
  readonly el: HTMLButtonElement;
  isChecked(): boolean;
  setChecked(checked: boolean): void;
  destroy(): void;
}

export function createToggle(options: ToggleOptions): ToggleWidget {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = `ui-toggle${options.className ? ` ${options.className}` : ''}`;
  el.setAttribute('role', 'switch');
  el.setAttribute('aria-label', options.ariaLabel ?? options.label);
  el.disabled = options.disabled ?? false;
  const track = document.createElement('span');
  track.className = 'ui-toggle-track';
  const thumb = document.createElement('span');
  thumb.className = 'ui-toggle-thumb';
  track.append(thumb);
  const text = document.createElement('span');
  text.className = 'ui-toggle-label';
  text.textContent = options.label;
  el.append(track, text);
  let checked = options.checked ?? false;
  const paint = (): void => el.setAttribute('aria-checked', String(checked));
  paint();

  const toggle = (): void => {
    if (el.disabled) return;
    checked = !checked;
    paint();
    options.onChange?.(checked);
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.isComposing) return;
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault(); // avoid a second toggle from the native button click
      e.stopPropagation();
      toggle();
    }
  };
  el.addEventListener('keydown', onKeyDown);
  el.addEventListener('click', toggle);
  let destroyed = false;

  return {
    el,
    isChecked(): boolean {
      return checked;
    },
    setChecked(next: boolean): void {
      checked = next;
      paint();
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      el.removeEventListener('keydown', onKeyDown);
      el.removeEventListener('click', toggle);
      el.remove();
    },
  };
}
