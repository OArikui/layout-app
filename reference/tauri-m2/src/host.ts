// ホスト(Tauri / ブラウザ)依存の処理をここに閉じ込める。
// エディタ・レイアウト・プラグインは HostAPI だけを呼ぶ。
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';

export interface HostAPI {
  readonly kind: 'tauri' | 'browser';
  /** このウィンドウのラベル(メインは 'main') */
  readonly windowLabel: string;
  load(name: string): Promise<string | null>;
  save(name: string, text: string): Promise<void>;
  remove(name: string): Promise<void>;
  /** prefix で始まる保存名の一覧(prefix は含んだまま返す) */
  list(prefix: string): Promise<string[]>;
  dataPath(): Promise<string>;
  /** 前回終了時に開いていた追加ウィンドウのラベル */
  listWindows(): Promise<string[]>;
  openWindow(label: string, title: string): Promise<void>;
  setFullscreen(on: boolean): Promise<void>;
  isFullscreen(): Promise<boolean>;
  onBeforeQuit(handler: () => Promise<void> | void): void;
  quit(): Promise<void>;
}

class TauriHost implements HostAPI {
  readonly kind = 'tauri' as const;
  readonly windowLabel: string;

  constructor() {
    this.windowLabel = getCurrentWindow().label;
  }
  load(name: string): Promise<string | null> {
    return invoke<string | null>('data_load', { name });
  }
  save(name: string, text: string): Promise<void> {
    return invoke<void>('data_save', { name, text });
  }
  remove(name: string): Promise<void> {
    return invoke<void>('data_delete', { name });
  }
  list(prefix: string): Promise<string[]> {
    return invoke<string[]>('data_list', { prefix });
  }
  dataPath(): Promise<string> {
    return invoke<string>('data_path');
  }
  listWindows(): Promise<string[]> {
    return invoke<string[]>('windows_list');
  }
  openWindow(label: string, title: string): Promise<void> {
    return invoke<void>('window_open', { label, title });
  }
  setFullscreen(on: boolean): Promise<void> {
    return getCurrentWindow().setFullscreen(on);
  }
  isFullscreen(): Promise<boolean> {
    return getCurrentWindow().isFullscreen();
  }
  onBeforeQuit(handler: () => Promise<void> | void): void {
    void listen('app-before-quit', () => {
      void handler();
    });
  }
  quit(): Promise<void> {
    return invoke<void>('quit_app');
  }
}

const LS = 'layoutapp.';

/** ブラウザ単体(npm run dev)での代替実装。localStorage に保存する */
class BrowserHost implements HostAPI {
  readonly kind = 'browser' as const;
  readonly windowLabel: string;

  constructor() {
    this.windowLabel = new URLSearchParams(window.location.search).get('win') ?? 'main';
  }
  load(name: string): Promise<string | null> {
    try {
      return Promise.resolve(localStorage.getItem(LS + name));
    } catch {
      return Promise.resolve(null);
    }
  }
  save(name: string, text: string): Promise<void> {
    try {
      localStorage.setItem(LS + name, text);
    } catch {
      /* ベストエフォート */
    }
    return Promise.resolve();
  }
  remove(name: string): Promise<void> {
    try {
      localStorage.removeItem(LS + name);
    } catch {
      /* ベストエフォート */
    }
    return Promise.resolve();
  }
  list(prefix: string): Promise<string[]> {
    const out: string[] = [];
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && k.startsWith(LS + prefix)) out.push(k.slice(LS.length));
      }
    } catch {
      /* ベストエフォート */
    }
    return Promise.resolve(out.sort());
  }
  dataPath(): Promise<string> {
    return Promise.resolve('(browser localStorage)');
  }
  listWindows(): Promise<string[]> {
    return Promise.resolve([]);
  }
  openWindow(label: string): Promise<void> {
    const url = `${window.location.pathname}?win=${encodeURIComponent(label)}`;
    window.open(url, `layoutapp-${label}`, 'popup,width=1000,height=700');
    return Promise.resolve();
  }
  async setFullscreen(on: boolean): Promise<void> {
    try {
      if (on) await document.documentElement.requestFullscreen();
      else if (document.fullscreenElement) await document.exitFullscreen();
    } catch {
      /* 非対応環境では無視 */
    }
  }
  isFullscreen(): Promise<boolean> {
    return Promise.resolve(!!document.fullscreenElement);
  }
  onBeforeQuit(handler: () => Promise<void> | void): void {
    window.addEventListener('beforeunload', () => {
      void handler();
    });
  }
  quit(): Promise<void> {
    return Promise.resolve();
  }
}

export function createHost(): HostAPI {
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  return isTauri ? new TauriHost() : new BrowserHost();
}
