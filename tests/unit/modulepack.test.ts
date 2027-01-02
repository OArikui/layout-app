import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import Ajv2020 from 'ajv/dist/2020';
import {
  compareSemver,
  effectiveModulePermissions,
  moduleDeclaredPermissions,
  unusedPackPermissions,
  isValidKeyCombo,
  isValidModuleId,
  isValidPackId,
  isValidSemver,
  isSafePackPath,
  MAX_MODULE_KEYMAP,
  MAX_MODULE_SETTINGS_SECTIONS,
  MAX_PACK_ASSETS,
  MAX_PACK_PERMISSIONS,
  MAX_SETTING_FIELDS,
  MAX_SETTING_OPTIONS,
  MODULE_PACK_ASSET_EXTENSIONS,
  MODULE_PACK_ASSET_MIME_TYPES,
  modulePackAssetMimeType,
  parseModulePack,
  validateModulePack,
} from '../../src/shared/modulepack';
import type {
  ModulePackManifest,
  ModulePackValidationResult,
} from '../../src/shared/modulepack';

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
    assets: ['assets/icon.png', 'assets/data/info.json'],
    permissions: ['commands', 'settings'],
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
    expect(isValidKeyCombo('Shift+F5')).toBe(true);
    expect(isValidKeyCombo('Option+ArrowLeft')).toBe(true);
    expect(isValidKeyCombo('Ctrl+,')).toBe(true);
    expect(isValidKeyCombo('ctrl+alt+!')).toBe(true);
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
    // Windows reserved device names, with or without an extension, any case.
    const reserved = ['CON', 'con.txt', 'AUX', 'NUL', 'PRN', 'COM1', 'com9.js', 'LPT1'];
    for (const name of [...reserved, 'modules/CON/a.js']) {
      expect(isSafePackPath(name), name).toBe(false);
    }
    expect(isSafePackPath('modules/console.js')).toBe(true);
    expect(isSafePackPath('modules/com10.js')).toBe(true);
    // A segment may not exceed 255 UTF-8 bytes even within the path length cap.
    expect(isSafePackPath(`modules/${'a'.repeat(255)}`)).toBe(false); // path cap hits first
    expect(isSafePackPath('あ'.repeat(85))).toBe(true); // 255 bytes exactly
    expect(isSafePackPath('あ'.repeat(86))).toBe(false); // 258 bytes
  });

  it('compares semver prerelease identifiers containing hyphens', () => {
    // 'beta-2' is one alphanumeric identifier, compared lexically (semver §11):
    // truncating at the second '-' would wrongly report these as equal.
    expect(compareSemver('1.0.0-beta-2', '1.0.0-beta-10')).toBe(1);
    expect(compareSemver('1.0.0-beta-10', '1.0.0-beta-2')).toBe(-1);
    expect(compareSemver('1.0.0-beta-2', '1.0.0-beta')).toBe(1);
    expect(compareSemver('1.0.0-beta-2', '1.0.0-beta-2')).toBe(0);
    expect(compareSemver('1.0.0-alpha', '1.0.0-alpha.1')).toBe(-1);
    expect(compareSemver('1.0.0-alpha.1', '1.0.0-alpha.beta')).toBe(-1);
    expect(compareSemver('1.0.0-beta', '1.0.0')).toBe(-1);
    expect(compareSemver('2.0.0', '1.9.9')).toBe(1);
    expect(compareSemver('1.0.0+build-1', '1.0.0')).toBe(0);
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

  it('strips a leading UTF-8 BOM before parsing JSON', () => {
    const text = JSON.stringify(validManifest());
    expect(parseModulePack(`\uFEFF${text}`).ok).toBe(true);
    expectError(parseModulePack('\uFEFF{ not json'), 'shape', '');
    // Only a leading BOM is ignored; one after the JSON text still makes it invalid.
    expectError(parseModulePack(`${text}\uFEFF`), 'shape', '');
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
    const duplicate = validManifest();
    duplicate.permissions = ['commands', 'commands'];
    expectError(validateModulePack(duplicate), 'duplicate', 'permissions[1]');

    const unknown = validManifest();
    unknown.permissions = ['root-shell'];
    expectError(validateModulePack(unknown), 'invalid-permission', 'permissions[0]');

    // `files` became a live permission in M3c-5; nothing is reserved now.
    const withFiles = validManifest();
    withFiles.permissions = ['files'];
    expect(validateModulePack(withFiles).ok).toBe(true);
    expect(MAX_PACK_PERMISSIONS).toBe(7);

    const raw = validManifest();
    raw.integrity = {
      algorithm: 'md5',
      files: {
        '../escape.js': 'not-a-hash',
      },
    };
    const result = validateModulePack(raw);
    expectError(result, 'invalid-integrity', 'integrity.algorithm');
    expectError(result, 'invalid-path', 'integrity.files');
    expectError(result, 'invalid-integrity', 'integrity.files["../escape.js"]');

    const emptyFiles = validManifest();
    emptyFiles.integrity = { algorithm: 'sha256', files: {} };
    expectError(validateModulePack(emptyFiles), 'invalid-integrity', 'integrity.files');
  });

  it('validates per-module permissions as a subset of the pack declaration (M4b)', () => {
    const narrowed = validManifest();
    (narrowed.modules as Array<Record<string, unknown>>)[0]!.permissions = ['commands'];
    expect(validateModulePack(narrowed).ok).toBe(true);

    const empty = validManifest();
    (empty.modules as Array<Record<string, unknown>>)[0]!.permissions = [];
    expect(validateModulePack(empty).ok).toBe(true);

    // Outside the pack declaration: manifest invalid.
    const widened = validManifest();
    (widened.modules as Array<Record<string, unknown>>)[0]!.permissions = ['storage'];
    expectError(validateModulePack(widened), 'invalid-permission', 'modules[0].permissions[0]');

    // No pack declaration at all: any module permission widens.
    const noPack = validManifest();
    delete noPack.permissions;
    (noPack.modules as Array<Record<string, unknown>>)[0]!.permissions = ['commands'];
    expectError(validateModulePack(noPack), 'invalid-permission', 'modules[0].permissions[0]');

    const unknown = validManifest();
    (unknown.modules as Array<Record<string, unknown>>)[0]!.permissions = ['root-shell'];
    expectError(validateModulePack(unknown), 'invalid-permission', 'modules[0].permissions[0]');

    const duplicate = validManifest();
    (duplicate.modules as Array<Record<string, unknown>>)[0]!.permissions = [
      'commands',
      'commands',
    ];
    expectError(validateModulePack(duplicate), 'duplicate', 'modules[0].permissions[1]');

    const notArray = validManifest();
    (notArray.modules as Array<Record<string, unknown>>)[0]!.permissions = 'commands';
    expectError(validateModulePack(notArray), 'invalid-permission', 'modules[0].permissions');
  });

  it('resolves declared/effective module permissions and unused pack permissions (M4b)', () => {
    const manifest = {
      id: 'acme.tools',
      name: { ja: 'x', en: 'x' },
      version: '1.0.0',
      apiVersion: 1,
      permissions: ['commands', 'storage', 'network'],
      network: { hosts: ['api.example.com'] },
      modules: [
        { id: 'panel', title: { ja: 'x', en: 'x' }, entry: 'modules/panel.js' },
        {
          id: 'quiet',
          title: { ja: 'x', en: 'x' },
          entry: 'modules/quiet.js',
          permissions: ['storage'],
        },
      ],
    } as unknown as ModulePackManifest;
    const [panel, quiet] = manifest.modules;
    // Omitted module permissions inherit the whole pack set.
    expect(moduleDeclaredPermissions(manifest, panel!)).toEqual([
      'commands',
      'storage',
      'network',
    ]);
    expect(moduleDeclaredPermissions(manifest, quiet!)).toEqual(['storage']);
    // Effective = declared intersected with granted.
    expect(effectiveModulePermissions(manifest, panel!, ['storage', 'network'])).toEqual([
      'storage',
      'network',
    ]);
    expect(effectiveModulePermissions(manifest, quiet!, ['commands', 'network'])).toEqual([]);
    // User per-module cap (D6): declared ∩ pack grant ∩ cap. An omitted cap
    // inherits the pack grant; an empty cap means no permissions at all.
    expect(
      effectiveModulePermissions(manifest, panel!, ['commands', 'storage', 'network'], ['storage']),
    ).toEqual(['storage']);
    expect(
      effectiveModulePermissions(manifest, panel!, ['commands', 'storage', 'network'], []),
    ).toEqual([]);
    expect(
      effectiveModulePermissions(manifest, panel!, ['commands', 'storage'], undefined),
    ).toEqual(['commands', 'storage']);
    // A cap can never widen past the declaration or the pack grant.
    expect(
      effectiveModulePermissions(manifest, quiet!, ['storage'], ['storage', 'network']),
    ).toEqual(['storage']);
    expect(
      effectiveModulePermissions(manifest, panel!, ['storage'], ['commands', 'storage']),
    ).toEqual(['storage']);
    // An inheriting module suppresses the over-declaration diagnostic.
    expect(unusedPackPermissions(manifest)).toEqual([]);

    const allNarrowed = {
      ...manifest,
      modules: [
        { ...panel!, permissions: ['commands'] },
        { ...quiet!, permissions: ['storage'] },
      ],
    } as unknown as ModulePackManifest;
    expect(unusedPackPermissions(allNarrowed)).toEqual(['network']);

    const noneUsed = {
      ...manifest,
      modules: [{ ...panel!, permissions: [] }],
    } as unknown as ModulePackManifest;
    expect(unusedPackPermissions(noneUsed)).toEqual(['commands', 'storage', 'network']);

    const noPackPermissions = {
      ...manifest,
      permissions: undefined,
      modules: [{ ...panel! }],
    } as unknown as ModulePackManifest;
    expect(moduleDeclaredPermissions(noPackPermissions, noPackPermissions.modules[0]!)).toEqual(
      [],
    );
    expect(unusedPackPermissions(noPackPermissions)).toEqual([]);
  });

  it('validates the network declaration against the network permission (M3c-3)', () => {
    const valid = validManifest();
    valid.permissions = ['network'];
    valid.network = { hosts: ['api.example.com', 'cdn.example.co.jp'] };
    expect(validateModulePack(valid).ok).toBe(true);

    const missing = validManifest();
    missing.permissions = ['network'];
    expectError(validateModulePack(missing), 'missing', 'network');

    const undeclared = validManifest();
    undeclared.permissions = ['commands'];
    undeclared.network = { hosts: ['api.example.com'] };
    expectError(validateModulePack(undeclared), 'invalid-network', 'network');

    const noPermissions = validManifest();
    delete noPermissions.permissions;
    noPermissions.network = { hosts: ['api.example.com'] };
    expectError(validateModulePack(noPermissions), 'invalid-network', 'network');

    const empty = validManifest();
    empty.permissions = ['network'];
    empty.network = { hosts: [] };
    expectError(validateModulePack(empty), 'invalid-network', 'network.hosts');

    const tooMany = validManifest();
    tooMany.permissions = ['network'];
    tooMany.network = {
      hosts: Array.from({ length: 9 }, (_, i) => `h${i}.example.com`),
    };
    expectError(validateModulePack(tooMany), 'too-many', 'network.hosts');

    const duplicate = validManifest();
    duplicate.permissions = ['network'];
    duplicate.network = { hosts: ['api.example.com', 'api.example.com'] };
    expectError(validateModulePack(duplicate), 'duplicate', 'network.hosts[1]');

    for (const host of [
      '*.example.com',
      'api.example.com:443',
      'https://api.example.com',
      'API.example.com',
      '192.0.2.1',
      'localhost',
      'printer.local',
      'db.corp.internal',
      'example',
      'api.example.com.',
    ]) {
      const raw = validManifest();
      raw.permissions = ['network'];
      raw.network = { hosts: [host] };
      expectError(validateModulePack(raw), 'invalid-network-host', 'network.hosts[0]');
    }

    const unknownField = validManifest();
    unknownField.permissions = ['network'];
    unknownField.network = { hosts: ['api.example.com'], proxy: 'x' };
    expectError(validateModulePack(unknownField), 'unknown-field', 'network.proxy');
  });

  it('validates the secrets declaration against the secrets/network permissions (M4a-1)', () => {
    const base = (): Record<string, unknown> => {
      const raw = validManifest();
      raw.permissions = ['network', 'secrets'];
      raw.network = { hosts: ['api.example.com', 'cdn.example.com'] };
      raw.secrets = [
        { id: 'api_key', label: { ja: 'APIキー', en: 'API key' }, hosts: ['api.example.com'] },
      ];
      return raw;
    };
    expect(validateModulePack(base()).ok).toBe(true);

    const missing = base();
    delete missing.secrets;
    expectError(validateModulePack(missing), 'missing', 'secrets');

    const undeclared = base();
    undeclared.permissions = ['network'];
    expectError(validateModulePack(undeclared), 'invalid-secrets', 'secrets');

    const noNetwork = base();
    noNetwork.permissions = ['secrets'];
    delete noNetwork.network;
    expectError(validateModulePack(noNetwork), 'invalid-secrets', 'secrets');

    const noNetworkNoField = validManifest();
    noNetworkNoField.permissions = ['secrets'];
    expectError(validateModulePack(noNetworkNoField), 'invalid-secrets', 'secrets');

    const subsetViolation = base();
    subsetViolation.secrets = [
      { id: 'api_key', label: { ja: 'APIキー', en: 'API key' }, hosts: ['other.example.com'] },
    ];
    expectError(validateModulePack(subsetViolation), 'invalid-secrets', 'secrets[0].hosts[0]');

    const duplicateId = base();
    duplicateId.secrets = [
      { id: 'api_key', label: { ja: 'A', en: 'A' }, hosts: ['api.example.com'] },
      { id: 'api_key', label: { ja: 'B', en: 'B' }, hosts: ['cdn.example.com'] },
    ];
    expectError(validateModulePack(duplicateId), 'duplicate', 'secrets[1].id');

    const duplicateHost = base();
    duplicateHost.secrets = [
      {
        id: 'api_key',
        label: { ja: 'APIキー', en: 'API key' },
        hosts: ['api.example.com', 'api.example.com'],
      },
    ];
    expectError(validateModulePack(duplicateHost), 'duplicate', 'secrets[0].hosts[1]');

    for (const id of ['Api_key', '1key', '-key', 'a'.repeat(33), '']) {
      const raw = base();
      raw.secrets = [{ id, label: { ja: 'A', en: 'A' }, hosts: ['api.example.com'] }];
      expectError(validateModulePack(raw), 'invalid-secrets', 'secrets[0].id');
    }

    const empty = base();
    empty.secrets = [];
    expectError(validateModulePack(empty), 'invalid-secrets', 'secrets');

    const tooMany = base();
    tooMany.secrets = Array.from({ length: 9 }, (_, i) => ({
      id: `key${i}`,
      label: { ja: 'A', en: 'A' },
      hosts: ['api.example.com'],
    }));
    expectError(validateModulePack(tooMany), 'too-many', 'secrets');

    const emptyHosts = base();
    emptyHosts.secrets = [{ id: 'api_key', label: { ja: 'A', en: 'A' }, hosts: [] }];
    expectError(validateModulePack(emptyHosts), 'invalid-secrets', 'secrets[0].hosts');

    const tooManyHosts = base();
    tooManyHosts.network = {
      hosts: Array.from({ length: 8 }, (_, i) => `h${i}.example.com`),
    };
    tooManyHosts.secrets = [
      {
        id: 'api_key',
        label: { ja: 'A', en: 'A' },
        hosts: Array.from({ length: 9 }, (_, i) => `h${i % 8}.example.com`),
      },
    ];
    expectError(validateModulePack(tooManyHosts), 'too-many', 'secrets[0].hosts');

    const unknownField = base();
    unknownField.secrets = [
      {
        id: 'api_key',
        label: { ja: 'A', en: 'A' },
        hosts: ['api.example.com'],
        header: 'Authorization',
      },
    ];
    expectError(validateModulePack(unknownField), 'unknown-field', 'secrets[0].header');

    const badLabel = base();
    badLabel.secrets = [
      { id: 'api_key', label: { ja: '  ', en: 'A' }, hosts: ['api.example.com'] },
    ];
    expect(validateModulePack(badLabel).ok).toBe(false);
  });

  it('validates declared assets paths, duplicates, conflicts and limits', () => {
    const raw = validManifest();
    raw.assets = [
      '../escape.js',
      '/absolute.png',
      'assets\\win.png',
      'assets//empty.png',
      ' assets/leading.png',
      'assets/trailing.png ',
      'assets/*.png',
      'assets/file?.png',
      'assets/[ab].png',
      'assets/{a,b}.png',
      'modulepack.json',
      'modules/scratchpad.js',
      'assets/Icon.png',
      'assets/icon.png',
    ];
    const result = validateModulePack(raw);
    for (const index of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      expectError(result, 'invalid-path', `assets[${index}]`);
    }
    expectError(result, 'asset-conflict', 'assets[10]');
    expectError(result, 'asset-conflict', 'assets[11]');
    expectError(result, 'duplicate', 'assets[13]');

    const caseDuplicate = validManifest();
    caseDuplicate.assets = ['assets/Icon.png', 'assets/icon.png'];
    expectError(validateModulePack(caseDuplicate), 'duplicate', 'assets[1]');

    const integrityAsset = validManifest();
    integrityAsset.integrity = {
      algorithm: 'sha256',
      files: { 'data/hash.txt': 'a'.repeat(64) },
    };
    integrityAsset.assets = ['data/hash.txt'];
    expect(validateModulePack(integrityAsset).ok).toBe(true);

    const tooMany = validManifest();
    tooMany.assets = Array.from({ length: MAX_PACK_ASSETS + 1 }, (_, i) => `assets/a${i}.png`);
    expectError(validateModulePack(tooMany), 'too-many', 'assets');

    const omitted = validManifest();
    delete omitted.assets;
    delete omitted.permissions;
    expect(validateModulePack(omitted).ok).toBe(true);
  });

  it('allows only allowlisted lowercase asset extensions and maps MIME types', () => {
    expect(MODULE_PACK_ASSET_EXTENSIONS).toEqual([
      'png',
      'jpg',
      'jpeg',
      'gif',
      'webp',
      'avif',
      'svg',
      'ico',
      'woff',
      'woff2',
      'ttf',
      'otf',
      'json',
      'txt',
      'md',
      'csv',
      'css',
      'js',
      'mjs',
    ]);
    for (const extension of MODULE_PACK_ASSET_EXTENSIONS) {
      const path = `assets/file.${extension}`;
      expect(modulePackAssetMimeType(path)).toBe(MODULE_PACK_ASSET_MIME_TYPES[extension]);
      const raw = validManifest();
      raw.assets = [path];
      expect(validateModulePack(raw).ok).toBe(true);
    }
    for (const path of [
      'assets/file.PNG',
      'assets/file.Js',
      'assets/file.html',
      'assets/file.htm',
      'assets/file.wasm',
      'assets/no-extension',
      'assets/.png',
      'assets/file.svgz',
    ]) {
      expect(modulePackAssetMimeType(path)).toBeNull();
      const raw = validManifest();
      raw.assets = [path];
      expectError(validateModulePack(raw), 'unsupported-asset-type', 'assets[0]');
    }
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

  it('caps keymap, settings sections/fields/options and permissions with too-many', () => {
    const withModule = (patch: (module: Record<string, unknown>) => void): Record<string, unknown> => {
      const raw = validManifest();
      patch((raw.modules as Array<Record<string, unknown>>)[0] as Record<string, unknown>);
      return raw;
    };
    const section = (i: number): Record<string, unknown> => ({
      id: `section-${i}`,
      title: { ja: '節', en: 'Section' },
      fields: [{ key: `key-${i}`, type: 'boolean', label: { ja: '項', en: 'Field' }, default: false }],
    });

    const tooManyKeymap = withModule((module) => {
      module.keymap = Array.from({ length: MAX_MODULE_KEYMAP + 1 }, () => ({
        key: 'r',
        command: 'refresh',
      }));
    });
    expectError(validateModulePack(tooManyKeymap), 'too-many', 'modules[0].keymap');

    const tooManySections = withModule((module) => {
      module.settings = Array.from({ length: MAX_MODULE_SETTINGS_SECTIONS + 1 }, (_, i) => section(i));
    });
    expectError(validateModulePack(tooManySections), 'too-many', 'modules[0].settings');

    const tooManyFields = withModule((module) => {
      module.settings = [
        {
          id: 's',
          title: { ja: '節', en: 'Section' },
          fields: Array.from({ length: MAX_SETTING_FIELDS + 1 }, (_, i) => ({
            key: `key-${i}`,
            type: 'boolean',
            label: { ja: '項', en: 'Field' },
            default: false,
          })),
        },
      ];
    });
    expectError(validateModulePack(tooManyFields), 'too-many', 'modules[0].settings[0].fields');

    const tooManyOptions = withModule((module) => {
      module.settings = [
        {
          id: 's',
          title: { ja: '節', en: 'Section' },
          fields: [
            {
              key: 'mode',
              type: 'enum',
              label: { ja: 'モード', en: 'Mode' },
              default: 'v0',
              options: Array.from({ length: MAX_SETTING_OPTIONS + 1 }, (_, i) => ({
                value: `v${i}`,
                label: { ja: `値${i}`, en: `Value ${i}` },
              })),
            },
          ],
        },
      ];
    });
    expectError(
      validateModulePack(tooManyOptions),
      'too-many',
      'modules[0].settings[0].fields[0].options',
    );

    const tooManyPermissions = validManifest();
    tooManyPermissions.permissions = Array.from(
      { length: MAX_PACK_PERMISSIONS + 1 },
      () => 'commands',
    );
    expectError(validateModulePack(tooManyPermissions), 'too-many', 'permissions');

    // At the limits the same shapes are accepted.
    const atLimitKeymap = withModule((module) => {
      module.keymap = Array.from({ length: MAX_MODULE_KEYMAP }, () => ({
        key: 'r',
        command: 'refresh',
      }));
    });
    expect(validateModulePack(atLimitKeymap).ok).toBe(true);
    const atLimitSections = withModule((module) => {
      module.settings = Array.from({ length: MAX_MODULE_SETTINGS_SECTIONS }, (_, i) => section(i));
    });
    expect(validateModulePack(atLimitSections).ok).toBe(true);
  });
});

const SCHEMA_PATH = join(__dirname, '..', '..', 'docs', 'schema', 'modulepack.schema.json');

interface ManifestCase {
  name: string;
  manifest: Record<string, unknown>;
}

function manifestCase(name: string, patch: (raw: Record<string, unknown>) => void): ManifestCase {
  const manifest = validManifest();
  patch(manifest);
  return { name, manifest };
}

function firstModule(raw: Record<string, unknown>): Record<string, unknown> {
  return (raw.modules as Array<Record<string, unknown>>)[0] as Record<string, unknown>;
}

function firstSection(raw: Record<string, unknown>): Record<string, unknown> {
  return ((firstModule(raw).settings as Array<Record<string, unknown>>)[0] ?? {}) as Record<
    string,
    unknown
  >;
}

function fieldCase(
  name: string,
  patch: (field: Record<string, unknown>) => void,
  index = 0,
): ManifestCase {
  return manifestCase(name, (raw) => {
    const fields = firstSection(raw).fields as Array<Record<string, unknown>>;
    patch(fields[index] as Record<string, unknown>);
  });
}

function sectionCase(
  name: string,
  patch: (section: Record<string, unknown>) => void,
): ManifestCase {
  return manifestCase(name, (raw) => patch(firstSection(raw)));
}

function moduleCase(
  name: string,
  patch: (module: Record<string, unknown>) => void,
): ManifestCase {
  return manifestCase(name, (raw) => patch(firstModule(raw)));
}

function buildParityCorpus(): {
  validCases: ManifestCase[];
  invalidCases: ManifestCase[];
  limitationCases: ManifestCase[];
} {
  const validCases: ManifestCase[] = [
    { name: 'complete manifest', manifest: validManifest() },
    {
      name: 'minimal manifest',
      manifest: {
        id: 'example.notes',
        name: { ja: 'メモ', en: 'Notes' },
        version: '0.1.0',
        apiVersion: 1,
        description: 'Plain string description',
        modules: [{ id: 'notes', title: { ja: 'メモ', en: 'Notes' }, entry: 'notes.js' }],
      },
    },
    moduleCase('uppercase, alias, spaced and symbol shortcuts', (module) => {
      module.shortcut = 'Shift+F5';
      module.keymap = [
        { key: 'Option+ArrowLeft', command: 'refresh' },
        { key: 'Ctrl+,', command: 'settings' },
        { key: ' alt + ! ', command: 'bang' },
      ];
    }),
    moduleCase('entry with dotted and spaced segments', (module) => {
      module.entry = 'modules/my mod.v1/app.js';
    }),
    manifestCase('all permissions', (raw) => {
      raw.permissions = ['commands', 'settings', 'storage', 'network', 'files', 'secrets'];
      raw.network = { hosts: ['api.example.com'] };
      raw.secrets = [
        { id: 'api_key', label: { ja: 'APIキー', en: 'API key' }, hosts: ['api.example.com'] },
      ];
    }),
    manifestCase('network declaration with several hosts', (raw) => {
      raw.permissions = ['network'];
      raw.network = { hosts: ['b.example.com', 'a.example.co.jp'] };
    }),
    manifestCase('network host punycode tld', (raw) => {
      raw.permissions = ['network'];
      raw.network = { hosts: ['example.xn--p1ai'] };
    }),
    manifestCase('assets without permissions', (raw) => {
      delete raw.permissions;
      raw.assets = ['assets/icon.png'];
    }),
    moduleCase('module permissions narrowed subset', (module) => {
      module.permissions = ['commands'];
    }),
    moduleCase('module permissions empty', (module) => {
      module.permissions = [];
    }),
    manifestCase('all allowlisted asset extensions', (raw) => {
      raw.assets = MODULE_PACK_ASSET_EXTENSIONS.map(
        (extension) => `assets/file.${extension}`,
      );
    }),
  ];

  const invalidCases: ManifestCase[] = [
    manifestCase('root unknown field', (raw) => {
      raw.mystery = true;
    }),
    manifestCase('missing id', (raw) => {
      delete raw.id;
    }),
    manifestCase('missing name', (raw) => {
      delete raw.name;
    }),
    manifestCase('missing version', (raw) => {
      delete raw.version;
    }),
    manifestCase('missing apiVersion', (raw) => {
      delete raw.apiVersion;
    }),
    manifestCase('missing modules', (raw) => {
      delete raw.modules;
    }),
    manifestCase('reserved pack id', (raw) => {
      raw.id = 'builtin';
    }),
    manifestCase('uppercase pack id', (raw) => {
      raw.id = 'Acme.Tools';
    }),
    manifestCase('pack id without dot', (raw) => {
      raw.id = 'acme';
    }),
    manifestCase('pack id too long', (raw) => {
      raw.id = `${'a'.repeat(60)}.tool`;
    }),
    manifestCase('invalid version', (raw) => {
      raw.version = '1.2';
    }),
    manifestCase('invalid minAppVersion', (raw) => {
      raw.minAppVersion = 'v0.2.0';
    }),
    manifestCase('unsupported apiVersion', (raw) => {
      raw.apiVersion = 2;
    }),
    manifestCase('empty description string', (raw) => {
      raw.description = '';
    }),
    manifestCase('localized description with unknown field', (raw) => {
      raw.description = { ja: '説明', en: 'Description', fr: 'Description' };
    }),
    manifestCase('localized description missing en', (raw) => {
      raw.description = { ja: '説明' };
    }),
    manifestCase('too-long author', (raw) => {
      raw.author = 'a'.repeat(121);
    }),
    manifestCase('non-http homepage', (raw) => {
      raw.homepage = 'file:///etc/passwd';
    }),
    manifestCase('too-long homepage', (raw) => {
      raw.homepage = `https://example.com/${'a'.repeat(300)}`;
    }),
    manifestCase('empty modules', (raw) => {
      raw.modules = [];
    }),
    manifestCase('too many modules', (raw) => {
      raw.modules = Array.from({ length: 65 }, (_, i) => ({
        id: `module-${i}`,
        title: { ja: '題', en: 'Title' },
        entry: `modules/module-${i}.js`,
      }));
    }),
    moduleCase('module unknown field', (module) => {
      module.hidden = true;
    }),
    moduleCase('invalid module id', (module) => {
      module.id = 'Bad_Id';
    }),
    moduleCase('module id too long', (module) => {
      module.id = `a${'b'.repeat(48)}`;
    }),
    moduleCase('module title missing ja', (module) => {
      module.title = { en: 'Title' };
    }),
    moduleCase('entry escapes with ..', (module) => {
      module.entry = '../escape.js';
    }),
    moduleCase('entry has dot segment', (module) => {
      module.entry = 'modules/./mod.js';
    }),
    moduleCase('entry has dotdot segment', (module) => {
      module.entry = 'modules/../mod.js';
    }),
    moduleCase('entry segment ends with dot', (module) => {
      module.entry = 'modules/name./mod.js';
    }),
    moduleCase('entry segment ends with space', (module) => {
      module.entry = 'modules/name /mod.js';
    }),
    moduleCase('entry has empty segment', (module) => {
      module.entry = 'modules//mod.js';
    }),
    moduleCase('entry has backslash', (module) => {
      module.entry = 'modules\\mod.js';
    }),
    moduleCase('entry has colon', (module) => {
      module.entry = 'C:mod.js';
    }),
    moduleCase('entry is absolute', (module) => {
      module.entry = '/mod.js';
    }),
    moduleCase('entry has control character', (module) => {
      module.entry = 'mod\u0001.js';
    }),
    moduleCase('entry is not .js', (module) => {
      module.entry = 'modules/mod.ts';
    }),
    moduleCase('entry too long', (module) => {
      module.entry = `${'a/'.repeat(100)}mod.js`;
    }),
    moduleCase('invalid shortcut', (module) => {
      module.shortcut = 'ctrl+notakey';
    }),
    moduleCase('shortcut f25', (module) => {
      module.shortcut = 'shift+f25';
    }),
    moduleCase('shortcut trailing plus', (module) => {
      module.shortcut = 'ctrl+';
    }),
    moduleCase('shortcut too long', (module) => {
      module.shortcut = `${'ctrl+'.repeat(16)}a`;
    }),
    moduleCase('keymap unknown field', (module) => {
      module.keymap = [{ key: 'r', command: 'refresh', extra: 1 }];
    }),
    moduleCase('keymap invalid key', (module) => {
      module.keymap = [{ key: 'bad combo', command: 'refresh' }];
    }),
    moduleCase('keymap invalid command', (module) => {
      module.keymap = [{ key: 'r', command: 'not a command' }];
    }),
    moduleCase('too many keymap entries', (module) => {
      module.keymap = Array.from({ length: MAX_MODULE_KEYMAP + 1 }, () => ({
        key: 'r',
        command: 'refresh',
      }));
    }),
    sectionCase('settings section unknown field', (section) => {
      section.extra = 1;
    }),
    sectionCase('settings section invalid id', (section) => {
      section.id = '1bad';
    }),
    sectionCase('settings section empty fields', (section) => {
      section.fields = [];
    }),
    manifestCase('too many settings sections', (raw) => {
      firstModule(raw).settings = Array.from(
        { length: MAX_MODULE_SETTINGS_SECTIONS + 1 },
        (_, i) => ({
          id: `s${i}`,
          title: { ja: '節', en: 'Section' },
          fields: [
            {
              key: `k${i}`,
              type: 'boolean',
              label: { ja: '項', en: 'Field' },
              default: false,
            },
          ],
        }),
      );
    }),
    sectionCase('too many setting fields', (section) => {
      section.fields = Array.from({ length: MAX_SETTING_FIELDS + 1 }, (_, i) => ({
        key: `key-${i}`,
        type: 'boolean',
        label: { ja: '項', en: 'Field' },
        default: false,
      }));
    }),
    fieldCase('setting field unknown field', (field) => {
      field.extra = 1;
    }),
    fieldCase('setting field invalid key', (field) => {
      field.key = '1bad';
    }),
    fieldCase('setting field key too long', (field) => {
      field.key = `k${'a'.repeat(80)}`;
    }),
    fieldCase('setting field invalid type', (field) => {
      field.type = 'color';
    }),
    fieldCase('setting field label missing en', (field) => {
      field.label = { ja: '項' };
    }),
    fieldCase('setting field description missing ja', (field) => {
      field.description = { en: 'Description' };
    }),
    fieldCase('boolean default is a string', (field) => {
      field.default = 'yes';
    }),
    fieldCase(
      'number default is a string',
      (field) => {
        field.default = '10';
      },
      1,
    ),
    fieldCase('string default is a number', (field) => {
      field.type = 'string';
      field.default = 1;
    }),
    fieldCase('font default is a number', (field) => {
      field.type = 'font';
      field.default = 1;
    }),
    fieldCase(
      'enum default is a number',
      (field) => {
        field.default = 1;
      },
      2,
    ),
    sectionCase('enum field without options', (section) => {
      section.fields = [
        {
          key: 'mode',
          type: 'enum',
          label: { ja: 'モード', en: 'Mode' },
          default: 'plain',
        },
      ];
    }),
    fieldCase(
      'enum field with empty options',
      (field) => {
        field.options = [];
      },
      2,
    ),
    fieldCase(
      'too many setting options',
      (field) => {
        field.options = Array.from({ length: MAX_SETTING_OPTIONS + 1 }, (_, i) => ({
          value: `v${i}`,
          label: { ja: `値${i}`, en: `Value ${i}` },
        }));
      },
      2,
    ),
    fieldCase(
      'option value empty',
      (field) => {
        (field.options as Array<Record<string, unknown>>)[0] = {
          value: '',
          label: { ja: '値', en: 'Value' },
        };
      },
      2,
    ),
    fieldCase(
      'option value too long',
      (field) => {
        (field.options as Array<Record<string, unknown>>)[0] = {
          value: 'v'.repeat(121),
          label: { ja: '値', en: 'Value' },
        };
      },
      2,
    ),
    fieldCase(
      'option unknown field',
      (field) => {
        (field.options as Array<Record<string, unknown>>)[0] = {
          value: 'plain',
          label: { ja: '標準', en: 'Plain' },
          extra: true,
        };
      },
      2,
    ),
    fieldCase(
      'option label missing ja',
      (field) => {
        (field.options as Array<Record<string, unknown>>)[0] = {
          value: 'plain',
          label: { en: 'Plain' },
        };
      },
      2,
    ),
    manifestCase('unknown permission', (raw) => {
      raw.permissions = ['root-shell'];
    }),
    moduleCase('module permission unknown', (module) => {
      module.permissions = ['root-shell'];
    }),
    moduleCase('module permission duplicate', (module) => {
      module.permissions = ['commands', 'commands'];
    }),
    manifestCase('network permission without declaration', (raw) => {
      raw.permissions = ['network'];
    }),
    manifestCase('network declaration without permission', (raw) => {
      raw.permissions = ['commands'];
      raw.network = { hosts: ['api.example.com'] };
    }),
    manifestCase('network declaration without permissions', (raw) => {
      delete raw.permissions;
      raw.network = { hosts: ['api.example.com'] };
    }),
    manifestCase('network hosts empty', (raw) => {
      raw.permissions = ['network'];
      raw.network = { hosts: [] };
    }),
    manifestCase('network hosts too many', (raw) => {
      raw.permissions = ['network'];
      raw.network = { hosts: Array.from({ length: 9 }, (_, i) => `h${i}.example.com`) };
    }),
    manifestCase('network host duplicate', (raw) => {
      raw.permissions = ['network'];
      raw.network = { hosts: ['api.example.com', 'api.example.com'] };
    }),
    manifestCase('network host wildcard', (raw) => {
      raw.permissions = ['network'];
      raw.network = { hosts: ['*.example.com'] };
    }),
    manifestCase('network host uppercase', (raw) => {
      raw.permissions = ['network'];
      raw.network = { hosts: ['API.example.com'] };
    }),
    manifestCase('network host ip literal', (raw) => {
      raw.permissions = ['network'];
      raw.network = { hosts: ['192.0.2.1'] };
    }),
    manifestCase('network host local suffix', (raw) => {
      raw.permissions = ['network'];
      raw.network = { hosts: ['printer.local'] };
    }),
    manifestCase('network host internal suffix', (raw) => {
      raw.permissions = ['network'];
      raw.network = { hosts: ['db.corp.internal'] };
    }),
    manifestCase('network host with port', (raw) => {
      raw.permissions = ['network'];
      raw.network = { hosts: ['api.example.com:443'] };
    }),
    manifestCase('network host number-like tld hex', (raw) => {
      raw.permissions = ['network'];
      raw.network = { hosts: ['0x7f.0.0.1'] };
    }),
    manifestCase('network host number-like tld suffix', (raw) => {
      raw.permissions = ['network'];
      raw.network = { hosts: ['1.2.3.4x'] };
    }),
    manifestCase('network host numeric tld', (raw) => {
      raw.permissions = ['network'];
      raw.network = { hosts: ['example.123'] };
    }),
    manifestCase('network host digit-led tld', (raw) => {
      raw.permissions = ['network'];
      raw.network = { hosts: ['a.1a'] };
    }),
    manifestCase('network unknown field', (raw) => {
      raw.permissions = ['network'];
      raw.network = { hosts: ['api.example.com'], proxy: 'x' };
    }),
    manifestCase('secrets permission without declaration', (raw) => {
      raw.permissions = ['network', 'secrets'];
      raw.network = { hosts: ['api.example.com'] };
    }),
    manifestCase('secrets declaration without permission', (raw) => {
      raw.permissions = ['network'];
      raw.network = { hosts: ['api.example.com'] };
      raw.secrets = [{ id: 'api_key', label: { ja: 'A', en: 'A' }, hosts: ['api.example.com'] }];
    }),
    manifestCase('secrets permission without network', (raw) => {
      raw.permissions = ['secrets'];
      raw.secrets = [{ id: 'api_key', label: { ja: 'A', en: 'A' }, hosts: ['api.example.com'] }];
    }),
    manifestCase('secrets empty', (raw) => {
      raw.permissions = ['network', 'secrets'];
      raw.network = { hosts: ['api.example.com'] };
      raw.secrets = [];
    }),
    manifestCase('secrets too many', (raw) => {
      raw.permissions = ['network', 'secrets'];
      raw.network = { hosts: ['api.example.com'] };
      raw.secrets = Array.from({ length: 9 }, (_, i) => ({
        id: `key${i}`,
        label: { ja: 'A', en: 'A' },
        hosts: ['api.example.com'],
      }));
    }),
    manifestCase('secret id invalid', (raw) => {
      raw.permissions = ['network', 'secrets'];
      raw.network = { hosts: ['api.example.com'] };
      raw.secrets = [{ id: 'ApiKey', label: { ja: 'A', en: 'A' }, hosts: ['api.example.com'] }];
    }),
    manifestCase('secret hosts empty', (raw) => {
      raw.permissions = ['network', 'secrets'];
      raw.network = { hosts: ['api.example.com'] };
      raw.secrets = [{ id: 'api_key', label: { ja: 'A', en: 'A' }, hosts: [] }];
    }),
    manifestCase('secret host duplicate', (raw) => {
      raw.permissions = ['network', 'secrets'];
      raw.network = { hosts: ['api.example.com'] };
      raw.secrets = [
        {
          id: 'api_key',
          label: { ja: 'A', en: 'A' },
          hosts: ['api.example.com', 'api.example.com'],
        },
      ];
    }),
    manifestCase('secret unknown field', (raw) => {
      raw.permissions = ['network', 'secrets'];
      raw.network = { hosts: ['api.example.com'] };
      raw.secrets = [
        {
          id: 'api_key',
          label: { ja: 'A', en: 'A' },
          hosts: ['api.example.com'],
          header: 'Authorization',
        },
      ];
    }),
    manifestCase('duplicate permission', (raw) => {
      raw.permissions = ['commands', 'commands'];
    }),
    manifestCase('too many permissions', (raw) => {
      raw.permissions = Array.from({ length: MAX_PACK_PERMISSIONS + 1 }, () => 'commands');
    }),
    manifestCase('asset escapes with ..', (raw) => {
      raw.assets = ['../escape.js'];
    }),
    manifestCase('asset is absolute', (raw) => {
      raw.assets = ['/icon.png'];
    }),
    manifestCase('asset has backslash', (raw) => {
      raw.assets = ['assets\\icon.png'];
    }),
    manifestCase('asset has empty segment', (raw) => {
      raw.assets = ['assets//icon.png'];
    }),
    manifestCase('asset has leading whitespace', (raw) => {
      raw.assets = [' assets/icon.png'];
    }),
    manifestCase('asset has trailing whitespace', (raw) => {
      raw.assets = ['assets/icon.png '];
    }),
    manifestCase('asset has glob star', (raw) => {
      raw.assets = ['assets/*.png'];
    }),
    manifestCase('asset has glob question', (raw) => {
      raw.assets = ['assets/a?.png'];
    }),
    manifestCase('asset has glob brackets', (raw) => {
      raw.assets = ['assets/[ab].png'];
    }),
    manifestCase('asset has glob braces', (raw) => {
      raw.assets = ['assets/{a,b}.png'];
    }),
    manifestCase('duplicate asset', (raw) => {
      raw.assets = ['assets/icon.png', 'assets/icon.png'];
    }),
    manifestCase('too many assets', (raw) => {
      raw.assets = Array.from({ length: MAX_PACK_ASSETS + 1 }, (_, i) => `assets/a${i}.png`);
    }),
    manifestCase('unknown integrity algorithm', (raw) => {
      raw.integrity = { algorithm: 'md5', files: { 'modulepack.json': 'a'.repeat(64) } };
    }),
    manifestCase('integrity with empty files', (raw) => {
      raw.integrity = { algorithm: 'sha256', files: {} };
    }),
    manifestCase('integrity with bad hash', (raw) => {
      raw.integrity = { algorithm: 'sha256', files: { 'modulepack.json': 'not-a-hash' } };
    }),
    manifestCase('integrity with unsafe path', (raw) => {
      raw.integrity = {
        algorithm: 'sha256',
        files: { '../escape.js': 'a'.repeat(64) },
      };
    }),
    manifestCase('integrity unknown field', (raw) => {
      raw.integrity = {
        algorithm: 'sha256',
        files: { 'modulepack.json': 'a'.repeat(64) },
        extra: true,
      };
    }),
  ];

  // Rules the JSON Schema cannot express as a single-document validator. Each case is
  // schema-valid and validateModulePack-invalid; the test asserts that mismatch explicitly.
  const limitationCases: ManifestCase[] = [
    // JSON Schema cannot express "secret hosts subset of network.hosts" or
    // uniqueness of secret ids across array entries.
    manifestCase('secret host outside declared network hosts', (raw) => {
      raw.permissions = ['network', 'secrets'];
      raw.network = { hosts: ['api.example.com'] };
      raw.secrets = [{ id: 'api_key', label: { ja: 'A', en: 'A' }, hosts: ['other.example.com'] }];
    }),
    manifestCase('duplicate secret ids', (raw) => {
      raw.permissions = ['network', 'secrets'];
      raw.network = { hosts: ['api.example.com'] };
      raw.secrets = [
        { id: 'api_key', label: { ja: 'A', en: 'A' }, hosts: ['api.example.com'] },
        { id: 'api_key', label: { ja: 'B', en: 'B' }, hosts: ['api.example.com'] },
      ];
    }),
    manifestCase('secret label over 120 chars', (raw) => {
      raw.permissions = ['network', 'secrets'];
      raw.network = { hosts: ['api.example.com'] };
      raw.secrets = [
        {
          id: 'api_key',
          label: { ja: 'あ'.repeat(121), en: 'A' },
          hosts: ['api.example.com'],
        },
      ];
    }),
    manifestCase('whitespace-only localized name', (raw) => {
      raw.name = { ja: '  ', en: 'Name' };
    }),
    manifestCase('whitespace-only author', (raw) => {
      raw.author = '   ';
    }),
    manifestCase('whitespace-only description string', (raw) => {
      raw.description = '   ';
    }),
    moduleCase('module title over 80 chars', (module) => {
      module.title = { ja: 'あ'.repeat(81), en: 'Title' };
    }),
    fieldCase('setting label over 120 chars', (field) => {
      field.label = { ja: 'あ'.repeat(121), en: 'Label' };
    }),
    fieldCase('setting description over 500 chars', (field) => {
      field.description = { ja: 'あ'.repeat(501), en: 'Description' };
    }),
    fieldCase(
      'number min greater than max',
      (field) => {
        field.default = 80;
        field.min = 100;
        field.max = 50;
      },
      1,
    ),
    fieldCase(
      'enum default not in options',
      (field) => {
        field.default = 'missing';
      },
      2,
    ),
    manifestCase('duplicate module ids', (raw) => {
      const module = firstModule(raw);
      (raw.modules as unknown[]).push({
        id: module.id,
        title: { ja: '別', en: 'Other' },
        entry: 'modules/other.js',
      });
    }),
    manifestCase('duplicate shortcuts after normalization', (raw) => {
      (raw.modules as unknown[]).push({
        id: 'calendar',
        title: { ja: 'カレンダー', en: 'Calendar' },
        entry: 'modules/calendar.js',
        shortcut: 'Shift+F5',
      });
    }),
    manifestCase('duplicate settings section ids', (raw) => {
      const section = firstSection(raw);
      (firstModule(raw).settings as unknown[]).push({
        ...section,
        fields: [
          {
            key: 'other',
            type: 'boolean',
            label: { ja: '別', en: 'Other' },
            default: false,
          },
        ],
      });
    }),
    manifestCase('duplicate setting field keys', (raw) => {
      (firstSection(raw).fields as unknown[]).push({
        key: 'wrap',
        type: 'boolean',
        label: { ja: '別', en: 'Other' },
        default: true,
      });
    }),
    manifestCase('homepage that only matches the http(s) prefix', (raw) => {
      raw.homepage = 'https://';
    }),
    manifestCase('duplicate asset with different case', (raw) => {
      raw.assets = ['assets/Icon.png', 'assets/icon.png'];
    }),
    manifestCase('asset conflicts with manifest', (raw) => {
      raw.assets = ['modulepack.json'];
    }),
    manifestCase('asset conflicts with module entry', (raw) => {
      raw.assets = ['modules/scratchpad.js'];
    }),
    manifestCase('uppercase asset extension', (raw) => {
      raw.assets = ['assets/icon.PNG'];
    }),
    manifestCase('html asset is not allowed', (raw) => {
      raw.assets = ['assets/page.html'];
    }),
    manifestCase('htm asset is not allowed', (raw) => {
      raw.assets = ['assets/page.htm'];
    }),
    manifestCase('wasm asset is not allowed', (raw) => {
      raw.assets = ['assets/app.wasm'];
    }),
    manifestCase('extensionless asset is not allowed', (raw) => {
      raw.assets = ['assets/no-extension'];
    }),
    manifestCase('hidden-file-only asset name is not allowed', (raw) => {
      raw.assets = ['assets/.png'];
    }),
    moduleCase('module permission outside pack declaration', (module) => {
      module.permissions = ['storage'];
    }),
  ];

  return { validCases, invalidCases, limitationCases };
}

const SCHEMA_LIMITATIONS: ReadonlyMap<string, string> = new Map([
  [
    'module permission outside pack declaration',
    'JSON Schema cannot express that modules[].permissions is a subset of the pack permissions.',
  ],
  [
    'secret host outside declared network hosts',
    'JSON Schema cannot express that each secret host is a subset of network.hosts.',
  ],
  [
    'duplicate secret ids',
    'JSON Schema cannot express uniqueness of one field across array entries.',
  ],
  [
    'secret label over 120 chars',
    'Localized text length limits are validator-only (same as setting labels).',
  ],
  ['whitespace-only localized name', 'validator trims text and rejects empty; schema checks minLength only'],
  ['whitespace-only author', 'validator trims text and rejects empty; schema checks minLength only'],
  [
    'whitespace-only description string',
    'validator trims text and rejects empty; schema checks minLength only',
  ],
  [
    'module title over 80 chars',
    'schema shares one localizedText definition without the per-field max length',
  ],
  [
    'setting label over 120 chars',
    'schema shares one localizedText definition without the per-field max length',
  ],
  [
    'setting description over 500 chars',
    'schema shares one localizedText definition without the per-field max length',
  ],
  ['number min greater than max', 'JSON Schema cannot compare two sibling numeric properties'],
  [
    'enum default not in options',
    'JSON Schema cannot check default membership against sibling option values',
  ],
  ['duplicate module ids', 'JSON Schema cannot enforce uniqueness of one property across array items'],
  [
    'duplicate shortcuts after normalization',
    'validator lowercases and resolves aliases before comparing; schema has no normalization',
  ],
  [
    'duplicate settings section ids',
    'JSON Schema cannot enforce uniqueness of one property across array items',
  ],
  [
    'duplicate setting field keys',
    'JSON Schema cannot enforce uniqueness of one property across array items',
  ],
  ['homepage that only matches the http(s) prefix', 'validator parses with URL; schema checks the prefix only'],
  [
    'duplicate asset with different case',
    'JSON Schema uniqueItems compares exact strings; the validator rejects case-insensitive collisions',
  ],
  [
    'asset conflicts with manifest',
    'JSON Schema cannot compare an asset path with the fixed manifest filename',
  ],
  [
    'asset conflicts with module entry',
    'JSON Schema cannot cross-check assets against modules[].entry',
  ],
]);

describe('modulepack.schema.json', () => {
  it('is valid JSON and lists the same required root fields as the validator', () => {
    const schema = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')) as {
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
        'assets',
        'permissions',
        'network',
        'secrets',
        'integrity',
      ]),
    );
  });

  it('accepts and rejects the same manifests as validateModulePack (except documented schema limits)', () => {
    const schema = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')) as object;
    const ajv = new Ajv2020({ allErrors: true, strict: false });
    const validateSchema = ajv.compile(schema);
    const { validCases, invalidCases, limitationCases } = buildParityCorpus();
    const allCases = [...validCases, ...invalidCases, ...limitationCases];
    const seen = new Set<string>();

    for (const { name, manifest } of allCases) {
      expect(seen.has(name)).toBe(false);
      seen.add(name);
      const result = validateModulePack(manifest);
      const schemaOk = validateSchema(manifest) === true;
      const limitation = SCHEMA_LIMITATIONS.get(name);
      if (limitation !== undefined) {
        expect(limitation.trim().length).toBeGreaterThan(0);
        expect(schemaOk).toBe(true);
        expect(result.ok).toBe(false);
      } else {
        expect({ name, schemaOk }).toEqual({ name, schemaOk: result.ok });
      }
    }
    for (const name of SCHEMA_LIMITATIONS.keys()) {
      expect(seen.has(name)).toBe(true);
    }
    for (const { name, manifest } of validCases) {
      expect({ name, ok: validateModulePack(manifest).ok }).toEqual({ name, ok: true });
    }
    for (const { name, manifest } of invalidCases) {
      expect({ name, ok: validateModulePack(manifest).ok }).toEqual({ name, ok: false });
      expect(SCHEMA_LIMITATIONS.has(name)).toBe(false);
    }
  });
});
