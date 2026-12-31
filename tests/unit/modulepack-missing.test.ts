// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type { ModulePackLoadResult } from '../../src/shared/modulepack-loader';
import { createMissingEditor } from '../../src/renderer/editors';
import { setLang } from '../../src/renderer/i18n';
import {
  clearModulePackCatalog,
  missingModuleMessage,
  setModulePackCatalog,
} from '../../src/renderer/modulepack-status';

const PACKS: ModulePackLoadResult[] = [
  {
    dirName: 'acme.tools',
    enabled: false,
    consent: 'required',
    servedThisLaunch: false,
    status: 'ok',
    manifest: {
      id: 'acme.tools',
      name: { ja: 'Acme ツール', en: 'Acme Tools' },
      version: '1.0.0',
      apiVersion: 1,
      modules: [
        {
          id: 'scratchpad',
          title: { ja: 'スクラッチパッド', en: 'Scratchpad' },
          entry: 'modules/scratchpad.js',
        },
      ],
    },
    permissions: [],
    assetCount: 0,
    errors: [],
    warnings: [],
  },
  {
    dirName: 'broken.pack',
    enabled: true,
    consent: 'required',
    servedThisLaunch: false,
    status: 'invalid',
    permissions: [],
    assetCount: 0,
    errors: [{ path: 'id', code: 'folder-mismatch', message: 'mismatch' }],
    warnings: [],
  },
  {
    dirName: 'example.notes',
    enabled: true,
    consent: 'required',
    servedThisLaunch: false,
    status: 'ok',
    manifest: {
      id: 'example.notes',
      name: { ja: 'サンプルノート', en: 'Sample Notes' },
      version: '1.0.0',
      apiVersion: 1,
      modules: [
        {
          id: 'checklist',
          title: { ja: 'チェックリスト', en: 'Checklist' },
          entry: 'modules/checklist.js',
        },
      ],
    },
    permissions: [],
    assetCount: 0,
    errors: [],
    warnings: [],
  },
];

afterEach(() => {
  clearModulePackCatalog();
  setLang('ja');
});

describe('smart missing module messages', () => {
  it('explains disabled and invalid packs in Japanese and English', () => {
    setModulePackCatalog(PACKS);
    setLang('ja');
    expect(missingModuleMessage('acme.tools/scratchpad')).toBe(
      'モジュールパック「Acme ツール」は無効です: acme.tools/scratchpad',
    );
    expect(missingModuleMessage('broken.pack/widget')).toBe(
      'モジュールパック「broken.pack」は不正なため読み込めません: broken.pack/widget',
    );

    setLang('en');
    expect(missingModuleMessage('acme.tools/scratchpad')).toBe(
      'Module pack "Acme Tools" is disabled: acme.tools/scratchpad',
    );
    expect(missingModuleMessage('broken.pack/widget')).toBe(
      'Module pack "broken.pack" is invalid and was not loaded: broken.pack/widget',
    );
  });

  it('keeps the generic heading for enabled packs, unknown packs and missing catalogs', () => {
    setModulePackCatalog(PACKS);
    setLang('ja');
    expect(missingModuleMessage('example.notes/removed')).toBe(
      'モジュールが見つかりません(モジュールパック未導入?): example.notes/removed',
    );
    expect(missingModuleMessage('other.pack/x')).toContain('other.pack/x');
    expect(missingModuleMessage('no-slash')).toContain('no-slash');

    clearModulePackCatalog();
    expect(missingModuleMessage('acme.tools/scratchpad')).toBe(
      'モジュールが見つかりません(モジュールパック未導入?): acme.tools/scratchpad',
    );
  });

  it('createMissingEditor uses the catalog-aware message and exposes the missing id', () => {
    setModulePackCatalog(PACKS);
    setLang('ja');
    const missing = createMissingEditor('acme.tools/scratchpad');
    expect(missing.el.dataset.missingModuleId).toBe('acme.tools/scratchpad');
    expect(missing.el.textContent).toContain('モジュールパック「Acme ツール」は無効です');
  });
});
