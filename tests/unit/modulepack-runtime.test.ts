// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeHost, createFakeModulePackUnload } from './fake-host';
import type { ModulePackLoadResult } from '../../src/shared/modulepack-loader';
import type { ModulePackManifest } from '../../src/shared/modulepack';
import {
  clearModulePacksForTests,
  getEditor,
  registerBuiltinEditors,
} from '../../src/renderer/editors';
import type { EditorContext } from '../../src/renderer/editors';
import { Keymap } from '../../src/renderer/keymap';
import {
  isExecutablePackResult,
  loadDeclarativeModulePacks,
} from '../../src/renderer/modulepack-boot';
import { filterModuleKeymap, unloadModulePack } from '../../src/renderer/modulepack-runtime';
import {
  clearModulePackCatalog,
  getModulePackKeymapDiagnostics,
  setModulePackKeymapDiagnostics,
} from '../../src/renderer/modulepack-status';

function manifest(overrides: Partial<ModulePackManifest> = {}): ModulePackManifest {
  return {
    id: 'acme.tools',
    name: { ja: 'Acme ツール', en: 'Acme Tools' },
    version: '1.0.0',
    apiVersion: 1,
    permissions: ['commands', 'settings'],
    modules: [
      {
        id: 'scratchpad',
        title: { ja: 'スクラッチパッド', en: 'Scratchpad' },
        entry: 'modules/scratchpad.js',
        keymap: [
          { key: 'ctrl+alt+r', command: 'refresh' },
          // ctrl+space is the global maximize binding: must be disabled.
          { key: 'ctrl+space', command: 'maximize' },
        ],
      },
    ],
    ...overrides,
  };
}

function result(overrides: Partial<ModulePackLoadResult> = {}): ModulePackLoadResult {
  return {
    dirName: 'acme.tools',
    enabled: true,
    consent: 'granted',
    servedThisLaunch: true,
    status: 'ok',
    manifest: manifest(),
    permissions: ['commands', 'settings'],
    assetCount: 0,
    errors: [],
    warnings: [],
    ...overrides,
  };
}

const fakeCtx = {
  areaId: 'a1',
  state: undefined,
  settings: { get: () => undefined, onChange: () => () => undefined },
  timers: {
    setInterval: () => 1,
    setTimeout: () => 1,
    requestAnimationFrame: () => 1,
    clear: () => undefined,
    dispose: () => undefined,
  },
  isVisible: () => true,
} as unknown as EditorContext;

beforeEach(() => {
  document.body.innerHTML = '';
  clearModulePacksForTests();
  clearModulePackCatalog();
  setModulePackKeymapDiagnostics([]);
  registerBuiltinEditors();
});

afterEach(() => {
  clearModulePacksForTests();
  clearModulePackCatalog();
  setModulePackKeymapDiagnostics([]);
  vi.restoreAllMocks();
});

describe('executable pack registration (M3b-2)', () => {
  it('only valid + enabled + consented packs are executable', () => {
    expect(isExecutablePackResult(result())).toBe(true);
    expect(isExecutablePackResult(result({ consent: 'required' }))).toBe(false);
    expect(isExecutablePackResult(result({ enabled: false }))).toBe(false);
    expect(isExecutablePackResult(result({ status: 'invalid' }))).toBe(false);
  });

  it('registers keymap[] as host commands, disabling global conflicts with diagnostics', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const host = createFakeHost({
      listModulePacks: async () => ({ packs: [result()], warnings: [] }),
    });
    const summary = await loadDeclarativeModulePacks(host);
    expect(summary.ok).toBe(1);
    const def = getEditor('acme.tools/scratchpad');
    expect(def?.keymap).toEqual([
      { key: 'ctrl+alt+r', command: 'module:acme.tools/scratchpad:refresh' },
    ]);
    const diagnostics = getModulePackKeymapDiagnostics();
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toContain('ctrl+space');
    expect(diagnostics[0]).toContain('already bound globally');

    const keymap = new Keymap();
    await keymap.load(host);
    expect(keymap.lookup('editor:acme.tools/scratchpad', 'ctrl+alt+r')?.command).toBe(
      'module:acme.tools/scratchpad:refresh',
    );
    // The conflicting key stays with the global binding.
    expect(keymap.lookup('editor:acme.tools/scratchpad', 'ctrl+space')).toBeUndefined();
    expect(keymap.lookup('global', 'ctrl+space')?.command).toBeTruthy();
  });

  it('keeps keymap[] unregistered for unconsented packs (placeholder)', async () => {
    const host = createFakeHost({
      listModulePacks: async () => ({
        packs: [result({ consent: 'required' })],
        warnings: [],
      }),
    });
    await loadDeclarativeModulePacks(host);
    const def = getEditor('acme.tools/scratchpad');
    expect(def).toBeDefined();
    expect(def?.keymap).toBeUndefined();
    const inst = def?.create(fakeCtx);
    expect(inst?.el.querySelector('iframe')).toBeNull();
    expect(inst?.el.textContent).toContain('未許可');
    inst?.dispose?.();
  });

  it('creates a sandboxed iframe editor for consented packs', async () => {
    const host = createFakeHost({
      listModulePacks: async () => ({ packs: [result()], warnings: [] }),
    });
    await loadDeclarativeModulePacks(host);
    const def = getEditor('acme.tools/scratchpad');
    const inst = def?.create(fakeCtx);
    if (!inst) throw new Error('no instance');
    document.body.append(inst.el);
    const iframe = inst.el.querySelector('iframe');
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe?.getAttribute('allow')).toBe('');
    expect(iframe?.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(iframe?.getAttribute('src')).toBe('lmpack://acme.tools/?module=scratchpad');
    expect(inst.commands).toHaveProperty('module:acme.tools/scratchpad:refresh');
    // Invoking before the module registers the command is a warned no-op.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    inst.commands?.['module:acme.tools/scratchpad:refresh']?.();
    expect(warn).toHaveBeenCalled();
    inst.dispose?.();
    expect(inst.el.querySelector('iframe')).toBeNull();
  });

  it('filterModuleKeymap disables duplicates within the module too', () => {
    const m = manifest();
    const mod = m.modules[0];
    if (!mod) throw new Error('no module');
    const { bindings, conflicts } = filterModuleKeymap(
      m,
      {
        ...mod,
        keymap: [
          { key: 'r', command: 'a' },
          { key: 'R', command: 'b' },
          { key: 'ctrl+space', command: 'c' },
        ],
      },
      new Set(['ctrl+space']),
    );
    expect(bindings).toEqual([{ key: 'r', command: 'a' }]);
    expect(conflicts.map((conflict) => conflict.command)).toEqual(['b', 'c']);
  });

  it('user keymap.json global overrides win over editor defaults', async () => {
    const host = createFakeHost({
      listModulePacks: async () => ({ packs: [result()], warnings: [] }),
      load: async (name) =>
        name === 'keymap'
          ? JSON.stringify({
              bindings: [{ key: 'ctrl+alt+r', command: 'app.settings' }],
            })
          : null,
    });
    await loadDeclarativeModulePacks(host);
    const keymap = new Keymap();
    await keymap.load(host);
    expect(keymap.lookup('editor:acme.tools/scratchpad', 'ctrl+alt+r')).toBeUndefined();
    expect(keymap.lookup('global', 'ctrl+alt+r')?.command).toBe('app.settings');
  });
});

describe('live unload (M3c-1)', () => {
  it('destroys every instance of the pack and shows a restart placeholder', async () => {
    const host = createFakeHost({
      listModulePacks: async () => ({ packs: [result()], warnings: [] }),
    });
    await loadDeclarativeModulePacks(host);
    const def = getEditor('acme.tools/scratchpad');
    const first = def?.create(fakeCtx);
    const second = def?.create(fakeCtx);
    if (!first || !second) throw new Error('no instance');
    document.body.append(first.el, second.el);
    expect(first.el.querySelector('iframe')).not.toBeNull();
    expect(second.el.querySelector('iframe')).not.toBeNull();

    expect(unloadModulePack('acme.tools', 'revoked')).toBe(2);
    for (const inst of [first, second]) {
      expect(inst.el.querySelector('iframe')).toBeNull();
      const overlay = inst.el.querySelector('[data-modulepack-state="unloaded"]');
      expect(overlay).not.toBeNull();
      expect(overlay?.textContent).toContain('取り消された');
      // No reload button: restart applies the new state.
      expect(overlay?.querySelector('button')).toBeNull();
    }
    // Idempotent: a second unload finds nothing running.
    expect(unloadModulePack('acme.tools', 'revoked')).toBe(0);
    expect(unloadModulePack('unknown.pack', 'disabled')).toBe(0);
    first.dispose?.();
    second.dispose?.();
  });

  it('unregisters on dispose so later unloads skip the instance', async () => {
    const host = createFakeHost({
      listModulePacks: async () => ({ packs: [result()], warnings: [] }),
    });
    await loadDeclarativeModulePacks(host);
    const def = getEditor('acme.tools/scratchpad');
    const inst = def?.create(fakeCtx);
    if (!inst) throw new Error('no instance');
    inst.dispose?.();
    expect(unloadModulePack('acme.tools', 'uninstalled')).toBe(0);
  });

  it('boot subscribes once per host and routes events to the runtime', async () => {
    const unload = createFakeModulePackUnload();
    const host = createFakeHost({
      listModulePacks: async () => ({ packs: [result()], warnings: [] }),
      onModulePackUnload: unload.onModulePackUnload,
    });
    await loadDeclarativeModulePacks(host);
    await loadDeclarativeModulePacks(host);
    expect(unload.handlerCount()).toBe(1);

    const def = getEditor('acme.tools/scratchpad');
    const inst = def?.create(fakeCtx);
    if (!inst) throw new Error('no instance');
    document.body.append(inst.el);
    expect(inst.el.querySelector('iframe')).not.toBeNull();

    unload.emit({ packId: 'acme.tools', reason: 'disabled' });
    expect(inst.el.querySelector('iframe')).toBeNull();
    expect(inst.el.textContent).toContain('無効化された');
    inst.dispose?.();
  });
});
