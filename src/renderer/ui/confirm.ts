// Confirmation dialog built from the T07b widgets. No OS dialog: keyboard trap, Escape cancels,
// focus returns to the element that opened it. Destructive actions get the danger button.

import { createButton } from './button';
import { captureFocusArea, restoreFocus } from './focus-restore';

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  /** Use the danger variant for the confirming button. */
  danger?: boolean;
}

let nextId = 0;

export function showConfirm(options: ConfirmOptions): Promise<boolean> {
  const previousFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const previousArea = captureFocusArea(previousFocus);
  const titleId = `ui-confirm-title-${(nextId += 1)}`;
  const messageId = `${titleId}-message`;

  const backdrop = document.createElement('div');
  backdrop.className = 'dlg-backdrop';
  const box = document.createElement('div');
  box.className = 'dlg';
  box.dataset.uiConfirm = 'true';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-labelledby', titleId);
  box.setAttribute('aria-describedby', messageId);
  backdrop.append(box);

  const title = document.createElement('div');
  title.className = 'dlg-title';
  title.id = titleId;
  title.textContent = options.title;
  const message = document.createElement('div');
  message.className = 'dlg-message';
  message.id = messageId;
  message.textContent = options.message;

  const actions = document.createElement('div');
  actions.className = 'dlg-actions dlg-actions-end';

  let settled = false;
  let resolveResult: (value: boolean) => void = () => undefined;
  const result = new Promise<boolean>((resolve) => {
    resolveResult = resolve;
  });

  const cancelBtn = createButton({ label: options.cancelLabel, onClick: () => close(false) });
  const confirmBtn = createButton({
    label: options.confirmLabel,
    variant: options.danger ? 'danger' : 'primary',
    onClick: () => close(true),
  });
  actions.append(cancelBtn.el, confirmBtn.el);
  box.append(title, message, actions);

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(false);
      return;
    }
    if (e.key !== 'Tab') return;
    e.preventDefault();
    e.stopPropagation();
    const focusables = [cancelBtn.el, confirmBtn.el];
    const at = focusables.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.shiftKey
      ? at <= 0
        ? focusables.length - 1
        : at - 1
      : at === focusables.length - 1
        ? 0
        : at + 1;
    focusables[next]?.focus();
  };
  box.addEventListener('keydown', onKeyDown, true);
  const onBackdrop = (e: PointerEvent): void => {
    if (e.target === backdrop) close(false);
  };
  backdrop.addEventListener('pointerdown', onBackdrop);

  function close(value: boolean): void {
    if (settled) return;
    settled = true;
    box.removeEventListener('keydown', onKeyDown, true);
    backdrop.removeEventListener('pointerdown', onBackdrop);
    cancelBtn.destroy();
    confirmBtn.destroy();
    backdrop.remove();
    restoreFocus(previousFocus, { area: previousArea, root: document.getElementById('screen') });
    resolveResult(value);
  }

  document.body.append(backdrop);
  cancelBtn.el.focus();
  return result;
}
