// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createFakeHost } from './fake-host';
import {
  clearModulePacksForTests,
  registerBuiltinEditors,
  registerModulePackForTests,
} from '../../src/renderer/editors';
import { Keymap } from '../../src/renderer/keymap';
import { Store } from '../../src/renderer/layout/store';
import { findArea } from '../../src/renderer/layout/ops';
import { buildAppSections, storedAppSections } from '../../src/renderer/settings/app-sections';
import { collectEditorSections } from '../../src/renderer/settings/editor-settings';
import {
  coerceModuleGrouping,
  effectiveModuleGrouping,
  MODULE_GROUPING_KEY,
} from '../../src/renderer/settings/module-grouping';
import { SettingsStore } from '../../src/renderer/settings/store';
import { coerce } from '../../src/renderer/settings/schema';
import { dicts, setLang } from '../../src/renderer/i18n';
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

beforeEach(() => {
  closeOpenDropdown();
  document.body.innerHTML = '';
  document.documentElement.lang = 'ja';
  setLang('ja');
  registerBuiltinEditors();
});

afterEach(() => {
  closeOpenDropdown();
  clearModulePacksForTests();
});

function closeOpenDropdown(): void {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
}

describe('ui.moduleGrouping setting', () => {
  it('coerces values and resolves auto from the registered pack count', () => {
    expect(coerceModuleGrouping('auto')).toBe('auto');
    expect(coerceModuleGrouping('flat')).toBe('flat');
    expect(coerceModuleGrouping('by-pack')).toBe('by-pack');
    expect(coerceModuleGrouping('nope')).toBe('auto');
    expect(coerceModuleGrouping(undefined)).toBe('auto');
    expect(effectiveModuleGrouping('auto', 1)).toBe('flat');
    expect(effectiveModuleGrouping('auto', 2)).toBe('by-pack');
    expect(effectiveModuleGrouping('auto', 3)).toBe('by-pack');
    expect(effectiveModuleGrouping('flat', 3)).toBe('flat');
    expect(effectiveModuleGrouping('by-pack', 1)).toBe('by-pack');
    expect(effectiveModuleGrouping('bogus', 2)).toBe('by-pack');
    expect(effectiveModuleGrouping('bogus', 1)).toBe('flat');
  });

  it('is an Appearance enum field with localized labels and default auto', () => {
    const sections = buildAppSections([]);
    const appearance = sections.find((section) => section.id === 'appearance');
    const field = appearance?.fields.find((f) => f.key === MODULE_GROUPING_KEY);
    expect(field).toBeDefined();
    if (!field) throw new Error('missing ui.moduleGrouping field');
    expect(field.type).toBe('enum');
    expect(field.default).toBe('auto');
    expect(field.options?.map((o) => o.value)).toEqual(['auto', 'flat', 'by-pack']);
    for (const option of field.options ?? []) {
      expect(option.label.ja).toBe(dicts.ja[`settings.appearance.moduleGrouping.${option.value}` as keyof typeof dicts.ja]);
      expect(option.label.en).toBe(dicts.en[`settings.appearance.moduleGrouping.${option.value}` as keyof typeof dicts.en]);
      expect(option.label.ja.trim().length).toBeGreaterThan(0);
      expect(option.label.en.trim().length).toBeGreaterThan(0);
    }
    expect(field.label.ja.trim().length).toBeGreaterThan(0);
    expect(field.label.en.trim().length).toBeGreaterThan(0);
    expect(coerce(field, 'flat')).toBe('flat');
    expect(coerce(field, 'invalid')).toBe('auto');
    const stored = storedAppSections(sections)
      .find((section) => section.id === 'appearance')
      ?.fields.some((f) => f.key === MODULE_GROUPING_KEY);
    expect(stored).toBe(true);
  });

  it('updates the header module picker grouping when the setting changes', async () => {
    registerModulePackForTests(
      { id: 'acme.tools', name: { ja: 'Acme ツール', en: 'Acme Tools' } },
      [
        { id: 'scratchpad', title: { ja: 'スクラッチパッド', en: 'Scratchpad' } },
        { id: 'calendar', title: { ja: 'カレンダー', en: 'Calendar' } },
      ],
    );
    registerModulePackForTests(
      { id: 'example.notes', name: { ja: 'サンプルノート', en: 'Sample Notes' } },
      [{ id: 'checklist', title: { ja: 'チェックリスト', en: 'Checklist' } }],
    );
    document.body.innerHTML = '<div id="screen"></div><div id="statusbar"></div>';
    const screenEl = document.getElementById('screen') as HTMLElement;
    Object.defineProperty(screenEl, 'clientWidth', { value: 1000, configurable: true });
    Object.defineProperty(screenEl, 'clientHeight', { value: 700, configurable: true });
    screenEl.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 1000, bottom: 700, width: 1000, height: 700, x: 0, y: 0, toJSON() {} }) as DOMRect;
    const host = createFakeHost();
    const keymap = new Keymap();
    await keymap.load(host);
    const store = await Store.create(host, 'layout.grouping');
    const sections = buildAppSections([]);
    const settings = await SettingsStore.create(
      host,
      storedAppSections(sections),
      collectEditorSections(),
    );
    const screen = new Screen(
      screenEl,
      store,
      document.getElementById('statusbar') as HTMLElement,
      host,
      keymap,
      settings,
    );

    const trigger = screenEl.querySelector('.editor-select') as HTMLElement;
    const groupLabels = (): string[] =>
      [...document.querySelectorAll('.ui-dropdown-group-label')].map((el) => el.textContent ?? '');
    const optionValues = (): string[] =>
      [...document.querySelectorAll('[role="option"]')].map(
        (el) => (el as HTMLElement).dataset.value ?? '',
      );

    // auto with three registered packs -> grouped.
    trigger.click();
    expect(groupLabels()).toEqual(['組み込み', 'Acme ツール', 'サンプルノート']);
    expect(optionValues()).toContain('note');
    expect(optionValues()).toContain('acme.tools/scratchpad');
    expect(optionValues()).toContain('example.notes/checklist');
    expect(document.querySelectorAll('[role="group"]').length).toBe(3);
    closeOpenDropdown();

    settings.set(MODULE_GROUPING_KEY, 'flat');
    screen.refreshLabels();
    trigger.click();
    expect(groupLabels()).toEqual([]);
    expect(document.querySelectorAll('[role="group"]').length).toBe(0);
    expect(optionValues().length).toBe(7);
    closeOpenDropdown();

    settings.set(MODULE_GROUPING_KEY, 'by-pack');
    screen.refreshLabels();
    trigger.click();
    expect(groupLabels()).toEqual(['組み込み', 'Acme ツール', 'サンプルノート']);
    const target = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (el) => el.dataset.value === 'acme.tools/scratchpad',
    );
    target?.click();
    const area = [...screenEl.querySelectorAll<HTMLElement>('.area')][0];
    const areaId = area?.dataset.areaId;
    if (!areaId) throw new Error('area missing');
    expect(findArea(store.root, areaId)?.editor).toBe('acme.tools/scratchpad');
    expect(area.querySelector('.ed-test-module')?.getAttribute('data-module-id')).toBe(
      'acme.tools/scratchpad',
    );
    closeOpenDropdown();
  });
});
