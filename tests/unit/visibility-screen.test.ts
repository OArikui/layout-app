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

describe('Screen visibility notifications (jsdom)', () => {
  it('notifies only real transitions, including a hidden mount, and never after dispose', async () => {
    document.body.innerHTML = '<div id="topbar"></div><div id="screen"></div><div id="statusbar"></div>';
    const screenEl = document.getElementById('screen') as HTMLElement;
    Object.defineProperty(screenEl, 'clientWidth', { value: 1000, configurable: true });
    Object.defineProperty(screenEl, 'clientHeight', { value: 700, configurable: true });
    screenEl.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 1000, bottom: 700, width: 1000, height: 700, x: 0, y: 0, toJSON() {} }) as DOMRect;
    const setWindowVisibility = (state: 'visible' | 'hidden'): void => {
      Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    setWindowVisibility('visible');

    const events: string[] = [];
    const { registerEditor } = await import('../../src/renderer/editors');
    const { createHost } = await import('../../src/renderer/host');
    const { Keymap } = await import('../../src/renderer/keymap');
    const { Store } = await import('../../src/renderer/layout/store');
    const { setEditor } = await import('../../src/renderer/layout/ops');
    const { listAreas } = await import('../../src/renderer/layout/geometry');
    const { Screen } = await import('../../src/renderer/screen');
    const { setLang } = await import('../../src/renderer/i18n');

    registerEditor({
      id: 'vis-test-editor',
      title: { ja: '可視テスト', en: 'Visibility test' },
      create: (ctx: EditorContext): EditorInstance => {
        const box = document.createElement('div');
        box.textContent = `visible=${String(ctx.isVisible())}`;
        return {
          el: box,
          onVisibilityChange: (visible) => events.push(`change:${String(visible)}`),
          saveState: () => ({ seen: true }),
        };
      },
    });

    const host = createHost();
    const keymap = new Keymap();
    await keymap.load(host);
    const store = await Store.create(host, `layout.vis-${Date.now()}`);
    setLang(store.state.lang);
    const [tracked, other] = listAreas(store.root).map((a) => a.id);
    if (!tracked || !other) throw new Error('expected areas in the default layout');
    store.commit(setEditor(store.root, tracked, 'vis-test-editor'));

    const status = document.getElementById('statusbar') as HTMLElement;
    const screen = new Screen(screenEl, store, status, host, keymap);
    expect(events).toEqual([]); // mounted while visible: no initial notification

    // maximize / restore
    screen.toggleMaximize(other);
    expect(events).toEqual(['change:false']);
    screen.toggleMaximize(other);
    expect(events).toEqual(['change:false', 'change:true']);
    screen.layout();
    screen.layout();
    expect(events).toEqual(['change:false', 'change:true']); // de-duplicated

    // window hidden (also covers minimized) / visible
    setWindowVisibility('hidden');
    expect(events.at(-1)).toBe('change:false');
    setWindowVisibility('visible');
    expect(events.at(-1)).toBe('change:true');

    // resize to zero size / back
    Object.defineProperty(screenEl, 'clientWidth', { value: 0, configurable: true });
    screen.layout();
    expect(events.at(-1)).toBe('change:false');
    Object.defineProperty(screenEl, 'clientWidth', { value: 1000, configurable: true });
    screen.layout();
    expect(events.at(-1)).toBe('change:true');

    // workspace switch unmounts the editor; saveState keeps its state and no callback follows dispose
    const before = events.length;
    store.cycleWorkspace(1);
    expect(events.length).toBe(before);
    expect(JSON.stringify(store.state.workspaces[0])).toContain('"seen":true');
    store.cycleWorkspace(-1);
    expect(events.length).toBe(before); // remounted while visible: no initial call

    // mounting while hidden gets the initial state after mount
    setWindowVisibility('hidden');
    const beforeHiddenMount = events.length;
    const second = listAreas(store.root).map((a) => a.id)[1];
    if (!second) throw new Error('expected second area');
    store.commit(setEditor(store.root, second, 'vis-test-editor'));
    expect(events.slice(beforeHiddenMount)).toEqual(['change:false']);
    setWindowVisibility('visible');
    expect(events.filter((e) => e === 'change:true').length).toBeGreaterThanOrEqual(3);
  });
});
