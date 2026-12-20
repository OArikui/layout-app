import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isValidKeyCombo,
  isValidModuleId,
  isValidPackId,
  isValidSemver,
  isSafePackPath,
  parseModulePack,
  validateModulePack,
} from '../../src/shared/modulepack';
import type { ModulePackValidationResult } from '../../src/shared/modulepack';

function validManifest(): Record<string, unknown> {
  return {
    id: 'acme.tools',
    name: { ja: 'Acme ツール', en: 'Acme Tools' },
    version: '1.2.3',
    apiVersion: 1,
    minAppVersion: '0.2.0',
    description: { ja: '便利なツール', en: 'Handy tools' },
    author: 'Acme',
    license: 'MIT',
    homepage: 'https://example.com/acme',
    modules: [
      {
        id: 'scratchpad',
        title: { ja: 'スクラッチパッド', en: 'Scratchpad' },
        entry: 'modules/scratchpad.js',
        shortcut: 'shift+f5',
        keymap: [{ key: 'r', command: 'refresh' }],
        settings: [
          {
            id: 'scratchpad',
            title: { ja: 'スクラッチパッド', en: 'Scratchpad' },
            fields: [
              {
                key: 'wrap',
                type: 'boolean',
                label: { ja: '折り返し', en: 'Wrap lines' },
                description: { ja: '長い行を折り返します', en: 'Wrap long lines' },
                default: false,
              },
              {
                key: 'width',
                type: 'number',
                label: { ja: '幅', en: 'Width' },
                default: 80,
                min: 20,
                max: 240,
                step: 10,
              },
              {
                key: 'mode',
                type: 'enum',
                label: { ja: 'モード', en: 'Mode' },
                default: 'plain',
                options: [
                  { value: 'plain', label: { ja: '標準', en: 'Plain' } },
                  { value: 'rich', label: { ja: 'リッチ', en: 'Rich' } },
                ],
              },
            ],
          },
        ],
      },
    ],
    permissions: ['notifications', 'server:loopback'],
    integrity: {
      algorithm: 'sha256',
      files: {
        'modulepack.json': 'a'.repeat(64),
        'modules/scratchpad.js': 'b'.repeat(64),
      },
    },
  };
}

function expectError(result: ModulePackValidationResult, code: string, path?: string): void {
  expect(result.ok).toBe(false);
  expect(result.errors.some((err) => err.code === code && (path === undefined || err.path === path))).toBe(
    true,
  );
}

describe('module pack id/path helpers', () => {
  it('accepts lowercase author.name pack ids and rejects reserved/invalid ones', () => {
    expect(isValidPackId('acme.tools')).toBe(true);
    expect(isValidPackId('my-org.my-pack')).toBe(true);
    expect(isValidPackId('a.b.c')).toBe(true);
    expect(isValidPackId('builtin')).toBe(false);
    expect(isValidPackId('Acme.Tools')).toBe(false);
    expect(isValidPackId('acme')).toBe(false);
    expect(isValidPackId('acme..tools')).toBe(false);
    expect(isValidPackId('acme.tools/extra')).toBe(false);
    expect(isValidPackId(`${'a'.repeat(60)}.tool`)).toBe(false);
    expect(isValidPackId(42)).toBe(false);
  });

  it('validates module ids, semver and key combos', () => {
    expect(isValidModuleId('scratchpad')).toBe(true);
    expect(isValidModuleId('my-module-2')).toBe(true);
    expect(isValidModuleId('MyModule')).toBe(false);
    expect(isValidModuleId('2module')).toBe(false);
    expect(isValidModuleId('bad_id')).toBe(false);
    expect(isValidSemver('1.2.3')).toBe(true);
    expect(isValidSemver('1.2.3-beta.1+build.7')).toBe(true);
    expect(isValidSemver('1.2')).toBe(false);
    expect(isValidSemver('v1.2.3')).toBe(false);
    expect(isValidKeyCombo('shift+f5')).toBe(true);
    expect(isValidKeyCombo('ctrl+alt+space')).toBe(true);
    expect(isValidKeyCombo('r')).toBe(true);
    expect(isValidKeyCombo('shift+f25')).toBe(false);
    expect(isValidKeyCombo('ctrl+')).toBe(false);
    expect(isValidKeyCombo('')).toBe(false);
  });

  it('rejects unsafe pack-relative paths', () => {
    expect(isSafePackPath('modules/scratchpad.js')).toBe(true);
    expect(isSafePackPath('../escape.js')).toBe(false);
    expect(isSafePackPath('modules/../../escape.js')).toBe(false);
    expect(isSafePackPath('/absolute.js')).toBe(false);
    expect(isSafePackPath('modules\\win.js')).toBe(false);
    expect(isSafePackPath('C:evil.js')).toBe(false);
    expect(isSafePackPath('./local.js')).toBe(false);
    expect(isSafePackPath('modules//empty.js')).toBe(false);
    expect(isSafePackPath('modules/name./a.js')).toBe(false);
    expect(isSafePackPath('')).toBe(false);
  });
});

describe('validateModulePack', () => {
  it('accepts a complete manifest and returns it unchanged', () => {
    const raw = validManifest();
    const result = validateModulePack(raw);
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    if (result.ok) expect(result.manifest.id).toBe('acme.tools');
  });

  it('accepts a minimal manifest with only required fields', () => {
    const raw = {
      id: 'example.notes',
      name: { ja: 'メモ', en: 'Notes' },
      version: '0.1.0',
      apiVersion: 1,
      description: 'Plain string description',
      modules: [{ id: 'notes', title: { ja: 'メモ', en: 'Notes' }, entry: 'notes.js' }],
    };
    const result = validateModulePack(raw);
    expect(result.ok).toBe(true);
  });

  it('rejects non-object manifests and invalid JSON text', () => {
    expectError(validateModulePack(null), 'shape', '');
    expectError(validateModulePack([]), 'shape', '');
    expectError(parseModulePack('{ not json'), 'shape', '');
    expect(parseModulePack(JSON.stringify(validManifest())).ok).toBe(true);
  });

  it('reports every missing required root field', () => {
    const result = validateModulePack({});
    expect(result.ok).toBe(false);
    for (const path of ['id', 'name', 'version', 'apiVersion', 'modules']) {
      expectError(result, 'missing', path);
    }
  });

  it('rejects unknown fields at root, module, binding and setting levels', () => {
    const raw = validManifest();
    raw['mystery'] = true;
    const module = (raw.modules as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
    module['hidden'] = true;
    const settings = module.settings as Array<Record<string, unknown>>;
    const fields = settings[0]?.fields as Array<Record<string, unknown>>;
    (fields[0] as Record<string, unknown>)['extra'] = 1;
    const result = validateModulePack(raw);
    expectError(result, 'unknown-field', 'mystery');
    expectError(result, 'unknown-field', 'modules[0].hidden');
    expectError(result, 'unknown-field', 'modules[0].settings[0].fields[0].extra');
  });

  it('rejects invalid and reserved pack ids and duplicate module ids', () => {
    const reserved = validManifest();
    reserved.id = 'builtin';
    expectError(validateModulePack(reserved), 'reserved-id', 'id');
    const bad = validManifest();
    bad.id = 'Not Qualified';
    expectError(validateModulePack(bad), 'invalid-id', 'id');

    const duplicate = validManifest();
    const module = (duplicate.modules as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
    (duplicate.modules as unknown[]).push({ ...module, shortcut: 'shift+f6' });
    expectError(validateModulePack(duplicate), 'duplicate', 'modules[1].id');
  });

  it('requires non-empty ja and en names and titles', () => {
    const raw = validManifest();
    raw.name = { ja: '  ', en: 'Name' };
    expectError(validateModulePack(raw), 'invalid-text', 'name.ja');
    const missing = validManifest();
    missing.name = { ja: '名前' };
    expectError(validateModulePack(missing), 'missing', 'name.en');
    const title = validManifest();
    ((title.modules as Array<Record<string, unknown>>)[0] as Record<string, unknown>).title = {
      ja: '題',
      en: '',
    };
    expectError(validateModulePack(title), 'invalid-text', 'modules[0].title.en');
  });

  it('validates versions and apiVersion', () => {
    const badVersion = validManifest();
    badVersion.version = '1.2';
    expectError(validateModulePack(badVersion), 'invalid-version', 'version');
    const badMin = validManifest();
    badMin.minAppVersion = 'v0.2.0';
    expectError(validateModulePack(badMin), 'invalid-version', 'minAppVersion');
    const badApi = validManifest();
    badApi.apiVersion = 2;
    expectError(validateModulePack(badApi), 'unsupported-api', 'apiVersion');
  });

  it('validates module entry paths, shortcuts, duplicate shortcuts and keymap entries', () => {
    const raw = validManifest();
    const module = (raw.modules as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
    module.entry = '../escape.js';
    module.shortcut = 'ctrl+notakey';
    module.keymap = [{ key: 'bad combo', command: 'not a command' }];
    const result = validateModulePack(raw);
    expectError(result, 'invalid-path', 'modules[0].entry');
    expectError(result, 'invalid-shortcut', 'modules[0].shortcut');
    expectError(result, 'invalid-shortcut', 'modules[0].keymap[0].key');
    expectError(result, 'invalid-keymap', 'modules[0].keymap[0].command');

    const duplicateShortcut = validManifest();
    const first = (duplicateShortcut.modules as Array<Record<string, unknown>>)[0] as Record<
      string,
      unknown
    >;
    (duplicateShortcut.modules as unknown[]).push({
      id: 'calendar',
      title: { ja: 'カレンダー', en: 'Calendar' },
      entry: 'modules/calendar.js',
      shortcut: 'Shift+F5',
    });
    expect(first.shortcut).toBe('shift+f5');
    expectError(validateModulePack(duplicateShortcut), 'duplicate', 'modules[1].shortcut');
  });

  it('validates T12 settings shape: types, options, defaults, ranges and duplicate keys', () => {
    const raw = validManifest();
    const module = (raw.modules as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
    module.settings = [
      {
        id: 'scratchpad',
        title: { ja: '設定', en: 'Settings' },
        fields: [
          {
            key: 'wrap',
            type: 'boolean',
            label: { ja: '折り返し', en: 'Wrap' },
            default: 'yes',
          },
          {
            key: 'mode',
            type: 'enum',
            label: { ja: 'モード', en: 'Mode' },
            default: 'missing',
            options: [{ value: 'plain', label: { ja: '標準', en: 'Plain' } }],
          },
          {
            key: 'width',
            type: 'number',
            label: { ja: '幅', en: 'Width' },
            default: 10,
            min: 50,
            max: 40,
          },
          {
            key: 'wrap',
            type: 'string',
            label: { ja: '重複', en: 'Duplicate' },
            default: 'x',
          },
          {
            key: 'mystery',
            type: 'color',
            label: { ja: '謎', en: 'Mystery' },
            default: 'x',
          },
        ],
      },
    ];
    const result = validateModulePack(raw);
    expectError(result, 'invalid-setting', 'modules[0].settings[0].fields[0].default');
    expectError(result, 'invalid-setting', 'modules[0].settings[0].fields[1].default');
    expectError(result, 'invalid-setting', 'modules[0].settings[0].fields[2]');
    expectError(result, 'duplicate', 'modules[0].settings[0].fields[3].key');
    expectError(result, 'invalid-setting', 'modules[0].settings[0].fields[4].type');

    const enumWithoutOptions = validManifest();
    const mod = (enumWithoutOptions.modules as Array<Record<string, unknown>>)[0] as Record<
      string,
      unknown
    >;
    mod.settings = [
      {
        id: 's',
        title: { ja: '見出し', en: 'Section' },
        fields: [{ key: 'mode', type: 'enum', label: { ja: '型', en: 'Mode' }, default: 'a' }],
      },
    ];
    const noOptions = validateModulePack(enumWithoutOptions);
    expectError(noOptions, 'invalid-setting', 'modules[0].settings[0].fields[0].options');

    const duplicateSection = validManifest();
    const settings = (duplicateSection.modules as Array<Record<string, unknown>>)[0]
      ?.settings as Array<Record<string, unknown>>;
    settings.push({
      id: settings[0]?.id,
      title: { ja: '別', en: 'Other' },
      fields: [{ key: 'wrap', type: 'boolean', label: { ja: '他', en: 'Other' }, default: true }],
    });
    expectError(validateModulePack(duplicateSection), 'duplicate', 'modules[0].settings[1].id');
    expectError(validateModulePack(duplicateSection), 'duplicate', 'modules[0].settings[1].fields[0].key');
  });

  it('validates declared permissions and optional integrity hashes', () => {
    const raw = validManifest();
    raw.permissions = ['tray', 'tray', 'root-shell'];
    raw.integrity = {
      algorithm: 'md5',
      files: {
        '../escape.js': 'not-a-hash',
      },
    };
    const result = validateModulePack(raw);
    expectError(result, 'duplicate', 'permissions[1]');
    expectError(result, 'invalid-permission', 'permissions[2]');
    expectError(result, 'invalid-integrity', 'integrity.algorithm');
    expectError(result, 'invalid-path', 'integrity.files');
    expectError(result, 'invalid-integrity', 'integrity.files["../escape.js"]');

    const emptyFiles = validManifest();
    emptyFiles.integrity = { algorithm: 'sha256', files: {} };
    expectError(validateModulePack(emptyFiles), 'invalid-integrity', 'integrity.files');
  });

  it('validates homepage URLs and caps module count', () => {
    const badUrl = validManifest();
    badUrl.homepage = 'file:///etc/passwd';
    expectError(validateModulePack(badUrl), 'invalid-url', 'homepage');

    const many = validManifest();
    many.modules = Array.from({ length: 65 }, (_, i) => ({
      id: `module-${i}`,
      title: { ja: '題', en: 'Title' },
      entry: `modules/module-${i}.js`,
    }));
    expectError(validateModulePack(many), 'too-many', 'modules');
  });
});

describe('modulepack.schema.json', () => {
  it('is valid JSON and lists the same required root fields as the validator', () => {
    const path = join(__dirname, '..', '..', 'docs', 'schema', 'modulepack.schema.json');
    const schema = JSON.parse(readFileSync(path, 'utf8')) as {
      required?: string[];
      additionalProperties?: boolean;
      properties?: Record<string, unknown>;
    };
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(
      expect.arrayContaining(['id', 'name', 'version', 'apiVersion', 'modules']),
    );
    expect(Object.keys(schema.properties ?? {})).toEqual(
      expect.arrayContaining([
        'id',
        'name',
        'version',
        'apiVersion',
        'minAppVersion',
        'description',
        'author',
        'license',
        'homepage',
        'modules',
        'permissions',
        'integrity',
      ]),
    );
  });
});
