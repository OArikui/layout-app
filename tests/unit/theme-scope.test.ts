// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';
import { createFakeHost } from './fake-host';
import { applyPalette } from '../../src/renderer/theme/theme';
import { DEFAULT_PALETTE } from '../../src/renderer/theme/palette';
import { registerEditor } from '../../src/renderer/editors';
import { Keymap } from '../../src/renderer/keymap';
import { Store } from '../../src/renderer/layout/store';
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

describe('per-editor theme scope', () => {
  it('keeps custom palette overrides inside the editor root', async () => {
    document.body.innerHTML = '<div id="screen"></div><div id="statusbar"></div>';
    const screenEl = document.getElementById('screen') as HTMLElement;
    const W = 600;
    const H = 400;
    Object.defineProperty(screenEl, 'clientWidth', { value: W, configurable: true });
    Object.defineProperty(screenEl, 'clientHeight', { value: H, configurable: true });
    screenEl.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: W, bottom: H, width: W, height: H, x: 0, y: 0, toJSON() {} }) as DOMRect;

    applyPalette(DEFAULT_PALETTE);
    const before = document.documentElement.style.getPropertyValue('--p-base');

    const custom = document.createElement('div');
    custom.className = 'ed-custom';
    registerEditor({
      id: 'custom-test',
      title: { ja: 'カスタム', en: 'Custom' },
      theme: 'custom',
      themeOverrides: { base: '#123456' },
      create: () => ({ el: custom }),
    });
    registerEditor({
      id: 'plain-test',
      title: { ja: '通常', en: 'Plain' },
      create: () => ({ el: document.createElement('div') }),
    });

    const host = createFakeHost();
    const store = await Store.create(host, 'layout.test');
    store.setRootLive({
      kind: 'split',
      id: 'scope-split',
      dir: 'row',
      ratio: 0.5,
      a: { kind: 'area', id: 'scope-a', editor: 'custom-test', state: undefined },
      b: { kind: 'area', id: 'scope-b', editor: 'plain-test', state: undefined },
    });
    new Screen(screenEl, store, document.getElementById('statusbar') as HTMLElement, host, new Keymap());

    const scoped = screenEl.querySelector('.ed-custom') as HTMLElement;
    const sibling = screenEl.querySelector('.area[data-area-id="scope-b"] .area-body > div') as HTMLElement | null;
    expect(scoped).not.toBeNull();
    expect(scoped.getAttribute('data-theme-scope')).toBe('');
    expect(scoped.style.getPropertyValue('--p-base')).toBe('#123456');
    expect(document.documentElement.style.getPropertyValue('--p-base')).toBe(before);
    expect(sibling).not.toBeNull();
    expect(sibling?.style.getPropertyValue('--p-base')).toBe('');
    expect(sibling?.hasAttribute('data-theme-scope')).toBe(false);
    // jsdom does not evaluate color-mix(): assert the scope attribute and --p-* values
    // instead of a computed --c-* color. Real browsers recompute --c-* on the scope.
  });
});
