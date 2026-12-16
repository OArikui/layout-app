/**
 * BrowserWindow factory and registry. All windows share the same secure
 * webPreferences; only the window label passed to the preload differs.
 * The rules themselves live in `window-logic.ts` (no Electron import there).
 */
import { join } from 'node:path';
import { BrowserWindow } from 'electron';
import type { WebContents } from 'electron';
import { IPC_CHANNELS } from '../shared/ipc';
import type { DataStore } from './data';
import {
  layoutDataName,
  shouldDiscardWindowLayout,
  windowLabelsFromDataNames,
} from './window-logic';
import type { QuitMachine } from './window-logic';

const APP_TITLE = 'Layout App';
const CASCADE_STEP_PX = 30;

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
}

export interface WindowManager {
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
  /** Hides the main window to the tray (extra windows stay visible). */
  hideAllToTray(): void;
  /** Shows every window again, or recreates the main window when none exist. */
  showAll(): void;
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

  function notifyVisibility(): void {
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

  function createWindow(
    label: string,
    title: string,
    width: number,
    height: number,
  ): BrowserWindow {
    const window = new BrowserWindow({
      width,
      height,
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
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
        additionalArguments: [`--layoutapp-window=${label}`],
      },
    });

    registry.set(label, window);
    labelByContents.set(window.webContents, label);

    window.once('ready-to-show', () => {
      window.show();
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
      if (shouldDiscardWindowLayout(label, options.quitMachine.quitting)) {
        discardingContents.add(window.webContents);
      }
    });

    window.on('show', notifyVisibility);
    window.on('hide', notifyVisibility);
    window.on('minimize', notifyVisibility);
    window.on('restore', notifyVisibility);

    window.once('closed', () => {
      registry.delete(label);
      options.quitMachine.windowClosed(label);
      if (shouldDiscardWindowLayout(label, options.quitMachine.quitting)) {
        void options.store.remove(layoutDataName(label)).catch((error: unknown) => {
          console.error(`could not discard layout for ${label}`, error);
        });
      }
      notifyVisibility();
    });

    if (options.devServerUrl) {
      void window.loadURL(options.devServerUrl);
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

  return {
    createMainWindow,

    openWindow(label: string, title: string): void {
      if (options.quitMachine.quitting) return;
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
      if (registry.size === 0) return false;
      for (const window of registry.values()) {
        if (window.isVisible()) return false;
      }
      return true;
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
      if (registry.size === 0) {
        // T15: nothing can destroy windows yet, but the T16 release step can.
        createMainWindow();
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
  };
}
