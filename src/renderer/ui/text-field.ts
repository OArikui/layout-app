// Own text field: the native input is an implementation detail of the widget, styled only
// with tokens. Enter/Escape are ignored during IME composition; global shortcuts keep
// working for commands registered with `whileTyping`.

export interface TextFieldOptions {
  value?: string;
  /** `password` for secret input (M4a-1); the value is never rendered as text. */
  type?: 'text' | 'password';
  disabled?: boolean;
  /** Placeholder and accessible name come from i18n at the call site. */
  placeholder?: string;
  ariaLabel: string;
  className?: string;
  selectAllOnFocus?: boolean;
  invalid?: boolean;
  onSubmit?: (value: string) => void;
  onCancel?: () => void;
  onInput?: (value: string) => void;
  onBlur?: (value: string) => void;
  /** ArrowUp/ArrowDown: +1/-1. The widget must not clamp or write while typing. */
  onStep?: (direction: 1 | -1, value: string) => void;
}

export interface TextFieldWidget {
  readonly el: HTMLElement;
  readonly input: HTMLInputElement;
  getValue(): string;
  setValue(value: string): void;
  setInvalid(invalid: boolean): void;
  setDisabled(disabled: boolean): void;
  focus(): void;
  selectAll(): void;
  destroy(): void;
}

export function createTextField(options: TextFieldOptions): TextFieldWidget {
  const el = document.createElement('div');
  el.className = `ui-field${options.className ? ` ${options.className}` : ''}`;
  const input = document.createElement('input');
  input.type = options.type ?? 'text';
  if (options.type === 'password') input.autocomplete = 'new-password';
  input.disabled = options.disabled ?? false;
  input.className = 'ui-field-input';
  input.value = options.value ?? '';
  input.setAttribute('aria-label', options.ariaLabel);
  if (options.placeholder !== undefined) input.placeholder = options.placeholder;
  el.append(input);
  let invalid = options.invalid ?? false;
  el.classList.toggle('is-invalid', invalid);
  input.setAttribute('aria-invalid', String(invalid));
  let composing = false;
  let destroyed = false;

  const onCompositionStart = (): void => {
    composing = true;
  };
  const onCompositionEnd = (): void => {
    composing = false;
  };
  const onInput = (): void => options.onInput?.(input.value);
  const onFocus = (): void => {
    if (options.selectAllOnFocus) input.select();
  };
  const onBlur = (): void => {
    if (!destroyed) options.onBlur?.(input.value);
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    if (composing || e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation(); // the global keymap must not run behind the dialog
      options.onSubmit?.(input.value);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      options.onCancel?.();
    } else if (options.onStep && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      e.stopPropagation();
      options.onStep(e.key === 'ArrowUp' ? 1 : -1, input.value);
    }
  };
  input.addEventListener('compositionstart', onCompositionStart);
  input.addEventListener('compositionend', onCompositionEnd);
  input.addEventListener('input', onInput);
  input.addEventListener('focus', onFocus);
  input.addEventListener('blur', onBlur);
  input.addEventListener('keydown', onKeyDown);

  return {
    el,
    input,
    getValue(): string {
      return input.value;
    },
    setValue(value: string): void {
      input.value = value;
    },
    setDisabled(disabled: boolean): void {
      input.disabled = disabled;
    },
    setInvalid(next: boolean): void {
      invalid = next;
      el.classList.toggle('is-invalid', invalid);
      input.setAttribute('aria-invalid', String(invalid));
    },
    focus(): void {
      input.focus();
    },
    selectAll(): void {
      input.select();
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      input.removeEventListener('compositionstart', onCompositionStart);
      input.removeEventListener('compositionend', onCompositionEnd);
      input.removeEventListener('input', onInput);
      input.removeEventListener('focus', onFocus);
      input.removeEventListener('blur', onBlur);
      input.removeEventListener('keydown', onKeyDown);
      el.remove();
    },
  };
}
