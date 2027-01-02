// Boot-time module pack loading. Main returns validated manifests only.
// Valid + enabled + consented packs (M3b-2) get real editors backed by the
// sandboxed iframe runtime; everything else keeps a declarative placeholder
// (or no registration at all when disabled/invalid).
import type { HostAPI } from '../shared/host';
import type { ModulePackLoadResult } from '../shared/modulepack-loader';
import {
  BUILTIN_MODULE_SHORTCUTS,
  GLOBAL_DEFAULTS,
  TAB_DEFAULTS,
} from '../shared/keymap-defaults';
import { effectiveModulePermissions, normalizeCombo } from '../shared/modulepack';
import { moduleHostCommandId } from '../shared/modulepack-bridge';
import type { ModulePackManifest } from '../shared/modulepack';
import {
  convertSettingSections,
  listEditors,
  registerDeclarativePack,
  registerEditor,
  registerPack,
  unregisterPack,
} from './editors';
import {
  createExecutableModuleEditor,
  filterModuleKeymap,
  unloadModulePack,
} from './modulepack-runtime';
import {
  clearModulePackCatalog,
  setModulePackCatalog,
  setModulePackKeymapDiagnostics,
  upsertModulePackCatalog,
} from './modulepack-status';

export interface ModulePackBootSummary {
  ok: number;
  disabled: number;
  invalid: number;
  warnings: number;
}

const EMPTY_SUMMARY: ModulePackBootSummary = { ok: 0, disabled: 0, invalid: 0, warnings: 0 };

function isScanResponse(value: unknown): value is { packs: ModulePackLoadResult[]; warnings: string[] } {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    Array.isArray(record['packs']) &&
    Array.isArray(record['warnings']) &&
    record['warnings'].every((warning) => typeof warning === 'string')
  );
}

/** A pack may run only when valid, enabled and consented for this version. */
export function isExecutablePackResult(result: ModulePackLoadResult): boolean {
  return result.status === 'ok' && result.enabled && result.consent === 'granted';
}

/**
 * Executable and actually served by `lmpack://` in this launch (A0). A pack
 * granted/enabled/replaced after startup is executable on paper but its
 * shell would 404; it gets a restart placeholder instead of an iframe.
 */
export function canRunThisLaunch(result: ModulePackLoadResult): boolean {
  return isExecutablePackResult(result) && result.servedThisLaunch;
}

/**
 * Registers one consented pack with the sandboxed runtime. Returns keymap
 * conflict diagnostics (keys disabled because they are already bound
 * globally). `globalCombos` is mutated with this pack's module shortcuts so
 * later packs cannot shadow them either.
 */
export function registerExecutablePack(
  host: HostAPI,
  result: ModulePackLoadResult,
  globalCombos: Set<string>,
): string[] {
  const manifest: ModulePackManifest | undefined = result.manifest;
  if (manifest === undefined) return [];
  registerPack({
    id: manifest.id,
    name: { ja: manifest.name.ja, en: manifest.name.en },
    version: manifest.version,
  });
  const diagnostics: string[] = [];
  const usedShortcuts = new Set(globalCombos);
  for (const def of listEditors()) {
    if (def.shortcut) usedShortcuts.add(normalizeCombo(def.shortcut));
  }
  for (const mod of manifest.modules) {
    let shortcut: string | undefined;
    if (mod.shortcut !== undefined) {
      const normalized = normalizeCombo(mod.shortcut);
      if (!usedShortcuts.has(normalized)) {
        shortcut = mod.shortcut;
        usedShortcuts.add(normalized);
        globalCombos.add(normalized);
      }
    }
    const { bindings, conflicts } = filterModuleKeymap(manifest, mod, globalCombos);
    for (const conflict of conflicts) {
      diagnostics.push(
        `module pack "${conflict.packId}/${conflict.moduleId}": key "${conflict.key}" ` +
          `for command "${conflict.command}" is already bound globally; binding disabled`,
      );
    }
    const storedId = `${manifest.id}/${mod.id}`;
    registerEditor({
      id: mod.id,
      packId: manifest.id,
      title: { ja: mod.title.ja, en: mod.title.en },
      ...(shortcut !== undefined ? { shortcut } : {}),
      ...(bindings.length > 0
        ? {
            keymap: bindings.map((binding) => ({
              key: binding.key,
              command: moduleHostCommandId(storedId, binding.command),
            })),
          }
        : {}),
      ...(mod.settings ? { settings: convertSettingSections(mod.settings) } : {}),
      create: createExecutableModuleEditor(manifest, mod, bindings, {
        // Effective permissions (M4b): the module declaration (or the pack
        // declaration when omitted) intersected with the granted set. An
        // executable pack's declaration is fully granted, so the declared
        // pack permissions stand in for the grant here; main re-checks the
        // live grant and the module declaration on every capability call.
        permissions: effectiveModulePermissions(
          manifest,
          mod,
          result.permissions,
          result.moduleGrants?.[mod.id],
        ),
        storage: (request) => host.modulePackStorage(manifest.id, mod.id, request),
        networkFetch: (request) => host.modulePackNetworkFetch(manifest.id, mod.id, request),
        files: (request) => host.modulePackFiles(manifest.id, mod.id, request),
        folders: (request) => host.modulePackFolders(manifest.id, mod.id, request),
        secretsHas: (secretId) => host.modulePackSecretHas(manifest.id, mod.id, secretId),
        onDisable: async (packId) => {
          const outcome = await host.setModulePackEnabled(packId, false);
          return outcome.ok;
        },
      }),
    });
  }
  return diagnostics;
}

function globalCombosBase(): Set<string> {
  const combos = new Set<string>();
  for (const binding of GLOBAL_DEFAULTS) combos.add(normalizeCombo(binding.key));
  for (const binding of TAB_DEFAULTS) combos.add(normalizeCombo(binding.key));
  for (const combo of Object.values(BUILTIN_MODULE_SHORTCUTS)) {
    combos.add(normalizeCombo(combo));
  }
  return combos;
}

/**
 * Re-registers one pack from a live-apply event (v0.5.0): grant/enable/
 * import/replace/uninstall without an app restart. Mirrors the boot
 * registration decision for this single pack.
 */
export function applyModulePackResult(
  host: HostAPI,
  packId: string,
  result: ModulePackLoadResult | null,
): void {
  upsertModulePackCatalog(packId, result);
  unregisterPack(packId);
  if (result === null || result.status !== 'ok' || !result.manifest) return;
  if (result.enabled === false) return;
  if (canRunThisLaunch(result)) {
    const diagnostics = registerExecutablePack(host, result, globalCombosBase());
    for (const diagnostic of diagnostics) console.warn(diagnostic);
  } else {
    registerDeclarativePack(
      result.manifest,
      isExecutablePackResult(result) ? 'restart' : 'consent',
    );
  }
}

const unloadSubscribedHosts = new WeakSet<HostAPI>();

/**
 * Subscribes this window to live pack unloads (M3c-1) exactly once per host.
 * Main broadcasts to every window, including the one that made the change,
 * so all windows take the same path and none double-handles locally.
 */
export function subscribeModulePackUnload(host: HostAPI): void {
  if (unloadSubscribedHosts.has(host)) return;
  unloadSubscribedHosts.add(host);
  host.onModulePackUnload((event) => {
    unloadModulePack(event.packId, event.reason);
  });
}

export async function loadDeclarativeModulePacks(
  host: HostAPI,
): Promise<ModulePackBootSummary> {
  subscribeModulePackUnload(host);
  let results: ModulePackLoadResult[];
  let scanWarnings: string[];
  try {
    const response = await host.listModulePacks();
    if (!isScanResponse(response)) {
      clearModulePackCatalog();
      setModulePackKeymapDiagnostics([]);
      console.warn('module packs could not be loaded; continuing with built-in modules');
      return { ...EMPTY_SUMMARY };
    }
    results = response.packs;
    scanWarnings = response.warnings;
  } catch (error) {
    clearModulePackCatalog();
    setModulePackKeymapDiagnostics([]);
    console.warn('module packs could not be loaded; continuing with built-in modules', error);
    return { ...EMPTY_SUMMARY };
  }

  setModulePackCatalog(results);

  const globalCombos = new Set<string>();
  for (const binding of GLOBAL_DEFAULTS) globalCombos.add(normalizeCombo(binding.key));
  for (const binding of TAB_DEFAULTS) globalCombos.add(normalizeCombo(binding.key));
  for (const combo of Object.values(BUILTIN_MODULE_SHORTCUTS)) {
    globalCombos.add(normalizeCombo(combo));
  }
  const keymapDiagnostics: string[] = [];

  let ok = 0;
  let disabled = 0;
  let invalid = 0;
  let warnings = 0;
  for (const warning of scanWarnings) {
    warnings += 1;
    console.warn(`module packs: ${warning}`);
  }
  for (const result of results) {
    if (result.status === 'ok' && result.manifest) {
      if (result.enabled === false) {
        disabled += 1;
      } else {
        try {
          if (canRunThisLaunch(result)) {
            keymapDiagnostics.push(...registerExecutablePack(host, result, globalCombos));
          } else {
            registerDeclarativePack(
              result.manifest,
              isExecutablePackResult(result) ? 'restart' : 'consent',
            );
          }
          ok += 1;
        } catch (error) {
          invalid += 1;
          console.warn(`module pack "${result.dirName}" could not be registered`, error);
        }
      }
    } else {
      invalid += 1;
      const detail = result.errors
        .map((error) => `${error.code}${error.path ? ` at ${error.path}` : ''}`)
        .join(', ');
      console.warn(
        `module pack "${result.dirName}" is invalid${detail ? `: ${detail}` : ''}`,
      );
    }
    for (const warning of result.warnings) {
      warnings += 1;
      console.warn(`module pack "${result.dirName}": ${warning}`);
    }
  }
  for (const diagnostic of keymapDiagnostics) console.warn(diagnostic);
  setModulePackKeymapDiagnostics(keymapDiagnostics);
  return { ok, disabled, invalid, warnings: warnings + keymapDiagnostics.length };
}
