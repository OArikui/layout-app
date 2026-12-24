// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { BrowserHost, createHost } from '../../src/renderer/host';
import { createFakeHost } from './fake-host';

beforeEach(() => {
  localStorage.clear();
  delete window.layoutHost;
});

describe('BrowserHost', () => {
  it('saves, loads, lists and removes data', async () => {
    const host = new BrowserHost();
    expect(host.kind).toBe('browser');
    expect(host.windowLabel).toBe('main');

    await host.save('layout.main', '{"version":1}');
    await host.save('preset.two', 'two');
    await host.save('preset.one', 'one');

    expect(await host.load('layout.main')).toBe('{"version":1}');
    expect(await host.load('missing')).toBeNull();
    expect(await host.list('preset.')).toEqual(['preset.one', 'preset.two']);

    await host.remove('preset.one');
    expect(await host.list('preset.')).toEqual(['preset.two']);
    await expect(host.remove('preset.one')).resolves.toBeUndefined();
  });

  it('rejects invalid names like the Electron host', async () => {
    const host = new BrowserHost();
    await expect(host.save('../x', 'x')).rejects.toThrow('invalid name');
    await expect(host.load('.hidden')).rejects.toThrow('invalid name');
  });

  it('reads the window label from ?win=', () => {
    window.history.replaceState({}, '', '/?win=win-2');
    try {
      expect(new BrowserHost().windowLabel).toBe('win-2');
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  it('has no extra windows and a placeholder data path', async () => {
    const host = new BrowserHost();
    expect(await host.listWindows()).toEqual([]);
    expect(await host.dataPath()).toBe('(browser localStorage)');
    expect(await host.isFullscreen()).toBe(false);
    expect(await host.listModulePacks()).toEqual({ packs: [], warnings: [] });
    expect(await host.setModulePackEnabled('acme.tools', false)).toEqual({
      ok: false,
      reason: 'unsupported',
    });
  });
});

describe('createHost', () => {
  it('uses the injected Electron host when present', () => {
    const injected = createFakeHost({ kind: 'electron', windowLabel: 'main' });
    window.layoutHost = injected;
    expect(createHost()).toBe(injected);
  });

  it('falls back to BrowserHost in a plain browser', () => {
    expect(createHost()).toBeInstanceOf(BrowserHost);
  });
});
