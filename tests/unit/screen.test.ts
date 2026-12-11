// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';

// jsdom polyfills required by Screen (ResizeObserver) and dimension reporting.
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

describe('screen smoke (jsdom)', () => {
  it('runs all prototype scenarios', async () => {
    document.body.innerHTML =
      '<div id="topbar"></div><div id="screen"></div><div id="statusbar"></div>';

    const screenEl = document.getElementById('screen') as HTMLElement;
    const W = 1000;
    const H = 700;
    Object.defineProperty(screenEl, 'clientWidth', { value: W, configurable: true });
    Object.defineProperty(screenEl, 'clientHeight', { value: H, configurable: true });
    screenEl.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: W, bottom: H, width: W, height: H, x: 0, y: 0, toJSON() {} }) as DOMRect;

    const opened: string[] = [];
    (window as unknown as { open: (u: string) => void }).open = (u: string) => {
      opened.push(u);
    };

    const { registerBuiltinEditors } = await import('../../src/renderer/editors');
    const { createHost } = await import('../../src/renderer/host');
    const { Keymap } = await import('../../src/renderer/keymap');
    const { registerCommand } = await import('../../src/renderer/commands');
    const { Store } = await import('../../src/renderer/layout/store');
    const { Screen } = await import('../../src/renderer/screen');
    const { mountTopbar } = await import('../../src/renderer/topbar');
    const { listAreas, computeRects } = await import('../../src/renderer/layout/geometry');
    const { setLang, t } = await import('../../src/renderer/i18n');
    const { savePreset, loadPreset, listPresets } = await import('../../src/renderer/presets');

    registerBuiltinEditors();
    const host = createHost();
    const keymap = new Keymap();
    await keymap.load(host);
    const store = await Store.create(host, 'layout.main');
    setLang(store.state.lang);
    const status = document.getElementById('statusbar') as HTMLElement;
    const screen = new Screen(screenEl, store, status, host, keymap);
    mountTopbar(
      document.getElementById('topbar') as HTMLElement,
      store,
      host,
      () => screen.refreshLabels(),
      () => undefined,
    );
    // T07b: no native select may survive Screen/topbar mount.
    expect(document.querySelector('select')).toBeNull();
    expect(document.querySelector('option')).toBeNull();
    registerCommand({ id: 'app.undo', run: () => store.undo() });
    registerCommand({ id: 'app.redo', run: () => store.redo() });

    const areas = () => listAreas(store.root);
    const rect = (id: string) => {
      const r = computeRects(store.root).areas.get(id)!;
      return { x: r.x * W, y: r.y * H, w: r.w * W, h: r.h * H };
    };
    const els = () => areas().map((a) => screenEl.querySelector(`.area[data-area-id="${a.id}"]`) as HTMLElement);
    const me = (type: string, x: number, y: number, extra: Record<string, unknown> = {}) =>
      new window.MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true, ...extra });
    const key = (code: string, k: string, extra: Record<string, unknown> = {}) =>
      new window.KeyboardEvent('keydown', { code, key: k, bubbles: true, cancelable: true, ...extra });
    const up = async (x: number, y: number) => {
      window.dispatchEvent(me('pointerup', x, y));
      await new Promise((r) => setTimeout(r, 5));
    };
    const hover = (i: number) => els()![i]!.dispatchEvent(new window.MouseEvent('pointerenter'));
    const press = (code: string, k: string, extra: Record<string, unknown> = {}) =>
      document.body.dispatchEvent(key(code, k, extra));
    const menuItems = () => [...document.querySelectorAll('.menu button')] as HTMLElement[];
    const clickMenu = (label: string) => {
      const b = menuItems().find((x) => x.textContent === label);
      if (!b) throw new Error('no menu ' + label);
      b.click();
    };

    expect(areas().length).toBe(3);

    // 1. edge right-click menu -> vertical split modal
    const edge = screenEl.querySelector('.edge') as HTMLElement;
    edge.dispatchEvent(me('contextmenu', 220, 300));
    expect(menuItems().length).toBe(4);
    clickMenu('左右に分割…');
    const noteRect = rect(areas()![1]!.id);
    window.dispatchEvent(me('pointermove', noteRect.x + 100, noteRect.y + 100));
    expect(screenEl.querySelectorAll('.ov-line').length).toBe(1);
    window.dispatchEvent(me('pointerdown', noteRect.x + 100, noteRect.y + 100));
    await up(noteRect.x + 100, noteRect.y + 100);
    expect(areas().length).toBe(4);
    store.undo();
    expect(areas().length).toBe(3);

    // 2. cancel via right click and Esc
    edge.dispatchEvent(me('contextmenu', 220, 300));
    clickMenu('上下に分割…');
    window.dispatchEvent(me('pointerdown', 500, 300, { button: 2 }));
    await up(500, 300);
    expect(areas().length).toBe(3);
    expect(screenEl.querySelectorAll('.ov-line').length).toBe(0);
    edge.dispatchEvent(me('contextmenu', 220, 300));
    clickMenu('上下に分割…');
    press('Escape', 'Escape');
    window.dispatchEvent(me('pointerdown', 500, 300));
    await up(500, 300);
    expect(areas().length).toBe(3);

    // 3. join modal from header menu
    const noteId = areas()![1]!.id;
    const clockId = areas()![2]!.id;
    els()![1]!.querySelector('.area-header')!.dispatchEvent(me('contextmenu', 400, 10));
    expect(menuItems().length).toBeGreaterThanOrEqual(10);
    clickMenu('結合…');
    const rc = rect(clockId);
    window.dispatchEvent(me('pointermove', rc.x + 50, rc.y + 50));
    expect(screenEl.querySelectorAll('.ov-join.hot').length).toBe(1);
    window.dispatchEvent(me('pointerdown', rc.x + 50, rc.y + 50));
    await up(rc.x + 50, rc.y + 50);
    expect(areas().length).toBe(2);
    expect(areas().some((a) => a.id === noteId)).toBe(true);
    store.undo();
    expect(areas().length).toBe(3);

    // 4. swap modal
    els()![1]!.querySelector('.area-header')!.dispatchEvent(me('contextmenu', 400, 10));
    clickMenu('入れ替え…');
    window.dispatchEvent(me('pointermove', rc.x + 50, rc.y + 50));
    window.dispatchEvent(me('pointerdown', rc.x + 50, rc.y + 50));
    await up(rc.x + 50, rc.y + 50);
    expect(areas()![1]!.editor).toBe('clock');
    expect(areas()![2]!.editor).toBe('note');
    store.undo();

    // 5. header ops
    hover(1);
    press('KeyJ', 'j', { ctrlKey: true, altKey: true });
    expect(els()![1]!.classList.contains('hdr-bottom')).toBe(true);
    expect(areas()![1]!.header).toBe('bottom');
    press('KeyH', 'h', { ctrlKey: true, altKey: true });
    expect(els()![1]!.classList.contains('hdr-hidden')).toBe(true);
    expect(areas()![1]!.header).toBe('hidden');
    (els()![1]!.querySelector('.header-reveal') as HTMLElement).click();
    expect(areas()![1]!.header).toBe('bottom');
    expect(areas()![1]!.headerSide).toBe('bottom');
    expect(els()![1]!.classList.contains('hdr-hidden')).toBe(false);
    expect(els()![1]!.classList.contains('hdr-bottom')).toBe(true);

    // 6. editor shortcut Shift+F2 -> clock
    hover(1);
    press('F2', 'F2', { shiftKey: true });
    expect(areas()![1]!.editor).toBe('clock');
    press('F1', 'F1', { shiftKey: true });
    expect(areas()![1]!.editor).toBe('note');

    // 7. per-editor keymap
    hover(1);
    press('F2', 'F2', { shiftKey: true });
    press('Space', ' ');
    store.snapshot();
    expect((areas()![1]!.state as { h24: boolean }).h24).toBe(false);
    hover(2);
    press('Space', ' ');
    store.snapshot();
    expect((areas()![2]!.state as { h24: boolean }).h24).toBe(false);
    hover(1);
    press('F1', 'F1', { shiftKey: true });
    const ta = els()![1]!.querySelector('textarea') as HTMLTextAreaElement;
    ta.value = 'x';
    ta.dispatchEvent(key('KeyD', 'd', { ctrlKey: true, altKey: true }));
    expect(ta.value.length).toBeGreaterThan(1);
    ta.dispatchEvent(key('Space', ' '));

    // 8. area fullscreen
    hover(0);
    press('Space', ' ', { ctrlKey: true, altKey: true });
    expect(document.body.classList.contains('chrome-hidden')).toBe(true);
    expect(els()![0]!.classList.contains('maximized')).toBe(true);
    press('Escape', 'Escape');
    expect(document.body.classList.contains('chrome-hidden')).toBe(false);
    expect(els()![0]!.classList.contains('maximized')).toBe(false);
    press('Space', ' ', { ctrlKey: true });
    expect(els()![0]!.classList.contains('maximized')).toBe(true);
    press('Space', ' ', { ctrlKey: true });

    // 9. new window
    hover(0);
    await store.saveNow();
    const before = (await host.list('layout.')).length;
    press('KeyN', 'n', { ctrlKey: true, altKey: true });
    await new Promise((r) => setTimeout(r, 20));
    const after = await host.list('layout.');
    expect(after.length).toBe(before + 1);
    expect(opened.length).toBe(1);
    expect(opened[0]).toContain('win=');

    // 10. persistence + presets
    await store.saveNow();
    const again = await Store.create(host, 'layout.main');
    expect(listAreas(again.root).length).toBe(areas().length);
    const name = await savePreset(host, store, 'my:layout');
    expect(name).toBe('my_layout');
    expect((await listPresets(host)).includes('my_layout')).toBe(true);
    store.reset();
    expect(areas().length).toBe(3);
    store.addWorkspace();
    const ok = await loadPreset(host, store, 'my_layout');
    expect(ok).toBe(true);
    expect(store.state.workspaces.length).toBe(2);

    // 11. keyboard-only editor change through the own Dropdown
    const area0Id = areas()![0]!.id;
    const trigger = els()![0]!.querySelector('.editor-select') as HTMLElement;
    const beforeEditor = areas()![0]!.editor;
    trigger.focus();
    trigger.dispatchEvent(key('ArrowDown', 'ArrowDown'));
    const editorOptions = [...document.querySelectorAll('.ui-dropdown-option')] as HTMLElement[];
    expect(editorOptions.length).toBeGreaterThan(1);
    const lastOption = editorOptions[editorOptions.length - 1] as HTMLElement;
    window.dispatchEvent(key('End', 'End'));
    window.dispatchEvent(key('Enter', 'Enter'));
    expect(areas().find((a) => a.id === area0Id)?.editor).toBe(lastOption.dataset.value);
    expect(lastOption.dataset.value).not.toBe(beforeEditor);
    expect(document.querySelector('[role="listbox"]')).toBeNull();

    // 12. Shift+F10 / ContextMenu open the area menu and a keyboard item runs
    hover(0);
    press('F10', 'F10', { shiftKey: true });
    const menu = document.querySelector('.ui-menu') as HTMLElement | null;
    expect(menu).not.toBeNull();
    const keyItems = menu ? ([...menu.querySelectorAll('[role="menuitem"]')] as HTMLElement[]) : [];
    const maxIdx = keyItems.findIndex((x) => (x.textContent ?? '').includes(t('menu.maximize')));
    expect(maxIdx).toBeGreaterThanOrEqual(0);
    for (let i = 0; i < maxIdx; i += 1) window.dispatchEvent(key('ArrowDown', 'ArrowDown'));
    window.dispatchEvent(key('Enter', 'Enter'));
    expect(els()![0]!.classList.contains('maximized')).toBe(true);
    expect(document.querySelector('.ui-menu')).toBeNull();
    hover(0);
    press('Space', ' ', { ctrlKey: true }); // restore from maximize
    expect(els()![0]!.classList.contains('maximized')).toBe(false);

    hover(0);
    press('ContextMenu', 'ContextMenu');
    expect(document.querySelector('.ui-menu')).not.toBeNull();
    window.dispatchEvent(key('Escape', 'Escape'));
    expect(document.querySelector('.ui-menu')).toBeNull();
  });
});