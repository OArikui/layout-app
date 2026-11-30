// 上部バー:ワークスペースのタブ / 元に戻す / 初期化 / 言語
import { showLayoutDialog } from './dialog';
import type { HostAPI } from '../shared/host';
import { getLang, onLangChange, setLang, t } from './i18n';
import type { Store } from './layout/store';
import type { Lang } from './layout/types';

export function mountTopbar(host: HTMLElement, store: Store, appHost: HostAPI, onLang: () => void): void {
  let resetArmed = false;
  let resetTimer: number | undefined;

  const draw = (): void => {
    host.textContent = '';
    const title = document.createElement('span');
    title.className = 'app-title';
    title.textContent = t('app.title');
    host.append(title);

    const tabs = document.createElement('div');
    tabs.className = 'tabs';
    for (const ws of store.state.workspaces) {
      const tab = document.createElement('button');
      tab.className = `tab${ws.id === store.state.activeId ? ' active' : ''}`;
      tab.textContent = ws.name;
      tab.addEventListener('click', () => store.switchWorkspace(ws.id));
      tab.addEventListener('dblclick', () => {
        tab.contentEditable = 'true';
        tab.focus();
        const done = (): void => {
          tab.contentEditable = 'false';
          store.renameWorkspace(ws.id, tab.textContent ?? ws.name);
          draw();
        };
        tab.addEventListener('blur', done, { once: true });
        tab.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            tab.blur();
          }
        });
      });
      tabs.append(tab);
    }
    const add = document.createElement('button');
    add.className = 'tab add';
    add.textContent = '+';
    add.title = t('tab.add');
    add.addEventListener('click', () => store.addWorkspace());
    tabs.append(add);
    host.append(tabs);

    const spacer = document.createElement('span');
    spacer.className = 'spacer';
    host.append(spacer);

    const mk = (label: string, enabled: boolean, run: () => void): HTMLButtonElement => {
      const b = document.createElement('button');
      b.className = 'btn';
      b.textContent = label;
      b.disabled = !enabled;
      b.addEventListener('click', run);
      return b;
    };
    host.append(mk(t('btn.layout'), true, () => void showLayoutDialog(appHost, store)));
    host.append(
      mk(`↶ ${t('btn.undo')}`, store.canUndo, () => store.undo()),
      mk(`↷ ${t('btn.redo')}`, store.canRedo, () => store.redo()),
    );

    const reset = mk(resetArmed ? t('btn.resetConfirm') : t('btn.reset'), true, () => {
      if (!resetArmed) {
        resetArmed = true;
        resetTimer = window.setTimeout(() => {
          resetArmed = false;
          draw();
        }, 3000);
        draw();
      } else {
        window.clearTimeout(resetTimer);
        resetArmed = false;
        store.reset();
      }
    });
    host.append(reset);

    const sel = document.createElement('select');
    sel.className = 'lang-select';
    for (const [v, label] of [
      ['ja', '日本語'],
      ['en', 'English'],
    ] as const) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = label;
      sel.append(o);
    }
    sel.value = getLang();
    sel.addEventListener('change', () => {
      const lang = sel.value as Lang;
      setLang(lang);
      store.setLang(lang);
    });
    host.append(sel);
  };

  store.subscribe(draw);
  onLangChange(() => {
    draw();
    onLang();
  });
  draw();
}
