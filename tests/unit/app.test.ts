import { describe, expect, it } from 'vitest';
import { formatStatus, mountApp } from '../../src/renderer/app';

describe('mountApp', () => {
  it('shows the runtime information from the preload bridge', () => {
    document.body.innerHTML = '<div id="app"><footer id="statusbar"></footer></div>';

    mountApp(document, {
      getInfo: () => ({ electron: '45.0.0', chrome: '140.0.0', platform: 'win32' }),
    });

    const status = document.querySelector('#statusbar');
    expect(status?.textContent).toBe('Electron 45.0.0 · win32');
    expect(status?.getAttribute('data-ready')).toBe('true');
  });

  it('fails loudly when the root markup is missing', () => {
    document.body.innerHTML = '';
    expect(() => mountApp(document, undefined)).toThrow('missing #statusbar');
  });
});

describe('formatStatus', () => {
  it('renders nothing when the bridge is unavailable (plain browser)', () => {
    expect(formatStatus(undefined)).toBe('');
  });
});
