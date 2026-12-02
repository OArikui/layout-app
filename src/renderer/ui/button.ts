// Own button: <button> based, theme-token styling, variants and an explicit teardown.

export type ButtonVariant = 'default' | 'primary' | 'danger' | 'icon';

export interface ButtonOptions {
  /** Visible text; callers pass i18n strings (or a symbol such as an arrow). */
  label: string;
  variant?: ButtonVariant;
  /** Accessible name when `label` is only a symbol. */
  ariaLabel?: string;
  title?: string;
  disabled?: boolean;
  /** Extra existing classes (e.g. `btn`) kept for compatibility with app styles/tests. */
  className?: string;
  onClick?: () => void;
}

export interface ButtonWidget {
  readonly el: HTMLButtonElement;
  setLabel(label: string): void;
  setDisabled(disabled: boolean): void;
  destroy(): void;
}

export function createButton(options: ButtonOptions): ButtonWidget {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = `ui-btn ui-btn--${options.variant ?? 'default'}${options.className ? ` ${options.className}` : ''}`;
  el.textContent = options.label;
  if (options.ariaLabel !== undefined) el.setAttribute('aria-label', options.ariaLabel);
  if (options.title !== undefined) el.title = options.title;
  el.disabled = options.disabled ?? false;

  const click = (): void => options.onClick?.();
  el.addEventListener('click', click);
  let destroyed = false;

  return {
    el,
    setLabel(label: string): void {
      el.textContent = label;
    },
    setDisabled(disabled: boolean): void {
      el.disabled = disabled;
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      el.removeEventListener('click', click);
      el.remove();
    },
  };
}
