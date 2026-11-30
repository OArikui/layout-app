import { join } from 'node:path';
import { app, BrowserWindow, session } from 'electron';
import { createDataStore, resolveDataDir } from './data';
import { registerIpcHandlers } from './ipc';

const APP_TITLE = 'Layout App';

function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 640,
    minHeight: 400,
    show: false,
    autoHideMenuBar: true,
    title: APP_TITLE,
    // Keep in sync with --color-bg in src/renderer/styles.css (avoids a white flash).
    backgroundColor: '#1d1d1d',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      // T06 will pass other labels; the preload reads this to set HostAPI.windowLabel.
      additionalArguments: ['--layoutapp-window=main'],
    },
  });

  window.once('ready-to-show', () => {
    window.show();
  });

  const devServerUrl = process.env['ELECTRON_RENDERER_URL'];
  if (devServerUrl) {
    void window.loadURL(devServerUrl);
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'));
  }

  return window;
}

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

void app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(false);
  });

  const dataStore = createDataStore(resolveDataDir(process.env, app.getPath('userData')));
  try {
    await dataStore.ensure();
  } catch (error) {
    // The window still opens; saving will report the real error to the renderer.
    console.error('could not create the data directory', error);
  }
  registerIpcHandlers(dataStore);

  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// TODO(T06): intercept 'before-quit', send IPC_CHANNELS.beforeQuit ('host:before-quit') to
// every window and wait up to 1.5 s for the saves, then quit. Until then HostAPI.onBeforeQuit
// is registered in the renderer but never fired by Electron (see docs/open-questions.md).
