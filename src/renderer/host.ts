/**
 * Renderer-side host implementations.
 *
 * `createHost()` returns the Electron host injected by the preload bridge, or a
 * localStorage-backed `BrowserHost` when the UI runs in a plain browser (vite
 * dev without Electron, jsdom tests).
 */
import { assertValidDataName } from '../shared/data-name';
import type { HostAPI } from '../shared/host';

const STORAGE_PREFIX = 'layoutapp.';

export class BrowserHost implements HostAPI {
  readonly kind = 'browser' as const;
  readonly windowLabel: string;

  constructor() {
    const label = new URLSearchParams(window.location.search).get('win');
    this.windowLabel = label !== null && label.length > 0 ? label : 'main';
  }

  async load(name: string): Promise<string | null> {
    const key = STORAGE_PREFIX + assertValidDataName(name);
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  async save(name: string, text: string): Promise<void> {
    const key = STORAGE_PREFIX + assertValidDataName(name);
    try {
      localStorage.setItem(key, text);
    } catch {
      /* Best effort: storage can be disabled or full. */
    }
  }

  async remove(name: string): Promise<void> {
    const key = STORAGE_PREFIX + assertValidDataName(name);
    try {
      localStorage.removeItem(key);
    } catch {
      /* Best effort. */
    }
  }

  async list(prefix: string): Promise<string[]> {
    const names: string[] = [];
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (key !== null && key.startsWith(STORAGE_PREFIX + prefix)) {
          names.push(key.slice(STORAGE_PREFIX.length));
        }
      }
    } catch {
      /* Best effort. */
    }
    return names.sort();
  }

  async dataPath(): Promise<string> {
    return '(browser localStorage)';
  }

  async listWindows(): Promise<string[]> {
    return [];
  }

  async openWindow(label: string, _title: string): Promise<void> {
    const url = `${window.location.pathname}?win=${encodeURIComponent(label)}`;
    window.open(url, `layoutapp-${label}`, 'popup,width=1000,height=700');
  }

  async setFullscreen(on: boolean): Promise<void> {
    try {
      if (on) await document.documentElement.requestFullscreen();
      else if (document.fullscreenElement) await document.exitFullscreen();
    } catch {
      /* Unsupported environment: ignore. */
    }
  }

  async isFullscreen(): Promise<boolean> {
    return Boolean(document.fullscreenElement);
  }

  onBeforeQuit(handler: () => Promise<void> | void): void {
    window.addEventListener('beforeunload', () => {
      void handler();
    });
  }

  async quit(): Promise<void> {
    /* A plain browser tab cannot close itself reliably; nothing to do. */
  }
}

export function createHost(): HostAPI {
  if (typeof window !== 'undefined' && window.layoutHost) return window.layoutHost;
  return new BrowserHost();
}
