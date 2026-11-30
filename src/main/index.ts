import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, session } from 'electron';
import { createDataStore, resolveDataDir } from './data';
import { registerIpcHandlers } from './ipc';
import { createSenderPolicy } from './sender';
import { createQuitMachine } from './window-logic';
import { createWindowManager } from './windows';

const rendererIndexPath = join(__dirname, '../renderer/index.html');
const devServerUrl = process.env['ELECTRON_RENDERER_URL'];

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

  const quitMachine = createQuitMachine({
    schedule: (fn, ms) => setTimeout(fn, ms),
    cancel: (handle) => clearTimeout(handle),
    quit: () => app.quit(),
  });
  const windows = createWindowManager({
    store: dataStore,
    quitMachine,
    devServerUrl,
    rendererIndexPath,
  });

  registerIpcHandlers({
    store: dataStore,
    senderPolicy: createSenderPolicy({
      devServerUrl,
      fileUrl: pathToFileURL(rendererIndexPath).href,
    }),
    listWindows: windows.listWindows,
    openWindow: windows.openWindow,
    ackQuitFrom: windows.ackQuitFrom,
    isDiscardingSender: windows.isDiscardingSender,
  });

  windows.createMainWindow();

  app.on('before-quit', (event) => {
    if (quitMachine.quitting) return; // second before-quit is the real one: pass through
    if (!windows.beginQuit()) return; // no windows: nothing to wait for
    event.preventDefault();
  });

  app.on('activate', () => {
    if (!windows.hasWindows()) windows.createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
