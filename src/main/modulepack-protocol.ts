/**
 * `lmpack://` protocol support for module pack shells and declared assets
 * (M3b-1). No pack code is imported or evaluated here: the shell is an empty
 * HTML document and assets are served with fixed MIME types from an extension
 * allowlist. Registry changes apply on the next launch.
 */
import { randomBytes } from 'node:crypto';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import {
  isValidModuleId,
  isValidPackId,
  modulePackAssetMimeType,
} from '../shared/modulepack';
import type { ModulePackManifest } from '../shared/modulepack';
import { MAX_MODULE_PACK_FILE_BYTES } from '../shared/modulepack-loader';
import type { ModulePackLoadResult } from '../shared/modulepack-loader';
import { isModulePackExecutable } from '../shared/modulepack-consent';
import type { ModulePackGrant } from '../shared/modulepack-consent';

export const MODULEPACK_PROTOCOL_SCHEME = 'lmpack';

export interface ModulePackRegistryFile {
  readonly file: string;
  readonly mime: string;
}

export interface ModulePackRegistryPack {
  readonly packId: string;
  readonly packDir: string;
  readonly version: string;
  /** Module id -> pack-relative entry file. */
  readonly modules: ReadonlyMap<string, ModulePackRegistryFile>;
  /** Pack-relative declared asset/entry path -> fixed MIME. */
  readonly files: ReadonlyMap<string, ModulePackRegistryFile>;
}

export interface ModulePackRegistry {
  readonly packs: ReadonlyMap<string, ModulePackRegistryPack>;
}

function addFile(
  files: Map<string, ModulePackRegistryFile>,
  file: string,
): ModulePackRegistryFile | null {
  const existing = files.get(file);
  if (existing !== undefined) return existing;
  const mime = modulePackAssetMimeType(file);
  if (mime === null) return null;
  const entry = { file, mime };
  files.set(file, entry);
  return entry;
}

/**
 * Snapshots only valid, enabled, explicitly consented packs for this launch.
 * When the grants map is supplied, eligibility is re-checked against the
 * recorded grant (permissions and exact manifest version) instead of
 * trusting the `consent` metadata alone.
 */
export function createModulePackRegistry(
  packs: readonly ModulePackLoadResult[],
  packsDir: string,
  grants?: Readonly<Record<string, ModulePackGrant>>,
): ModulePackRegistry {
  const registry = new Map<string, ModulePackRegistryPack>();
  for (const pack of packs) {
    const manifest: ModulePackManifest | undefined = pack.manifest;
    if (manifest === undefined) continue;
    const eligible =
      grants !== undefined
        ? isModulePackExecutable(pack, grants[manifest.id])
        : pack.status === 'ok' && pack.enabled && pack.consent === 'granted';
    if (!eligible) continue;
    if (registry.has(manifest.id)) continue;
    const files = new Map<string, ModulePackRegistryFile>();
    for (const asset of manifest.assets ?? []) {
      addFile(files, asset);
    }
    const modules = new Map<string, ModulePackRegistryFile>();
    for (const module of manifest.modules) {
      const entry = addFile(files, module.entry);
      if (entry === null) continue;
      modules.set(module.id, entry);
    }
    registry.set(manifest.id, {
      packId: manifest.id,
      packDir: resolve(packsDir, pack.dirName),
      version: manifest.version,
      modules,
      files,
    });
  }
  return { packs: registry };
}

export interface ModulePackProtocolRequest {
  readonly url: string;
  readonly method: string;
}

export interface ModulePackProtocolResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Buffer | null;
}

export interface ModulePackProtocolOptions {
  /** Injectable nonce generator for deterministic tests. */
  readonly nonce?: () => string;
}

type ParsedRequest =
  | { readonly kind: 'shell'; readonly host: string; readonly moduleId: string }
  | {
      readonly kind: 'asset';
      readonly host: string;
      readonly relative: string;
      readonly segments: readonly string[];
    };

const PACK_FILES_PREFIX = `${MODULEPACK_PROTOCOL_SCHEME}://`;

function errorResponse(status: number, message: string, extra: Record<string, string> = {}): ModulePackProtocolResponse {
  const body = Buffer.from(`${message}\n`, 'utf8');
  return {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': String(body.length),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extra,
    },
    body,
  };
}

export function buildModulePackCsp(host: string, nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}' lmpack://${host}`,
    `style-src 'nonce-${nonce}' lmpack://${host}`,
    "style-src-attr 'unsafe-inline'",
    `img-src lmpack://${host} data:`,
    `font-src lmpack://${host}`,
    "connect-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "worker-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function parseRequestUrl(rawUrl: string): ParsedRequest | null {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith(PACK_FILES_PREFIX)) return null;
  if (rawUrl.includes('\0') || rawUrl.includes('\\')) return null;
  if (rawUrl.includes('#')) return null;
  const rest = rawUrl.slice(PACK_FILES_PREFIX.length);
  const slash = rest.indexOf('/');
  if (slash <= 0) return null;
  const rawHost = rest.slice(0, slash);
  if (!isValidPackId(rawHost) || rawHost !== rawHost.toLowerCase()) return null;
  const after = rest.slice(slash);

  if (after.startsWith('/?')) {
    if (after.includes('#') || after.includes('\\')) return null;
    let params: URLSearchParams;
    try {
      params = new URLSearchParams(after.slice(2));
    } catch {
      return null;
    }
    const keys = [...params.keys()];
    if (keys.length !== 1 || keys[0] !== 'module') return null;
    const values = params.getAll('module');
    if (values.length !== 1) return null;
    const moduleId = values[0] ?? '';
    if (!isValidModuleId(moduleId)) return null;
    return { kind: 'shell', host: rawHost, moduleId };
  }
  if (after === '/') return null;
  if (!after.startsWith('/')) return null;
  if (after.includes('?')) return null;
  const rawSegments = after.slice(1).split('/');
  const segments: string[] = [];
  for (const rawSegment of rawSegments) {
    if (rawSegment.length === 0) return null;
    if (rawSegment === '.' || rawSegment === '..') return null;
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawSegment);
    } catch {
      return null;
    }
    if (decoded.length === 0 || decoded === '.' || decoded === '..') return null;
    if (decoded.includes('/') || decoded.includes('\\') || decoded.includes('\0')) return null;
    if (hasControlCharacter(decoded)) return null;
    // Reject double-encoded input (%252e etc.) instead of resolving it twice.
    if (/%[0-9a-fA-F]{2}/.test(decoded)) return null;
    segments.push(decoded);
  }
  const relative = segments.join('/');
  if (relative.length === 0) return null;
  return { kind: 'asset', host: rawHost, relative, segments };
}

type FileInspection =
  | { readonly kind: 'ok'; readonly abs: string; readonly size: number }
  | { readonly kind: 'missing' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'too-large' };

async function inspectServedFile(
  packDir: string,
  segments: readonly string[],
): Promise<FileInspection> {
  let rootReal: string;
  try {
    const rootStats = await lstat(packDir);
    if (rootStats.isSymbolicLink() || !rootStats.isDirectory()) return { kind: 'forbidden' };
    rootReal = await realpath(packDir);
  } catch {
    return { kind: 'missing' };
  }
  let current = packDir;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index] ?? '';
    let names: string[];
    try {
      names = await readdir(current);
    } catch {
      return { kind: 'missing' };
    }
    if (!names.includes(segment)) return { kind: 'missing' };
    current = join(current, segment);
    let stats;
    try {
      stats = await lstat(current);
    } catch {
      return { kind: 'missing' };
    }
    if (stats.isSymbolicLink()) return { kind: 'forbidden' };
    const isLast = index === segments.length - 1;
    if (isLast) {
      if (!stats.isFile()) return { kind: 'forbidden' };
      if (!Number.isSafeInteger(stats.size) || stats.size < 0) return { kind: 'forbidden' };
      if (stats.size > MAX_MODULE_PACK_FILE_BYTES) return { kind: 'too-large' };
      const abs = resolve(current);
      if (abs !== packDir && !abs.startsWith(packDir + sep)) return { kind: 'forbidden' };
      try {
        const finalReal = await realpath(abs);
        if (finalReal !== rootReal && !finalReal.startsWith(rootReal + sep)) {
          return { kind: 'forbidden' };
        }
      } catch {
        return { kind: 'missing' };
      }
      return { kind: 'ok', abs, size: stats.size };
    }
    if (!stats.isDirectory()) return { kind: 'forbidden' };
  }
  return { kind: 'missing' };
}

function shellHtml(): string {
  return '<!doctype html>\n<html><head><meta charset="utf-8"></head><body></body></html>\n';
}

/**
 * Handles one `lmpack://` request. Pure enough for Node tests: no Electron
 * imports, no evaluation, and every filesystem access happens per request.
 */
export async function handleModulePackRequest(
  registry: ModulePackRegistry,
  request: ModulePackProtocolRequest,
  options: ModulePackProtocolOptions = {},
): Promise<ModulePackProtocolResponse> {
  const method = request.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    return errorResponse(405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
  }
  const parsed = parseRequestUrl(request.url);
  if (parsed === null) return errorResponse(400, 'Bad Request');
  const pack = registry.packs.get(parsed.host);
  if (pack === undefined) return errorResponse(404, 'Not Found');

  if (parsed.kind === 'shell') {
    const module = pack.modules.get(parsed.moduleId);
    if (module === undefined) return errorResponse(404, 'Not Found');
    const inspected = await inspectServedFile(pack.packDir, module.file.split('/'));
    if (inspected.kind === 'missing') return errorResponse(404, 'Not Found');
    if (inspected.kind === 'forbidden' || inspected.kind === 'too-large') {
      return errorResponse(403, 'Forbidden');
    }
    const nonce = (options.nonce ?? (() => randomBytes(16).toString('base64')))();
    const html = Buffer.from(shellHtml(), 'utf8');
    return {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': String(html.length),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Access-Control-Allow-Origin': '*',
        'Content-Security-Policy': buildModulePackCsp(parsed.host, nonce),
      },
      body: method === 'HEAD' ? null : html,
    };
  }

  const registered = pack.files.get(parsed.relative);
  if (registered === undefined) return errorResponse(404, 'Not Found');
  if (registered.file !== parsed.relative) return errorResponse(404, 'Not Found');
  const inspected = await inspectServedFile(pack.packDir, parsed.segments);
  if (inspected.kind === 'missing') return errorResponse(404, 'Not Found');
  if (inspected.kind === 'forbidden') return errorResponse(403, 'Forbidden');
  if (inspected.kind === 'too-large') return errorResponse(413, 'Payload Too Large');
  let bytes: Buffer;
  try {
    bytes = await readFile(inspected.abs);
  } catch {
    return errorResponse(404, 'Not Found');
  }
  if (bytes.length !== inspected.size) return errorResponse(403, 'Forbidden');
  if (bytes.length > MAX_MODULE_PACK_FILE_BYTES) return errorResponse(413, 'Payload Too Large');
  return {
    status: 200,
    headers: {
      'Content-Type': registered.mime,
      'Content-Length': String(bytes.length),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': '*',
    },
    body: method === 'HEAD' ? null : bytes,
  };
}
