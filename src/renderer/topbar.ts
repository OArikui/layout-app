// 上部バー:ワークスペースのタブ / 元に戻す / 初期化 / 言語
import { showLayoutDialog } from './dialog';
import { showSettingsDialog } from './settings';
import type { HostAPI } from '../shared/host';
import { getLang, onLangChange, setLang, t } from './i18n';
import type { Store } from './layout/store';
import type { Lang } from './layout/types';
import { createButton } from './ui/button';
import type { ButtonWidget } from './ui/button';
import { createDropdown } from './ui/dropdown';

export function mountTopbar(host: HTMLElement, store: Store, appHost: HostAPI, onLang: () => void): void {
  let resetArmed = false;
  let resetTimer: number | undefined;
  let widgets: Array<{ destroy: () => void }> = [];

  const draw = (): void => {
    for (const w of widgets) w.destroy();
    widgets = [];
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

    const mk = (label: string, enabled: boolean, run: () => void): ButtonWidget => {
      const b = createButton({ label, className: 'btn', disabled: !enabled, onClick: run });
      widgets.push(b);
      return b;
    };
    host.append(mk(t('btn.layout'), true, () => void showLayoutDialog(appHost, store)).el);
    host.append(
      mk(`⚙ ${t('btn.settings')}`, true, () => void showSettingsDialog(appHost)).el,
    );
    host.append(
      mk(`↶ ${t('btn.undo')}`, store.canUndo, () => store.undo()).el,
      mk(`↷ ${t('btn.redo')}`, store.canRedo, () => store.redo()).el,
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
    host.append(reset.el);

    const langSelect = createDropdown({
      options: [
        { value: 'ja', label: t('lang.ja') },
        { value: 'en', label: t('lang.en') },
      ],
      value: getLang(),
      ariaLabel: t('ui.languageSelect'),
      className: 'lang-select',
      onChange: (value) => {
        if (value !== 'ja' && value !== 'en') return;
        const lang: Lang = value;
        setLang(lang);
        store.setLang(lang);
      },
    });
    widgets.push(langSelect);
    host.append(langSelect.el);
  };

  store.subscribe(draw);
  onLangChange(() => {
    draw();
    onLang();
  });
  draw();
}
