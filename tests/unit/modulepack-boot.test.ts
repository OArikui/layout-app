// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeHost } from './fake-host';
import type {
  ModulePackLoadResult,
  ModulePackScanResult,
} from '../../src/shared/modulepack-loader';
import type { ModulePackManifest } from '../../src/shared/modulepack';
import {
  clearModulePacksForTests,
  getEditor,
  listEditors,
  registerBuiltinEditors,
} from '../../src/renderer/editors';
import { loadDeclarativeModulePacks } from '../../src/renderer/modulepack-boot';
import { clearModulePackCatalog } from '../../src/renderer/modulepack-status';

function manifest(id: string): ModulePackManifest {
  return {
    id,
    name: { ja: `${id} 日本語`, en: `${id} English` },
    version: '1.0.0',
    apiVersion: 1,
    description: { ja: '説明', en: 'Description' },
    modules: [
      {
        id: 'scratchpad',
        title: { ja: 'スクラッチパッド', en: 'Scratchpad' },
        entry: 'modules/scratchpad.js',
        shortcut: 'shift+f5',
      },
    ],
  };
}

function ok(id: string, warnings: string[] = [], enabled = true): ModulePackLoadResult {
  return {
    dirName: id,
    enabled,
    consent: 'granted',
    servedThisLaunch: true,
    status: 'ok',
    manifest: manifest(id),
    permissions: [],
    assetCount: 0,
    errors: [],
    warnings,
  };
}

const invalid: ModulePackLoadResult = {
  dirName: 'broken.pack',
  enabled: true,
  consent: 'required',
  servedThisLaunch: false,
  status: 'invalid',
  permissions: [],
  assetCount: 0,
  errors: [{ path: 'id', code: 'folder-mismatch', message: 'mismatch' }],
  warnings: [],
};

function scan(
  packs: ModulePackLoadResult[],
  warnings: string[] = [],
): ModulePackScanResult {
  return { packs, warnings };
}

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  clearModulePacksForTests();
  clearModulePackCatalog();
  registerBuiltinEditors();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  warn.mockRestore();
  clearModulePacksForTests();
  clearModulePackCatalog();
});

describe('loadDeclarativeModulePacks', () => {
  it('registers valid packs and skips invalid ones without blocking startup', async () => {
    const host = createFakeHost({
      listModulePacks: async () => scan([ok('acme.tools', ['shortcut disabled']), invalid]),
    });
    const summary = await loadDeclarativeModulePacks(host);
    expect(summary).toEqual({ ok: 1, disabled: 0, invalid: 1, warnings: 1 });
    expect(getEditor('acme.tools/scratchpad')).toBeDefined();
    // Built-ins stay available when a pack is invalid.
    expect(listEditors().map((def) => def.id)).toEqual(
      expect.arrayContaining(['note', 'clock', 'info', 'empty']),
    );
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('skips disabled packs while keeping their catalog entry and scan warnings', async () => {
    const host = createFakeHost({
      listModulePacks: async () =>
        scan([ok('acme.tools', [], false), ok('example.notes')], ['state warning']),
    });
    const summary = await loadDeclarativeModulePacks(host);
    expect(summary).toEqual({ ok: 1, disabled: 1, invalid: 0, warnings: 1 });
    expect(getEditor('acme.tools/scratchpad')).toBeUndefined();
    expect(getEditor('example.notes/scratchpad')).toBeDefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('continues with built-ins when listModulePacks rejects (warn once)', async () => {
    const host = createFakeHost({
      listModulePacks: async () => {
        throw new Error('IPC unavailable');
      },
    });
    await expect(loadDeclarativeModulePacks(host)).resolves.toEqual({
      ok: 0,
      disabled: 0,
      invalid: 0,
      warnings: 0,
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(listEditors().map((def) => def.id)).toEqual(
      expect.arrayContaining(['note', 'clock', 'info', 'empty']),
    );
  });

  it('treats a malformed response as a load failure and warns once', async () => {
    const host = createFakeHost({
      listModulePacks: async () => null as unknown as ModulePackScanResult,
    });
    await expect(loadDeclarativeModulePacks(host)).resolves.toEqual({
      ok: 0,
      disabled: 0,
      invalid: 0,
      warnings: 0,
    });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('keeps going when one pack fails to register', async () => {
    const breaking = manifest('bad.pack');
    // Force registration to throw for this pack only (e.g. a broken module shape
    // that slipped past validation); the next pack must still register.
    Object.defineProperty(breaking.modules[0], 'id', {
      get() {
        throw new Error('bad module');
      },
    });
    const host = createFakeHost({
      listModulePacks: async () =>
        scan([
          {
            dirName: 'bad.pack',
            enabled: true,
            consent: 'granted',
            servedThisLaunch: true,
            status: 'ok',
            manifest: breaking,
            permissions: [],
            assetCount: 0,
            errors: [],
            warnings: [],
          },
          ok('acme.tools'),
        ]),
    });
    const summary = await loadDeclarativeModulePacks(host);
    expect(summary.ok).toBe(1);
    expect(summary.invalid).toBe(1);
    expect(getEditor('acme.tools/scratchpad')).toBeDefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('does not execute a consented pack that is not served this launch (A0)', async () => {
    const pack = { ...ok('acme.tools'), servedThisLaunch: false };
    const host = createFakeHost({ listModulePacks: async () => scan([pack]) });
    const summary = await loadDeclarativeModulePacks(host);
    expect(summary.ok).toBe(1);
    const def = getEditor('acme.tools/scratchpad');
    expect(def).toBeDefined();
    // Declarative restart placeholder, never an iframe.
    const instance = def?.create({} as never);
    expect(instance?.el.querySelector('iframe')).toBeNull();
    expect(instance?.el.textContent).toContain('配信されていません');
    instance?.dispose?.();
  });
});
