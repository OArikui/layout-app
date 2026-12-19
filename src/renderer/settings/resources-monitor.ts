// Read-only resource monitor for the Resources settings category (T16).
// Polls main every 2 s and stops as soon as the category is left / dialog closes.
import type { HostAPI } from '../../shared/host';
import type { AppMetrics } from '../../shared/resources';
import { t } from '../i18n';

const POLL_MS = 2000;

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function typeLabel(type: string): string {
  switch (type) {
    case 'Browser':
      return t('settings.resources.monitor.type.Browser');
    case 'Renderer':
      return t('settings.resources.monitor.type.Renderer');
    case 'GPU':
      return t('settings.resources.monitor.type.GPU');
    case 'Utility':
      return t('settings.resources.monitor.type.Utility');
    default:
      return t('settings.resources.monitor.type.Other');
  }
}

export interface ResourceMonitor {
  el: HTMLElement;
  destroy(): void;
}

export function createResourceMonitor(host: HostAPI): ResourceMonitor {
  const el = h('div', 'resources-monitor');
  const head = h('div', 'resources-monitor-head');
  const title = h('div', 'settings-section-title', t('settings.resources.monitor.title'));
  const released = h('span', 'settings-badge resources-released', t('settings.resources.monitor.released'));
  const note = h('div', 'settings-note', t('settings.resources.monitor.note'));
  head.append(title, note, released);
  el.append(head);

  const body = h('div', 'resources-monitor-body');
  el.append(body);

  let timer: number | undefined;
  let disposed = false;

  function render(metrics: AppMetrics): void {
    body.textContent = '';
    released.classList.toggle('is-visible', metrics.windowsReleased);
    if (!metrics.available) {
      body.append(h('div', 'dlg-empty', t('settings.resources.monitor.unavailable')));
      return;
    }
    body.dataset.windowsReleased = String(metrics.windowsReleased);
    const table = h('div', 'resources-table');
    const header = h('div', 'resources-row resources-row--head');
    header.append(
      h('span', 'resources-cell', t('settings.resources.monitor.process')),
      h('span', 'resources-cell', t('settings.resources.monitor.memory')),
      h('span', 'resources-cell', t('settings.resources.monitor.cpu')),
    );
    table.append(header);
    for (const process of metrics.processes) {
      const row = h('div', 'resources-row');
      row.dataset.processType = process.type;
      const label = h('span', 'resources-cell', typeLabel(process.type));
      if (process.count > 1) label.append(h('span', 'resources-count', ` ×${process.count}`));
      row.append(
        label,
        h('span', 'resources-cell resources-value', `${process.workingSetMb.toFixed(1)} MB`),
        h('span', 'resources-cell resources-value', `${process.cpuPercent.toFixed(1)} %`),
      );
      table.append(row);
    }
    const total = h('div', 'resources-row resources-row--total');
    total.append(
      h('span', 'resources-cell', t('settings.resources.monitor.total')),
      h('span', 'resources-cell resources-value', `${metrics.totalWorkingSetMb.toFixed(1)} MB`),
      h('span', 'resources-cell resources-value', `${metrics.totalCpuPercent.toFixed(1)} %`),
    );
    table.append(total);
    body.append(table);
  }

  async function poll(): Promise<void> {
    try {
      const metrics = await host.appMetrics();
      if (!disposed) render(metrics);
    } catch {
      if (!disposed) {
        body.textContent = '';
        body.append(h('div', 'dlg-empty', t('settings.resources.monitor.unavailable')));
      }
    }
  }

  body.append(h('div', 'dlg-empty', t('settings.resources.monitor.loading')));
  void poll();
  timer = window.setInterval(() => void poll(), POLL_MS);

  return {
    el,
    destroy(): void {
      disposed = true;
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
    },
  };
}
