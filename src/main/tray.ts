/**
 * System tray (T15, ADR-0008). The tray is the only place that can bring back windows
 * after they were hidden or released (T16), so creating it is best effort but never
 * fatal: a platform without tray support must not stop the app from starting.
 */
import { Menu, Tray, nativeImage } from 'electron';
import { trayLabels } from '../shared/tray';
import type { TrayLang } from '../shared/tray';

// 32x32 RGBA PNG with the app's blue grid mark. Bundled as data so no extra file
// has to be packaged or resolved relative to __dirname.
const ICON_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAYElEQVR42mNgIBPsu/MfBdMdDE8HxK78/58eeNQBRDlATcsEL9535z8KJqR+1AGjDhh1wOB1AHJ5jqwI3QJKMZrZiDpk1AED7oDRXDDqgFEHjDpgtFU8qBww2jccCAcAAEovRerxgEZfAAAAAElFTkSuQmCC';

const TOOLTIP = 'Layout App';

export interface TrayCallbacks {
  show(): void;
  hide(): void;
  quit(): void;
}

export interface TrayController {
  isAvailable(): boolean;
  destroy(): void;
}

export interface TrayOptions {
  /** False when the env disables the tray; no icon is created. */
  readonly enabled?: boolean;
  readonly lang?: TrayLang;
}

export function createTray(callbacks: TrayCallbacks, options: TrayOptions = {}): TrayController {
  let tray: Tray | null = null;
  const labels = trayLabels(options.lang ?? 'ja');

  function buildMenu(): Menu {
    return Menu.buildFromTemplate([
      { label: labels.show, click: () => callbacks.show() },
      { label: labels.hide, click: () => callbacks.hide() },
      { type: 'separator' },
      // Quit is always available, even when closing the window only hides it.
      { label: labels.quit, click: () => callbacks.quit() },
    ]);
  }

  if (options.enabled !== false) {
    try {
      tray = new Tray(nativeImage.createFromDataURL(`data:image/png;base64,${ICON_PNG_BASE64}`));
      tray.setToolTip(TOOLTIP);
      tray.on('click', () => callbacks.show());
      tray.on('double-click', () => callbacks.show());
      tray.setContextMenu(buildMenu());
    } catch (error) {
      console.warn('tray is not available', error);
      tray = null;
    }
  }

  return {
    isAvailable(): boolean {
      return tray !== null;
    },
    destroy(): void {
      tray?.destroy();
      tray = null;
    },
  };
}
