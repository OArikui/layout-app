// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createFakeHost } from './fake-host';
import type { ModulePackLoadResult } from '../../src/shared/modulepack-loader';
import type { ModulePackManifest } from '../../src/shared/modulepack';
import {
  clearModulePacksForTests,
  registerBuiltinEditors,
} from '../../src/renderer/editors';
import { Keymap } from '../../src/renderer/keymap';
import { listAreas } from '../../src/renderer/layout/geometry';
import { setEditor } from '../../src/renderer/layout/ops';
import { Store } from '../../src/renderer/layout/store';
import { loadDeclarativeModulePacks } from '../../src/renderer/modulepack-boot';
import { Screen } from '../../src/renderer/screen';

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    class RO {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.ResizeObserver = RO as unknown as typeof ResizeObserver;
  }
});

function packResult(id: string, key: string): ModulePackLoadResult {
  const manifest: ModulePackManifest = {
    id,
    name: { ja: id, en: id },
    version: '1.0.0',
    apiVersion: 1,
    permissions: ['commands'],
    modules: [
      {
        id: 'panel',
        title: { ja: 'パネル', en: 'Panel' },
        entry: 'modules/panel.js',
        keymap: [{ key, command: 'toggle' }],
      },
    ],
  };
  return {
    dirName: id,
    enabled: true,
    consent: 'granted',
    servedThisLaunch: true,
    status: 'ok',
    manifest,
    permissions: ['commands'],
    assetCount: 0,
    errors: [],
    warnings: [],
  };
}

const tick = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 10));
};

/**
 * Forged `input.keydown` containment: pack code can send arbitrary bridge
 * messages, so a forwarded key must only reach the sending module's area
 * and allowlisted host commands — never the hovered area or destructive
 * global commands. Real host-focus keys keep the old behavior.
 */
describe('forwarded module keys (forgery containment)', () => {
  it('pins forwarded keys to the sending area and the allowlist', async () => {
    clearModulePacksForTests();
    registerBuiltinEditors();
    const opened: string[] = [];
    const host = createFakeHost({
      listModulePacks: async () => ({
        packs: [packResult('acme.one', 'ctrl+alt+r'), packResult('acme.two', 'ctrl+alt+u')],
        warnings: [],
      }),
      openWindow: async (label) => {
        opened.push(label);
      },
    });
    await loadDeclarativeModulePacks(host);

    document.body.innerHTML = '<div id="screen"></div><div id="statusbar"></div>';
    const screenEl = document.getElementById('screen') as HTMLElement;
    Object.defineProperty(screenEl, 'clientWidth', { value: 1000, configurable: true });
    Object.defineProperty(screenEl, 'clientHeight', { value: 700, configurable: true });
    const keymap = new Keymap();
    await keymap.load(host);
    const store = await Store.create(host, 'layout.main');
    const areas = listAreas(store.root);
    expect(areas.length).toBeGreaterThanOrEqual(2);
    const [areaOne, areaTwo] = areas as [(typeof areas)[0], (typeof areas)[0]];
    store.commit(
      setEditor(
        setEditor(store.root, areaOne.id, 'acme.one/panel'),
        areaTwo.id,
        'acme.two/panel',
      ),
    );
    new Screen(
      screenEl,
      store,
      document.getElementById('statusbar') as HTMLElement,
      host,
      keymap,
    );

    const areaEl = (id: string): HTMLElement =>
      screenEl.querySelector(`.area[data-area-id="${id}"]`) as HTMLElement;
    const frameOne = areaEl(areaOne.id).querySelector('iframe') as HTMLIFrameElement;
    const frameTwo = areaEl(areaTwo.id).querySelector('iframe') as HTMLIFrameElement;
    expect(frameOne).not.toBeNull();
    expect(frameTwo).not.toBeNull();

    // Capture the bridge port handed to module one, then speak as the pack.
    const inits: Array<{ ports: MessagePort[] | undefined }> = [];
    const target = frameOne.contentWindow as Window;
    target.postMessage = ((message: unknown, _origin: string, transfer?: MessagePort[]) => {
      inits.push({ ports: transfer });
      void message;
    }) as typeof target.postMessage;
    frameOne.dispatchEvent(new window.Event('load'));
    // A second load (location.reload / navigation) must not re-initialize.
    frameOne.dispatchEvent(new window.Event('load'));
    expect(inits).toHaveLength(1);
    const port = inits[0]?.ports?.[0];
    if (!port) throw new Error('no bridge port captured');
    const send = (method: string, params: Record<string, unknown>): void => {
      port.postMessage({ v: 1, id: null, kind: 'event', method, params });
    };
    const key = (code: string, k: string): void => {
      send('input.keydown', { code, key: k, ctrlKey: true, altKey: true });
    };

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const warnedAbout = (text: string): boolean =>
      warn.mock.calls.some((call) => String(call[0]).includes(text));

    // Hover area two: forged keys from area one must not reach it.
    areaEl(areaTwo.id).dispatchEvent(new window.MouseEvent('pointerenter'));
    send('lifecycle.ready', {});
    await tick();

    // Other area's module keymap does not fire.
    key('KeyU', 'u');
    await tick();
    expect(warnedAbout('acme.two/panel')).toBe(false);

    // Own module keymap fires (unregistered command -> warned no-op).
    key('KeyR', 'r');
    await tick();
    expect(warnedAbout('acme.one/panel')).toBe(true);

    // Excluded global command (area to new window) is ignored.
    key('KeyN', 'n');
    await tick();
    expect(opened).toEqual([]);

    // Allowlisted global command acts on the sending area, not the hovered.
    send('input.keydown', { code: 'Space', key: ' ', ctrlKey: true });
    await tick();
    expect(areaEl(areaOne.id).classList.contains('maximized')).toBe(true);
    expect(areaEl(areaTwo.id).classList.contains('maximized')).toBe(false);
    send('input.keydown', { code: 'Space', key: ' ', ctrlKey: true });
    await tick();
    expect(areaEl(areaOne.id).classList.contains('maximized')).toBe(false);

    // Real host-focus keys are unchanged: Ctrl+Alt+N still opens a window
    // for the hovered area.
    document.body.dispatchEvent(
      new window.KeyboardEvent('keydown', {
        code: 'KeyN',
        key: 'n',
        ctrlKey: true,
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await tick();
    expect(opened).toHaveLength(1);
    warn.mockRestore();
    clearModulePacksForTests();
  });
});
