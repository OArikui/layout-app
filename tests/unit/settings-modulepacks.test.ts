// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeHost } from './fake-host';
import type { HostAPI } from '../../src/shared/host';
import type {
  ModulePackImportSummary,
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
import type { SettingSection } from '../../src/renderer/settings/schema';
import { SettingsStore } from '../../src/renderer/settings/store';
import { createModulePacksSection } from '../../src/renderer/settings/modulepacks-section';

function validPack(
  id: string,
  options: {
    enabled?: boolean;
    name?: { ja: string; en: string };
    shortcutWarnings?: string[];
    permissions?: ('commands' | 'settings' | 'storage' | 'network' | 'files' | 'secrets')[];
    /** Per-module narrowing for the calendar module (M4b); scratchpad inherits. */
    calendarPermissions?: ('commands' | 'settings' | 'storage' | 'network' | 'files' | 'secrets')[];
    networkHosts?: string[];
    secrets?: Array<{ id: string; label: { ja: string; en: string }; hosts: string[] }>;
    storageBytes?: number;
    assetCount?: number;
    consent?: 'granted' | 'required';
    moduleGrants?: Record<
      string,
      ('commands' | 'settings' | 'storage' | 'network' | 'files' | 'secrets')[]
    >;
  } = {},
): ModulePackLoadResult {
  const permissions = options.permissions ?? [];
  return {
    dirName: id,
    enabled: options.enabled ?? true,
    consent: options.consent ?? 'required',
    servedThisLaunch: false,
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
          ...(options.calendarPermissions !== undefined
            ? { permissions: options.calendarPermissions }
            : {}),
        },
      ],
      ...(permissions.length > 0 ? { permissions } : {}),
      ...(options.networkHosts !== undefined ? { network: { hosts: options.networkHosts } } : {}),
      ...(options.secrets !== undefined ? { secrets: options.secrets } : {}),
    },
    permissions,
    ...(options.moduleGrants !== undefined ? { moduleGrants: options.moduleGrants } : {}),
    ...(options.storageBytes !== undefined ? { storageBytes: options.storageBytes } : {}),
    assetCount: options.assetCount ?? 0,
    errors: [],
    warnings: options.shortcutWarnings ?? [],
  };
}

const INVALID: ModulePackLoadResult = {
  dirName: 'broken.pack',
  enabled: true,
  consent: 'required',
  servedThisLaunch: false,
  status: 'invalid',
  permissions: [],
  assetCount: 0,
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

async function openSettings(
  host: HostAPI,
  editorSections: Readonly<Record<string, ReadonlyArray<SettingSection>>> = {},
): Promise<void> {
  registerBuiltinEditors();
  const keymap = new Keymap();
  await keymap.load(host);
  const layoutStore = await Store.create(host, 'layout.modulepack-settings');
  const appSections = buildAppSections([]);
  const settings = await SettingsStore.create(host, storedAppSections(appSections), editorSections);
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

  it('persists toggles with no restart notice (live apply) and restores on failure', async () => {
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
    expect(notice?.textContent ?? '').toBe('');
    expect(restart).not.toHaveBeenCalled();

    toggle('acme.tools').click();
    await flush();
    expect(setModulePackEnabled).toHaveBeenLastCalledWith('acme.tools', true);
    // v0.5.0: re-enabling applies live too; no restart notice.
    expect(notice?.textContent ?? '').toBe('');

    // Keyboard (Space on role=switch) toggles without native click duplication.
    const exampleToggle = toggle('example.notes');
    exampleToggle.dispatchEvent(
      new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }),
    );
    await flush();
    expect(setModulePackEnabled).toHaveBeenLastCalledWith('example.notes', true);
    expect(notice?.textContent ?? '').toBe('');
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

  it('shows declared permissions and only the asset count in ja and en', async () => {
    const host = createFakeHost({
      listModulePacks: async () => ({
        packs: [validPack('acme.tools', { permissions: ['commands', 'settings'], assetCount: 3 })],
        warnings: [],
      }),
    });
    await openSettings(host);
    const jaRow = row('acme.tools');
    expect(jaRow.textContent).toContain('権限');
    expect(jaRow.textContent).toContain('コマンド, 設定');
    expect(jaRow.textContent).toContain('アセット');
    expect(jaRow.textContent).toContain('3 件');

    closeSettingsDialog();
    setLang('en');
    await openSettings(host);
    const enRow = row('acme.tools');
    expect(enRow.textContent).toContain('Permissions');
    expect(enRow.textContent).toContain('Commands, Settings');
    expect(enRow.textContent).toContain('Assets');
    expect(enRow.textContent).toContain('3');
  });

  it('shows the per-module permission table in pack detail and consent dialog (M4b)', async () => {
    const host = createFakeHost({
      kind: 'electron',
      listModulePacks: async () => ({
        packs: [
          validPack('acme.tools', {
            permissions: ['commands', 'storage', 'network'],
            networkHosts: ['api.example.com'],
            calendarPermissions: ['storage'],
          }),
        ],
        warnings: [],
      }),
    });
    const section = createModulePacksSection(host, {
      removeModulePackEntries: async () => undefined,
    });
    document.body.append(section.el);
    await flush();
    await flush();

    const cell = (root: ParentNode, moduleId: string, permission: string) =>
      root.querySelector<HTMLElement>(
        `[data-module-id="${moduleId}"][data-permission="${permission}"]`,
      );
    const table = row('acme.tools').querySelector('[data-modulepack-permission-table]');
    expect(table).not.toBeNull();
    expect(table?.textContent).toContain('モジュール別権限');
    expect(table?.textContent).toContain('権限を省略したモジュールはパックの全権限を継承します');
    // scratchpad inherits: every column granted. calendar narrowed to storage.
    expect(cell(row('acme.tools'), 'scratchpad', 'network')?.dataset.granted).toBe('true');
    expect(cell(row('acme.tools'), 'calendar', 'storage')?.dataset.granted).toBe('true');
    expect(cell(row('acme.tools'), 'calendar', 'network')?.dataset.granted).toBe('false');
    expect(cell(row('acme.tools'), 'calendar', 'commands')?.textContent).toBe('—');

    // The consent dialog shows the same table.
    row('acme.tools')
      .querySelector<HTMLButtonElement>('[data-modulepack-consent-grant="acme.tools"]')
      ?.click();
    await flush();
    const dialog = document.querySelector<HTMLElement>('[data-modulepack-consent-confirm]');
    expect(dialog?.querySelector('[data-modulepack-permission-table]')).not.toBeNull();
    expect(dialog !== null && cell(dialog, 'calendar', 'network')?.dataset.granted).toBe('false');
    expect(dialog !== null && cell(dialog, 'scratchpad', 'commands')?.dataset.granted).toBe(
      'true',
    );
    dialog?.querySelector<HTMLButtonElement>('[data-consent-confirm-cancel]')?.click();
    await flush();
    section.dispose();

    // English labels.
    setLang('en');
    const enSection = createModulePacksSection(host, {
      removeModulePackEntries: async () => undefined,
    });
    document.body.append(enSection.el);
    await flush();
    await flush();
    const enTable = row('acme.tools').querySelector('[data-modulepack-permission-table]');
    expect(enTable?.textContent).toContain('Per-module permissions');
    expect(enTable?.textContent).toContain(
      'Modules that omit permissions inherit every pack permission.',
    );
    expect(enTable?.textContent).toContain('Network');
    enSection.dispose();
  });

  it('shows import details and warnings, sends the token only after confirmation, no restart notice', async () => {
    const summary: ModulePackImportSummary = {
      token: 'secret-token-1',
      packId: 'new.pack',
      name: { ja: '新しいパック', en: 'New Pack' },
      version: '1.0.0',
      author: null,
      moduleCount: 2,
      permissions: ['commands', 'settings'],
      networkHosts: [],
      secrets: [],
      replacesExisting: true,
      existingVersion: '2.0.0',
      downgrade: true,
    };
    const prepareModulePackImport = vi.fn(async () => ({ ok: true, summary }) as const);
    const confirmModulePackImport = vi.fn(
      async () => ({ ok: true, packId: 'new.pack', replacesExisting: true }) as const,
    );
    const cancelModulePackImport = vi.fn(async () => ({ ok: true }) as const);
    const host = createFakeHost({
      kind: 'electron',
      prepareModulePackImport,
      confirmModulePackImport,
      cancelModulePackImport,
      listModulePacks: async () => ({
        packs: [validPack('new.pack')],
        warnings: [],
      }),
    });
    await openSettings(host);

    const importButton = document.querySelector<HTMLButtonElement>('[data-modulepack-import="archive"]');
    expect(importButton?.disabled).toBe(false);
    importButton?.click();
    await flush();
    await flush();
    expect(prepareModulePackImport).toHaveBeenCalledWith('archive');
    expect(confirmModulePackImport).not.toHaveBeenCalled();
    expect(cancelModulePackImport).not.toHaveBeenCalled();

    const modal = document.querySelector<HTMLElement>('[data-modulepack-import-confirm="true"]');
    expect(modal).not.toBeNull();
    expect(modal?.textContent).toContain('新しいパック');
    expect(modal?.textContent).toContain('1.0.0');
    expect(modal?.textContent).toContain('(作者の記載なし)');
    expect(modal?.textContent).toContain('既存のバージョン');
    expect(modal?.textContent).toContain('2.0.0');
    expect(modal?.textContent).toContain('同じ ID の既存パックを置き換えます');
    expect(modal?.textContent).toContain('ダウングレード');
    expect(modal?.textContent).toContain('権限');
    expect(modal?.textContent).toContain('コマンド, 設定');
    expect(modal?.textContent).not.toContain('secret-token-1');

    modal?.querySelector<HTMLButtonElement>('[data-import-confirm-submit="true"]')?.click();
    await flush();
    await flush();
    expect(confirmModulePackImport).toHaveBeenCalledWith('secret-token-1');
    expect(cancelModulePackImport).not.toHaveBeenCalled();
    expect(document.querySelector('[data-modulepack-import-confirm="true"]')).toBeNull();
    expect(document.querySelector('[data-modulepacks-message]')?.textContent).toContain(
      '「新しいパック」v1.0.0 をインポートしました',
    );
    expect(document.querySelector('[data-modulepacks-restart]')?.textContent ?? '').toBe('');
    expect(rows().map((item) => item.dataset.modulepackId)).toEqual(['builtin', 'new.pack']);
  });

  it('cancels a pending import without confirming and displays localized import errors', async () => {
    const summary: ModulePackImportSummary = {
      token: 'secret-token-2',
      packId: 'new.pack',
      name: { ja: '新規パック', en: 'New Pack' },
      version: '1.0.0',
      author: 'Acme',
      moduleCount: 1,
      permissions: [],
      networkHosts: [],
      secrets: [],
      replacesExisting: false,
      existingVersion: null,
      downgrade: false,
    };
    const prepareModulePackImport = vi.fn(async () => ({ ok: true, summary }) as const);
    const confirmModulePackImport = vi.fn(
      async () => ({ ok: true, packId: 'new.pack', replacesExisting: false }) as const,
    );
    const cancelModulePackImport = vi.fn(async () => ({ ok: true }) as const);
    const host = createFakeHost({
      kind: 'electron',
      prepareModulePackImport,
      confirmModulePackImport,
      cancelModulePackImport,
    });
    await openSettings(host);
    document.querySelector<HTMLButtonElement>('[data-modulepack-import="folder"]')?.click();
    await flush();
    await flush();
    expect(prepareModulePackImport).toHaveBeenCalledWith('folder');
    const modal = document.querySelector<HTMLElement>('[data-modulepack-import-confirm="true"]');
    expect(modal?.textContent).toContain('新規パック');
    expect(modal?.textContent).not.toContain('同じ ID の既存パックを置き換えます');
    expect(modal?.textContent).not.toContain('ダウングレード');
    modal?.querySelector<HTMLButtonElement>('[data-import-confirm-cancel="true"]')?.click();
    await flush();
    await flush();
    expect(cancelModulePackImport).toHaveBeenCalledWith('secret-token-2');
    expect(confirmModulePackImport).not.toHaveBeenCalled();
    expect(document.querySelector('[data-modulepack-import-confirm="true"]')).toBeNull();
    expect(document.querySelector('[data-modulepacks-restart]')?.textContent ?? '').toBe('');

    const errorPrepare = vi.fn(
      async () =>
        ({
          ok: false,
          reason: 'archive-too-large',
          detail: 'too big',
        }) as const,
    );
    const errorHost = createFakeHost({
      kind: 'electron',
      prepareModulePackImport: errorPrepare,
    });
    closeSettingsDialog();
    await openSettings(errorHost);
    document.querySelector<HTMLButtonElement>('[data-modulepack-import="archive"]')?.click();
    await flush();
    await flush();
    expect(document.querySelector('[data-modulepacks-message]')?.textContent).toContain(
      'アーカイブのサイズが上限（64 MiB）を超えています (too big)',
    );
    expect(document.querySelector('[data-modulepack-import-confirm="true"]')).toBeNull();
  });

  it('confirms uninstall, deletes only that pack settings namespace atomically, no restart notice', async () => {
    let packs = [validPack('acme.tools'), validPack('example.notes')];
    const load = vi.fn(async (name: string) =>
      name === 'settings'
        ? JSON.stringify({
            version: 1,
            app: {},
            editors: {
              'acme.tools/scratchpad': { wrap: true },
              'ACME.TOOLS/other': { x: 1 },
              'example.notes/scratchpad': { wrap: false },
            },
          })
        : null,
    );
    const save = vi.fn(async (_name: string, _text: string) => undefined);
    const uninstallModulePack = vi.fn(async (packId: string) => {
      packs = packs.filter((pack) => pack.manifest?.id !== packId);
      return { ok: true, packId } as const;
    });
    const host = createFakeHost({
      kind: 'electron',
      listModulePacks: async () => ({ packs, warnings: [] }),
      uninstallModulePack,
      load,
      save,
    });
    const section = (key: string): SettingSection => ({
      id: 'pack',
      title: { ja: 'パック', en: 'Pack' },
      fields: [{ key, type: 'boolean', label: { ja: '設定', en: 'Setting' }, default: false }],
    });
    await openSettings(host, {
      'acme.tools/scratchpad': [section('wrap')],
      'ACME.TOOLS/other': [section('x')],
      'example.notes/scratchpad': [section('wrap')],
    });
    expect(row('builtin').querySelector('[data-modulepack-uninstall]')).toBeNull();
    const uninstallButton = row('acme.tools').querySelector<HTMLButtonElement>(
      '[data-modulepack-uninstall]',
    );
    expect(uninstallButton).not.toBeNull();
    uninstallButton?.click();
    await flush();
    const dialogs = document.querySelectorAll<HTMLElement>('.dlg-backdrop .dlg');
    const dialog = dialogs[dialogs.length - 1] ?? null;
    expect(dialog?.textContent).toContain('「Acme ツール」をアンインストールします');
    expect(dialog?.textContent).toContain(
      '設定と専用ストレージのデータ、保存済みシークレットも削除されます',
    );
    expect(dialog?.textContent).toContain('欠落プレースホルダ');
    expect(uninstallModulePack).not.toHaveBeenCalled();
    const confirmButton = [...(dialog?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
      (button) => button.textContent === 'アンインストール',
    );
    confirmButton?.click();
    await flush();
    await flush();
    expect(uninstallModulePack).toHaveBeenCalledWith('acme.tools');
    const saved = save.mock.calls.filter(([name]) => name === 'settings');
    expect(saved.length).toBeGreaterThan(0);
    const savedFile = JSON.parse(saved[saved.length - 1]?.[1] ?? '{}') as {
      editors: Record<string, unknown>;
    };
    expect(Object.keys(savedFile.editors)).toEqual(['example.notes/scratchpad']);
    expect(rows().map((item) => item.dataset.modulepackId)).toEqual(['builtin', 'example.notes']);
    expect(document.querySelector('[data-modulepacks-message]')?.textContent).toContain(
      '「Acme ツール」をアンインストールしました',
    );
    expect(document.querySelector('[data-modulepacks-restart]')?.textContent ?? '').toBe('');
  });

  it('deletes settings entries after dispose and disables controls while uninstalling', async () => {
    const uninstallGate: { resolve: ((value: { ok: true; packId: string }) => void) | null } = {
      resolve: null,
    };
    const uninstallModulePack = vi.fn(
      (packId: string) =>
        new Promise<{ ok: true; packId: string }>((resolve) => {
          uninstallGate.resolve = resolve;
          void packId;
        }),
    );
    const host = createFakeHost({
      kind: 'electron',
      listModulePacks: async () => ({
        packs: [validPack('acme.tools'), validPack('example.notes')],
        warnings: [],
      }),
      uninstallModulePack,
    });
    const removeModulePackEntries = vi.fn(async (_packId: string) => undefined);
    const section = createModulePacksSection(host, { removeModulePackEntries });
    document.body.append(section.el);
    await flush();
    await flush();

    const uninstallButton = row('acme.tools').querySelector<HTMLButtonElement>(
      '[data-modulepack-uninstall]',
    );
    uninstallButton?.click();
    await flush();
    const dialogs = document.querySelectorAll<HTMLElement>('.dlg-backdrop .dlg');
    const dialog = dialogs[dialogs.length - 1] ?? null;
    const confirmButton = [...(dialog?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
      (button) => button.textContent === 'アンインストール',
    );
    confirmButton?.click();
    await flush();
    expect(uninstallModulePack).toHaveBeenCalledWith('acme.tools');
    // While the uninstall IPC is in flight, racing controls are disabled.
    expect(toggle('example.notes').disabled).toBe(true);
    expect(
      row('example.notes').querySelector<HTMLButtonElement>('[data-modulepack-uninstall]')
        ?.disabled,
    ).toBe(true);
    expect(
      document.querySelector<HTMLButtonElement>('.modulepacks-reload')?.disabled,
    ).toBe(true);
    expect(
      document.querySelector<HTMLButtonElement>('[data-modulepack-import="archive"]')?.disabled,
    ).toBe(true);

    // Closing the pane mid-uninstall must not skip the settings cleanup.
    section.dispose();
    uninstallGate.resolve?.({ ok: true, packId: 'acme.tools' });
    await flush();
    await flush();
    expect(removeModulePackEntries).toHaveBeenCalledWith('acme.tools');
  });

  it('shows consent state, confirms grant in ja, and can revoke a disabled pack', async () => {
    let acmeConsent: 'granted' | 'required' = 'required';
    const setModulePackConsent = vi.fn(async (packId: string, granted: boolean) => {
      if (packId === 'acme.tools') acmeConsent = granted ? 'granted' : 'required';
      return { ok: true } as const;
    });
    const host = createFakeHost({
      kind: 'electron',
      listModulePacks: async () => ({
        packs: [
          validPack('acme.tools', { permissions: ['commands'], consent: acmeConsent }),
          validPack('example.notes', { enabled: false, consent: 'granted' }),
        ],
        warnings: [],
      }),
      setModulePackConsent,
    });
    const section = createModulePacksSection(host, {
      removeModulePackEntries: async () => undefined,
    });
    document.body.append(section.el);
    await flush();
    await flush();

    expect(row('acme.tools').textContent).toContain('許可が必要');
    // A disabled but consented pack shows granted (disabled), not plain
    // granted, and still offers revoke.
    expect(row('example.notes').textContent).toContain('許可済み(無効)');
    expect(
      row('example.notes').querySelector('[data-modulepack-consent-revoke="example.notes"]'),
    ).not.toBeNull();

    row('acme.tools')
      .querySelector<HTMLButtonElement>('[data-modulepack-consent-grant="acme.tools"]')
      ?.click();
    await flush();
    const dialog = document.querySelector<HTMLElement>('[data-modulepack-consent-confirm]');
    expect(dialog?.textContent).toContain('このパックのコードを実行します');
    expect(dialog?.querySelector('[data-consent-permission="commands"]')).not.toBeNull();
    dialog?.querySelector<HTMLButtonElement>('[data-consent-confirm-submit]')?.click();
    await flush();
    await flush();
    expect(setModulePackConsent).toHaveBeenCalledWith('acme.tools', true, {
      version: '1.2.3',
      permissions: ['commands'],
      networkHosts: [],
      secrets: [],
    });
    expect(row('acme.tools').dataset.modulepackConsent).toBe('granted');
    expect(row('acme.tools').textContent).toContain('許可済み');
    section.dispose();
  });

  it('shows consent state and the grant dialog in English', async () => {
    setLang('en');
    const host = createFakeHost({
      kind: 'electron',
      listModulePacks: async () => ({
        packs: [
          validPack('acme.tools', { permissions: ['settings'] }),
          validPack('example.notes', { enabled: false, consent: 'granted' }),
        ],
        warnings: [],
      }),
    });
    const section = createModulePacksSection(host, {
      removeModulePackEntries: async () => undefined,
    });
    document.body.append(section.el);
    await flush();
    await flush();
    expect(row('acme.tools').textContent).toContain('Consent required');
    expect(row('example.notes').textContent).toContain('Granted (disabled)');
    row('acme.tools')
      .querySelector<HTMLButtonElement>('[data-modulepack-consent-grant="acme.tools"]')
      ?.click();
    await flush();
    const dialog = document.querySelector<HTMLElement>('[data-modulepack-consent-confirm]');
    expect(dialog?.textContent).toContain('This will run the pack');
    expect(dialog?.querySelector('[data-consent-permission="settings"]')).not.toBeNull();
    dialog?.querySelector<HTMLButtonElement>('[data-consent-confirm-cancel]')?.click();
    await flush();
    section.dispose();
  });

  it('lists declared network hosts in the row and consent dialog (M3c-3)', async () => {
    const host = createFakeHost({
      kind: 'electron',
      listModulePacks: async () => ({
        packs: [
          validPack('acme.tools', {
            permissions: ['network'],
            networkHosts: ['api.example.com', 'cdn.example.com'],
          }),
        ],
        warnings: [],
      }),
    });
    const section = createModulePacksSection(host, {
      removeModulePackEntries: async () => undefined,
    });
    document.body.append(section.el);
    await flush();
    await flush();
    expect(row('acme.tools').textContent).toContain('ネットワーク（宣言したホストとの HTTPS 通信）');
    expect(row('acme.tools').textContent).toContain('許可ホスト');
    expect(row('acme.tools').textContent).toContain('api.example.com, cdn.example.com');
    row('acme.tools')
      .querySelector<HTMLButtonElement>('[data-modulepack-consent-grant="acme.tools"]')
      ?.click();
    await flush();
    const dialog = document.querySelector<HTMLElement>('[data-modulepack-consent-confirm]');
    expect(dialog?.querySelector('[data-consent-permission="network"]')).not.toBeNull();
    expect(
      dialog?.querySelector('[data-consent-network-host="api.example.com"]'),
    ).not.toBeNull();
    expect(
      dialog?.querySelector('[data-consent-network-host="cdn.example.com"]'),
    ).not.toBeNull();
    expect(dialog?.querySelector('[data-consent-network-note]')?.textContent).toContain(
      'ホストが追加された場合は、再度同意が必要です',
    );
    dialog?.querySelector<HTMLButtonElement>('[data-consent-confirm-cancel]')?.click();
    await flush();
    section.dispose();
  });

  it('labels the files permission in the row and consent dialog (M3c-5)', async () => {
    const host = createFakeHost({
      kind: 'electron',
      listModulePacks: async () => ({
        packs: [validPack('acme.tools', { permissions: ['files'] })],
        warnings: [],
      }),
    });
    const section = createModulePacksSection(host, {
      removeModulePackEntries: async () => undefined,
    });
    document.body.append(section.el);
    await flush();
    await flush();
    expect(row('acme.tools').textContent).toContain(
      'ユーザーが選んだファイルの読み書き（選択ダイアログ経由のみ）',
    );
    row('acme.tools')
      .querySelector<HTMLButtonElement>('[data-modulepack-consent-grant="acme.tools"]')
      ?.click();
    await flush();
    const dialog = document.querySelector<HTMLElement>('[data-modulepack-consent-confirm]');
    const item = dialog?.querySelector('[data-consent-permission="files"]');
    expect(item).not.toBeNull();
    expect(item?.textContent).toContain('ユーザーが選んだファイルの読み書き');
    dialog?.querySelector<HTMLButtonElement>('[data-consent-confirm-cancel]')?.click();
    await flush();
    section.dispose();
  });

  it('shows storage usage and deletes pack data after confirmation (M3c-2)', async () => {
    const deleteModulePackData = vi.fn(async () => ({ ok: true as const }));
    let bytes = 1234;
    const host = createFakeHost({
      kind: 'electron',
      listModulePacks: async () => ({
        packs: [
          validPack('acme.tools', { permissions: ['storage'], storageBytes: bytes }),
          validPack('example.notes', { permissions: ['commands'] }),
        ],
        warnings: [],
      }),
      deleteModulePackData,
    });
    const section = createModulePacksSection(host, {
      removeModulePackEntries: async () => undefined,
    });
    document.body.append(section.el);
    await flush();
    await flush();
    expect(row('acme.tools').textContent).toContain('ストレージ使用量');
    expect(row('acme.tools').textContent).toContain('1234 / 5242880 バイト');
    expect(row('example.notes').querySelector('[data-modulepack-delete-data]')).toBeNull();
    const button = row('acme.tools').querySelector<HTMLButtonElement>(
      '[data-modulepack-delete-data="acme.tools"]',
    );
    expect(button).not.toBeNull();
    button?.click();
    await flush();
    const dialogs = document.querySelectorAll<HTMLElement>('.dlg-backdrop .dlg');
    const dialog = dialogs[dialogs.length - 1] ?? null;
    expect(dialog?.textContent).toContain('パックのデータを削除');
    expect(deleteModulePackData).not.toHaveBeenCalled();
    bytes = 0;
    const confirm = [...(dialog?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
      (b) => b.textContent === 'データを削除',
    );
    confirm?.click();
    await flush();
    await flush();
    expect(deleteModulePackData).toHaveBeenCalledWith('acme.tools');
    expect(row('acme.tools').textContent).toContain('0 / 5242880 バイト');
    section.dispose();
  });
  const SECRET_PACK = {
    permissions: ['network', 'secrets'] as const,
    networkHosts: ['api.example.com'],
    secrets: [
      { id: 'api_key', label: { ja: 'APIキー', en: 'API key' }, hosts: ['api.example.com'] },
    ],
  };

  it('manages secrets write-only: save trims, clears the input, clear resets status (M4a-1)', async () => {
    let isSet = false;
    const modulePackSecretStatus = vi.fn(async () => ({
      ok: true as const,
      protection: 'os-protected' as const,
      platform: 'win32',
      secrets: [{ id: 'api_key', set: isSet }],
    }));
    const modulePackSecretSet = vi.fn(async () => {
      isSet = true;
      return { ok: true as const };
    });
    const modulePackSecretClear = vi.fn(async () => {
      isSet = false;
      return { ok: true as const };
    });
    const host = createFakeHost({
      kind: 'electron',
      listModulePacks: async () => ({
        packs: [
          validPack('acme.tools', {
            permissions: [...SECRET_PACK.permissions],
            networkHosts: SECRET_PACK.networkHosts,
            secrets: SECRET_PACK.secrets,
            consent: 'granted',
          }),
        ],
        warnings: [],
      }),
      modulePackSecretStatus,
      modulePackSecretSet,
      modulePackSecretClear,
    });
    const section = createModulePacksSection(host, {
      removeModulePackEntries: async () => undefined,
    });
    document.body.append(section.el);
    await flush();
    await flush();
    const packRow = row('acme.tools');
    expect(packRow.textContent).toContain('シークレット');
    expect(packRow.textContent).toContain('APIキー');
    expect(packRow.textContent).toContain('送信先ホスト: api.example.com');
    expect(packRow.textContent).toContain('未設定');
    expect(packRow.textContent).toContain(
      'このPCのWindowsユーザーアカウントで保護されます。同じアカウントで動く他のプログラムからは取り出せる場合があります。',
    );
    const input = packRow.querySelector<HTMLInputElement>(
      '[data-modulepack-secret-input="api_key"] input',
    );
    expect(input?.type).toBe('password');
    expect(input?.autocomplete).toBe('new-password');
    if (!input) throw new Error('missing secret input');
    input.value = '  sk-live-123  ';
    packRow.querySelector<HTMLButtonElement>('[data-modulepack-secret-save="api_key"]')?.click();
    await flush();
    await flush();
    expect(modulePackSecretSet).toHaveBeenCalledWith('acme.tools', 'api_key', 'sk-live-123');
    // The value is gone from the DOM after saving.
    expect(input.value).toBe('');
    expect(document.body.innerHTML).not.toContain('sk-live-123');
    expect(
      packRow.querySelector('[data-modulepack-secret-status="api_key"]')?.textContent,
    ).toContain('設定済み');

    packRow.querySelector<HTMLButtonElement>('[data-modulepack-secret-clear="api_key"]')?.click();
    await flush();
    await flush();
    expect(modulePackSecretClear).toHaveBeenCalledWith('acme.tools', 'api_key');
    expect(
      packRow.querySelector('[data-modulepack-secret-status="api_key"]')?.textContent,
    ).toContain('未設定');
    section.dispose();
  });

  it('disables permission toggles while a cap change is in flight (M4)', async () => {
    // A second click before the re-render would compute its cap from the
    // stale table and silently undo the first restriction.
    let resolveChange: (result: { ok: true }) => void = () => undefined;
    const setModulePackModulePermissions = vi.fn(
      () =>
        new Promise<{ ok: true }>((resolve) => {
          resolveChange = resolve;
        }),
    );
    const host = createFakeHost({
      kind: 'electron',
      listModulePacks: async () => ({
        packs: [
          validPack('acme.tools', {
            permissions: ['storage', 'network'],
            networkHosts: ['api.example.com'],
            consent: 'granted',
          }),
        ],
        warnings: [],
      }),
      setModulePackModulePermissions,
    });
    const section = createModulePacksSection(host, {
      removeModulePackEntries: async () => undefined,
    });
    document.body.append(section.el);
    await flush();
    await flush();
    const cell = (moduleId: string, permission: string): HTMLButtonElement => {
      const found = row('acme.tools').querySelector<HTMLButtonElement>(
        `[data-modulepack-permission-toggle="${moduleId}"][data-permission="${permission}"]`,
      );
      if (!found) throw new Error(`missing permission toggle ${moduleId}/${permission}`);
      return found;
    };
    cell('scratchpad', 'storage').click();
    expect(setModulePackModulePermissions).toHaveBeenCalledTimes(1);
    expect(setModulePackModulePermissions).toHaveBeenCalledWith('acme.tools', 'scratchpad', [
      'network',
    ]);
    const toggles = [
      ...row('acme.tools').querySelectorAll<HTMLButtonElement>(
        '[data-modulepack-permission-toggle]',
      ),
    ];
    expect(toggles.length).toBeGreaterThan(1);
    expect(toggles.every((toggleButton) => toggleButton.disabled)).toBe(true);
    // Rapid second clicks (another cell, same cell) must not reach main.
    cell('scratchpad', 'network').click();
    cell('calendar', 'storage').click();
    expect(setModulePackModulePermissions).toHaveBeenCalledTimes(1);

    resolveChange({ ok: true });
    await flush();
    await flush();
    await flush();
    const refreshed = [
      ...row('acme.tools').querySelectorAll<HTMLButtonElement>(
        '[data-modulepack-permission-toggle]',
      ),
    ];
    expect(refreshed.every((toggleButton) => !toggleButton.disabled)).toBe(true);
    expect(setModulePackModulePermissions).toHaveBeenCalledTimes(1);
    section.dispose();
  });

  it('shows the unavailable reason and disables secret input (M4a-1)', async () => {
    const host = createFakeHost({
      kind: 'electron',
      listModulePacks: async () => ({
        packs: [
          validPack('acme.tools', {
            permissions: [...SECRET_PACK.permissions],
            networkHosts: SECRET_PACK.networkHosts,
            secrets: SECRET_PACK.secrets,
            consent: 'granted',
          }),
        ],
        warnings: [],
      }),
      modulePackSecretStatus: async () => ({
        ok: false as const,
        reason: 'unavailable' as const,
        platform: 'win32',
      }),
    });
    const section = createModulePacksSection(host, {
      removeModulePackEntries: async () => undefined,
    });
    document.body.append(section.el);
    await flush();
    await flush();
    const packRow = row('acme.tools');
    expect(packRow.textContent).toContain('OSによる暗号化が利用できない');
    // No "protected by your Windows account" claim while encryption is
    // unavailable: the protection note is hidden in that state.
    const protection = packRow.querySelector<HTMLElement>(
      '[data-modulepack-secrets-protection="acme.tools"]',
    );
    expect(protection?.hidden).toBe(true);
    expect(packRow.textContent).not.toContain('Windowsユーザーアカウントで保護');
    const input = packRow.querySelector<HTMLInputElement>(
      '[data-modulepack-secret-input="api_key"] input',
    );
    expect(input?.disabled).toBe(true);
    expect(
      packRow.querySelector<HTMLButtonElement>('[data-modulepack-secret-save="api_key"]')?.disabled,
    ).toBe(true);
    // Deletion remains possible while unavailable.
    expect(
      packRow.querySelector<HTMLButtonElement>('[data-modulepack-secret-clear="api_key"]')
        ?.disabled,
    ).toBe(false);
    section.dispose();
  });

  it('warns on plaintext-equivalent storage and shows broken secrets (D5)', async () => {
    let isSet = false;
    const host = createFakeHost({
      kind: 'electron',
      listModulePacks: async () => ({
        packs: [
          validPack('acme.tools', {
            permissions: [...SECRET_PACK.permissions],
            networkHosts: SECRET_PACK.networkHosts,
            secrets: SECRET_PACK.secrets,
            consent: 'granted',
          }),
        ],
        warnings: [],
      }),
      modulePackSecretStatus: async () => ({
        ok: true as const,
        protection: 'plaintext-equivalent' as const,
        secrets: [{ id: 'api_key', set: false, broken: true }],
      }),
      modulePackSecretSet: async () => {
        isSet = true;
        return { ok: true as const, protection: 'plaintext-equivalent' as const };
      },
    });
    const section = createModulePacksSection(host, {
      removeModulePackEntries: async () => undefined,
    });
    document.body.append(section.el);
    await flush();
    await flush();
    const packRow = row('acme.tools');
    // Abstract risk warning is visible before saving, and the broken
    // entry reads as removed/unset rather than set.
    expect(packRow.textContent).toContain('平文に近い形');
    expect(
      packRow.querySelector('[data-modulepack-secret-status="api_key"]')?.textContent,
    ).toContain('壊れていたため削除しました');
    const input = packRow.querySelector<HTMLInputElement>(
      '[data-modulepack-secret-input="api_key"] input',
    );
    expect(input?.disabled).toBe(false);
    if (!input) throw new Error('missing secret input');
    input.value = 'sk-plain-123';
    packRow.querySelector<HTMLButtonElement>('[data-modulepack-secret-save="api_key"]')?.click();
    await flush();
    await flush();
    expect(isSet).toBe(true);
    expect(
      packRow.querySelector('[data-modulepack-secret-status="api_key"]')?.textContent,
    ).toContain('設定済み');
    // The warning stays visible after saving.
    expect(packRow.textContent).toContain('平文に近い形');
    section.dispose();
  });

  it('names the OS protection by platform, not always Windows', async () => {
    const host = createFakeHost({
      kind: 'electron',
      listModulePacks: async () => ({
        packs: [
          validPack('acme.tools', {
            permissions: [...SECRET_PACK.permissions],
            networkHosts: SECRET_PACK.networkHosts,
            secrets: SECRET_PACK.secrets,
            consent: 'granted',
          }),
        ],
        warnings: [],
      }),
      modulePackSecretStatus: async () => ({
        ok: true as const,
        protection: 'os-protected' as const,
        platform: 'linux',
        secrets: [{ id: 'api_key', set: false, broken: false }],
      }),
    });
    const section = createModulePacksSection(host, {
      removeModulePackEntries: async () => undefined,
    });
    document.body.append(section.el);
    await flush();
    await flush();
    const packRow = row('acme.tools');
    const protection = packRow.querySelector<HTMLElement>(
      '[data-modulepack-secrets-protection="acme.tools"]',
    );
    expect(protection?.hidden).toBe(false);
    expect(protection?.textContent).toContain('キーリング');
    expect(protection?.textContent).not.toContain('Windows');
    section.dispose();
  });

  it('disables secret input until consent and lists secrets in the consent dialog (M4a-1)', async () => {
    const setModulePackConsent = vi.fn(async () => ({ ok: true as const }));
    const host = createFakeHost({
      kind: 'electron',
      listModulePacks: async () => ({
        packs: [
          validPack('acme.tools', {
            permissions: [...SECRET_PACK.permissions],
            networkHosts: SECRET_PACK.networkHosts,
            secrets: SECRET_PACK.secrets,
            consent: 'required',
          }),
        ],
        warnings: [],
      }),
      setModulePackConsent,
    });
    const section = createModulePacksSection(host, {
      removeModulePackEntries: async () => undefined,
    });
    document.body.append(section.el);
    await flush();
    await flush();
    const packRow = row('acme.tools');
    expect(packRow.textContent).toContain('実行を許可し、有効化すると');
    expect(
      packRow.querySelector<HTMLInputElement>('[data-modulepack-secret-input="api_key"] input')
        ?.disabled,
    ).toBe(true);
    expect(
      packRow.querySelector<HTMLButtonElement>('[data-modulepack-secret-save="api_key"]')
        ?.disabled,
    ).toBe(true);
    // Deletion only needs a valid pack declaring the secret.
    expect(
      packRow.querySelector<HTMLButtonElement>('[data-modulepack-secret-clear="api_key"]')
        ?.disabled,
    ).toBe(false);
    packRow
      .querySelector<HTMLButtonElement>('[data-modulepack-consent-grant="acme.tools"]')
      ?.click();
    await flush();
    const dialog = document.querySelector<HTMLElement>('[data-modulepack-consent-confirm]');
    const item = dialog?.querySelector('[data-consent-permission="secrets"]');
    expect(item?.textContent).toContain(
      'シークレットを保管し、宣言ホストへの通信にのみ使用（pack自身は値を読めません）',
    );
    expect(dialog?.querySelector('[data-consent-secret="api_key"]')?.textContent).toContain(
      'APIキー: api.example.com',
    );
    dialog?.querySelector<HTMLButtonElement>('[data-consent-confirm-submit]')?.click();
    await flush();
    await flush();
    expect(setModulePackConsent).toHaveBeenCalledWith('acme.tools', true, {
      version: '1.2.3',
      permissions: ['network', 'secrets'],
      networkHosts: ['api.example.com'],
      secrets: [{ id: 'api_key', hosts: ['api.example.com'] }],
    });
    section.dispose();
  });
});
