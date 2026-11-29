import type { AppInfo, LayoutAppBridge } from '../shared/app';

/**
 * Mounts the scaffold shell. The Screen/layout engine replaces the placeholder in T05,
 * but the topbar/screen/statusbar structure stays.
 */
export function mountApp(doc: Document, bridge: LayoutAppBridge | undefined): void {
  const status = doc.getElementById('statusbar');
  if (!status) throw new Error('missing #statusbar');

  status.textContent = formatStatus(bridge?.getInfo());
  status.dataset['ready'] = 'true';
}

export function formatStatus(info: AppInfo | undefined): string {
  if (!info) return '';
  return `Electron ${info.electron} · ${info.platform}`;
}
