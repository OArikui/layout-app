import './theme/theme.css';
import './styles.css';
import './ui/ui.css';
import { registerCommand } from './commands';
import { loadTheme, listThemeNames } from './theme/theme';
import { registerBuiltinEditors } from './editors';
import { createHost } from './host';
import { applyModulePackResult, loadDeclarativeModulePacks } from './modulepack-boot';
import { showLayoutDialog } from './dialog';
import { showSettingsDialog } from './settings';
import { setLang } from './i18n';
import { Keymap } from './keymap';
import { Store } from './layout/store';
import { Screen } from './screen';
import { mountTopbar } from './topbar';
import { readNetworkSettings } from '../shared/network-settings';
import {
  readResourceValues,
  runtimePolicyFromValues,
} from '../shared/resources';
import { applyAppearance, DEFAULT_UI_FONT_SIZE } from './settings/apply';
import { buildAppSections, storedAppSections } from './settings/app-sections';
import { collectEditorSections } from './settings/editor-settings';
import { MODULE_GROUPING_KEY } from './settings/module-grouping';
import { SettingsStore } from './settings/store';

async function boot(): Promise<void> {
  const host = createHost();
  registerBuiltinEditors();
  // Declarative packs from <modulepacks>/: metadata + placeholder modules only.
  const packBootStarted = performance.now();
  const packSummary = await loadDeclarativeModulePacks(host);
  const launchQuery = new URLSearchParams(window.location.search);
  // Non-sensitive startup diagnostic; only E2E exposes the scan duration attribute.
  if (launchQuery.get('e2e') === '1') {
    document.documentElement.dataset['modulepacksMs'] = (performance.now() - packBootStarted).toFixed(2);
  }
  document.documentElement.dataset['modulepacksOk'] = String(packSummary.ok);
  // Test-only fixture packs: main only sets the query in E2E mode, and the dynamic import
  // keeps the fixtures out of the production bundle path (no disk/network loading).
  if (launchQuery.get('e2eModulePacks') === '1') {
    const { registerE2EModulePacks } = await import('./e2e-modulepacks');
    registerE2EModulePacks();
  }

  const keymap = new Keymap();
  await keymap.load(host);

  const topbar = document.getElementById('topbar');
  const screenEl = document.getElementById('screen');
  const statusEl = document.getElementById('statusbar');
  if (!topbar || !screenEl || !statusEl) throw new Error('missing root elements');

  const label = host.windowLabel;
  const store = await Store.create(host, `layout.${label}`);
  setLang(store.state.lang);

  // Settings live in settings.json (category `settings`). Legacy files that only stored
  // `{ "theme": "name" }` are migrated by the store.
  const appSections = buildAppSections(await listThemeNames(host));
  const settings = await SettingsStore.create(
    host,
    storedAppSections(appSections),
    collectEditorSections(),
  );
  applyAppearance(settings.appValues(), appSections);

  let currentTheme = typeof settings.get('theme') === 'string' ? String(settings.get('theme')) : 'dark';
  const applyTheme = async (name: string): Promise<void> => {
    currentTheme = name;
    const result = await loadTheme(host, name);
    statusEl.textContent = result.warnings.length ? result.warnings.join('; ') : `Theme: ${name}`;
  };
  await applyTheme(currentTheme);

  document.title = label === 'main' ? 'Layout App' : `Layout App - ${label}`;

  const screen = new Screen(screenEl, store, statusEl, host, keymap, settings);
  const applyResourcePolicy = (): void => {
    const values = readResourceValues((key) => settings.get(key));
    screen.setBackgroundEditors(values.backgroundEditors);
    void host
      .applyResources(runtimePolicyFromValues(values, settings.get('closeToTray') === true))
      .catch((err: unknown) => console.warn('resource policy failed', err));
  };
  applyResourcePolicy();
  const applyNetworkSettings = (): void => {
    void host
      .applyNetworkSettings(readNetworkSettings((key) => settings.get(key)))
      .catch((err: unknown) => console.warn('network settings failed', err));
  };
  applyNetworkSettings();
  const openSettings = (): void => {
    void showSettingsDialog(host, { settings, layoutStore: store, keymap });
  };
  mountTopbar(topbar, store, host, () => screen.refreshLabels(), openSettings);
  screen.refreshLabels();
  // Live pack apply (v0.5.0): grant/enable/import/replace/uninstall
  // re-register editors and remount affected areas without a restart.
  host.onModulePackApply((event) => {
    applyModulePackResult(host, event.packId, event.pack);
    keymap.rebuildDefaults();
    settings.setEditorSections(collectEditorSections());
    screen.remountPack(event.packId);
  });

  settings.subscribe((change) => {
    if (change.scope !== 'app') return;
    if (change.key === 'closeToTray' || change.key.startsWith('resources.')) {
      applyResourcePolicy();
      return;
    }
    if (change.key.startsWith('network.')) {
      applyNetworkSettings();
      return;
    }
    if (change.key === 'theme') {
      void applyTheme(String(change.value));
      return;
    }
    applyAppearance(settings.appValues(), appSections);
    if (change.key === 'uiFontSize') screen.layout();
    if (change.key === MODULE_GROUPING_KEY) screen.refreshLabels();
  });

  // App-wide commands (invoked through the keymap or menus).
  registerCommand({ id: 'app.undo', run: () => store.undo() });
  registerCommand({ id: 'app.redo', run: () => store.redo() });
  registerCommand({ id: 'app.workspacePrev', whileTyping: true, run: () => store.cycleWorkspace(-1) });
  registerCommand({ id: 'app.workspaceNext', whileTyping: true, run: () => store.cycleWorkspace(1) });
  registerCommand({ id: 'app.layoutDialog', whileTyping: true, run: () => void showLayoutDialog(host, store) });
  registerCommand({ id: 'app.settings', whileTyping: true, run: openSettings });
  registerCommand({
    id: 'app.resetUiSize',
    whileTyping: true,
    run: () => settings.set('uiFontSize', DEFAULT_UI_FONT_SIZE),
  });
  registerCommand({
    id: 'app.cycleTheme',
    whileTyping: true,
    run: async () => {
      const names = await listThemeNames(host);
      const idx = names.indexOf(currentTheme);
      settings.set('theme', names[(idx + 1) % names.length] ?? 'dark');
    },
  });
  registerCommand({
    id: 'app.toggleWindowFullscreen',
    whileTyping: true,
    run: async () => host.setFullscreen(!(await host.isFullscreen())),
  });
  registerCommand({
    id: 'app.quit',
    whileTyping: true,
    run: () => host.quit(),
  });
  // keymap.json was loaded before commands existed; validate global/tabs commands now.
  keymap.revalidateCommands();

  // Save on quit. The main window also restores the extra windows that were open last time.
  if (label === 'main') {
    host.onBeforeQuit(async () => {
      await store.saveNow();
      await settings.saveNow();
    });
    host.onFlush(async () => {
      await store.saveNow();
      await settings.saveNow();
    });
    try {
      for (const w of await host.listWindows()) {
        if (w !== 'main') await host.openWindow(w, `Layout App - ${w}`);
      }
    } catch (err) {
      console.warn('restore windows failed', err);
    }
  } else {
    host.onBeforeQuit(() => store.saveNow());
    host.onFlush(() => store.saveNow());
  }
  host.onNotice((message) => {
    statusEl.textContent = message;
  });
  window.addEventListener('beforeunload', () => void store.saveNow());

  // Never lose layout changes when the app is hidden without a before-quit event (T05).
  const saveOnHidden = (): void => {
    if (document.visibilityState === 'hidden') {
      void store.saveNow();
      void settings.saveNow();
    }
  };
  document.addEventListener('visibilitychange', saveOnHidden);
  window.addEventListener('pagehide', () => void store.saveNow());
}

void boot();
