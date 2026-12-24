// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeHost } from './fake-host';
import type { HostAPI } from '../../src/shared/host';
import type {
  ModulePackLoadResult,
  ModulePackScanResult,
} from '../../src/shared/modulepack-loader';
import {
  clearModulePacksForTests,
  getEditor,
  registerBuiltinEditors,
} from '../../src/renderer/editors';
import { setLang } from '../../src/renderer/i18n';
import { Store } from '../../src/renderer/layout/store';
import { Keymap } from '../../src/renderer/keymap';
import { clearModulePackCatalog } from '../../src/renderer/modulepack-status';
import { buildAppSections, storedAppSections } from '../../src/renderer/settings/app-sections';
import { closeSettingsDialog, showSettingsDialog } from '../../src/renderer/settings';
import { SettingsStore } from '../../src/renderer/settings/store';

function validPack(
  id: string,
  options: { enabled?: boolean; name?: { ja: string; en: string }; shortcutWarnings?: string[] } = {},
): ModulePackLoadResult {
  return {
    dirName: id,
    enabled: options.enabled ?? true,
    status: 'ok',
    manifest: {
      id,
      name: options.name ?? { ja: 'Acme ツール', en: 'Acme Tools' },
      version: '1.2.3',
      apiVersion: 1,
      author: 'Acme',
      license: 'MIT',
      modules: [
        {
          id: 'scratchpad',
          title: { ja: 'スクラッチパッド', en: 'Scratchpad' },
          entry: 'modules/scratchpad.js',
        },
        {
          id: 'calendar',
          title: { ja: 'カレンダー', en: 'Calendar' },
          entry: 'modules/calendar.js',
        },
      ],
    },
    errors: [],
    warnings: options.shortcutWarnings ?? [],
  };
}

const INVALID: ModulePackLoadResult = {
  dirName: 'broken.pack',
  enabled: true,
  status: 'invalid',
  errors: [
    {
      path: 'id',
      code: 'folder-mismatch',
      message: 'Pack folder name "broken.pack" must match manifest id "other.id"',
    },
  ],
  warnings: ['shortcut ignored'],
};

function fixtureScan(): ModulePackScanResult {
  return {
    packs: [
      validPack('acme.tools', { shortcutWarnings: ['shortcut shift+f5 was disabled'] }),
      validPack('example.notes', { enabled: false, name: { ja: 'サンプルノート', en: 'Sample Notes' } }),
      INVALID,
    ],
    warnings: ['modulepack.state.json was restored'],
  };
}

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

async function openSettings(host: HostAPI): Promise<void> {
  registerBuiltinEditors();
  const keymap = new Keymap();
  await keymap.load(host);
  const layoutStore = await Store.create(host, 'layout.modulepack-settings');
  const appSections = buildAppSections([]);
  const settings = await SettingsStore.create(host, storedAppSections(appSections));
  await showSettingsDialog(host, { settings, layoutStore, keymap });
  const category = document.querySelector<HTMLElement>('[data-category-id="modulepacks"]');
  if (category?.getAttribute('aria-selected') !== 'true') category?.click();
  await flush();
}

function rows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('.modulepack-item')];
}

function row(id: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`.modulepack-item[data-modulepack-id="${id}"]`);
  if (!found) throw new Error(`missing row ${id}`);
  return found;
}

function toggle(id: string): HTMLButtonElement {
  const el = row(id).querySelector<HTMLButtonElement>('[data-modulepack-toggle]');
  if (!el) throw new Error(`missing toggle ${id}`);
  return el;
}

beforeEach(() => {
  closeSettingsDialog();
  document.body.innerHTML = '';
  document.documentElement.lang = 'ja';
  setLang('ja');
  clearModulePacksForTests();
  clearModulePackCatalog();
});

afterEach(() => {
  closeSettingsDialog();
  clearModulePacksForTests();
  clearModulePackCatalog();
  setLang('ja');
});

describe('module packs settings section', () => {
  it('lists built-in first, shows pack metadata/status and expandable diagnostics', async () => {
    const host = createFakeHost({ listModulePacks: async () => fixtureScan() });
    await openSettings(host);

    expect(rows().map((item) => item.dataset.modulepackId)).toEqual([
      'builtin',
      'acme.tools',
      'example.notes',
      'broken.pack',
    ]);
    const builtin = row('builtin');
    expect(builtin.textContent).toContain('組み込み');
    expect(builtin.querySelector('[data-modulepack-toggle]')).toBeNull();

    const acme = row('acme.tools');
    expect(acme.textContent).toContain('Acme ツール');
    expect(acme.textContent).toContain('acme.tools');
    expect(acme.textContent).toContain('1.2.3');
    expect(acme.textContent).toContain('Acme');
    expect(acme.textContent).toContain('MIT');
    expect(acme.textContent).toContain('スクラッチパッド (scratchpad)');
    expect(toggle('acme.tools').getAttribute('aria-checked')).toBe('true');
    expect(acme.textContent).toContain('有効');

    const disabled = row('example.notes');
    expect(toggle('example.notes').getAttribute('aria-checked')).toBe('false');
    expect(disabled.textContent).toContain('無効');

    const invalid = row('broken.pack');
    expect(toggle('broken.pack').disabled).toBe(true);
    expect(invalid.textContent).toContain('不正');
    expect(invalid.textContent).toContain('修正してから再読込してください');

    const details = invalid.querySelector<HTMLElement>('[data-modulepack-details="broken.pack"]');
    const detailsToggle = invalid.querySelector<HTMLButtonElement>(
      '[data-modulepack-details-toggle="broken.pack"]',
    );
    expect(details?.hidden).toBe(true);
    expect(detailsToggle?.getAttribute('aria-expanded')).toBe('false');
    detailsToggle?.click();
    expect(details?.hidden).toBe(false);
    expect(detailsToggle?.getAttribute('aria-expanded')).toBe('true');
    expect(details?.textContent).toContain('folder-mismatch');
    expect(details?.textContent).toContain('id');
    expect(details?.textContent).toContain('must match manifest id');
    expect(details?.textContent).toContain('shortcut ignored');

    expect(
      document.querySelector('[data-modulepacks-warnings]')?.textContent,
    ).toContain('modulepack.state.json was restored');
  });

  it('shows an empty state after the built-in row when no packs are installed', async () => {
    const host = createFakeHost({
      listModulePacks: async () => ({ packs: [], warnings: [] }),
    });
    await openSettings(host);
    expect(rows().map((item) => item.dataset.modulepackId)).toEqual(['builtin']);
    expect(document.querySelector('[data-modulepacks-empty]')?.textContent).toBe(
      'モジュールパックが見つかりません。',
    );
  });

  it('persists toggles, shows the restart notice only while changed, and restores on failure', async () => {
    const setModulePackEnabled = vi.fn(async () => ({ ok: true }) as const);
    const restart = vi.fn(async () => undefined);
    const host = createFakeHost({
      listModulePacks: async () => fixtureScan(),
      setModulePackEnabled,
      restart,
    });
    await openSettings(host);

    const notice = document.querySelector<HTMLElement>('[data-modulepacks-restart]');
    expect(notice?.textContent ?? '').toBe('');

    toggle('acme.tools').click();
    await flush();
    expect(setModulePackEnabled).toHaveBeenLastCalledWith('acme.tools', false);
    expect(row('acme.tools').dataset.modulepackEnabled).toBe('false');
    expect(row('acme.tools').textContent).toContain('無効');
    expect(notice?.textContent).toContain('変更を反映するには再起動が必要です');
    const restartButton = notice?.querySelector<HTMLButtonElement>('button');
    restartButton?.click();
    expect(restart).toHaveBeenCalledTimes(1);

    toggle('acme.tools').click();
    await flush();
    expect(setModulePackEnabled).toHaveBeenLastCalledWith('acme.tools', true);
    expect(notice?.textContent ?? '').toBe('');

    // Keyboard (Space on role=switch) toggles without native click duplication.
    const exampleToggle = toggle('example.notes');
    exampleToggle.dispatchEvent(
      new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }),
    );
    await flush();
    expect(setModulePackEnabled).toHaveBeenLastCalledWith('example.notes', true);
    expect(notice?.textContent).toContain('再起動');
  });

  it('rolls back a failed toggle and hides the restart notice when back at the initial state', async () => {
    const setModulePackEnabled = vi.fn(async () => ({
      ok: false,
      reason: 'write-failed',
    }) as const);
    const host = createFakeHost({
      listModulePacks: async () => fixtureScan(),
      setModulePackEnabled,
    });
    await openSettings(host);
    const notice = document.querySelector<HTMLElement>('[data-modulepacks-restart]');

    toggle('acme.tools').click();
    await flush();
    expect(setModulePackEnabled).toHaveBeenCalledWith('acme.tools', false);
    expect(toggle('acme.tools').getAttribute('aria-checked')).toBe('true');
    expect(row('acme.tools').textContent).toContain('有効');
    expect(document.querySelector('[data-modulepacks-message]')?.textContent).toContain(
      '状態ファイルを書き込めませんでした',
    );
    expect(notice?.textContent ?? '').toBe('');
  });

  it('reloads the list without re-registering modules and opens the pack folder', async () => {
    const second: ModulePackScanResult = {
      packs: [validPack('acme.tools', { enabled: false })],
      warnings: [],
    };
    const listModulePacks = vi
      .fn<() => Promise<ModulePackScanResult>>()
      .mockResolvedValueOnce(fixtureScan())
      .mockResolvedValueOnce(second);
    const openFolder = vi.fn(async () => undefined);
    const host = createFakeHost({ kind: 'electron', listModulePacks, openFolder });
    await openSettings(host);
    expect(rows()).toHaveLength(4);

    const reload = document.querySelector<HTMLButtonElement>('.modulepacks-reload');
    reload?.click();
    await flush();
    expect(listModulePacks).toHaveBeenCalledTimes(2);
    expect(rows().map((item) => item.dataset.modulepackId)).toEqual(['builtin', 'acme.tools']);
    expect(toggle('acme.tools').getAttribute('aria-checked')).toBe('false');
    expect(document.querySelector('[data-modulepacks-message]')?.textContent).toContain(
      'モジュールは再登録されません',
    );
    expect(getEditor('acme.tools/scratchpad')).toBeUndefined();

    document.querySelector<HTMLButtonElement>('.modulepacks-open-folder')?.click();
    await flush();
    expect(openFolder).toHaveBeenCalledWith('/fake/modulepacks');
  });

  it('uses English strings when the display language is English', async () => {
    setLang('en');
    const host = createFakeHost({ listModulePacks: async () => fixtureScan() });
    await openSettings(host);
    expect(document.querySelector('[data-category-id="modulepacks"]')?.textContent).toBe(
      'Module packs',
    );
    expect(row('builtin').textContent).toContain('Built-in');
    expect(row('acme.tools').textContent).toContain('Enabled');
    expect(row('example.notes').textContent).toContain('Disabled');
    expect(row('broken.pack').textContent).toContain('Invalid');
    expect(toggle('acme.tools').getAttribute('aria-label')).toContain('Enable this module pack');
  });
});
