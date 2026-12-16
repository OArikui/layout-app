import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, Notification, session } from 'electron';
import { STORAGE_CATEGORIES } from '../shared/storage';
import type { StorageCategory } from '../shared/storage';
import {
  closeToTrayFromEnv,
  DEFAULT_TRAY_OPTIONS,
  parseTrayEnv,
  trayEnabledFromEnv,
} from '../shared/tray';
import { createRoutedDataStore } from './data';
import { registerIpcHandlers } from './ipc';
import { createQuitFallback, DEFAULT_HARD_EXIT_MS } from './quit-fallback';
import { createSenderPolicy } from './sender';
import { readStartupSettings, startupBoolean } from './startup-settings';
import { createStorageController } from './storage';
import { createTray } from './tray';
import { createQuitMachine } from './window-logic';
import { createWindowManager } from './windows';
import type { WindowManager } from './windows';

const rendererIndexPath = join(__dirname, '../renderer/index.html');
const devServerUrl = process.env['ELECTRON_RENDERER_URL'];
const envState = parseTrayEnv(process.env);
const e2eMode = envState.e2e;

// GPU and low-memory switches must be applied before `app.whenReady()`. Reading the
// settings file synchronously here is the only way to honor them at startup; the
// renderer remains the only writer of settings.json.
const startupSettings = readStartupSettings({
  env: process.env,
  argv: process.argv,
  userData: app.getPath('userData'),
  portableDir: process.env.PORTABLE_EXECUTABLE_DIR,
});
let trayCloseToTray = closeToTrayFromEnv(
  process.env,
  startupBoolean(startupSettings, 'closeToTray', DEFAULT_TRAY_OPTIONS.closeToTray),
);
const trayEnabled = trayEnabledFromEnv(process.env);

// A second instance must not start a second app: it brings the hidden windows back.
const primaryInstance = app.requestSingleInstanceLock();
let showExistingWindows: (() => void) | null = null;
let showPending = false;
app.on('second-instance', () => {
  if (showExistingWindows) showExistingWindows();
  else showPending = true;
});

// Defense in depth: no window may navigate away, open popups, or attach webviews.
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-navigate', (event) => {
    event.preventDefault();
  });
  contents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
});

if (!primaryInstance) {
  app.quit();
} else {
  void app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => {
      callback(false);
    });

    const storage = createStorageController({
      env: process.env,
      argv: process.argv,
      userData: app.getPath('userData'),
      portableDir: process.env.PORTABLE_EXECUTABLE_DIR,
      // The installer replaces the installed folder on update, so data there would be lost. A
      // portable build is not updated in place: its `data` folder lives next to the exe on purpose.
      installDir:
        app.isPackaged && process.env.PORTABLE_EXECUTABLE_DIR === undefined
          ? dirname(app.getPath('exe'))
          : undefined,
    });
    const runtime = storage.getRuntime();
    const categoryDirs = {} as Record<StorageCategory, string>;
    for (const category of STORAGE_CATEGORIES) {
      categoryDirs[category] = runtime.categories[category].path;
    }
    const dataStore = createRoutedDataStore(runtime.base, categoryDirs);
    try {
      await dataStore.ensure();
    } catch (error) {
      // The window still opens; saving will report the real error to the renderer.
      console.error('could not create the data directory', error);
    }

    const hardExit = createQuitFallback({
      delayMs: DEFAULT_HARD_EXIT_MS,
      schedule: (fn, ms) => setTimeout(fn, ms),
      cancel: (handle) => clearTimeout(handle),
      forceExit: () => {
        console.error('quit did not finish in time; forcing exit');
        app.exit(0);
      },
    });
    function requestQuit(): void {
      hardExit.arm();
      app.quit();
    }

    let trayAvailable = false;
    let showAllWindows = (): void => undefined;
    let firstHideNotified = false;
    let firstHideCount = 0;

    function notifyFirstHide(): void {
      if (firstHideNotified) return;
      firstHideNotified = true;
      firstHideCount += 1;
      if (e2eMode) return; // E2E asserts the firstHideCount hook instead of OS toasts
      try {
        if (!Notification.isSupported()) return;
        const body =
          startupSettings.lang === 'ja'
            ? 'アプリはタスクトレイで実行中です。トレイアイコンをクリックすると表示します。'
            : 'The app is still running in the tray. Click the tray icon to show it.';
        const note = new Notification({ title: 'Layout App', body });
        note.on('click', () => showAllWindows());
        note.show();
      } catch (error) {
        console.warn('first-hide notification failed', error);
      }
    }

    const quitMachine = createQuitMachine({
      schedule: (fn, ms) => setTimeout(fn, ms),
      cancel: (handle) => clearTimeout(handle),
      quit: requestQuit,
    });
    const windowManager: WindowManager = createWindowManager({
      store: dataStore,
      quitMachine,
      devServerUrl,
      rendererIndexPath,
      shouldHideOnClose: () => trayCloseToTray && trayAvailable,
      onHiddenToTray: notifyFirstHide,
    });
    showAllWindows = () => windowManager.showAll();

    const tray = createTray(
      {
        show: () => windowManager.showAll(),
        hide: () => windowManager.hideAllToTray(),
        quit: () => requestQuit(),
      },
      { enabled: trayEnabled, lang: startupSettings.lang },
    );
    trayAvailable = tray.isAvailable();
    showExistingWindows = () => windowManager.showAll();
    if (showPending) {
      showPending = false;
      showExistingWindows();
    }

    registerIpcHandlers({
      store: dataStore,
      storage,
      senderPolicy: createSenderPolicy({
        devServerUrl,
        fileUrl: pathToFileURL(rendererIndexPath).href,
      }),
      listWindows: windowManager.listWindows,
      openWindow: windowManager.openWindow,
      setTrayOptions: (options) => {
        trayCloseToTray = closeToTrayFromEnv(process.env, options.closeToTray);
      },
      ackQuitFrom: windowManager.ackQuitFrom,
      isDiscardingSender: windowManager.isDiscardingSender,
    });

    if (e2eMode) {
      (globalThis as unknown as Record<string, unknown>)['__layoutAppE2E'] = {
        trayAvailable: () => tray.isAvailable(),
        hideToTray: () => windowManager.hideAllToTray(),
        showAll: () => showAllWindows(),
        firstHideCount: () => firstHideCount,
        closeToTray: () => trayCloseToTray,
      };
    }

    windowManager.createMainWindow();

    app.on('before-quit', (event) => {
      if (quitMachine.quitting) return; // second before-quit is the real one: pass through
      if (!windowManager.beginQuit()) return; // no windows: nothing to wait for
      event.preventDefault();
    });

    app.on('activate', () => {
      if (!windowManager.hasWindows()) windowManager.createMainWindow();
      else windowManager.showAll();
    });

    app.on('will-quit', () => {
      hardExit.cancel();
      tray.destroy();
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
