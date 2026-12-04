import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, session } from 'electron';
import { STORAGE_CATEGORIES } from '../shared/storage';
import type { StorageCategory } from '../shared/storage';
import { createRoutedDataStore } from './data';
import { registerIpcHandlers } from './ipc';
import { createSenderPolicy } from './sender';
import { createStorageController } from './storage';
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
    storage,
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
