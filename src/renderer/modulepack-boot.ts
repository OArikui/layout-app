// Boot-time declarative module pack loading (M2a). Never loads pack code:
// main returns validated manifests only; failures keep the built-in modules.
import type { HostAPI } from '../shared/host';
import type { ModulePackLoadResult } from '../shared/modulepack-loader';
import { registerDeclarativePack } from './editors';
import { clearModulePackCatalog, setModulePackCatalog } from './modulepack-status';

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

export async function loadDeclarativeModulePacks(
  host: HostAPI,
): Promise<ModulePackBootSummary> {
  let results: ModulePackLoadResult[];
  let scanWarnings: string[];
  try {
    const response = await host.listModulePacks();
    if (!isScanResponse(response)) {
      clearModulePackCatalog();
      console.warn('module packs could not be loaded; continuing with built-in modules');
      return { ...EMPTY_SUMMARY };
    }
    results = response.packs;
    scanWarnings = response.warnings;
  } catch (error) {
    clearModulePackCatalog();
    console.warn('module packs could not be loaded; continuing with built-in modules', error);
    return { ...EMPTY_SUMMARY };
  }

  setModulePackCatalog(results);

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
          registerDeclarativePack(result.manifest);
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
  return { ok, disabled, invalid, warnings };
}
