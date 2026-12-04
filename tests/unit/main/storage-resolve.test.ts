// @vitest-environment node
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  dataDirFromArgv,
  resolveStorage,
} from '../../../src/main/storage-resolve';
import type { StorageLocation } from '../../../src/shared/storage';
import { parseStorageLocation } from '../../../src/shared/storage';

const userData = join(tmpdir(), 'layoutapp-user-data');
const portable = join(tmpdir(), 'layoutapp-portable');
const fromLocation = join(tmpdir(), 'layoutapp-location');
const fromEnv = join(tmpdir(), 'layoutapp-env');
const fromArgv = join(tmpdir(), 'layoutapp-argv');

function location(base?: string, overrides?: StorageLocation['overrides']): StorageLocation {
  return { version: 1, ...(base === undefined ? {} : { base }), ...(overrides ? { overrides } : {}) };
}

describe('parseStorageLocation', () => {
  it('accepts version 1 with base and known overrides', () => {
    const text = JSON.stringify({
      version: 1,
      base: fromLocation,
      overrides: { presets: join(fromLocation, 'custom-presets'), unknown: '/x' },
    });
    const parsed = parseStorageLocation(text);
    expect(parsed.error).toBeNull();
    expect(parsed.location?.base).toBe(fromLocation);
    expect(parsed.location?.overrides).toEqual({
      presets: join(fromLocation, 'custom-presets'),
    });
  });

  it('ignores corrupt or invalid files as a whole', () => {
    expect(parseStorageLocation('{bad').location).toBeNull();
    expect(parseStorageLocation('{bad').error).toContain('JSON');
    expect(parseStorageLocation(JSON.stringify({ version: 2 })).location).toBeNull();
    expect(parseStorageLocation(JSON.stringify({ version: 1, base: 3 })).location).toBeNull();
    expect(
      parseStorageLocation(JSON.stringify({ version: 1, overrides: { presets: 1 } })).location,
    ).toBeNull();
  });
});

describe('dataDirFromArgv', () => {
  it('accepts --data-dir=<path> and --data-dir <path>', () => {
    expect(dataDirFromArgv(['--data-dir=' + fromArgv])).toBe(resolvePath(fromArgv));
    expect(dataDirFromArgv(['--data-dir', fromArgv])).toBe(resolvePath(fromArgv));
    expect(dataDirFromArgv(['--other', fromArgv])).toBeNull();
  });

  it('strips surrounding quotes and rejects relative paths', () => {
    expect(dataDirFromArgv([`--data-dir="${fromArgv}"`])).toBe(resolvePath(fromArgv));
    expect(dataDirFromArgv(['--data-dir=relative/path'])).toBeNull();
  });
});

describe('resolveStorage priority', () => {
  it('prefers LAYOUTAPP_DATA over argv, location and portable', () => {
    const resolved = resolveStorage({
      env: { LAYOUTAPP_DATA: fromEnv, PORTABLE_EXECUTABLE_DIR: portable },
      argv: ['--data-dir=' + fromArgv],
      location: location(fromLocation),
      userData,
    });
    expect(resolved.base).toBe(resolvePath(fromEnv));
    expect(resolved.baseSource).toBe('env');
    expect(resolved.categories.layouts.path).toBe(join(resolvePath(fromEnv), 'layouts'));
    expect(resolved.categories.layouts.source).toBe('env');
  });

  it('uses --data-dir when the environment variable is absent', () => {
    const resolved = resolveStorage({
      env: { PORTABLE_EXECUTABLE_DIR: portable },
      argv: ['--data-dir=' + fromArgv],
      location: location(fromLocation),
      userData,
    });
    expect(resolved.base).toBe(resolvePath(fromArgv));
    expect(resolved.baseSource).toBe('argv');
    expect(resolved.categories.settings.source).toBe('argv');
  });

  it('uses location.base and per-category overrides', () => {
    const overrides = { presets: join(fromLocation, 'presets-custom') };
    const resolved = resolveStorage({
      env: {},
      argv: [],
      location: location(fromLocation, overrides),
      userData,
    });
    expect(resolved.base).toBe(resolvePath(fromLocation));
    expect(resolved.baseSource).toBe('location');
    expect(resolved.categories.layouts.path).toBe(join(resolvePath(fromLocation), 'layouts'));
    expect(resolved.categories.presets.path).toBe(resolvePath(overrides.presets));
    expect(resolved.categories.presets.source).toBe('location');
    expect(resolved.categories.themes.source).toBe('location');
  });

  it('applies overrides even when the base comes from portable/userData', () => {
    const resolved = resolveStorage({
      env: { PORTABLE_EXECUTABLE_DIR: portable },
      argv: [],
      location: location(undefined, { logs: join(fromLocation, 'logs') }),
      userData,
    });
    expect(resolved.base).toBe(join(resolvePath(portable), 'data'));
    expect(resolved.baseSource).toBe('portable');
    expect(resolved.categories.layouts.source).toBe('portable');
    expect(resolved.categories.logs.source).toBe('location');
  });

  it('falls back to PORTABLE_EXECUTABLE_DIR/data then userData', () => {
    const portableResolved = resolveStorage({
      env: { PORTABLE_EXECUTABLE_DIR: portable },
      argv: [],
      location: null,
      userData,
    });
    expect(portableResolved.base).toBe(join(resolvePath(portable), 'data'));
    expect(portableResolved.baseSource).toBe('portable');

    const defaultResolved = resolveStorage({ env: {}, argv: [], location: null, userData });
    expect(defaultResolved.base).toBe(resolvePath(userData));
    expect(defaultResolved.baseSource).toBe('default');
    expect(defaultResolved.categories.logs.path).toBe(join(resolvePath(userData), 'logs'));
  });

  it('ignores relative base/override paths with warnings', () => {
    const resolved = resolveStorage({
      env: {},
      argv: [],
      location: { version: 1, base: 'relative', overrides: { themes: 'also-relative' } },
      userData,
    });
    expect(resolved.base).toBe(resolvePath(userData));
    expect(resolved.baseSource).toBe('default');
    expect(resolved.warnings.join(' ')).toContain('base is not an absolute path');
    expect(resolved.warnings.join(' ')).toContain('themes is not an absolute path');
  });

  it('explicit env/argv bases disable location overrides', () => {
    const resolved = resolveStorage({
      env: {},
      argv: ['--data-dir=' + fromArgv],
      location: location(fromLocation, { presets: join(fromLocation, 'custom') }),
      userData,
    });
    expect(resolved.categories.presets.path).toBe(join(resolvePath(fromArgv), 'presets'));
    expect(resolved.warnings.join(' ')).toContain('ignores per-category overrides');
  });

  it('treats empty environment variables as unset', () => {
    const resolved = resolveStorage({
      env: { LAYOUTAPP_DATA: '', PORTABLE_EXECUTABLE_DIR: '' },
      argv: [],
      location: null,
      userData,
    });
    expect(resolved.base).toBe(resolvePath(userData));
    expect(resolved.baseSource).toBe('default');
  });
});
