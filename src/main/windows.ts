/**
 * BrowserWindow factory and registry. All windows share the same secure
 * webPreferences; only the window label passed to the preload differs.
 * The rules themselves live in `window-logic.ts` and `resource-logic.ts` (no
 * Electron import there).
 *
 * T16 adds two lifetime features on top of T06/T15:
 * - geometry persistence (`window.<label>.json`, debounced, sanity-checked)
 * - release: flush every renderer, destroy the windows, recreate on show.
 */
import { join } from 'node:path';
import { BrowserWindow, screen } from 'electron';
import type { WebContents } from 'electron';
import { IPC_CHANNELS } from '../shared/ipc';
import type { ModulePackApplyEvent, ModulePackUnloadEvent } from '../shared/modulepack-loader';
import type { DataStore } from './data';
import {
  createFlushBarrier,
  DEFAULT_FLUSH_TIMEOUT_MS,
} from './resource-logic';
import type { FlushBarrier } from './resource-logic';
import {
  geometryDataName,
  layoutDataName,
  parseWindowGeometry,
  sanitizeWindowGeometry,
  shouldDiscardWindowLayout,
  windowLabelFromGeometryName,
  windowLabelsFromDataNames,
} from './window-logic';
import type {
  DisplayBounds,
  QuitMachine,
  WindowGeometry,
} from './window-logic';

const APP_TITLE = 'Layout App';
const CASCADE_STEP_PX = 30;
const DEFAULT_GEOMETRY_DEBOUNCE_MS = 400;
const FALLBACK_NOTICE =
  'Layout could not be restored; a new layout was opened. / レイアウトを復元できなかったため、新規レイアウトで開きました。';

export interface WindowManagerOptions {
  readonly store: DataStore;
  readonly quitMachine: QuitMachine;
  readonly devServerUrl: string | undefined;
  readonly rendererIndexPath: string;
  /** Close-to-tray: closing the main window hides it instead of quitting (T15). */
  readonly shouldHideOnClose?: () => boolean;
  /** Called whenever the "all windows hidden" state may have changed. */
  readonly onVisibilityChanged?: () => void;
  /** Called when the main window was hidden to the tray (first-hide notice). */
  readonly onHiddenToTray?: () => void;
  readonly flushTimeoutMs?: number;
  readonly geometryDebounceMs?: number;
  /** Test-only mode flag: lets the renderer expose E2E timing hooks. */
  readonly e2e?: boolean;
  /** Test-only: ask the renderer to register the fixture module packs (E2E). */
  readonly e2eModulePacks?: boolean;
}

export interface WindowManager {
  /** Loads `window.<label>.json` into memory; call once before the first window. */
  loadGeometry(): Promise<void>;
  /** Creates the main window and installs its close-to-quit handler. */
  createMainWindow(): BrowserWindow;
  /** Creates an extra window, or focuses it when already open. */
  openWindow(label: string, title: string): void;
  /** Extra windows whose layout file survived the last exit. */
  listWindows(): Promise<string[]>;
  /** First quit request: notify renderers and arm the timeout. */
  beginQuit(): boolean;
  /** Acknowledgement from a renderer, identified by its webContents. */
  ackQuitFrom(sender: WebContents): void;
  /** True for a renderer whose window is closing and whose layout is discarded. */
  isDiscardingSender(sender: WebContents): boolean;
  hasWindows(): boolean;
  /** True when every registered window is hidden (tray or minimized). */
  allHidden(): boolean;
  /** True after releaseWhenHidden destroyed the windows. */
  isReleased(): boolean;
  /** Hides the main window to the tray (extra windows stay visible). */
  hideAllToTray(): void;
  /** Shows every window again, recreating them after a release. */
  showAll(): void;
  /** Flushes layouts, persists geometry and destroys every window. */
  releaseWindows(): Promise<boolean>;
  /** Persists the current geometry of every live window (called before quitting). */
  flushGeometry(): Promise<void>;
  /** Renderer acknowledgement for the release flush. */
  ackFlushFrom(sender: WebContents, success: boolean): void;
  /** Tells every window to stop running instances of a pack now (M3c-1). */
  broadcastModulePackUnload(event: ModulePackUnloadEvent): void;
  /** Tells every window a pack's live state changed (v0.5.0). */
  broadcastModulePackApply(event: ModulePackApplyEvent): void;
}

export function createWindowManager(options: WindowManagerOptions): WindowManager {
  const registry = new Map<string, BrowserWindow>();
  const labelByContents = new WeakMap<WebContents, string>();
  // A renderer can still send its pagehide save after 'close'. Ignore those writes
  // so they cannot recreate a layout file we are about to discard.
  const discardingContents = new WeakSet<WebContents>();
  // Windows whose close event was turned into a hide; the main-window handler must
  // see this before it starts the save-and-quit flow.
  const hiddenToTray = new WeakSet<BrowserWindow>();

  const geometryCache = new Map<string, WindowGeometry>();
  const geometryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let released = false;
  let releasing = false;
  let flushBarrier: FlushBarrier | null = null;
  let flushPromise: Promise<boolean> | null = null;
  // True while every window is hidden. Windows that finish loading later must not
  // show themselves: that would undo a tray hide and block releaseWhenHidden.
  let appHidden = false;

  function computeAllHidden(): boolean {
    if (registry.size === 0) return false;
    for (const window of registry.values()) {
      if (window.isVisible()) return false;
    }
    return true;
  }

  function notifyVisibility(): void {
    appHidden = computeAllHidden();
    try {
      options.onVisibilityChanged?.();
    } catch (error) {
      console.warn('visibility listener failed', error);
    }
  }

  function notifyHiddenToTray(): void {
    try {
      options.onHiddenToTray?.();
    } catch (error) {
      console.warn('tray hide listener failed', error);
    }
  }

  function displayBounds(): DisplayBounds[] {
    try {
      return screen.getAllDisplays().map((display) => ({
        x: display.workArea.x,
        y: display.workArea.y,
        width: display.workArea.width,
        height: display.workArea.height,
      }));
    } catch {
      return [];
    }
  }

  function readGeometry(window: BrowserWindow): WindowGeometry {
    return {
      bounds: window.getNormalBounds(),
      maximized: window.isMaximized(),
      fullscreen: window.isFullScreen(),
    };
  }

  async function persistGeometryNow(label: string, window: BrowserWindow): Promise<void> {
    if (window.isDestroyed()) return;
    const geometry = readGeometry(window);
    geometryCache.set(label, geometry);
    await options.store.save(
      geometryDataName(label),
      JSON.stringify({ version: 1, ...geometry }),
    );
  }

  function persistGeometry(label: string, window: BrowserWindow): void {
    if (releasing || options.quitMachine.quitting || window.isDestroyed()) return;
    void persistGeometryNow(label, window).catch((error: unknown) => {
      console.warn(`could not save geometry for ${label}`, error);
    });
  }

  function scheduleGeometrySave(label: string, window: BrowserWindow): void {
    // Window teardown emits move/resize/hide; saving there records a maximized or
    // half-closed rectangle. Quit persists geometry through flushGeometry() instead.
    if (releasing || options.quitMachine.quitting || window.isDestroyed()) return;
    const previous = geometryTimers.get(label);
    if (previous !== undefined) clearTimeout(previous);
    geometryTimers.set(
      label,
      setTimeout(() => {
        geometryTimers.delete(label);
        persistGeometry(label, window);
      }, options.geometryDebounceMs ?? DEFAULT_GEOMETRY_DEBOUNCE_MS),
    );
  }

  function createWindow(
    label: string,
    title: string,
    width: number,
    height: number,
    notice?: string,
  ): BrowserWindow {
    const restored = sanitizeWindowGeometry(geometryCache.get(label) ?? null, displayBounds(), {
      width,
      height,
    });
    const window = new BrowserWindow({
      ...(restored.x !== null && restored.y !== null ? { x: restored.x, y: restored.y } : {}),
      width: restored.width,
      height: restored.height,
      minWidth: 640,
      minHeight: 400,
      show: false,
      autoHideMenuBar: true,
      title,
      // Keep in sync with --color-bg in src/renderer/styles.css (avoids a white flash).
      backgroundColor: '#1d1d1d',
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
        additionalArguments: [`--layoutapp-window=${label}`],
      },
    });

    registry.set(label, window);
    labelByContents.set(window.webContents, label);

    if (restored.maximized) window.maximize();

    window.once('ready-to-show', () => {
      if (restored.fullscreen) window.setFullScreen(true);
      if (!appHidden) window.show();
      if (notice !== undefined) window.webContents.send(IPC_CHANNELS.notice, notice);
    });

    window.on('close', (event) => {
      if (options.quitMachine.quitting) return;
      // Close-to-tray applies to the main window; extra windows keep the T06
      // behavior (closing one discards its layout).
      if (label === 'main' && options.shouldHideOnClose?.()) {
        event.preventDefault();
        hiddenToTray.add(window);
        window.hide();
        notifyHiddenToTray();
        return;
      }
      if (!released && shouldDiscardWindowLayout(label, options.quitMachine.quitting)) {
        discardingContents.add(window.webContents);
      }
    });

    const saveSoon = (): void => scheduleGeometrySave(label, window);
    window.on('move', saveSoon);
    window.on('resize', saveSoon);
    window.on('maximize', saveSoon);
    window.on('unmaximize', saveSoon);
    window.on('enter-full-screen', saveSoon);
    window.on('leave-full-screen', saveSoon);
    window.on('hide', saveSoon);
    window.on('show', notifyVisibility);
    window.on('hide', notifyVisibility);
    window.on('minimize', notifyVisibility);
    window.on('restore', notifyVisibility);

    window.once('closed', () => {
      const timer = geometryTimers.get(label);
      if (timer !== undefined) {
        clearTimeout(timer);
        geometryTimers.delete(label);
      }
      registry.delete(label);
      options.quitMachine.windowClosed(label);
      flushBarrier?.windowClosed(label);
      // `released` is set before destroy(): a release is not a discard.
      if (!released && shouldDiscardWindowLayout(label, options.quitMachine.quitting)) {
        void options.store.remove(layoutDataName(label)).catch((error: unknown) => {
          console.error(`could not discard layout for ${label}`, error);
        });
      }
      notifyVisibility();
    });

    if (options.devServerUrl) {
      const url = new URL(options.devServerUrl);
      if (options.e2e) url.searchParams.set('e2e', '1');
      if (options.e2eModulePacks) url.searchParams.set('e2eModulePacks', '1');
      void window.loadURL(url.toString());
    } else if (options.e2e || options.e2eModulePacks) {
      const query: Record<string, string> = {};
      if (options.e2e) query['e2e'] = '1';
      if (options.e2eModulePacks) query['e2eModulePacks'] = '1';
      void window.loadFile(options.rendererIndexPath, { query });
    } else {
      void window.loadFile(options.rendererIndexPath);
    }
    return window;
  }

  function beginQuit(): boolean {
    if (options.quitMachine.quitting) return false;
    const labels = [...registry.keys()];
    if (labels.length === 0) return false; // nothing to save; let Electron quit directly
    options.quitMachine.start(labels);
    for (const window of registry.values()) {
      window.webContents.send(IPC_CHANNELS.beforeQuit);
    }
    return true;
  }

  function flushAll(): Promise<boolean> {
    if (flushPromise) return flushPromise;
    if (registry.size === 0) return Promise.resolve(true);
    flushPromise = new Promise<boolean>((resolve) => {
      flushBarrier = createFlushBarrier({
        schedule: (fn, ms) => setTimeout(fn, ms),
        cancel: (handle) => clearTimeout(handle),
        timeoutMs: options.flushTimeoutMs ?? DEFAULT_FLUSH_TIMEOUT_MS,
        onDone: (success) => {
          flushBarrier = null;
          flushPromise = null;
          resolve(success);
        },
      });
      flushBarrier.start([...registry.keys()]);
      for (const window of registry.values()) {
        window.webContents.send(IPC_CHANNELS.flush);
      }
    });
    return flushPromise;
  }

  function createMainWindow(): BrowserWindow {
    const window = createWindow('main', APP_TITLE, 1280, 800);
    window.on('close', (event) => {
      if (options.quitMachine.quitting) return; // real quit in progress: let it close
      if (hiddenToTray.has(window)) return; // the close was already turned into a hide
      event.preventDefault();
      beginQuit();
    });
    return window;
  }

  /** Show must never leave the app as a dead tray icon. */
  function createMainWindowWithFallback(): void {
    try {
      createMainWindow();
      return;
    } catch (first) {
      console.error('could not recreate the main window; retrying', first);
    }
    try {
      createMainWindow();
      return;
    } catch (second) {
      console.error('could not recreate the main window; using a fresh layout', second);
    }

    geometryCache.delete('main');
    void options.store.remove(layoutDataName('main')).catch(() => undefined);
    void options.store.remove(geometryDataName('main')).catch(() => undefined);
    try {
      createWindow('main', APP_TITLE, 1280, 800, FALLBACK_NOTICE);
    } catch (third) {
      console.error('tray could not show any window', third);
    }
  }

  return {
    async loadGeometry(): Promise<void> {
      try {
        const names = await options.store.list('window.');
        for (const name of names) {
          const label = windowLabelFromGeometryName(name);
          if (label === null) continue;
          const geometry = parseWindowGeometry(await options.store.load(name));
          if (geometry !== null) geometryCache.set(label, geometry);
        }
      } catch (error) {
        console.warn('could not load window geometry', error);
      }
    },

    createMainWindow,

    openWindow(label: string, title: string): void {
      if (options.quitMachine.quitting) return;
      if (registry.size === 0) {
        // Recreate the main window first; its renderer restores the extra windows.
        released = false;
        createMainWindowWithFallback();
        return;
      }
      const existing = registry.get(label);
      if (existing) {
        existing.focus();
        return;
      }
      const main = registry.get('main');
      const offset = CASCADE_STEP_PX * registry.size;
      const window = createWindow(label, title, 1000, 700);
      if (main) {
        const bounds = main.getBounds();
        window.setBounds({ x: bounds.x + offset, y: bounds.y + offset });
      }
    },

    async listWindows(): Promise<string[]> {
      return windowLabelsFromDataNames(await options.store.list('layout.win-'));
    },

    beginQuit,

    ackQuitFrom(sender: WebContents): void {
      const label = labelByContents.get(sender);
      if (label !== undefined) options.quitMachine.ack(label);
    },

    isDiscardingSender(sender: WebContents): boolean {
      return discardingContents.has(sender);
    },

    hasWindows(): boolean {
      return registry.size > 0;
    },

    allHidden(): boolean {
      return computeAllHidden();
    },

    isReleased(): boolean {
      return released;
    },

    hideAllToTray(): void {
      const main = registry.get('main');
      if (main) {
        hiddenToTray.add(main);
        main.hide();
        notifyHiddenToTray();
      }
      notifyVisibility();
    },

    showAll(): void {
      if (released) {
        released = false;
        createMainWindowWithFallback();
        return;
      }
      if (registry.size === 0) {
        createMainWindowWithFallback();
        return;
      }
      for (const window of registry.values()) {
        hiddenToTray.delete(window);
        if (window.isMinimized()) window.restore();
        window.show();
      }
      registry.get('main')?.focus();
      notifyVisibility();
    },

    async flushGeometry(): Promise<void> {
      for (const [label, window] of [...registry.entries()]) {
        const timer = geometryTimers.get(label);
        if (timer !== undefined) {
          clearTimeout(timer);
          geometryTimers.delete(label);
        }
        if (window.isDestroyed()) continue;
        try {
          await persistGeometryNow(label, window);
        } catch (error) {
          console.warn(`could not save geometry for ${label}`, error);
        }
      }
    },

    async releaseWindows(): Promise<boolean> {
      if (released) return true;
      if (releasing) return false;
      if (registry.size === 0) {
        released = true;
        return true;
      }
      releasing = true;
      try {
        // Safety rule: never destroy a window whose layout did not reach disk.
        if (!(await flushAll())) return false;

        try {
          await Promise.all(
            [...registry.entries()].map(([label, window]) => persistGeometryNow(label, window)),
          );
        } catch (error) {
          console.warn('could not persist window geometry; keeping the windows', error);
          return false;
        }

        released = true;
        for (const window of [...registry.values()]) {
          hiddenToTray.delete(window);
          window.destroy();
        }
        registry.clear();
        notifyVisibility();
        return true;
      } finally {
        releasing = false;
      }
    },

    ackFlushFrom(sender: WebContents, success: boolean): void {
      const label = labelByContents.get(sender);
      if (label !== undefined) flushBarrier?.ack(label, success);
    },

    broadcastModulePackUnload(event: ModulePackUnloadEvent): void {
      for (const window of registry.values()) {
        if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
          window.webContents.send(IPC_CHANNELS.modulePackUnload, event);
        }
      }
    },

    broadcastModulePackApply(event: ModulePackApplyEvent): void {
      for (const window of registry.values()) {
        if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
          window.webContents.send(IPC_CHANNELS.modulePackApply, event);
        }
      }
    },
  };
}
