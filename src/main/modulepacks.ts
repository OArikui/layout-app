/**
 * Read-only module pack loader (M2a).
 *
 * Scans `<modulepacks category>/<packId>/` using async I/O, validates
 * `modulepack.json` with the shared validator, checks declared entry files and
 * optional sha256 integrity. It never imports, evaluates or executes pack code
 * and never returns file contents over IPC: only the validated manifest and
 * diagnostics leave the main process.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import {
  BUILTIN_MODULE_SHORTCUTS,
  GLOBAL_DEFAULTS,
  TAB_DEFAULTS,
} from '../shared/keymap-defaults';
import {
  MAX_MODULE_PACK_DEPTH,
  MAX_MODULE_PACK_ENTRIES,
  MAX_MODULE_PACK_FILE_BYTES,
  MAX_MODULE_PACK_MANIFEST_BYTES,
  MAX_MODULE_PACK_TOTAL_BYTES,
  MAX_MODULE_PACKS,
} from '../shared/modulepack-loader';
import type {
  ModulePackLoadError,
  ModulePackLoadResult,
  ModulePackScanResult,
} from '../shared/modulepack-loader';
import {
  MODULE_PACK_MANIFEST_FILE,
  normalizeCombo,
  parseModulePack,
  unusedPackPermissions,
} from '../shared/modulepack';
import type { ModulePackManifest } from '../shared/modulepack';

interface PackContext {
  readonly claimedIds: Map<string, string>;
  readonly claimedFolders: Map<string, string>;
  readonly claimedShortcuts: Map<string, string>;
  readonly reservedShortcuts: Map<string, string>;
  /** Lower-cased pack ids disabled in `modulepack.state` (M2b). */
  readonly disabled: ReadonlySet<string>;
}

type Candidate =
  | { readonly name: string; readonly kind: 'dir' }
  | { readonly name: string; readonly kind: 'symlink' }
  | { readonly name: string; readonly kind: 'error'; readonly message: string };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function isNotFound(error: unknown): boolean {
  return errorCode(error) === 'ENOENT';
}

function reservedShortcuts(): Map<string, string> {
  const map = new Map<string, string>();
  for (const binding of GLOBAL_DEFAULTS) {
    map.set(normalizeCombo(binding.key), `global default "${binding.key}"`);
  }
  for (const binding of TAB_DEFAULTS) {
    map.set(normalizeCombo(binding.key), `tab default "${binding.key}"`);
  }
  for (const [id, combo] of Object.entries(BUILTIN_MODULE_SHORTCUTS)) {
    map.set(normalizeCombo(combo), `built-in module "${id}"`);
  }
  return map;
}

/** Rejects symlinks/junctions and special files anywhere inside the pack folder. */
async function walkPackContents(packDir: string): Promise<ModulePackLoadError[]> {
  const errors: ModulePackLoadError[] = [];
  interface WalkDir {
    readonly abs: string;
    readonly rel: string;
    readonly depth: number;
  }
  const stack: WalkDir[] = [{ abs: packDir, rel: '', depth: 0 }];
  let entries = 0;

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) break;
    let names: string[];
    try {
      names = (await readdir(current.abs)).sort();
    } catch (error) {
      errors.push({
        path: current.rel,
        code: 'fs-error',
        message: `Cannot read pack folder: ${errorMessage(error)}`,
      });
      continue;
    }
    for (const name of names) {
      const abs = join(current.abs, name);
      const rel = current.rel ? `${current.rel}/${name}` : name;
      entries += 1;
      if (entries > MAX_MODULE_PACK_ENTRIES) {
        errors.push({
          path: rel,
          code: 'pack-too-large',
          message: `A module pack may contain at most ${MAX_MODULE_PACK_ENTRIES} entries`,
        });
        return errors;
      }
      let stats;
      try {
        stats = await lstat(abs);
      } catch (error) {
        errors.push({
          path: rel,
          code: 'fs-error',
          message: `Cannot inspect pack entry: ${errorMessage(error)}`,
        });
        continue;
      }
      if (stats.isSymbolicLink()) {
        errors.push({
          path: rel,
          code: 'symlink',
          message: 'Symbolic links and junctions are not allowed in a module pack',
        });
        continue;
      }
      if (stats.isDirectory()) {
        if (current.depth + 1 > MAX_MODULE_PACK_DEPTH) {
          errors.push({
            path: rel,
            code: 'pack-too-large',
            message: `A module pack may nest folders at most ${MAX_MODULE_PACK_DEPTH} levels deep`,
          });
          continue;
        }
        stack.push({ abs, rel, depth: current.depth + 1 });
      } else if (!stats.isFile()) {
        errors.push({
          path: rel,
          code: 'special-file',
          message: 'Only regular files and folders are allowed in a module pack',
        });
      }
    }
  }
  return errors;
}

async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

async function verifyPathCase(
  packDir: string,
  segments: readonly string[],
): Promise<'match' | 'missing' | 'case-mismatch'> {
  let current = packDir;
  for (const segment of segments) {
    let names: string[];
    try {
      names = await readdir(current);
    } catch {
      return 'missing';
    }
    if (names.includes(segment)) {
      current = join(current, segment);
      continue;
    }
    const lower = segment.toLowerCase();
    if (names.some((name) => name.toLowerCase() === lower)) return 'case-mismatch';
    return 'missing';
  }
  return 'match';
}

/**
 * Resolves a validated pack-relative path and verifies every segment matches
 * the on-disk letter case exactly and is a regular file inside the pack folder.
 */
async function inspectPackFile(
  packDir: string,
  packRelative: string,
): Promise<{
  readonly abs: string;
  readonly problem: 'missing' | 'symlink' | 'unsafe' | 'case-mismatch' | null;
  readonly size: number;
}> {
  const segments = packRelative.split('/');
  const abs = resolve(packDir, ...segments);
  if (abs !== packDir && !abs.startsWith(packDir + sep)) {
    return { abs, problem: 'unsafe', size: 0 };
  }
  const caseResult = await verifyPathCase(packDir, segments);
  if (caseResult !== 'match') return { abs, problem: caseResult, size: 0 };
  let stats;
  try {
    stats = await lstat(abs);
  } catch {
    return { abs, problem: 'missing', size: 0 };
  }
  if (stats.isSymbolicLink()) return { abs, problem: 'symlink', size: 0 };
  if (!stats.isFile()) return { abs, problem: 'missing', size: 0 };
  return { abs, problem: null, size: stats.size };
}

export async function readModulePackManifestFromDir(
  packDir: string,
): Promise<
  | { readonly ok: true; readonly manifest: ModulePackManifest }
  | { readonly ok: false; readonly errors: ModulePackLoadError[] }
> {
  const manifestPath = join(packDir, MODULE_PACK_MANIFEST_FILE);
  let stats;
  try {
    stats = await lstat(manifestPath);
  } catch (error) {
    return {
      ok: false,
      errors: [
        {
          path: MODULE_PACK_MANIFEST_FILE,
          code: isNotFound(error) ? 'missing-manifest' : 'fs-error',
          message: isNotFound(error)
            ? `${MODULE_PACK_MANIFEST_FILE} was not found`
            : `Cannot inspect ${MODULE_PACK_MANIFEST_FILE}: ${errorMessage(error)}`,
        },
      ],
    };
  }
  if (stats.isSymbolicLink()) {
    return {
      ok: false,
      errors: [
        {
          path: MODULE_PACK_MANIFEST_FILE,
          code: 'symlink',
          message: 'Symbolic links and junctions are not allowed in a module pack',
        },
      ],
    };
  }
  if (!stats.isFile()) {
    return {
      ok: false,
      errors: [
        {
          path: MODULE_PACK_MANIFEST_FILE,
          code: 'missing-manifest',
          message: `${MODULE_PACK_MANIFEST_FILE} must be a regular file`,
        },
      ],
    };
  }
  if (stats.size > MAX_MODULE_PACK_MANIFEST_BYTES) {
    return {
      ok: false,
      errors: [
        {
          path: MODULE_PACK_MANIFEST_FILE,
          code: 'manifest-too-large',
          message: `${MODULE_PACK_MANIFEST_FILE} exceeds ${MAX_MODULE_PACK_MANIFEST_BYTES} bytes`,
        },
      ],
    };
  }
  let data: Buffer;
  try {
    data = await readFile(manifestPath);
  } catch (error) {
    return {
      ok: false,
      errors: [
        {
          path: MODULE_PACK_MANIFEST_FILE,
          code: 'fs-error',
          message: `Cannot read ${MODULE_PACK_MANIFEST_FILE}: ${errorMessage(error)}`,
        },
      ],
    };
  }
  if (data.length > MAX_MODULE_PACK_MANIFEST_BYTES) {
    return {
      ok: false,
      errors: [
        {
          path: MODULE_PACK_MANIFEST_FILE,
          code: 'manifest-too-large',
          message: `${MODULE_PACK_MANIFEST_FILE} exceeds ${MAX_MODULE_PACK_MANIFEST_BYTES} bytes`,
        },
      ],
    };
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return {
      ok: false,
      errors: [
        {
          path: MODULE_PACK_MANIFEST_FILE,
          code: 'invalid-encoding',
          message: `${MODULE_PACK_MANIFEST_FILE} must be valid UTF-8`,
        },
      ],
    };
  }
  const parsed = parseModulePack(text);
  if (!parsed.ok) return { ok: false, errors: parsed.errors };
  return { ok: true, manifest: parsed.manifest };
}

async function inspectPack(
  rootDir: string,
  candidate: Candidate,
  context: PackContext,
): Promise<ModulePackLoadResult> {
  const dirName = candidate.name;
  const disabled = context.disabled.has(dirName.toLowerCase());
  const invalid = (errors: ModulePackLoadError[], warnings: string[] = []): ModulePackLoadResult => ({
    dirName,
    enabled: !disabled,
    // Provisional: the scanner does not read grants; the controller
    // overwrites this from the recorded grant before anything consumes it.
    consent: 'required',
    servedThisLaunch: false,
    status: 'invalid',
    permissions: [],
    assetCount: 0,
    errors,
    warnings,
  });

  if (candidate.kind === 'error') {
    return invalid([{ path: '', code: 'fs-error', message: candidate.message }]);
  }
  if (candidate.kind === 'symlink') {
    return invalid([
      {
        path: '',
        code: 'symlink',
        message: 'Symbolic links and junctions are not allowed as module pack folders',
      },
    ]);
  }

  const packDir = resolve(rootDir, dirName);
  const folderKey = dirName.toLowerCase();
  const previousFolder = disabled ? undefined : context.claimedFolders.get(folderKey);
  if (previousFolder !== undefined) {
    return invalid([
      {
        path: 'id',
        code: 'duplicate-pack',
        message: `Pack folder "${dirName}" duplicates pack folder "${previousFolder}" (case-insensitive)`,
      },
    ]);
  }

  const walkErrors = await walkPackContents(packDir);
  if (walkErrors.length > 0) return invalid(walkErrors);

  const manifestResult = await readModulePackManifestFromDir(packDir);
  if (!manifestResult.ok) return invalid(manifestResult.errors);
  const manifest = manifestResult.manifest;

  const idKey = manifest.id.toLowerCase();
  const previousId = disabled ? undefined : context.claimedIds.get(idKey);
  if (previousId !== undefined) {
    return invalid([
      {
        path: 'id',
        code: 'duplicate-pack',
        message: `Pack id "${manifest.id}" duplicates pack folder "${previousId}"`,
      },
    ]);
  }
  if (dirName !== manifest.id) {
    return invalid([
      {
        path: 'id',
        code: 'folder-mismatch',
        message: `Pack folder name "${dirName}" must match manifest id "${manifest.id}"`,
      },
    ]);
  }

  const errors: ModulePackLoadError[] = [];
  for (let index = 0; index < manifest.modules.length; index += 1) {
    const mod = manifest.modules[index];
    if (!mod) continue;
    const inspected = await inspectPackFile(packDir, mod.entry);
    if (inspected.problem === 'symlink') {
      errors.push({
        path: `modules[${index}].entry`,
        code: 'symlink',
        message: `Entry "${mod.entry}" is a symbolic link or junction`,
      });
    } else if (inspected.problem !== null) {
      errors.push({
        path: `modules[${index}].entry`,
        code: 'missing-entry',
        message:
          inspected.problem === 'case-mismatch'
            ? `Entry "${mod.entry}" does not match the on-disk letter case`
            : `Entry "${mod.entry}" was not found (check the letter case)`,
      });
    }
  }

  const assets = manifest.assets ?? [];
  const erroredAssets = new Set<string>();
  let assetsTotal = 0;
  for (let index = 0; index < assets.length; index += 1) {
    const asset = assets[index];
    if (!asset) continue;
    const inspected = await inspectPackFile(packDir, asset);
    if (inspected.problem === 'symlink') {
      erroredAssets.add(asset.toLowerCase());
      errors.push({
        path: `assets[${index}]`,
        code: 'symlink',
        message: `Asset "${asset}" is a symbolic link or junction`,
      });
      continue;
    }
    if (inspected.problem !== null) {
      erroredAssets.add(asset.toLowerCase());
      errors.push({
        path: `assets[${index}]`,
        code: 'missing-asset',
        message:
          inspected.problem === 'case-mismatch'
            ? `Asset "${asset}" does not match the on-disk letter case`
            : `Asset "${asset}" was not found or is not a regular file (check the letter case)`,
      });
      continue;
    }
    if (inspected.size > MAX_MODULE_PACK_FILE_BYTES) {
      erroredAssets.add(asset.toLowerCase());
      errors.push({
        path: `assets[${index}]`,
        code: 'asset-too-large',
        message: `Asset "${asset}" exceeds ${MAX_MODULE_PACK_FILE_BYTES} bytes`,
      });
      continue;
    }
    assetsTotal += inspected.size;
    if (assetsTotal > MAX_MODULE_PACK_TOTAL_BYTES) {
      erroredAssets.add(asset.toLowerCase());
      errors.push({
        path: 'assets',
        code: 'assets-too-large',
        message: `Declared assets exceed ${MAX_MODULE_PACK_TOTAL_BYTES} bytes in total`,
      });
      break;
    }
  }

  if (manifest.integrity) {
    // Map/own-prop handling keeps names like `__proto__` safe.
    const expected = new Map<string, string>();
    for (const [file, hash] of Object.entries(manifest.integrity.files)) {
      expected.set(file, hash);
    }
    for (const [file, hash] of expected) {
      if (erroredAssets.has(file.toLowerCase())) continue;
      const at = `integrity.files[${JSON.stringify(file)}]`;
      const inspected = await inspectPackFile(packDir, file);
      if (inspected.problem !== null) {
        errors.push({
          path: at,
          code: inspected.problem === 'symlink' ? 'symlink' : 'missing-integrity-file',
          message:
            inspected.problem === 'case-mismatch'
              ? `Integrity file "${file}" does not match the on-disk letter case`
              : `Integrity file "${file}" is missing or not a regular file (check the letter case)`,
        });
        continue;
      }
      let actual: string;
      try {
        actual = await sha256File(inspected.abs);
      } catch (error) {
        errors.push({
          path: at,
          code: 'fs-error',
          message: `Cannot hash "${file}": ${errorMessage(error)}`,
        });
        continue;
      }
      if (actual !== hash) {
        errors.push({
          path: at,
          code: 'integrity-mismatch',
          message: `SHA-256 mismatch for "${file}"`,
        });
      }
    }
  }

  if (errors.length > 0) return invalid(errors);

  const warnings: string[] = [];
  // Over-declaration diagnostic (M4b): every module narrows its permissions
  // and none of them uses a pack permission, yet consent still covers it.
  const unused = unusedPackPermissions(manifest);
  if (unused.length > 0) {
    warnings.push(
      `permissions: pack declares ${unused.map((permission) => `"${permission}"`).join(', ')} ` +
        'but no module uses it (every module declares a narrower set); ' +
        'consider removing it from the pack declaration',
    );
  }
  const strippedModules = new Set<number>();
  if (!disabled) {
    for (let index = 0; index < manifest.modules.length; index += 1) {
      const mod = manifest.modules[index];
      if (!mod?.shortcut) continue;
      const normalized = normalizeCombo(mod.shortcut);
      const conflict =
        context.reservedShortcuts.get(normalized) ??
        context.claimedShortcuts.get(normalized);
      if (conflict !== undefined) {
        warnings.push(
          `modules[${index}].shortcut "${mod.shortcut}" was disabled: ${conflict} already uses "${normalized}"`,
        );
        strippedModules.add(index);
      } else {
        // Claim immediately so a second module in this same pack cannot reuse it.
        context.claimedShortcuts.set(normalized, `${manifest.id}/${mod.id}`);
      }
    }
  }

  const effective: ModulePackManifest =
    strippedModules.size === 0
      ? manifest
      : {
          ...manifest,
          modules: manifest.modules.map((mod, index) => {
            if (!strippedModules.has(index)) return mod;
            const copy = { ...mod };
            delete copy.shortcut;
            return copy;
          }),
        };

  if (!disabled) {
    context.claimedIds.set(idKey, dirName);
    context.claimedFolders.set(folderKey, dirName);
  }

  return {
    dirName,
    enabled: !disabled,
    // Provisional: the scanner does not read grants; the controller
    // overwrites this from the recorded grant before anything consumes it.
    consent: 'required',
    servedThisLaunch: false,
    status: 'ok',
    manifest: effective,
    permissions: effective.permissions ?? [],
    assetCount: (effective.assets ?? []).length,
    errors: [],
    warnings,
  };
}

/**
 * Scans the routed `modulepacks` category directory. Missing directories yield
 * no packs. Folder names are processed in lexicographic order; only the first
 * `MAX_MODULE_PACKS` pack folders are scanned and the rest are ignored with a
 * scan warning.
 */
export interface ScanModulePacksOptions {
  /** Lower- or mixed-case disabled pack ids; matches folder names case-insensitively. */
  readonly disabled?: ReadonlySet<string>;
}

export async function scanModulePacks(
  rootDir: string,
  options: ScanModulePacksOptions = {},
): Promise<ModulePackScanResult> {
  let names: string[];
  try {
    names = (await readdir(rootDir)).sort();
  } catch (error) {
    if (isNotFound(error)) return { packs: [], warnings: [] };
    return {
      packs: [],
      warnings: [`could not read modulepacks folder: ${errorMessage(error)}`],
    };
  }

  const candidates: Candidate[] = [];
  for (const name of names) {
    // Hidden directories are app-owned staging/backup folders, never packs.
    if (name.startsWith('.')) continue;
    const abs = join(rootDir, name);
    try {
      const stats = await lstat(abs);
      if (stats.isSymbolicLink()) candidates.push({ name, kind: 'symlink' });
      else if (stats.isDirectory()) candidates.push({ name, kind: 'dir' });
    } catch (error) {
      candidates.push({ name, kind: 'error', message: errorMessage(error) });
    }
  }

  const warnings: string[] = [];
  if (candidates.length > MAX_MODULE_PACKS) {
    warnings.push(
      `${candidates.length - MAX_MODULE_PACKS} pack folder(s) ignored (limit ${MAX_MODULE_PACKS})`,
    );
    candidates.length = MAX_MODULE_PACKS;
  }

  const context: PackContext = {
    claimedIds: new Map(),
    claimedFolders: new Map(),
    claimedShortcuts: new Map(),
    reservedShortcuts: reservedShortcuts(),
    disabled: new Set([...(options.disabled ?? [])].map((id) => id.toLowerCase())),
  };
  const packs: ModulePackLoadResult[] = [];
  for (const candidate of candidates) {
    packs.push(await inspectPack(rootDir, candidate, context));
  }
  return { packs, warnings };
}
