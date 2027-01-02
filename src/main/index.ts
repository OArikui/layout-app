import { dirname, join } from 'node:path';
import { setPriority, constants as osConstants } from 'node:os';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, Notification, protocol, safeStorage, session } from 'electron';
import type { OpenDialogOptions, SaveDialogOptions } from 'electron';
import {
  readResourceValues,
  RESOURCE_DEFAULTS,
  runtimePolicyFromValues,
} from '../shared/resources';
import { readNetworkSettings } from '../shared/network-settings';
import type { NetworkSettingsValues } from '../shared/network-settings';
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
import { createModulePackInstaller } from './modulepack-import';
import {
  createModulePackRegistry,
  handleModulePackRequest,
  MODULEPACK_PROTOCOL_SCHEME,
} from './modulepack-protocol';
import type { ModulePackRegistry } from './modulepack-protocol';
import type { ModulePackUnloadEvent } from '../shared/modulepack-loader';
import { createModulePackController, createModulePackQueue } from './modulepack-state';
import {
  createHttpsTransport,
  createModulePackNetwork,
  resolveNetworkHost,
} from './modulepack-network';
import type {
  ModulePackNetworkController,
  NetworkResolve,
  NetworkTransport,
} from './modulepack-network';
import { createModulePackFiles } from './modulepack-files';
import type { ModulePackFilesController } from './modulepack-files';
import { broadFolderConfirmText, createModulePackFolders } from './modulepack-folders';
import type { ModulePackFoldersController } from './modulepack-folders';
import { createModulePackDialogGuard } from './modulepack-dialog-guard';
import { createModulePackStorage } from './modulepack-storage';
import { createModulePackSecrets } from './modulepack-secrets';
import { createModulePackSecretHas } from './modulepack-secret-has';
import type { ModulePackSecretHas } from './modulepack-secret-has';
import { createQuitFallback, DEFAULT_HARD_EXIT_MS } from './quit-fallback';
import {
  collectAppMetrics,
  createResourceManager,
  releaseMsOverrideFromEnv,
  trimSessionCaches,
} from './resources';
import type { ResourceManager } from './resources';
import { createSenderPolicy } from './sender';
import { readStartupSettings, startupBoolean } from './startup-settings';
import { createStorageController } from './storage';
import { handleStoragePlacementWarning } from './storage-placement-warning';
import { createTray } from './tray';
import { createQuitFlushGate, createQuitMachine } from './window-logic';
import { createWindowManager } from './windows';
import type { WindowManager } from './windows';

const rendererIndexPath = join(__dirname, '../renderer/index.html');
const devServerUrl = process.env['ELECTRON_RENDERER_URL'];
const envState = parseTrayEnv(process.env);
const e2eMode = envState.e2e;
// Fixture packs are opt-in so other E2E specs keep the built-in-only module list.
const e2eModulePacks = e2eMode && process.env['LAYOUTAPP_E2E_MODULEPACKS'] === '1';
// The IPC sender policy pins the exact app URL; include the fixture query so the
// renderer's host calls stay trusted when fixture packs are requested.
const rendererFileUrl = pathToFileURL(rendererIndexPath);
if (e2eMode) rendererFileUrl.searchParams.set('e2e', '1');
if (e2eModulePacks) rendererFileUrl.searchParams.set('e2eModulePacks', '1');

// Custom scheme privileges must be registered before the app is ready.
protocol.registerSchemesAsPrivileged([
  {
    scheme: MODULEPACK_PROTOCOL_SCHEME,
    // corsEnabled: the sandboxed iframe has an opaque origin, so its module
    // imports are CORS requests; the protocol answers with ACAO:* and the
    // shell CSP still pins script/connect sources to the pack's own host.
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
]);

// GPU switches must be applied before `app.whenReady()`. Reading the settings file
// synchronously here is the only way to honor them at startup; the renderer remains
// the only writer of settings.json.
const startupSettings = readStartupSettings({
  env: process.env,
  argv: process.argv,
  userData: app.getPath('userData'),
  portableDir: process.env.PORTABLE_EXECUTABLE_DIR,
});

const hardwareAcceleration = startupBoolean(
  startupSettings,
  'resources.hardwareAcceleration',
  true,
);
if (process.env['LAYOUTAPP_DISABLE_GPU'] === '1' || !hardwareAcceleration) {
  // The setting stays in the dialog and LAYOUTAPP_DISABLE_GPU is an explicit
  // override, so a disabled GPU can always be turned back on.
  app.disableHardwareAcceleration();
}

const lowMemoryMode =
  process.env['LAYOUTAPP_LOW_MEMORY'] === '1' ||
  startupBoolean(startupSettings, 'resources.lowMemoryMode', RESOURCE_DEFAULTS.lowMemoryMode);
if (lowMemoryMode) {
  // Experimental (T16): both switches must be set before app.whenReady().
  app.commandLine.appendSwitch('enable-low-end-device-mode');
  app.commandLine.appendSwitch('js-flags', '--optimize-for-size');
}

let trayCloseToTray = closeToTrayFromEnv(
  process.env,
  startupBoolean(startupSettings, 'closeToTray', DEFAULT_TRAY_OPTIONS.closeToTray),
);
const trayEnabled = trayEnabledFromEnv(process.env);
const startupResources = readResourceValues(
  (key) => (startupSettings.app as Record<string, unknown>)[key],
);
const startupPolicy = runtimePolicyFromValues(startupResources, trayCloseToTray);
// Module-pack network proxy/CA settings (v0.5.0): seeded from settings.json
// so fetches before the renderer applies live values already respect them;
// the renderer stays the writer and pushes changes over IPC.
let networkSettings: NetworkSettingsValues = readNetworkSettings(
  (key) => (startupSettings.app as Record<string, unknown>)[key],
);

// A second instance must not start a second app: it brings the hidden windows back.
const primaryInstance = app.requestSingleInstanceLock();
let showExistingWindows: (() => void) | null = null;
let showPending = false;
app.on('second-instance', () => {
  if (showExistingWindows) showExistingWindows();
  else showPending = true;
});

let appWindows: WindowManager | null = null;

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
    // Existing risky placement (Issue #51): warn before any window or data
    // store touches it. Resolve moves everything to the default location
    // and relaunches; keep records the acknowledgement for this placement.
    const placementOutcome = await handleStoragePlacementWarning({
      risk: storage.getInfo().placementRisk,
      lang: startupSettings.lang,
      choose: async (text) => {
        const result = await dialog.showMessageBox({
          type: 'warning',
          title: text.title,
          message: text.message,
          detail: text.detail,
          buttons: [text.resolve, text.keep],
          defaultId: 0,
          cancelId: 1,
          noLink: true,
        });
        return result.response;
      },
      acknowledge: async () => {
        await storage.acknowledgePlacementRisk();
      },
      resolve: async () => {
        const overrides = Object.fromEntries(
          STORAGE_CATEGORIES.map((category) => [category, null]),
        ) as Record<StorageCategory, null>;
        const result = await storage.setStorage({ base: null, overrides }, { move: 'move' });
        return result.ok;
      },
      showResolveFailed: async (text) => {
        await dialog.showMessageBox({
          type: 'error',
          title: text.resolveFailedTitle,
          message: text.resolveFailedTitle,
          detail: text.resolveFailed,
          buttons: ['OK'],
          noLink: true,
        });
      },
    });
    if (placementOutcome === 'resolved') {
      app.relaunch();
      app.quit();
      return;
    }
    const runtime = storage.getRuntime();
    const categoryDirs = {} as Record<StorageCategory, string>;
    for (const category of STORAGE_CATEGORIES) {
      categoryDirs[category] = runtime.categories[category].path;
    }
    const dataStore = createRoutedDataStore(runtime.base, categoryDirs);
    // One queue for state and installer: import/uninstall must not race a
    // toggle or list scan over the same folders and state file.
    const modulePackQueue = createModulePackQueue();
    // Filled in once the startup scan builds the registry; the unload hook
    // only fires from IPC-driven changes after windows exist (M3c-1).
    let modulePackRegistry: ModulePackRegistry | null = null;
    let modulePackNetwork: ModulePackNetworkController | null = null;
    let modulePackFiles: ModulePackFilesController | null = null;
    let modulePackFolders: ModulePackFoldersController | null = null;
    let modulePackSecretHas: ModulePackSecretHas | null = null;
    const unloadModulePack = (event: ModulePackUnloadEvent): void => {
      // The hook fires after the state change has committed (inside the
      // installer's try, for replace/uninstall); an exception here must not
      // turn a committed change into a reported failure (M3c-1 review).
      try {
        // Abort in-flight network requests (M3c-4) and revoke file
        // (M3c-5) and folder (M4c) handles first, then stop serving.
        modulePackNetwork?.abortPack(event.packId);
        modulePackFiles?.abortPack(event.packId);
        modulePackFolders?.abortPack(event.packId);
        modulePackSecretHas?.abortPack(event.packId);
        modulePackRegistry?.revoke(event.packId);
        appWindows?.broadcastModulePackUnload(event);
      } catch (error) {
        console.error('modulepacks: unload hook failed', event, error);
      }
    };
    // Live reconcile (v0.5.0): after grant/enable/import/replace/uninstall
    // (success or rollback), rescan and make the registry match reality,
    // then tell every window to re-register the pack. Callers hold the
    // shared queue (installer) or wrap in it (IPC below), hence
    // listWithinExclusive.
    const reconcileModulePack = async (packId: string): Promise<void> => {
      try {
        const scan = await modulePacks.listWithinExclusive();
        const pack =
          scan.packs.find((candidate) => candidate.manifest?.id === packId) ??
          scan.packs.find((candidate) => candidate.dirName === packId) ??
          null;
        let served = false;
        if (pack !== null && modulePackRegistry !== null) {
          served = modulePackRegistry.add(pack);
          if (!served) modulePackRegistry.revoke(packId);
        } else {
          modulePackRegistry?.revoke(packId);
        }
        appWindows?.broadcastModulePackApply({
          packId,
          pack: pack === null ? null : { ...pack, servedThisLaunch: served },
        });
      } catch (error) {
        console.error('modulepacks: live reconcile failed', packId, error);
      }
    };
    // Secret store (M4a-1, D5): OS-backed or warned plaintext-equivalent.
    // The adapter looks
    // methods up on the Electron object at call time (like the files
    // dialog), and availability is gated on app-ready inside the store;
    // this wiring runs after whenReady, but the gate keeps the ordering
    // explicit and testable.
    const modulePackSecrets = createModulePackSecrets({
      store: dataStore,
      queue: modulePackQueue,
      isAppReady: () => app.isReady(),
      safeStorage: {
        isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
        getSelectedStorageBackend: () => safeStorage.getSelectedStorageBackend(),
        encryptString: (value) => safeStorage.encryptString(value),
        decryptString: (encrypted) => safeStorage.decryptString(Buffer.from(encrypted)),
      },
    });
    const modulePacks = createModulePackController({
      store: dataStore,
      packsDir: categoryDirs.modulepacks,
      queue: modulePackQueue,
      onUnload: unloadModulePack,
      secrets: modulePackSecrets,
    });
    const modulePackStorage = createModulePackStorage({
      store: dataStore,
      queue: modulePackQueue,
      // Served this launch (registry shrinks live on revoke/disable/
      // uninstall/replace), `storage` currently granted to the pack, and
      // `storage` declared by the calling module in the served snapshot
      // (M4b). Checked in main at call time; renderer-supplied permission
      // data is never used.
      canAccess: (packId, moduleId) =>
        modulePackRegistry?.has(packId) === true &&
        modulePacks.currentGrantedPermissions(packId).includes('storage') &&
        (modulePackRegistry?.modulePermissions(packId, moduleId)?.includes('storage') ?? false),
    });
    // E2E-only network stub seam (M4a-2): with LAYOUTAPP_E2E set, tests may
    // replace DNS/transport through the __layoutAppE2E global below (main
    // process only, unreachable from renderer or pack code) so injection
    // can be observed without real traffic. Production uses the defaults.
    let e2eNetworkStub: { resolve?: NetworkResolve; transport?: NetworkTransport } | null = null;
    modulePackNetwork = createModulePackNetwork({
      isServed: (packId) => modulePackRegistry?.has(packId) === true,
      grantedPermissions: (packId) => modulePacks.currentGrantedPermissions(packId),
      // Per-module narrowing (M4b) from the served snapshot.
      modulePermissions: (packId, moduleId) =>
        modulePackRegistry?.modulePermissions(packId, moduleId) ?? null,
      grantedHosts: (packId) => modulePacks.currentGrantedHosts(packId),
      // Secret injection (M4a-2): grant from the consent cache, declaration
      // from the served snapshot, value decrypted by the store just before
      // sending. Nothing here is taken from the renderer.
      grantedSecrets: (packId) => modulePacks.currentGrantedSecrets(packId),
      declaredSecrets: (packId) => modulePackRegistry?.declaredSecrets(packId) ?? [],
      resolveSecret: (packId, secretId) => modulePackSecrets.resolve(packId, secretId),
      appVersion: app.getVersion(),
      // Proxy/CA (v0.5.0): live settings plus Chromium's system proxy
      // resolution (PAC/system config) per hop.
      networkSettings: () => networkSettings,
      resolveProxy: (url: string) => session.defaultSession.resolveProxy(url),
      ...(e2eMode
        ? {
            resolve: (host: string) => e2eNetworkStub?.resolve?.(host) ?? resolveNetworkHost(host),
            transport: (request: Parameters<NetworkTransport>[0]) =>
              e2eNetworkStub?.transport?.(request) ?? createHttpsTransport()(request),
          }
        : {}),
    });
    // One dialog guard for files (M3c-5) and folders (M4c): a single
    // dialog at a time and one per-pack budget across both.
    const modulePackDialogGuard = createModulePackDialogGuard();
    // Looked up on the dialog object at call time so e2e can stub it.
    // The controller chooses openFile vs openDirectory via `properties`.
    const showModulePackOpenDialog = (
      options: {
        title?: string;
        properties?: string[];
        filters?: Array<{ name: string; extensions: string[] }>;
      },
      parent: unknown,
    ) => {
      const electronOptions: OpenDialogOptions = {
        properties: (options.properties ?? ['openFile']) as NonNullable<
          OpenDialogOptions['properties']
        >,
        ...(options.title === undefined ? {} : { title: options.title }),
        ...(options.filters === undefined ? {} : { filters: options.filters }),
      };
      return parent instanceof BrowserWindow
        ? dialog.showOpenDialog(parent, electronOptions)
        : dialog.showOpenDialog(electronOptions);
    };
    // Packs may never read or write inside the data directory (their
    // own storage, grants, other packs), the app install, or the
    // bundled resources through `files`, even if the user picks a file
    // there. For `folders`, choosing such a folder (or an ancestor, a
    // drive root, or the home directory itself) needs the user's
    // explicit confirmation in a native warning dialog first (D10).
    const modulePackProtectedRoots = [
      runtime.base,
      ...Object.values(categoryDirs),
      app.getAppPath(),
      process.resourcesPath,
      dirname(process.execPath),
      app.getPath('userData'),
    ];
    modulePackFiles = createModulePackFiles({
      isServed: (packId) => modulePackRegistry?.has(packId) === true,
      grantedPermissions: (packId) => modulePacks.currentGrantedPermissions(packId),
      // Per-module narrowing (M4b) from the served snapshot.
      modulePermissions: (packId, moduleId) =>
        modulePackRegistry?.modulePermissions(packId, moduleId) ?? null,
      showOpenDialog: showModulePackOpenDialog,
      dialogGuard: modulePackDialogGuard,
      showSaveDialog: (options, parent) => {
        const electronOptions: SaveDialogOptions = {
          ...(options.title === undefined ? {} : { title: options.title }),
          ...(options.defaultPath === undefined ? {} : { defaultPath: options.defaultPath }),
          ...(options.filters === undefined ? {} : { filters: options.filters }),
        };
        return parent instanceof BrowserWindow
          ? dialog.showSaveDialog(parent, electronOptions)
          : dialog.showSaveDialog(electronOptions);
      },
      protectedRoots: modulePackProtectedRoots,
    });
    modulePackFolders = createModulePackFolders({
      isServed: (packId) => modulePackRegistry?.has(packId) === true,
      grantedPermissions: (packId) => modulePacks.currentGrantedPermissions(packId),
      modulePermissions: (packId, moduleId) =>
        modulePackRegistry?.modulePermissions(packId, moduleId) ?? null,
      showOpenDialog: showModulePackOpenDialog,
      dialogGuard: modulePackDialogGuard,
      protectedRoots: modulePackProtectedRoots,
      homeDir: app.getPath('home'),
      // Main-side native confirmation for broad folders (D10): the pack
      // cannot supply or bypass the answer, and the safe choice
      // (cancel) is the default. Language follows the startup settings,
      // like the tray and the data-placement warning.
      confirmBroadFolder: async (info, parent) => {
        const text = broadFolderConfirmText(startupSettings.lang, info);
        const options = {
          type: 'warning' as const,
          title: text.title,
          message: text.message,
          detail: text.detail,
          buttons: [text.cancel, text.allow],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        };
        const result =
          parent instanceof BrowserWindow
            ? await dialog.showMessageBox(parent, options)
            : await dialog.showMessageBox(options);
        return result.response === 1;
      },
    });
    const modulePackInstaller = createModulePackInstaller({
      packsDir: categoryDirs.modulepacks,
      runExclusive: modulePackQueue,
      onUnload: unloadModulePack,
      onReconcile: reconcileModulePack,
      snapshotPackData: (packId) => modulePackStorage.snapshotPackDataWithinExclusive(packId),
      deletePackData: (packId) => modulePackStorage.deletePackDataWithinExclusive(packId),
      restorePackData: (packId, text) =>
        modulePackStorage.restorePackDataWithinExclusive(packId, text),
      removeDisabled: (packId) => modulePacks.removeDisabledWithinExclusive(packId),
      recordGrant: (packId, permissions, version, hosts, secrets) =>
        modulePacks.recordGrantWithinExclusive(packId, permissions, version, hosts, secrets),
      snapshotSecrets: (packId) => modulePackSecrets.snapshotWithinExclusive(packId),
      pruneSecrets: (packId, keepIds) => modulePackSecrets.pruneWithinExclusive(packId, keepIds),
      deleteSecrets: (packId) => modulePackSecrets.deletePackSecretsWithinExclusive(packId),
      restoreSecrets: (packId, text) => modulePackSecrets.restoreWithinExclusive(packId, text),
      clearGrant: (packId) => modulePacks.clearGrantWithinExclusive(packId),
      snapshotGrant: (packId) => modulePacks.snapshotGrantWithinExclusive(packId),
      restoreGrant: (packId, grant) => modulePacks.restoreGrantWithinExclusive(packId, grant),
    });
    try {
      await dataStore.ensure();
    } catch (error) {
      // The window still opens; saving will report the real error to the renderer.
      console.error('could not create the data directory', error);
    }
    try {
      // Recover from a crash mid-import/uninstall before anything scans packs.
      const cleaned = await modulePackInstaller.cleanupLeftovers();
      if (cleaned.stagingRemoved + cleaned.backupsRestored + cleaned.backupsRemoved > 0) {
        console.warn('modulepacks: cleaned import leftovers', cleaned);
      }
    } catch (error) {
      console.warn('modulepacks: could not clean import leftovers', error);
    }

    try {
      // Snapshot valid + enabled + consented packs at startup; afterwards
      // the registry is reconciled live on every pack change (v0.5.0).
      const startupScan = await modulePacks.list();
      for (const warning of startupScan.warnings) console.warn('modulepacks:', warning);
      modulePackRegistry = createModulePackRegistry(
        startupScan.packs,
        categoryDirs.modulepacks,
        undefined,
        {
          // R1: intersect the snapshot with the current cap at check time,
          // so narrowing applies immediately even if the re-snapshot fails.
          currentModulePermissions: (packId, moduleId) =>
            modulePacks.currentModuleGrantedPermissions(packId, moduleId),
        },
      );
      const registry = modulePackRegistry;
      await protocol.handle(MODULEPACK_PROTOCOL_SCHEME, async (request) => {
        try {
          const response = await handleModulePackRequest(registry, {
            url: request.url,
            method: request.method,
            headers: Object.fromEntries(request.headers.entries()),
          });
          return new Response(response.body === null ? null : new Uint8Array(response.body), {
            status: response.status,
            headers: response.headers,
          });
        } catch (error) {
          console.warn('modulepacks: protocol request failed', error);
          return new Response('Internal Server Error\n', {
            status: 500,
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              'Cache-Control': 'no-store',
              'X-Content-Type-Options': 'nosniff',
            },
          });
        }
      });
    } catch (error) {
      console.warn('modulepacks: could not register lmpack protocol', error);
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
    let resources: ResourceManager | null = null;

    const quitMachine = createQuitMachine({
      schedule: (fn, ms) => setTimeout(fn, ms),
      cancel: (handle) => clearTimeout(handle),
      quit: () => {
        hardExit.arm();
        // Persist geometry while the windows are still intact; teardown events would
        // record a maximized/half-closed rectangle (see windows.ts).
        void (appWindows?.flushGeometry() ?? Promise.resolve())
          .catch((error: unknown) => console.warn('could not flush geometry', error))
          .finally(() => app.quit());
      },
    });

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

    const windowManager = createWindowManager({
      store: dataStore,
      quitMachine,
      devServerUrl,
      rendererIndexPath,
      shouldHideOnClose: () => trayCloseToTray && trayAvailable,
      onHiddenToTray: notifyFirstHide,
      onVisibilityChanged: () => resources?.visibilityChanged(),
      e2e: e2eMode,
      e2eModulePacks,
    });
    appWindows = windowManager;
    // Geometry must be in memory before the first window is created.
    await windowManager.loadGeometry();

    resources = createResourceManager({
      windows: windowManager,
      now: () => Date.now(),
      schedule: (fn, ms) => setTimeout(fn, ms),
      cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      setPriority: (level) => {
        try {
          setPriority(
            process.pid,
            level === 'below'
              ? osConstants.priority.PRIORITY_BELOW_NORMAL
              : osConstants.priority.PRIORITY_NORMAL,
          );
        } catch (error) {
          // Unsupported platforms or missing permissions: keep the app usable.
          console.warn('setPriority is not available', error);
        }
      },
      trimMemory: trimSessionCaches,
      releaseMsOverride: releaseMsOverrideFromEnv(process.env),
      canReleaseHidden: () => trayAvailable,
    });
    resources.update(startupPolicy);

    const tray = createTray(
      {
        show: () => showAllWindows(),
        hide: () => windowManager.hideAllToTray(),
        quit: () => requestQuit(),
      },
      { enabled: trayEnabled, lang: startupSettings.lang },
    );
    trayAvailable = tray.isAvailable();
    showAllWindows = () => {
      if (resources) resources.show();
      else windowManager.showAll();
    };
    showExistingWindows = showAllWindows;

    // Created once so the per-pack `secrets.has` rate limit (M4b) has
    // stable state; the closures read the live registry/grant cache.
    modulePackSecretHas = createModulePackSecretHas({
      isServed: (packId) => modulePackRegistry?.has(packId) === true,
      grantedPermissions: (packId) => modulePacks.currentGrantedPermissions(packId),
      grantedSecrets: (packId) => modulePacks.currentGrantedSecrets(packId),
      declaredSecrets: (packId) => modulePackRegistry?.declaredSecrets(packId) ?? [],
      modulePermissions: (packId, moduleId) =>
        modulePackRegistry?.modulePermissions(packId, moduleId) ?? null,
      has: (packId, secretId) => modulePackSecrets.has(packId, secretId),
    });

    registerIpcHandlers({
      store: dataStore,
      storage,
      senderPolicy: createSenderPolicy({
        devServerUrl,
        fileUrl: rendererFileUrl.href,
      }),
      listWindows: windowManager.listWindows,
      openWindow: windowManager.openWindow,
      applyResources: (policy) => {
        // `LAYOUTAPP_TRAY` stays an override: the renderer's policy only carries
        // the stored setting, which must not re-enable tray hiding in tests.
        trayCloseToTray = closeToTrayFromEnv(process.env, policy.closeToTray);
        resources?.update(policy);
      },
      applyNetworkSettings: (settings) => {
        networkSettings = settings;
      },
      listModulePacks: async () => {
        const scan = await modulePacks.list();
        for (const warning of scan.warnings) console.warn('modulepacks:', warning);
        // Fill in live serving state (A0) and private-storage usage for the
        // settings pane. The raw scan cannot know either.
        const packs = await Promise.all(
          scan.packs.map(async (pack) => {
            const servedThisLaunch =
              pack.manifest !== undefined && modulePackRegistry?.has(pack.manifest.id) === true;
            if (pack.manifest !== undefined && pack.permissions.includes('storage')) {
              return {
                ...pack,
                servedThisLaunch,
                storageBytes: await modulePackStorage.usageBytes(pack.manifest.id),
              };
            }
            return { ...pack, servedThisLaunch };
          }),
        );
        return { packs, warnings: scan.warnings };
      },
      setModulePackEnabled: async (packId, enabled) => {
        const result = await modulePacks.setEnabled(packId, enabled);
        if (result.ok) await modulePackQueue(() => reconcileModulePack(packId));
        return result;
      },
      setModulePackConsent: async (packId, granted, expected) => {
        const result = await modulePacks.setConsent(packId, granted, expected);
        if (result.ok) await modulePackQueue(() => reconcileModulePack(packId));
        return result;
      },
      setModulePackModulePermissions: async (packId, moduleId, permissions) => {
        const result = await modulePacks.setModulePermissions(packId, moduleId, permissions);
        // Re-snapshot so running instances get the new cap live (D6).
        if (result.ok) await modulePackQueue(() => reconcileModulePack(packId));
        return result;
      },
      prepareModulePackImport: (sourcePath) => modulePackInstaller.prepare(sourcePath),
      confirmModulePackImport: (token) => modulePackInstaller.confirm(token),
      cancelModulePackImport: (token) => modulePackInstaller.cancel(token),
      uninstallModulePack: (packId) => modulePackInstaller.uninstall(packId),
      modulePackStorage: (packId, moduleId, request) =>
        modulePackStorage.operate(packId, moduleId, request),
      // "Delete data" removes private storage and stored secrets together,
      // serialized on the shared queue so neither can race consent changes.
      deleteModulePackData: (packId) =>
        modulePackQueue(async () => {
          const secrets = await modulePackSecrets.deletePackSecretsWithinExclusive(packId);
          if (!secrets.ok) {
            return {
              ok: false as const,
              reason:
                secrets.reason === 'invalid-params'
                  ? ('invalid-pack-id' as const)
                  : ('write-failed' as const),
            };
          }
          return modulePackStorage.deletePackDataWithinExclusive(packId);
        }),
      modulePackSecretStatus: (packId) => modulePacks.secretStatus(packId),
      modulePackSecretSet: (packId, secretId, value) =>
        modulePacks.secretSet(packId, secretId, value),
      modulePackSecretClear: (packId, secretId) => modulePacks.secretClear(packId, secretId),
      // Pack-facing presence (M4a-2; module check + rate limit M4b): see
      // modulepack-secret-has.ts. Only a boolean ever returns.
      modulePackSecretHas,
      modulePackNetworkFetch: (packId, moduleId, request) =>
        modulePackNetwork?.fetch(packId, moduleId, request) ??
        Promise.resolve({
          ok: false as const,
          reason: 'unsupported' as const,
          message: 'network fetch is unavailable',
        }),
      modulePackFiles: (packId, moduleId, request, parent) =>
        modulePackFiles?.operate(packId, moduleId, request, parent) ??
        Promise.resolve({
          ok: false as const,
          reason: 'unsupported' as const,
          message: 'files are unavailable',
        }),
      modulePackFolders: (packId, moduleId, request, parent) =>
        modulePackFolders?.operate(packId, moduleId, request, parent) ??
        Promise.resolve({
          ok: false as const,
          reason: 'unsupported' as const,
          message: 'folders are unavailable',
        }),
      e2e: e2eMode,
      getAppMetrics: () => collectAppMetrics(windowManager.isReleased()),
      ackQuitFrom: windowManager.ackQuitFrom,
      ackFlushFrom: windowManager.ackFlushFrom,
      isDiscardingSender: windowManager.isDiscardingSender,
    });

    if (e2eMode) {
      (globalThis as unknown as Record<string, unknown>)['__layoutAppE2E'] = {
        trayAvailable: () => trayAvailable,
        hideToTray: () => windowManager.hideAllToTray(),
        showAll: () => showAllWindows(),
        firstHideCount: () => firstHideCount,
        closeToTray: () => trayCloseToTray,
        setModulePackNetworkStub: (
          stub: { resolve?: NetworkResolve; transport?: NetworkTransport } | null,
        ) => {
          e2eNetworkStub = stub;
        },
      };
    }

    windowManager.createMainWindow();
    if (showPending) {
      showPending = false;
      showAllWindows();
    }

    // Debounced private-storage writes must reach disk before exit, also
    // on windowless quits (last window closed) where no renderer flush
    // barrier runs. The gate holds the first before-quit while a flush is
    // pending (bounded), then re-issues the quit; see window-logic.ts.
    const storageFlushGate = createQuitFlushGate({
      hasPending: () => modulePackStorage.hasPendingFlush(),
      flush: () => modulePackStorage.flush(),
      quit: () => app.quit(),
      schedule: (fn, ms) => setTimeout(fn, ms),
      cancel: (handle) => clearTimeout(handle),
    });
    app.on('before-quit', (event) => {
      if (storageFlushGate.handleBeforeQuit()) {
        event.preventDefault();
        return;
      }
      if (quitMachine.quitting) return; // second before-quit is the real one: pass through
      if (!windowManager.beginQuit()) return; // no windows: nothing to wait for
      event.preventDefault();
    });

    app.on('activate', () => {
      showAllWindows();
    });

    app.on('will-quit', () => {
      hardExit.cancel();
      resources?.dispose();
      tray.destroy();
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform === 'darwin') return;
  // After releaseWhenHidden there are no windows by design; the tray keeps the
  // app alive until Show recreates them.
  if (appWindows?.isReleased()) return;
  app.quit();
});
