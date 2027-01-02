/**
 * Module pack manifest (`modulepack.json`) validation. Pure functions shared by the
 * renderer, tests and (from M2 on) the main process loader. No DOM or Node imports.
 *
 * Unknown fields are rejected at every level so a manifest never carries hidden
 * behavior that an older app version would silently ignore. Validation never
 * executes pack code and never grants a permission: `permissions` are declarations
 * that M3 will prompt for.
 */
import { isValidNetworkHost, MAX_NETWORK_HOSTS } from './network-host';

export const MODULE_PACK_MANIFEST_FILE = 'modulepack.json';
export const MODULE_PACK_EXTENSION = '.lmpack';
export const MODULE_PACK_API_VERSION = 1;
export const MAX_PACK_ID_LENGTH = 64;
export const MAX_MODULE_ID_LENGTH = 48;
export const MAX_PACK_PATH_LENGTH = 200;
export const MAX_PACK_MODULES = 64;
export const MAX_MODULE_KEYMAP = 64;
export const MAX_MODULE_SETTINGS_SECTIONS = 32;
export const MAX_SETTING_FIELDS = 64;
export const MAX_SETTING_OPTIONS = 64;
export const MAX_PACK_ASSETS = 256;
export const MAX_PACK_SECRETS = 8;
export const MAX_SECRET_HOSTS = 8;
export const RESERVED_PACK_IDS: ReadonlyArray<string> = ['builtin'];

/** Allowed lowercase asset extensions and their fixed MIME types (M3b-1). */
const MODULE_PACK_ASSET_MIME_MAP = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  json: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
} as const;

export const MODULE_PACK_ASSET_MIME_TYPES: Readonly<Record<string, string>> =
  Object.freeze(MODULE_PACK_ASSET_MIME_MAP);
export const MODULE_PACK_ASSET_EXTENSIONS: ReadonlyArray<string> = Object.freeze(
  Object.keys(MODULE_PACK_ASSET_MIME_MAP),
);

export function modulePackAssetMimeType(path: string): string | null {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return null;
  const extension = name.slice(dot + 1);
  return Object.prototype.hasOwnProperty.call(MODULE_PACK_ASSET_MIME_MAP, extension)
    ? MODULE_PACK_ASSET_MIME_MAP[extension as keyof typeof MODULE_PACK_ASSET_MIME_MAP]
    : null;
}

/**
 * Permission vocabulary; `secrets` (M4a-1 storage, M4a-2 injection) also
 * needs `network`. `folders` (M4c) is read-only listing/text inside one
 * user-chosen folder, separate from the single-file `files` grant.
 */
export const PACK_PERMISSIONS = [
  'commands',
  'settings',
  'storage',
  'network',
  'files',
  'folders',
  'secrets',
] as const;
export type PackPermission = (typeof PACK_PERMISSIONS)[number];
/**
 * Reserved permission names, rejected with `reserved-permission`. Empty since
 * M3c-5 made `files` live; the mechanism stays for future capabilities.
 */
export const RESERVED_PACK_PERMISSIONS = [] as const;
export const MAX_PACK_PERMISSIONS = PACK_PERMISSIONS.length;

export interface LocalizedText {
  ja: string;
  en: string;
}

export interface ModulePackKeyBinding {
  key: string;
  command: string;
}

export interface ModuleSettingOption {
  value: string;
  label: LocalizedText;
}

export type ModuleSettingFieldType = 'boolean' | 'enum' | 'string' | 'number' | 'font';

export interface ModuleSettingField {
  key: string;
  type: ModuleSettingFieldType;
  label: LocalizedText;
  description?: LocalizedText;
  default: unknown;
  options?: ModuleSettingOption[];
  min?: number;
  max?: number;
  step?: number;
  restartRequired?: boolean;
}

export interface ModuleSettingSection {
  id: string;
  title: LocalizedText;
  fields: ModuleSettingField[];
}

export interface ModulePackModule {
  id: string;
  title: LocalizedText;
  /** Relative JS entry point inside the pack (`modules/tasks.js`). No code is loaded in M1. */
  entry: string;
  shortcut?: string;
  keymap?: ModulePackKeyBinding[];
  settings?: ModuleSettingSection[];
  /**
   * Per-module narrowing of the pack permissions (M4b): when present it must
   * be a subset of the pack `permissions`, and the module may use only these.
   * Omitted means the module inherits every pack permission. Consent stays
   * pack-wide, so narrowing never needs re-consent. Host scopes (network /
   * secrets) stay pack-wide; there is no per-module host list.
   */
  permissions?: PackPermission[];
}

export interface ModulePackNetwork {
  /** Exact HTTPS host names the pack may contact (M3c-3 declaration only). */
  hosts: string[];
}

export interface ModulePackSecret {
  /** Stable secret id (`/^[a-z][a-z0-9_-]{0,31}$/`); never the value itself. */
  id: string;
  label: LocalizedText;
  /** Declared network hosts this secret may be injected for (subset of network.hosts). */
  hosts: string[];
}

/** Granted secret declaration recorded in consent grants (no label, no value). */
export interface ModulePackSecretGrant {
  id: string;
  hosts: string[];
}

const SECRET_ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;

export function isValidSecretId(value: unknown): value is string {
  return typeof value === 'string' && SECRET_ID_RE.test(value);
}

/**
 * Validates a granted/expected secret list and returns it normalized
 * (ids ascending, hosts sorted and unique), or null when malformed or not
 * already in normalized form. `requireNormalized` distinguishes strict
 * grant-file parsing from renderer-supplied expected snapshots.
 */
export function normalizeSecretGrants(
  value: unknown,
  requireNormalized = false,
): ModulePackSecretGrant[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_PACK_SECRETS) {
    return null;
  }
  const seen = new Set<string>();
  const result: ModulePackSecretGrant[] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return null;
    const record = entry as Record<string, unknown>;
    if (Object.keys(record).sort().join(',') !== 'hosts,id') return null;
    if (!isValidSecretId(record.id) || seen.has(record.id)) return null;
    seen.add(record.id);
    if (
      !Array.isArray(record.hosts) ||
      record.hosts.length === 0 ||
      record.hosts.length > MAX_SECRET_HOSTS
    ) {
      return null;
    }
    const hosts: string[] = [];
    for (const host of record.hosts) {
      if (!isValidNetworkHost(host) || hosts.includes(host)) return null;
      hosts.push(host);
    }
    const sortedHosts = [...hosts].sort();
    if (requireNormalized && hosts.some((host, i) => host !== sortedHosts[i])) return null;
    result.push({ id: record.id, hosts: sortedHosts });
  }
  const sorted = [...result].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (requireNormalized && result.some((entry, i) => entry.id !== sorted[i]?.id)) return null;
  return sorted;
}

/** Normalized {id, hosts} view of a manifest secret declaration. */
export function declaredSecretGrants(
  secrets: readonly ModulePackSecret[] | undefined,
): ModulePackSecretGrant[] {
  if (secrets === undefined) return [];
  return secrets
    .map((secret) => ({ id: secret.id, hosts: [...secret.hosts].sort() }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function secretGrantsEqual(
  a: readonly ModulePackSecretGrant[],
  b: readonly ModulePackSecretGrant[],
): boolean {
  const left = normalizeSecretGrants(a.length === 0 ? [] : a) ?? (a.length === 0 ? [] : null);
  const right = normalizeSecretGrants(b.length === 0 ? [] : b) ?? (b.length === 0 ? [] : null);
  if (left === null || right === null) return false;
  return JSON.stringify(left) === JSON.stringify(right);
}

export interface ModulePackIntegrity {
  algorithm: 'sha256';
  /** Safe pack-relative path -> lowercase hex SHA-256 of the file. */
  files: Record<string, string>;
}

export interface ModulePackManifest {
  /** Lowercase `author.name` (dot separated), at most 64 chars; never `builtin`. */
  id: string;
  name: LocalizedText;
  /** Semantic version of the pack. */
  version: string;
  /** Manifest API version understood by the app (currently 1). */
  apiVersion: number;
  /** Minimum app version that can run the pack (semver). */
  minAppVersion?: string;
  description?: string | LocalizedText;
  author?: string;
  license?: string;
  homepage?: string;
  modules: ModulePackModule[];
  /** Explicit pack-relative non-code files (icons, data, ...). Declared only in M3a. */
  assets?: string[];
  /** Declared-only capability requests; M3 decides prompts and enforcement. */
  permissions?: PackPermission[];
  /** Required exactly when `permissions` declares `network` (M3c-3). */
  network?: ModulePackNetwork;
  /** Required exactly when `permissions` declares `secrets` (M4a-1; also needs `network`). */
  secrets?: ModulePackSecret[];
  integrity?: ModulePackIntegrity;
}

export type ModulePackErrorCode =
  | 'shape'
  | 'unknown-field'
  | 'missing'
  | 'invalid-id'
  | 'reserved-id'
  | 'invalid-text'
  | 'invalid-version'
  | 'unsupported-api'
  | 'invalid-url'
  | 'invalid-path'
  | 'duplicate'
  | 'invalid-shortcut'
  | 'invalid-keymap'
  | 'invalid-setting'
  | 'reserved-permission'
  | 'invalid-permission'
  | 'invalid-network'
  | 'invalid-network-host'
  | 'invalid-secrets'
  | 'asset-conflict'
  | 'unsupported-asset-type'
  | 'invalid-integrity'
  | 'too-many';

export interface ModulePackValidationError {
  /** Dotted path from the manifest root (`modules[0].settings[1].fields[0].key`). */
  path: string;
  code: ModulePackErrorCode;
  message: string;
}

export type ModulePackValidationResult =
  | { ok: true; manifest: ModulePackManifest; errors: ModulePackValidationError[] }
  | { ok: false; manifest: null; errors: ModulePackValidationError[] };

const PACK_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$/;
const MODULE_ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const SETTING_KEY_RE = /^[A-Za-z][A-Za-z0-9._-]*$/;
const SECTION_ID_RE = /^[A-Za-z][A-Za-z0-9._-]*$/;
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const MODS = ['ctrl', 'alt', 'shift', 'meta'] as const;
const ALIASES: Record<string, string> = {
  esc: 'escape',
  del: 'delete',
  pgup: 'pageup',
  pgdn: 'pagedown',
  pgdown: 'pagedown',
  spacebar: 'space',
  ' ': 'space',
  return: 'enter',
  arrowleft: 'left',
  arrowright: 'right',
  arrowup: 'up',
  arrowdown: 'down',
  control: 'ctrl',
  cmd: 'meta',
  command: 'meta',
  option: 'alt',
};

const SETTING_TYPES: ReadonlyArray<ModuleSettingFieldType> = [
  'boolean',
  'enum',
  'string',
  'number',
  'font',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isValidPackId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_PACK_ID_LENGTH &&
    PACK_ID_RE.test(value) &&
    !RESERVED_PACK_IDS.includes(value)
  );
}

export function isValidModuleId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_MODULE_ID_LENGTH && MODULE_ID_RE.test(value);
}

export function isValidSemver(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 80 && SEMVER_RE.test(value);
}

function isValidKeyToken(raw: string): boolean {
  const rawParts = raw.split('+');
  if (rawParts.some((part) => part.trim().length === 0)) return false;
  const parts = rawParts.map((part) => part.trim().toLowerCase());
  let keys = 0;
  for (const part of parts) {
    const token = ALIASES[part] ?? part;
    if ((MODS as readonly string[]).includes(token)) continue;
    keys += 1;
    if (
      !/^(?:[a-z0-9]|f(?:[1-9]|1[0-9]|2[0-4])|space|escape|enter|tab|backspace|delete|pageup|pagedown|home|end|left|right|up|down|contextmenu|[^a-z0-9])$/.test(
        token,
      )
    ) {
      return false;
    }
  }
  return keys === 1;
}

/** Keyboard combo syntax shared with the keymap (`shift+f5`, `r`, `ctrl+alt+t`). */
export function isValidKeyCombo(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 80 && isValidKeyToken(value);
}

/**
 * Safe pack-relative path: forward slashes only, no absolute/rooted paths, no
 * empty/`.`/`..` segments, no drive or NTFS stream colons, no trailing dot/space,
 * no Windows reserved device names, and no segment over 255 UTF-8 bytes (the
 * per-component limit on Windows/NTFS and most POSIX filesystems).
 */
const WINDOWS_RESERVED_SEGMENTS: ReadonlySet<string> = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'CONIN$',
  'CONOUT$',
  ...Array.from({ length: 9 }, (_, i) => `COM${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `LPT${i + 1}`),
]);
const utf8Encoder = new TextEncoder();

export function isSafePackPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PACK_PATH_LENGTH) return false;
  if (value.startsWith('/') || value.includes('\\') || value.includes(':') || value.includes('\0')) return false;
  if (/\p{Cc}/u.test(value)) return false;
  for (const segment of value.split('/')) {
    if (segment.length === 0 || segment === '.' || segment === '..') return false;
    if (segment.endsWith('.') || segment.endsWith(' ')) return false;
    const base = (segment.split('.')[0] ?? '').toUpperCase();
    if (WINDOWS_RESERVED_SEGMENTS.has(base)) return false;
    if (utf8Encoder.encode(segment).length > 255) return false;
  }
  return true;
}

function checkKnownFields(
  obj: Record<string, unknown>,
  allowed: ReadonlyArray<string>,
  path: string,
  errors: ModulePackValidationError[],
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(obj)) {
    if (allowedSet.has(key)) continue;
    errors.push({
      path: path ? `${path}.${key}` : key,
      code: 'unknown-field',
      message: `Unknown field "${key}"`,
    });
  }
}

interface ValidateContext {
  errors: ModulePackValidationError[];
}

function fail(ctx: ValidateContext, path: string, code: ModulePackErrorCode, message: string): void {
  ctx.errors.push({ path, code, message });
}

function textField(
  ctx: ValidateContext,
  value: unknown,
  path: string,
  maxLength: number,
): value is string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    fail(ctx, path, 'invalid-text', 'Expected a non-empty string');
    return false;
  }
  if (value.length > maxLength) {
    fail(ctx, path, 'invalid-text', `Text must be at most ${maxLength} characters`);
    return false;
  }
  return true;
}

function localizedField(ctx: ValidateContext, value: unknown, path: string, maxLength: number): void {
  if (!isRecord(value)) {
    fail(ctx, path, 'invalid-text', 'Expected { ja, en } text');
    return;
  }
  checkKnownFields(value, ['ja', 'en'], path, ctx.errors);
  for (const lang of ['ja', 'en']) {
    if (!(lang in value)) {
      fail(ctx, `${path}.${lang}`, 'missing', `Missing "${lang}" text`);
      continue;
    }
    textField(ctx, value[lang], `${path}.${lang}`, maxLength);
  }
}

function validateKeymap(ctx: ValidateContext, value: unknown, path: string): void {
  if (!Array.isArray(value)) {
    fail(ctx, path, 'invalid-keymap', 'Expected an array of { key, command }');
    return;
  }
  if (value.length > MAX_MODULE_KEYMAP) {
    fail(ctx, path, 'too-many', `A module may have at most ${MAX_MODULE_KEYMAP} key bindings`);
    return;
  }
  for (let i = 0; i < value.length; i += 1) {
    const entry = value[i];
    const at = `${path}[${i}]`;
    if (!isRecord(entry)) {
      fail(ctx, at, 'invalid-keymap', 'Expected an object { key, command }');
      continue;
    }
    checkKnownFields(entry, ['key', 'command'], at, ctx.errors);
    if (!isValidKeyCombo(entry.key)) {
      fail(ctx, `${at}.key`, 'invalid-shortcut', 'Invalid key combo');
    }
    if (typeof entry.command !== 'string' || !/^[A-Za-z][A-Za-z0-9._-]*$/.test(entry.command)) {
      fail(ctx, `${at}.command`, 'invalid-keymap', 'Command must be a local command id');
    }
  }
}

function validateSettingField(ctx: ValidateContext, value: unknown, path: string): void {
  if (!isRecord(value)) {
    fail(ctx, path, 'invalid-setting', 'Expected a setting field object');
    return;
  }
  checkKnownFields(
    value,
    ['key', 'type', 'label', 'description', 'default', 'options', 'min', 'max', 'step', 'restartRequired'],
    path,
    ctx.errors,
  );
  if (typeof value.key !== 'string' || !SETTING_KEY_RE.test(value.key) || value.key.length > 80) {
    fail(ctx, `${path}.key`, 'invalid-setting', 'Setting key must match [A-Za-z][A-Za-z0-9._-]*');
  }
  if (
    typeof value.type !== 'string' ||
    !(SETTING_TYPES as readonly string[]).includes(value.type) ||
    !isSettingType(value.type)
  ) {
    fail(ctx, `${path}.type`, 'invalid-setting', `Setting type must be one of ${SETTING_TYPES.join(', ')}`);
    return;
  }
  localizedField(ctx, value.label, `${path}.label`, 120);
  if (value.description !== undefined) localizedField(ctx, value.description, `${path}.description`, 500);
  if (value.restartRequired !== undefined && typeof value.restartRequired !== 'boolean') {
    fail(ctx, `${path}.restartRequired`, 'invalid-setting', 'restartRequired must be a boolean');
  }
  if (value.min !== undefined && (typeof value.min !== 'number' || !Number.isFinite(value.min))) {
    fail(ctx, `${path}.min`, 'invalid-setting', 'min must be a finite number');
  }
  if (value.max !== undefined && (typeof value.max !== 'number' || !Number.isFinite(value.max))) {
    fail(ctx, `${path}.max`, 'invalid-setting', 'max must be a finite number');
  }
  if (value.step !== undefined && (typeof value.step !== 'number' || !Number.isFinite(value.step) || value.step <= 0)) {
    fail(ctx, `${path}.step`, 'invalid-setting', 'step must be a positive finite number');
  }
  if (
    typeof value.min === 'number' &&
    typeof value.max === 'number' &&
    Number.isFinite(value.min) &&
    Number.isFinite(value.max) &&
    value.min > value.max
  ) {
    fail(ctx, path, 'invalid-setting', 'min must not exceed max');
  }

  let enumValues: string[] | null = null;
  if (value.options !== undefined) {
    if (!Array.isArray(value.options)) {
      fail(ctx, `${path}.options`, 'invalid-setting', 'options must be an array');
    } else if (value.options.length > MAX_SETTING_OPTIONS) {
      fail(
        ctx,
        `${path}.options`,
        'too-many',
        `At most ${MAX_SETTING_OPTIONS} options are allowed per field`,
      );
    } else {
      enumValues = [];
      for (let i = 0; i < value.options.length; i += 1) {
        const option = value.options[i];
        const at = `${path}.options[${i}]`;
        if (!isRecord(option)) {
          fail(ctx, at, 'invalid-setting', 'Expected an option object');
          continue;
        }
        checkKnownFields(option, ['value', 'label'], at, ctx.errors);
        if (typeof option.value !== 'string' || option.value.length === 0 || option.value.length > 120) {
          fail(ctx, `${at}.value`, 'invalid-setting', 'Option value must be a non-empty string');
        } else if (enumValues.includes(option.value)) {
          fail(ctx, `${at}.value`, 'duplicate', `Duplicate option value "${option.value}"`);
        } else {
          enumValues.push(option.value);
        }
        localizedField(ctx, option.label, `${at}.label`, 120);
      }
    }
  }

  const defaultPath = `${path}.default`;
  if (!('default' in value)) {
    fail(ctx, defaultPath, 'missing', 'Missing default value');
    return;
  }
  const def = value.default;
  switch (value.type) {
    case 'boolean':
      if (typeof def !== 'boolean') fail(ctx, defaultPath, 'invalid-setting', 'Default must be a boolean');
      break;
    case 'number': {
      if (typeof def !== 'number' || !Number.isFinite(def)) {
        fail(ctx, defaultPath, 'invalid-setting', 'Default must be a finite number');
        break;
      }
      if (typeof value.min === 'number' && def < value.min) {
        fail(ctx, defaultPath, 'invalid-setting', 'Default is below min');
      }
      if (typeof value.max === 'number' && def > value.max) {
        fail(ctx, defaultPath, 'invalid-setting', 'Default is above max');
      }
      break;
    }
    case 'enum': {
      if (typeof def !== 'string') {
        fail(ctx, defaultPath, 'invalid-setting', 'Default must be one of the option values');
        break;
      }
      if (!enumValues || enumValues.length === 0) {
        fail(ctx, `${path}.options`, 'invalid-setting', 'Enum fields need a non-empty options array');
      } else if (!enumValues.includes(def)) {
        fail(ctx, defaultPath, 'invalid-setting', 'Default must be one of the option values');
      }
      break;
    }
    case 'string':
    case 'font':
      if (typeof def !== 'string') fail(ctx, defaultPath, 'invalid-setting', 'Default must be a string');
      break;
  }
}

function isSettingType(value: string): value is ModuleSettingFieldType {
  return (SETTING_TYPES as readonly string[]).includes(value);
}

function validateSettings(ctx: ValidateContext, value: unknown, path: string): void {
  if (!Array.isArray(value)) {
    fail(ctx, path, 'invalid-setting', 'settings must be an array of sections');
    return;
  }
  if (value.length > MAX_MODULE_SETTINGS_SECTIONS) {
    fail(
      ctx,
      path,
      'too-many',
      `A module may have at most ${MAX_MODULE_SETTINGS_SECTIONS} settings sections`,
    );
    return;
  }
  const sectionIds = new Set<string>();
  const fieldKeys = new Set<string>();
  for (let i = 0; i < value.length; i += 1) {
    const section = value[i];
    const at = `${path}[${i}]`;
    if (!isRecord(section)) {
      fail(ctx, at, 'invalid-setting', 'Expected a section object');
      continue;
    }
    checkKnownFields(section, ['id', 'title', 'fields'], at, ctx.errors);
    if (typeof section.id !== 'string' || !SECTION_ID_RE.test(section.id) || section.id.length > 64) {
      fail(ctx, `${at}.id`, 'invalid-setting', 'Section id must match [A-Za-z][A-Za-z0-9._-]*');
    } else if (sectionIds.has(section.id)) {
      fail(ctx, `${at}.id`, 'duplicate', `Duplicate section id "${section.id}"`);
    } else {
      sectionIds.add(section.id);
    }
    localizedField(ctx, section.title, `${at}.title`, 120);
    if (!Array.isArray(section.fields) || section.fields.length === 0) {
      fail(ctx, `${at}.fields`, 'invalid-setting', 'Section needs a non-empty fields array');
      continue;
    }
    if (section.fields.length > MAX_SETTING_FIELDS) {
      fail(
        ctx,
        `${at}.fields`,
        'too-many',
        `A section may have at most ${MAX_SETTING_FIELDS} fields`,
      );
      continue;
    }
    for (let j = 0; j < section.fields.length; j += 1) {
      const field = section.fields[j];
      const fieldPath = `${at}.fields[${j}]`;
      validateSettingField(ctx, field, fieldPath);
      if (isRecord(field) && typeof field.key === 'string') {
        if (fieldKeys.has(field.key)) {
          fail(ctx, `${fieldPath}.key`, 'duplicate', `Duplicate setting key "${field.key}"`);
        } else {
          fieldKeys.add(field.key);
        }
      }
    }
  }
}

interface ModuleSummary {
  hasShortcut: boolean;
}

function validateModule(ctx: ValidateContext, value: unknown, path: string): ModuleSummary {
  if (!isRecord(value)) {
    fail(ctx, path, 'shape', 'Expected a module object');
    return { hasShortcut: false };
  }
  checkKnownFields(
    value,
    ['id', 'title', 'entry', 'shortcut', 'keymap', 'settings', 'permissions'],
    path,
    ctx.errors,
  );
  if (!('id' in value)) {
    fail(ctx, `${path}.id`, 'missing', 'Missing module id');
  } else if (!isValidModuleId(value.id)) {
    fail(
      ctx,
      `${path}.id`,
      'invalid-id',
      `Module id must match ${MODULE_ID_RE.source} (at most ${MAX_MODULE_ID_LENGTH} chars)`,
    );
  }
  localizedField(ctx, value.title, `${path}.title`, 80);
  if (!('entry' in value)) {
    fail(ctx, `${path}.entry`, 'missing', 'Missing module entry');
  } else if (!isSafePackPath(value.entry) || !value.entry.endsWith('.js')) {
    fail(ctx, `${path}.entry`, 'invalid-path', 'Entry must be a safe pack-relative .js path');
  }
  let hasShortcut = false;
  if (value.shortcut !== undefined) {
    if (!isValidKeyCombo(value.shortcut)) {
      fail(ctx, `${path}.shortcut`, 'invalid-shortcut', 'Invalid shortcut combo');
    } else {
      hasShortcut = true;
    }
  }
  if (value.keymap !== undefined) validateKeymap(ctx, value.keymap, `${path}.keymap`);
  if (value.settings !== undefined) validateSettings(ctx, value.settings, `${path}.settings`);
  // Shape only here; the subset-of-pack rule needs the pack declaration and
  // is checked by validateModulePack once both sides are read.
  if (value.permissions !== undefined) {
    validatePermissions(ctx, value.permissions, `${path}.permissions`);
  }
  return { hasShortcut };
}

function validateUrl(ctx: ValidateContext, value: unknown, path: string): void {
  if (typeof value !== 'string' || value.length === 0 || value.length > 300) {
    fail(ctx, path, 'invalid-url', 'Homepage must be an http(s) URL');
    return;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    fail(ctx, path, 'invalid-url', 'Homepage must be an http(s) URL');
    return;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    fail(ctx, path, 'invalid-url', 'Homepage must use http or https');
  }
}

function validatePermissions(ctx: ValidateContext, value: unknown, path: string): void {
  if (!Array.isArray(value)) {
    fail(ctx, path, 'invalid-permission', 'permissions must be an array');
    return;
  }
  if (value.length > MAX_PACK_PERMISSIONS) {
    fail(ctx, path, 'too-many', `permissions may list at most ${MAX_PACK_PERMISSIONS} entries`);
    return;
  }
  const seen = new Set<string>();
  for (let i = 0; i < value.length; i += 1) {
    const entry = value[i];
    const at = `${path}[${i}]`;
    if (typeof entry === 'string' && (RESERVED_PACK_PERMISSIONS as readonly string[]).includes(entry)) {
      fail(
        ctx,
        at,
        'reserved-permission',
        `Permission "${entry}" is reserved and not supported yet`,
      );
      continue;
    }
    if (typeof entry !== 'string' || !(PACK_PERMISSIONS as readonly string[]).includes(entry)) {
      fail(ctx, at, 'invalid-permission', `Unknown permission (allowed: ${PACK_PERMISSIONS.join(', ')})`);
      continue;
    }
    if (seen.has(entry)) {
      fail(ctx, at, 'duplicate', `Duplicate permission "${entry}"`);
    } else {
      seen.add(entry);
    }
  }
}

function validateNetwork(
  ctx: ValidateContext,
  raw: Record<string, unknown>,
  declared: boolean,
): void {
  if (raw.network === undefined) {
    if (declared) {
      fail(
        ctx,
        'network',
        'missing',
        'Declaring the "network" permission requires a network.hosts declaration',
      );
    }
    return;
  }
  if (!declared) {
    fail(
      ctx,
      'network',
      'invalid-network',
      'network may only be declared together with the "network" permission',
    );
    return;
  }
  const value = raw.network;
  if (!isRecord(value)) {
    fail(ctx, 'network', 'invalid-network', 'Expected { hosts: [...] }');
    return;
  }
  checkKnownFields(value, ['hosts'], 'network', ctx.errors);
  if (!('hosts' in value)) {
    fail(ctx, 'network.hosts', 'missing', 'Missing network hosts');
    return;
  }
  if (!Array.isArray(value.hosts)) {
    fail(ctx, 'network.hosts', 'invalid-network', 'network.hosts must be an array');
    return;
  }
  if (value.hosts.length === 0) {
    fail(ctx, 'network.hosts', 'invalid-network', 'network.hosts must list at least one host');
    return;
  }
  if (value.hosts.length > MAX_NETWORK_HOSTS) {
    fail(
      ctx,
      'network.hosts',
      'too-many',
      `network.hosts may list at most ${MAX_NETWORK_HOSTS} hosts`,
    );
    return;
  }
  const seen = new Set<string>();
  for (let i = 0; i < value.hosts.length; i += 1) {
    const host = value.hosts[i];
    const at = `network.hosts[${i}]`;
    if (!isValidNetworkHost(host)) {
      fail(
        ctx,
        at,
        'invalid-network-host',
        'Network host must be an exact lowercase ASCII host name (no wildcard, port, scheme, path, or IP literal)',
      );
      continue;
    }
    if (seen.has(host)) {
      fail(ctx, at, 'duplicate', `Duplicate network host "${host}"`);
    } else {
      seen.add(host);
    }
  }
}

function validateSecrets(
  ctx: ValidateContext,
  raw: Record<string, unknown>,
  declared: boolean,
  networkDeclared: boolean,
): void {
  if (declared && !networkDeclared && raw.secrets === undefined) {
    fail(
      ctx,
      'secrets',
      'invalid-secrets',
      'The "secrets" permission also requires the "network" permission',
    );
  }
  if (raw.secrets === undefined) {
    if (declared) {
      fail(
        ctx,
        'secrets',
        'missing',
        'Declaring the "secrets" permission requires a secrets declaration',
      );
    }
    return;
  }
  if (!declared) {
    fail(
      ctx,
      'secrets',
      'invalid-secrets',
      'secrets may only be declared together with the "secrets" permission',
    );
    return;
  }
  if (!networkDeclared) {
    fail(
      ctx,
      'secrets',
      'invalid-secrets',
      'The "secrets" permission also requires the "network" permission',
    );
  }
  const value = raw.secrets;
  if (!Array.isArray(value)) {
    fail(ctx, 'secrets', 'invalid-secrets', 'secrets must be an array');
    return;
  }
  if (value.length === 0) {
    fail(ctx, 'secrets', 'invalid-secrets', 'secrets must list at least one secret');
    return;
  }
  if (value.length > MAX_PACK_SECRETS) {
    fail(ctx, 'secrets', 'too-many', `secrets may list at most ${MAX_PACK_SECRETS} entries`);
    return;
  }
  // Subset rule: every secret host must be a declared network host. When the
  // network declaration itself is missing/malformed its own errors already
  // cover the manifest, so only check against a readable host list.
  const networkHosts =
    isRecord(raw.network) && Array.isArray(raw.network.hosts)
      ? new Set(raw.network.hosts.filter((host) => typeof host === 'string'))
      : null;
  const seenIds = new Set<string>();
  for (let i = 0; i < value.length; i += 1) {
    const entry = value[i];
    const at = `secrets[${i}]`;
    if (!isRecord(entry)) {
      fail(ctx, at, 'invalid-secrets', 'Expected a secret object { id, label, hosts }');
      continue;
    }
    checkKnownFields(entry, ['id', 'label', 'hosts'], at, ctx.errors);
    if (!('id' in entry)) {
      fail(ctx, `${at}.id`, 'missing', 'Missing secret id');
    } else if (!isValidSecretId(entry.id)) {
      fail(ctx, `${at}.id`, 'invalid-secrets', 'Secret id must match [a-z][a-z0-9_-]{0,31}');
    } else if (seenIds.has(entry.id)) {
      fail(ctx, `${at}.id`, 'duplicate', `Duplicate secret id "${entry.id}"`);
    } else {
      seenIds.add(entry.id);
    }
    if (!('label' in entry)) {
      fail(ctx, `${at}.label`, 'missing', 'Missing secret label');
    } else {
      localizedField(ctx, entry.label, `${at}.label`, 120);
    }
    if (!('hosts' in entry)) {
      fail(ctx, `${at}.hosts`, 'missing', 'Missing secret hosts');
      continue;
    }
    if (!Array.isArray(entry.hosts)) {
      fail(ctx, `${at}.hosts`, 'invalid-secrets', 'secret hosts must be an array');
      continue;
    }
    if (entry.hosts.length === 0) {
      fail(ctx, `${at}.hosts`, 'invalid-secrets', 'secret hosts must list at least one host');
      continue;
    }
    if (entry.hosts.length > MAX_SECRET_HOSTS) {
      fail(
        ctx,
        `${at}.hosts`,
        'too-many',
        `secret hosts may list at most ${MAX_SECRET_HOSTS} hosts`,
      );
      continue;
    }
    const seenHosts = new Set<string>();
    for (let j = 0; j < entry.hosts.length; j += 1) {
      const host = entry.hosts[j];
      const hostAt = `${at}.hosts[${j}]`;
      if (!isValidNetworkHost(host)) {
        fail(
          ctx,
          hostAt,
          'invalid-network-host',
          'Network host must be an exact lowercase ASCII host name (no wildcard, port, scheme, path, or IP literal)',
        );
        continue;
      }
      if (seenHosts.has(host)) {
        fail(ctx, hostAt, 'duplicate', `Duplicate secret host "${host}"`);
        continue;
      }
      seenHosts.add(host);
      if (networkHosts !== null && !networkHosts.has(host)) {
        fail(
          ctx,
          hostAt,
          'invalid-secrets',
          'Secret host must be one of the declared network hosts',
        );
      }
    }
  }
}

const GLOB_RE = /[*?[\]{}]/;

function validateAssets(
  ctx: ValidateContext,
  value: unknown,
  path: string,
  conflicts: ReadonlySet<string>,
): void {
  if (!Array.isArray(value)) {
    fail(ctx, path, 'invalid-path', 'assets must be an array of pack-relative file paths');
    return;
  }
  if (value.length > MAX_PACK_ASSETS) {
    fail(ctx, path, 'too-many', `assets may list at most ${MAX_PACK_ASSETS} files`);
    return;
  }
  const seen = new Set<string>();
  for (let i = 0; i < value.length; i += 1) {
    const entry = value[i];
    const at = `${path}[${i}]`;
    if (
      typeof entry !== 'string' ||
      entry !== entry.trim() ||
      GLOB_RE.test(entry) ||
      !isSafePackPath(entry)
    ) {
      fail(
        ctx,
        at,
        'invalid-path',
        'Asset must be a safe pack-relative file path (no globs, no surrounding whitespace)',
      );
      continue;
    }
    if (modulePackAssetMimeType(entry) === null) {
      fail(
        ctx,
        at,
        'unsupported-asset-type',
        `Asset "${entry}" must have an allowed lowercase extension (${MODULE_PACK_ASSET_EXTENSIONS.join(', ')})`,
      );
      continue;
    }
    const key = entry.toLowerCase();
    if (conflicts.has(key)) {
      fail(
        ctx,
        at,
        'asset-conflict',
        `Asset "${entry}" conflicts with the manifest or a module entry`,
      );
      continue;
    }
    if (seen.has(key)) {
      fail(ctx, at, 'duplicate', `Duplicate asset "${entry}"`);
    } else {
      seen.add(key);
    }
  }
}

function validateIntegrity(ctx: ValidateContext, value: unknown, path: string): void {
  if (!isRecord(value)) {
    fail(ctx, path, 'invalid-integrity', 'Expected { algorithm: "sha256", files: { path: hash } }');
    return;
  }
  checkKnownFields(value, ['algorithm', 'files'], path, ctx.errors);
  if (value.algorithm !== 'sha256') {
    fail(ctx, `${path}.algorithm`, 'invalid-integrity', 'Only sha256 integrity hashes are supported');
  }
  if (!isRecord(value.files)) {
    fail(ctx, `${path}.files`, 'invalid-integrity', 'files must be an object of path -> sha256 hash');
    return;
  }
  const entries = Object.entries(value.files);
  if (entries.length === 0) {
    fail(ctx, `${path}.files`, 'invalid-integrity', 'files must list at least one hash');
  }
  for (const [file, hash] of entries) {
    if (!isSafePackPath(file)) {
      fail(ctx, `${path}.files`, 'invalid-path', `Unsafe path "${file}"`);
    }
    if (typeof hash !== 'string' || !SHA256_RE.test(hash)) {
      fail(ctx, `${path}.files[${JSON.stringify(file)}]`, 'invalid-integrity', 'Hash must be 64 lowercase hex characters');
    }
  }
}

/**
 * Validates a parsed `modulepack.json` value. Collects every issue (paths are
 * relative to the manifest root) instead of throwing on the first one.
 */
export function validateModulePack(raw: unknown): ModulePackValidationResult {
  const ctx: ValidateContext = { errors: [] };
  if (!isRecord(raw)) {
    fail(ctx, '', 'shape', 'Manifest must be a JSON object');
    return { ok: false, manifest: null, errors: ctx.errors };
  }
  checkKnownFields(
    raw,
    [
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
    ],
    '',
    ctx.errors,
  );

  if (!('id' in raw)) {
    fail(ctx, 'id', 'missing', 'Missing pack id');
  } else if (typeof raw.id === 'string' && RESERVED_PACK_IDS.includes(raw.id)) {
    fail(ctx, 'id', 'reserved-id', `Pack id "${raw.id}" is reserved`);
  } else if (!isValidPackId(raw.id)) {
    fail(
      ctx,
      'id',
      'invalid-id',
      `Pack id must be lowercase author.name (segments of [a-z0-9-], at most ${MAX_PACK_ID_LENGTH} chars)`,
    );
  }

  if (!('name' in raw)) {
    fail(ctx, 'name', 'missing', 'Missing pack name');
  } else {
    localizedField(ctx, raw.name, 'name', 80);
  }

  if (!('version' in raw)) {
    fail(ctx, 'version', 'missing', 'Missing pack version');
  } else if (!isValidSemver(raw.version)) {
    fail(ctx, 'version', 'invalid-version', 'version must be a semantic version (major.minor.patch)');
  }

  if (!('apiVersion' in raw)) {
    fail(ctx, 'apiVersion', 'missing', 'Missing apiVersion');
  } else if (raw.apiVersion !== MODULE_PACK_API_VERSION) {
    fail(
      ctx,
      'apiVersion',
      'unsupported-api',
      `apiVersion ${String(raw.apiVersion)} is not supported (expected ${MODULE_PACK_API_VERSION})`,
    );
  }

  if (raw.minAppVersion !== undefined && !isValidSemver(raw.minAppVersion)) {
    fail(ctx, 'minAppVersion', 'invalid-version', 'minAppVersion must be a semantic version');
  }

  if (raw.description !== undefined) {
    if (typeof raw.description === 'string') {
      textField(ctx, raw.description, 'description', 500);
    } else {
      localizedField(ctx, raw.description, 'description', 500);
    }
  }
  if (raw.author !== undefined) textField(ctx, raw.author, 'author', 120);
  if (raw.license !== undefined) textField(ctx, raw.license, 'license', 80);
  if (raw.homepage !== undefined) validateUrl(ctx, raw.homepage, 'homepage');

  const moduleIds = new Set<string>();
  const shortcuts = new Set<string>();
  if (!('modules' in raw)) {
    fail(ctx, 'modules', 'missing', 'Missing modules array');
  } else if (!Array.isArray(raw.modules) || raw.modules.length === 0) {
    fail(ctx, 'modules', 'shape', 'modules must be a non-empty array');
  } else if (raw.modules.length > MAX_PACK_MODULES) {
    fail(ctx, 'modules', 'too-many', `A pack may contain at most ${MAX_PACK_MODULES} modules`);
  } else {
    for (let i = 0; i < raw.modules.length; i += 1) {
      const modulePath = `modules[${i}]`;
      const moduleRaw = raw.modules[i];
      const summary = validateModule(ctx, moduleRaw, modulePath);
      if (isRecord(moduleRaw) && typeof moduleRaw.id === 'string') {
        if (moduleIds.has(moduleRaw.id)) {
          fail(ctx, `${modulePath}.id`, 'duplicate', `Duplicate module id "${moduleRaw.id}"`);
        } else {
          moduleIds.add(moduleRaw.id);
        }
      }
      if (summary.hasShortcut && isRecord(moduleRaw) && typeof moduleRaw.shortcut === 'string') {
        const normalized = normalizeCombo(moduleRaw.shortcut);
        if (shortcuts.has(normalized)) {
          fail(ctx, `${modulePath}.shortcut`, 'duplicate', `Duplicate shortcut "${moduleRaw.shortcut}"`);
        } else {
          shortcuts.add(normalized);
        }
      }
    }
  }

  if (raw.assets !== undefined) {
    const conflicts = new Set<string>([MODULE_PACK_MANIFEST_FILE.toLowerCase()]);
    if (Array.isArray(raw.modules)) {
      for (const mod of raw.modules) {
        if (isRecord(mod) && typeof mod.entry === 'string') {
          conflicts.add(mod.entry.toLowerCase());
        }
      }
    }
    validateAssets(ctx, raw.assets, 'assets', conflicts);
  }
  if (raw.permissions !== undefined) validatePermissions(ctx, raw.permissions, 'permissions');
  // Per-module permissions may only narrow the pack declaration (M4b).
  // Compared against the valid entries of the pack list, so a malformed pack
  // declaration reports its own errors without masking the subset rule.
  const packDeclared = new Set<string>(
    Array.isArray(raw.permissions)
      ? raw.permissions.filter(
          (entry): entry is string =>
            typeof entry === 'string' &&
            (PACK_PERMISSIONS as readonly string[]).includes(entry),
        )
      : [],
  );
  if (Array.isArray(raw.modules)) {
    for (let i = 0; i < raw.modules.length; i += 1) {
      const mod = raw.modules[i];
      if (!isRecord(mod) || !Array.isArray(mod.permissions)) continue;
      for (let j = 0; j < mod.permissions.length; j += 1) {
        const entry = mod.permissions[j];
        if (
          typeof entry === 'string' &&
          (PACK_PERMISSIONS as readonly string[]).includes(entry) &&
          !packDeclared.has(entry)
        ) {
          fail(
            ctx,
            `modules[${i}].permissions[${j}]`,
            'invalid-permission',
            `Module permission "${entry}" is not declared by the pack`,
          );
        }
      }
    }
  }
  validateNetwork(ctx, raw, Array.isArray(raw.permissions) && raw.permissions.includes('network'));
  validateSecrets(
    ctx,
    raw,
    Array.isArray(raw.permissions) && raw.permissions.includes('secrets'),
    Array.isArray(raw.permissions) && raw.permissions.includes('network'),
  );
  if (raw.integrity !== undefined) validateIntegrity(ctx, raw.integrity, 'integrity');

  if (ctx.errors.length > 0) return { ok: false, manifest: null, errors: ctx.errors };
  return { ok: true, manifest: raw as unknown as ModulePackManifest, errors: [] };
}

/** Compares validated semantic versions (build metadata ignored). */
export function compareSemver(a: string, b: string): number {
  const parse = (value: string): { core: [number, number, number]; pre: string[] } => {
    const withoutBuild = value.split('+')[0] ?? value;
    // Split at the first '-' only: prerelease identifiers may contain '-'
    // themselves (e.g. 1.0.0-beta-2), and split('-', 2) would truncate them.
    const dash = withoutBuild.indexOf('-');
    const coreRaw = dash === -1 ? withoutBuild : withoutBuild.slice(0, dash);
    const preRaw = dash === -1 ? undefined : withoutBuild.slice(dash + 1);
    const parts = (coreRaw ?? '0.0.0').split('.').map((part) => Number(part));
    return {
      core: [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0],
      pre: preRaw ? preRaw.split('.') : [],
    };
  };
  const left = parse(a);
  const right = parse(b);
  for (let i = 0; i < 3; i += 1) {
    const diff = (left.core[i] ?? 0) - (right.core[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  if (left.pre.length === 0 && right.pre.length === 0) return 0;
  if (left.pre.length === 0) return 1;
  if (right.pre.length === 0) return -1;
  const count = Math.max(left.pre.length, right.pre.length);
  for (let i = 0; i < count; i += 1) {
    const l = left.pre[i];
    const r = right.pre[i];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    if (l === r) continue;
    const lNum = /^\d+$/.test(l);
    const rNum = /^\d+$/.test(r);
    if (lNum && rNum) return Number(l) < Number(r) ? -1 : 1;
    if (lNum !== rNum) return lNum ? -1 : 1;
    return l < r ? -1 : 1;
  }
  return 0;
}

/** Normalizes a key combo to `ctrl+alt+shift+meta+<key>` order (shared with loader/keymap). */
export function normalizeCombo(raw: string): string {
  const mods = new Set<string>();
  let key = '';
  for (const part of raw.toLowerCase().split('+')) {
    const token = ALIASES[part.trim()] ?? part.trim();
    if (!token) continue;
    if ((MODS as readonly string[]).includes(token)) mods.add(token);
    else key = token;
  }
  return [...MODS.filter((mod) => mods.has(mod)), key].filter(Boolean).join('+');
}

/** Parses JSON text and validates it. Invalid JSON is reported at path `""`. */
export function parseModulePack(text: string): ModulePackValidationResult {
  // Windows editors may save UTF-8 with a leading BOM; only that leading U+FEFF is ignored.
  const source = text.startsWith('\uFEFF') ? text.slice(1) : text;
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch (err) {
    return {
      ok: false,
      manifest: null,
      errors: [
        {
          path: '',
          code: 'shape',
          message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
        },
      ],
    };
  }
  return validateModulePack(raw);
}

/**
 * Secret ids whose stored value may survive a (re-)grant or replacement:
 * the previous grant declared the same id and the new declaration still
 * covers every host the value was entered for. A removed id, a
 * narrowed/swapped host list, or no previous `secrets` grant means the
 * entry is deleted, so a value can never become usable for a declaration
 * it was not entered under (and a host removed then re-added later cannot
 * resurrect it).
 */
export function secretIdsToKeep(
  previous: readonly ModulePackSecretGrant[] | undefined,
  declared: readonly ModulePackSecretGrant[],
): Set<string> {
  const keep = new Set<string>();
  if (previous === undefined) return keep;
  for (const entry of declared) {
    const before = previous.find((candidate) => candidate.id === entry.id);
    if (before !== undefined && before.hosts.every((host) => entry.hosts.includes(host))) {
      keep.add(entry.id);
    }
  }
  return keep;
}

/**
 * Permissions one module declares (M4b): its own `permissions` when present,
 * otherwise the pack declaration (inheritance). Assumes a validated
 * manifest, where the module list is a subset of the pack list.
 */
export function moduleDeclaredPermissions(
  manifest: ModulePackManifest,
  mod: ModulePackModule,
): PackPermission[] {
  return [...(mod.permissions ?? manifest.permissions ?? [])];
}

/**
 * User-set per-module permission caps from the grants file (D6):
 * module id -> the most that module may use. A module with no entry
 * inherits the whole pack grant; an empty array means no permissions
 * (the module still runs). Caps only ever narrow.
 */
export type ModulePermissionCaps = Readonly<Record<string, readonly PackPermission[]>>;

/**
 * Effective permissions of one module: declared (module ?? pack) intersected
 * with the granted pack permissions and with the user's per-module cap
 * (`moduleCap`, D6) when one is set. Consent is pack-wide, so neither the
 * grant nor the cap ever widens a module past its declaration. Omitting
 * `moduleCap` (or passing null) keeps the pre-D6 behavior.
 */
export function effectiveModulePermissions(
  manifest: ModulePackManifest,
  mod: ModulePackModule,
  granted: readonly PackPermission[],
  moduleCap?: readonly PackPermission[] | null,
): PackPermission[] {
  return moduleDeclaredPermissions(manifest, mod).filter(
    (permission) =>
      granted.includes(permission) &&
      (moduleCap === undefined || moduleCap === null || moduleCap.includes(permission)),
  );
}

/**
 * Pack permissions no module uses (M4b over-declaration diagnostic). A
 * module that omits `permissions` inherits the whole pack set, so its
 * presence suppresses the diagnostic entirely; only when every module
 * declares a narrower set can a pack permission be unused.
 */
export function unusedPackPermissions(manifest: ModulePackManifest): PackPermission[] {
  const packPermissions = manifest.permissions ?? [];
  if (packPermissions.length === 0) return [];
  if (manifest.modules.some((mod) => mod.permissions === undefined)) return [];
  const used = new Set<PackPermission>();
  for (const mod of manifest.modules) {
    for (const permission of mod.permissions ?? []) used.add(permission);
  }
  return packPermissions.filter((permission) => !used.has(permission));
}
