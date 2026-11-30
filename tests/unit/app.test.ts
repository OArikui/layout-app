import { describe, expect, it } from 'vitest';
import { formatStatus, mountApp } from '../../src/renderer/app';
import { createFakeHost } from './fake-host';

describe('mountApp', () => {
  it('shows the host runtime in the status bar', () => {
    document.body.innerHTML = '<div id="app"><footer id="statusbar"></footer></div>';

    mountApp(document, createFakeHost({ kind: 'electron', windowLabel: 'main' }));

    const status = document.querySelector('#statusbar');
    expect(status?.textContent).toBe('Electron · main');
    expect(status?.getAttribute('data-ready')).toBe('true');
  });

  it('fails loudly when the root markup is missing', () => {
    document.body.innerHTML = '';
    expect(() => mountApp(document, undefined)).toThrow('missing #statusbar');
  });
});

describe('formatStatus', () => {
  it('renders nothing when the host is unavailable', () => {
    expect(formatStatus(undefined)).toBe('');
  });

  it('labels the browser host and its window', () => {
    expect(formatStatus(createFakeHost({ kind: 'browser', windowLabel: 'win-1' }))).toBe(
      'Browser · win-1',
    );
  });
});
