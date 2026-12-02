// レイアウトのプリセット管理ダイアログ。自前ウィジェットのみを使い、キーボードで完結する。
import type { HostAPI } from '../shared/host';
import { t } from './i18n';
import type { Store } from './layout/store';
import { deletePreset, listPresets, loadPreset, savePreset } from './presets';
import { createButton } from './ui/button';
import { captureFocusArea, restoreFocus } from './ui/focus-restore';
import { createTextField } from './ui/text-field';

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

let openDialog: HTMLElement | null = null;
let previousFocus: HTMLElement | null = null;
let previousArea: HTMLElement | null = null;
let disposeDialog: (() => void) | null = null;

export function closeLayoutDialog(): void {
  if (!openDialog) return;
  const dispose = disposeDialog;
  disposeDialog = null;
  dispose?.();
  openDialog.remove();
  openDialog = null;
  restoreFocus(previousFocus, { area: previousArea, root: document.getElementById('screen') });
  previousFocus = null;
  previousArea = null;
}

export async function showLayoutDialog(host: HostAPI, store: Store): Promise<void> {
  closeLayoutDialog();
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  previousArea = captureFocusArea(previousFocus);
  const owned: Array<{ destroy: () => void }> = [];
  const timers: number[] = [];
  disposeDialog = () => {
    for (const t of timers) window.clearTimeout(t);
    for (const w of owned) w.destroy();
  };

  const backdrop = h('div', 'dlg-backdrop');
  const box = h('div', 'dlg');
  backdrop.append(box);
  backdrop.addEventListener('pointerdown', (e) => {
    if (e.target === backdrop) closeLayoutDialog();
  });

  // Tab cycles inside the dialog. Escape on a text field is handled by TextField itself
  // (so IME composition is respected); elsewhere it is handled here.
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && !e.isComposing && !(e.target instanceof HTMLInputElement)) {
      e.preventDefault();
      e.stopPropagation();
      closeLayoutDialog();
      return;
    }
    if (e.key !== 'Tab') return;
    e.preventDefault();
    e.stopPropagation();
    const focusables = [...box.querySelectorAll<HTMLElement>('input:not([disabled]), button:not([disabled])')];
    if (focusables.length === 0) return;
    const at = focusables.indexOf(document.activeElement as HTMLElement);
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

  box.append(h('div', 'dlg-title', t('layout.title')));

  const row = h('div', 'dlg-row');
  const nameField = createTextField({
    placeholder: t('layout.name'),
    ariaLabel: t('ui.presetName'),
    className: 'dlg-input',
    selectAllOnFocus: true,
    onSubmit: () => doSave(),
    onCancel: () => closeLayoutDialog(),
  });
  owned.push(nameField);
  const saveBtn = createButton({ label: t('layout.save'), onClick: () => doSave() });
  owned.push(saveBtn);
  row.append(nameField.el, saveBtn.el);
  box.append(row);

  const msg = h('div', 'dlg-msg');
  const list = h('div', 'dlg-list');
  box.append(list, msg);

  const pathLine = h('div', 'dlg-path');
  void host.dataPath().then((p) => {
    pathLine.textContent = `${t('layout.dataPath')}: ${p}`;
  });
  const closeBtn = createButton({ label: t('layout.close'), onClick: () => closeLayoutDialog() });
  owned.push(closeBtn);
  const footer = h('div', 'dlg-footer');
  footer.append(pathLine, closeBtn.el);
  box.append(footer);

  function doSave(): void {
    void savePreset(host, store, nameField.getValue()).then((name) => {
      if (name) {
        msg.textContent = `${t('layout.saved')}: ${name}`;
        nameField.setValue('');
        void refresh();
      }
    });
  }

  const refresh = async (): Promise<void> => {
    list.textContent = '';
    const names = await listPresets(host);
    if (names.length === 0) list.append(h('div', 'dlg-empty', t('layout.none')));
    for (const name of names) {
      const item = h('div', 'dlg-item');
      item.append(h('span', 'dlg-name', name));
      const load = createButton({
        label: t('layout.load'),
        onClick: () => {
          void loadPreset(host, store, name).then((ok) => {
            msg.textContent = ok ? t('layout.loaded') : t('layout.invalid');
          });
        },
      });
      owned.push(load);
      let armed = false;
      const del = createButton({
        label: t('layout.delete'),
        onClick: () => {
          if (!armed) {
            armed = true;
            del.setLabel(t('layout.confirmDelete'));
            timers.push(
              window.setTimeout(() => {
                armed = false;
                del.setLabel(t('layout.delete'));
              }, 3000),
            );
            return;
          }
          void deletePreset(host, name).then(refresh);
        },
      });
      owned.push(del);
      item.append(load.el, del.el);
      list.append(item);
    }
  };

  document.body.append(backdrop);
  openDialog = backdrop;
  await refresh();
  nameField.focus();
}
