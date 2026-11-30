// レイアウトのプリセット管理ダイアログ(window.prompt が使えない環境でも動く自前UI)
import type { HostAPI } from '../shared/host';
import { t } from './i18n';
import type { Store } from './layout/store';
import { deletePreset, listPresets, loadPreset, savePreset } from './presets';

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

let openDialog: HTMLElement | null = null;

export function closeLayoutDialog(): void {
  openDialog?.remove();
  openDialog = null;
}

export async function showLayoutDialog(host: HostAPI, store: Store): Promise<void> {
  closeLayoutDialog();
  const backdrop = h('div', 'dlg-backdrop');
  const box = h('div', 'dlg');
  backdrop.append(box);
  backdrop.addEventListener('pointerdown', (e) => {
    if (e.target === backdrop) closeLayoutDialog();
  });
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeLayoutDialog();
    e.stopPropagation();
  });

  box.append(h('div', 'dlg-title', t('layout.title')));

  const row = h('div', 'dlg-row');
  const input = h('input', 'dlg-input');
  input.type = 'text';
  input.placeholder = t('layout.name');
  const saveBtn = h('button', 'btn', t('layout.save'));
  row.append(input, saveBtn);
  box.append(row);

  const msg = h('div', 'dlg-msg');
  const list = h('div', 'dlg-list');
  box.append(list, msg);

  const pathLine = h('div', 'dlg-path');
  void host.dataPath().then((p) => {
    pathLine.textContent = `${t('layout.dataPath')}: ${p}`;
  });
  const closeBtn = h('button', 'btn', t('layout.close'));
  closeBtn.addEventListener('click', closeLayoutDialog);
  const footer = h('div', 'dlg-footer');
  footer.append(pathLine, closeBtn);
  box.append(footer);

  const refresh = async (): Promise<void> => {
    list.textContent = '';
    const names = await listPresets(host);
    if (names.length === 0) list.append(h('div', 'dlg-empty', t('layout.none')));
    for (const name of names) {
      const item = h('div', 'dlg-item');
      item.append(h('span', 'dlg-name', name));
      const load = h('button', 'btn', t('layout.load'));
      load.addEventListener('click', () => {
        void loadPreset(host, store, name).then((ok) => {
          msg.textContent = ok ? t('layout.loaded') : t('layout.invalid');
        });
      });
      const del = h('button', 'btn', t('layout.delete'));
      let armed = false;
      del.addEventListener('click', () => {
        if (!armed) {
          armed = true;
          del.textContent = t('layout.confirmDelete');
          window.setTimeout(() => {
            armed = false;
            del.textContent = t('layout.delete');
          }, 3000);
          return;
        }
        void deletePreset(host, name).then(refresh);
      });
      item.append(load, del);
      list.append(item);
    }
  };

  const doSave = (): void => {
    void savePreset(host, store, input.value).then((name) => {
      if (name) {
        msg.textContent = `${t('layout.saved')}: ${name}`;
        input.value = '';
        void refresh();
      }
    });
  };
  saveBtn.addEventListener('click', doSave);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) doSave();
  });

  document.body.append(backdrop);
  openDialog = backdrop;
  await refresh();
  input.focus();
}
