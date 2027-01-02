/**
 * Last known module pack catalog for missing-module messages (M2b).
 * The catalog is diagnostic metadata only: no pack code is loaded.
 */
import type { ModulePackLoadResult } from '../shared/modulepack-loader';
import { getLang, t } from './i18n';

let catalog: Map<string, ModulePackLoadResult> | null = null;

/**
 * Keymap entries disabled at boot because the key is already bound globally
 * (M3b-2). Shown in Settings > Module packs diagnostics.
 */
let keymapDiagnostics: string[] = [];

export function setModulePackKeymapDiagnostics(diagnostics: readonly string[]): void {
  keymapDiagnostics = [...diagnostics];
}

export function getModulePackKeymapDiagnostics(): readonly string[] {
  return keymapDiagnostics;
}

export function setModulePackCatalog(packs: readonly ModulePackLoadResult[]): void {
  catalog = new Map();
  for (const pack of packs) {
    catalog.set(pack.manifest?.id ?? pack.dirName, pack);
  }
}

/** Inserts/replaces/removes one catalog entry (live apply, v0.5.0). */
export function upsertModulePackCatalog(
  packId: string,
  pack: ModulePackLoadResult | null,
): void {
  if (catalog === null) catalog = new Map();
  if (pack === null) catalog.delete(packId);
  else catalog.set(packId, pack);
}

export function clearModulePackCatalog(): void {
  catalog = null;
}

/** Message for an editor whose module is not registered (disabled/invalid/missing). */
export function missingModuleMessage(id: string): string {
  const generic = `${t('editor.missing')}: ${id}`;
  if (catalog === null) return generic;
  const slash = id.indexOf('/');
  if (slash <= 0) return generic;
  const packId = id.slice(0, slash);
  const pack = catalog.get(packId);
  if (pack === undefined) return generic;
  const lang = getLang();
  if (!pack.enabled) {
    const name = pack.manifest?.name[lang] ?? packId;
    return `${t('editor.packDisabledPrefix')}${name}${t('editor.packDisabledSuffix')}: ${id}`;
  }
  if (pack.status === 'invalid') {
    return `${t('editor.packInvalidPrefix')}${packId}${t('editor.packInvalidSuffix')}: ${id}`;
  }
  return generic;
}
