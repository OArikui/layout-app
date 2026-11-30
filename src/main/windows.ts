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
}

export function createWindowManager(options: WindowManagerOptions): WindowManager {
  const registry = new Map<string, BrowserWindow>();
  const labelByContents = new WeakMap<WebContents, string>();
  // A renderer can still send its pagehide save after 'close'. Ignore those writes
  // so they cannot recreate a layout file we are about to discard.
  const discardingContents = new WeakSet<WebContents>();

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

    window.on('close', () => {
      if (shouldDiscardWindowLayout(label, options.quitMachine.quitting)) {
        discardingContents.add(window.webContents);
      }
    });

    window.once('closed', () => {
      registry.delete(label);
      options.quitMachine.windowClosed(label);
      if (shouldDiscardWindowLayout(label, options.quitMachine.quitting)) {
        void options.store.remove(layoutDataName(label)).catch((error: unknown) => {
          console.error(`could not discard layout for ${label}`, error);
        });
      }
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

  return {
    createMainWindow(): BrowserWindow {
      const window = createWindow('main', APP_TITLE, 1280, 800);
      window.on('close', (event) => {
        if (options.quitMachine.quitting) return; // real quit in progress: let it close
        event.preventDefault();
        beginQuit();
      });
      return window;
    },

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
  };
}
