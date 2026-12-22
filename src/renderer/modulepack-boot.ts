// Boot-time declarative module pack loading (M2a). Never loads pack code:
// main returns validated manifests only; failures keep the built-in modules.
import type { HostAPI } from '../shared/host';
import type { ModulePackLoadResult } from '../shared/modulepack-loader';
import { registerDeclarativePack } from './editors';

export interface ModulePackBootSummary {
  ok: number;
  invalid: number;
  warnings: number;
}

export async function loadDeclarativeModulePacks(
  host: HostAPI,
): Promise<ModulePackBootSummary> {
  let results: ModulePackLoadResult[];
  try {
    const response = await host.listModulePacks();
    if (!Array.isArray(response)) {
      console.warn('module packs could not be loaded; continuing with built-in modules');
      return { ok: 0, invalid: 0, warnings: 0 };
    }
    results = response;
  } catch (error) {
    console.warn('module packs could not be loaded; continuing with built-in modules', error);
    return { ok: 0, invalid: 0, warnings: 0 };
  }

  let ok = 0;
  let invalid = 0;
  let warnings = 0;
  for (const result of results) {
    if (result.status === 'ok' && result.manifest) {
      try {
        registerDeclarativePack(result.manifest);
        ok += 1;
      } catch (error) {
        invalid += 1;
        console.warn(`module pack "${result.dirName}" could not be registered`, error);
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
  return { ok, invalid, warnings };
}
