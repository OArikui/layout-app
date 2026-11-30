import type { HostAPI } from '../shared/host';

/**
 * Mounts the scaffold shell. The Screen/layout engine replaces the placeholder in T05,
 * but the topbar/screen/statusbar structure stays.
 */
export function mountApp(doc: Document, host: HostAPI | undefined): void {
  const status = doc.getElementById('statusbar');
  if (!status) throw new Error('missing #statusbar');

  status.textContent = formatStatus(host);
  status.dataset['ready'] = 'true';
}

export function formatStatus(host: HostAPI | undefined): string {
  if (!host) return '';
  return `${host.kind === 'electron' ? 'Electron' : 'Browser'} · ${host.windowLabel}`;
}
