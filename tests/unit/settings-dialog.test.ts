// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFakeHost } from './fake-host';
import { registerBuiltinEditors } from '../../src/renderer/editors';
import { Store } from '../../src/renderer/layout/store';
import { Keymap } from '../../src/renderer/keymap';
import { setLang } from '../../src/renderer/i18n';
import { buildAppSections, storedAppSections } from '../../src/renderer/settings/app-sections';
import { SettingsStore } from '../../src/renderer/settings/store';
import { closeSettingsDialog, showSettingsDialog } from '../../src/renderer/settings';

const clockSections = [
  {
    id: 'clock',
    title: { ja: '時計', en: 'Clock' },
    fields: [
      {
        key: 'showSeconds',
        type: 'boolean' as const,
        label: { ja: '秒を表示', en: 'Show seconds' },
        default: false,
      },
    ],
  },
];

async function open(): Promise<{ trigger: HTMLButtonElement }> {
  registerBuiltinEditors();
  const host = createFakeHost();
  const keymap = new Keymap();
  await keymap.load(host);
  const layoutStore = await Store.create(host, 'layout.settings-dialog');
  setLang('ja');
  const appSections = buildAppSections([]);
  const settings = await SettingsStore.create(host, storedAppSections(appSections), {
    clock: clockSections,
  });

  const trigger = document.createElement('button');
  trigger.textContent = '⚙';
  document.body.append(trigger);
  trigger.focus();

  await showSettingsDialog(host, { settings, layoutStore, keymap });
  return { trigger };
}

function press(target: HTMLElement, key: string): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

beforeEach(() => {
  closeSettingsDialog();
  document.body.innerHTML = '';
  document.documentElement.lang = 'ja';
});

afterEach(() => {
  closeSettingsDialog();
});

describe('settings dialog (jsdom)', () => {
  it('opens with the category rail focused and no native select', async () => {
    const { trigger } = await open();
    expect(document.querySelector('[data-settings-dialog]')).not.toBeNull();
    expect(document.querySelector('select')).toBeNull();
    const general = document.querySelector<HTMLElement>('[data-category-id="general"]');
    expect(general?.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(general);

    press(general as HTMLElement, 'Escape');
    expect(document.querySelector('[data-settings-dialog]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('moves selection with arrow keys and renders schema rows', async () => {
    await open();
    const general = document.querySelector<HTMLElement>('[data-category-id="general"]') as HTMLElement;
    press(general, 'ArrowDown');
    const appearance = document.querySelector<HTMLElement>('[data-category-id="appearance"]');
    expect(appearance?.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(appearance);
    expect(document.querySelector('[data-setting-key="theme"]')).not.toBeNull();
    expect(document.querySelector('[data-setting-key="uiFontSize"]')).not.toBeNull();
  });

  it('searches across categories in Japanese and English', async () => {
    await open();
    const input = document.querySelector<HTMLInputElement>('[data-settings-search] input') as HTMLInputElement;

    input.value = 'フォント';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const groups = (): string[] =>
      [...document.querySelectorAll<HTMLElement>('.settings-result-group')].map(
        (group) => group.dataset.categoryId ?? '',
      );
    expect(groups()).toContain('appearance');
    expect(document.querySelector('[data-setting-key="uiFont"]')).not.toBeNull();
    expect(document.querySelector('[data-setting-key="uiFontSize"]')).toBeNull();

    input.value = 'seconds';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(groups()).toContain('editor:clock');
    expect(document.querySelector('[data-setting-key="showSeconds"]')).not.toBeNull();
  });

  it('shows the clock settings category and writes through to the store', async () => {
    await open();
    const clockCategory = document.querySelector<HTMLElement>('[data-category-id="editor:clock"]');
    expect(clockCategory).not.toBeNull();
    clockCategory?.click();
    const row = document.querySelector<HTMLElement>('[data-setting-key="showSeconds"]');
    const toggle = row?.querySelector('button');
    expect(toggle?.getAttribute('aria-checked')).toBe('false');
    toggle?.click();
    expect(toggle?.getAttribute('aria-checked')).toBe('true');
    expect(row?.classList.contains('is-modified')).toBe(true);
  });
});
