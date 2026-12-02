// Own text field: the native input is an implementation detail of the widget, styled only
// with tokens. Enter/Escape are ignored during IME composition; global shortcuts keep
// working for commands registered with `whileTyping`.

export interface TextFieldOptions {
  value?: string;
  /** Placeholder and accessible name come from i18n at the call site. */
  placeholder?: string;
  ariaLabel: string;
  className?: string;
  selectAllOnFocus?: boolean;
  invalid?: boolean;
  onSubmit?: (value: string) => void;
  onCancel?: () => void;
  onInput?: (value: string) => void;
}

export interface TextFieldWidget {
  readonly el: HTMLElement;
  readonly input: HTMLInputElement;
  getValue(): string;
  setValue(value: string): void;
  setInvalid(invalid: boolean): void;
  focus(): void;
  selectAll(): void;
  destroy(): void;
}

export function createTextField(options: TextFieldOptions): TextFieldWidget {
  const el = document.createElement('div');
  el.className = `ui-field${options.className ? ` ${options.className}` : ''}`;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'ui-field-input';
  input.value = options.value ?? '';
  input.setAttribute('aria-label', options.ariaLabel);
  if (options.placeholder !== undefined) input.placeholder = options.placeholder;
  el.append(input);
  let invalid = options.invalid ?? false;
  el.classList.toggle('is-invalid', invalid);
  input.setAttribute('aria-invalid', String(invalid));
  let composing = false;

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
    }
  };
  input.addEventListener('compositionstart', onCompositionStart);
  input.addEventListener('compositionend', onCompositionEnd);
  input.addEventListener('input', onInput);
  input.addEventListener('focus', onFocus);
  input.addEventListener('keydown', onKeyDown);
  let destroyed = false;

  return {
    el,
    input,
    getValue(): string {
      return input.value;
    },
    setValue(value: string): void {
      input.value = value;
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
      input.removeEventListener('keydown', onKeyDown);
      el.remove();
    },
  };
}
