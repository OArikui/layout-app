// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';
import type { EditorContext, EditorInstance } from '../../src/renderer/editors';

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

describe('resize drag (jsdom)', () => {
  it('does not rebuild area/editor DOM, throttles onResize to one per frame and writes the store only on pointerup', async () => {
    document.body.innerHTML = '<div id="topbar"></div><div id="screen"></div><div id="statusbar"></div>';
    const screenEl = document.getElementById('screen') as HTMLElement;
    const W = 1000;
    const H = 700;
    Object.defineProperty(screenEl, 'clientWidth', { value: W, configurable: true });
    Object.defineProperty(screenEl, 'clientHeight', { value: H, configurable: true });
    screenEl.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: W, bottom: H, width: W, height: H, x: 0, y: 0, toJSON() {} }) as DOMRect;

    // Fake rAF: frames are delivered only when the test flushes them.
    const frames = new Map<number, FrameRequestCallback>();
    let seq = 0;
    window.requestAnimationFrame = (cb) => {
      const id = ++seq;
      frames.set(id, cb);
      return id;
    };
    window.cancelAnimationFrame = (id) => {
      frames.delete(id);
    };
    const flushFrame = (): void => {
      const due = [...frames.values()];
      frames.clear();
      for (const cb of due) cb(0);
    };

    let resizeCalls = 0;
    const { registerEditor } = await import('../../src/renderer/editors');
    const { createHost } = await import('../../src/renderer/host');
    const { Keymap } = await import('../../src/renderer/keymap');
    const { Store } = await import('../../src/renderer/layout/store');
    const { setEditor } = await import('../../src/renderer/layout/ops');
    const { listAreas } = await import('../../src/renderer/layout/geometry');
    const { Screen } = await import('../../src/renderer/screen');
    const { setLang } = await import('../../src/renderer/i18n');

    registerEditor({
      id: 'perf-test-editor',
      title: { ja: '性能テスト', en: 'Perf test' },
      create: (_ctx: EditorContext): EditorInstance => ({
        el: document.createElement('div'),
        onResize: () => {
          resizeCalls += 1;
        },
      }),
    });

    const host = createHost();
    const keymap = new Keymap();
    await keymap.load(host);
    const store = await Store.create(host, `layout.drag-${Date.now()}`);
    setLang(store.state.lang);
    const id = listAreas(store.root)[0]?.id;
    if (!id) throw new Error('expected an area');
    store.commit(setEditor(store.root, id, 'perf-test-editor'));
    const status = document.getElementById('statusbar') as HTMLElement;
    const screen = new Screen(screenEl, store, status, host, keymap);
    resizeCalls = 0; // ignore the initial layout

    const structuralChanges: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of [...record.addedNodes, ...record.removedNodes]) {
          if (!(node instanceof HTMLElement)) continue;
          if (
            node.matches('.area') ||
            node.closest('.area-body') ||
            node.querySelector('.area, .area-body > *')
          ) {
            structuralChanges.push(`${record.type}:${node.className}`);
          }
        }
      }
    });
    observer.observe(screenEl, { childList: true, subtree: true });

    let storeEmits = 0;
    store.subscribe(() => {
      storeEmits += 1;
    });
    const me = (type: string, x: number, y: number) =>
      new window.MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true });

    const edge = screenEl.querySelector('.edge') as HTMLElement;
    expect(edge).toBeTruthy();
    edge.dispatchEvent(me('pointerdown', 220, 300));
    expect(storeEmits).toBe(0);

    for (let i = 0; i < 100; i += 1) {
      window.dispatchEvent(me('pointermove', 220 + i * 2, 300));
      if (i % 4 === 3) {
        const before = resizeCalls;
        flushFrame();
        expect(resizeCalls - before).toBeLessThanOrEqual(1);
      }
    }
    await Promise.resolve(); // let the MutationObserver deliver its records
    expect(structuralChanges).toEqual([]);
    expect(storeEmits).toBe(0); // still no store write mid-drag

    window.dispatchEvent(me('pointerup', 420, 300));
    await Promise.resolve();
    expect(storeEmits).toBe(1); // one commit on pointerup
    expect(frames.size).toBe(0);
    expect(screen.isAreaFullscreen).toBe(false);
    observer.disconnect();
  });
});
