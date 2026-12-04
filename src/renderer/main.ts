import './theme/theme.css';
import './styles.css';
import './ui/ui.css';
import { registerCommand } from './commands';
import { getActiveThemeName, loadTheme, listThemeNames, setActiveThemeName } from './theme/theme';
import { registerBuiltinEditors } from './editors';
import { createHost } from './host';
import { showLayoutDialog } from './dialog';
import { showSettingsDialog } from './settings';
import { setLang } from './i18n';
import { Keymap } from './keymap';
import { Store } from './layout/store';
import { Screen } from './screen';
import { mountTopbar } from './topbar';

async function boot(): Promise<void> {
  const host = createHost();
  registerBuiltinEditors();

  const keymap = new Keymap();
  await keymap.load(host);

  const topbar = document.getElementById('topbar');
  const screenEl = document.getElementById('screen');
  const statusEl = document.getElementById('statusbar');
  if (!topbar || !screenEl || !statusEl) throw new Error('missing root elements');

  const label = host.windowLabel;
  const store = await Store.create(host, `layout.${label}`);
  setLang(store.state.lang);
  let currentTheme = await getActiveThemeName(host);
  const initialThemeResult = await loadTheme(host, currentTheme);
  if (initialThemeResult.warnings.length) statusEl.textContent = initialThemeResult.warnings.join('; ');
  document.title = label === 'main' ? 'Layout App' : `Layout App - ${label}`;

  const screen = new Screen(screenEl, store, statusEl, host, keymap);
  mountTopbar(topbar, store, host, () => screen.refreshLabels());
  screen.refreshLabels();

  // アプリ共通コマンド
  registerCommand({ id: 'app.undo', run: () => store.undo() });
  registerCommand({ id: 'app.redo', run: () => store.redo() });
  registerCommand({ id: 'app.workspacePrev', whileTyping: true, run: () => store.cycleWorkspace(-1) });
  registerCommand({ id: 'app.workspaceNext', whileTyping: true, run: () => store.cycleWorkspace(1) });
  registerCommand({ id: 'app.layoutDialog', whileTyping: true, run: () => void showLayoutDialog(host, store) });
  registerCommand({ id: 'app.settings', whileTyping: true, run: () => void showSettingsDialog(host) });
  registerCommand({
    id: 'app.cycleTheme',
    whileTyping: true,
    run: async () => {
      const names = await listThemeNames(host);
      const idx = names.indexOf(currentTheme);
      currentTheme = names[(idx + 1) % names.length] ?? 'dark';
      const res = await loadTheme(host, currentTheme);
      await setActiveThemeName(host, currentTheme);
      if (statusEl) statusEl.textContent = res.warnings.length ? res.warnings.join('; ') : `Theme: ${currentTheme}`;
    },
  });
  registerCommand({
    id: 'app.toggleWindowFullscreen',
    whileTyping: true,
    run: async () => host.setFullscreen(!(await host.isFullscreen())),
  });

  // 終了時保存。終了処理そのものは main が担当する (ここでは保存だけして応答する)
  if (label === 'main') {
    host.onBeforeQuit(async () => {
      await store.saveNow();
    });
    // 前回終了時に開いていた別ウィンドウを復元
    try {
      for (const w of await host.listWindows()) {
        if (w !== 'main') await host.openWindow(w, `Layout App - ${w}`);
      }
    } catch (err) {
      console.warn('restore windows failed', err);
    }
  } else {
    host.onBeforeQuit(() => store.saveNow());
  }
  window.addEventListener('beforeunload', () => void store.saveNow());

  // onBeforeQuit が発火しない環境でもレイアウト変更を失わないようにする (T05 required change #3)
  const saveOnHidden = (): void => {
    if (document.visibilityState === 'hidden') void store.saveNow();
  };
  document.addEventListener('visibilitychange', saveOnHidden);
  window.addEventListener('pagehide', () => void store.saveNow());
}

void boot();