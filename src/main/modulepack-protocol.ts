/**
 * `lmpack://` protocol support for module pack shells and declared assets
 * (M3b-1, shell runtime in M3b-2). Pack code is never imported or evaluated
 * in the main process: the shell is a generated HTML document carrying the
 * bridge SDK, and assets are served with fixed MIME types from an extension
 * allowlist. The registry starts as a startup snapshot; revoking consent,
 * disabling, uninstalling, or replacing a pack removes it live (M3c-1),
 * and grants/enables/fresh imports add it live (v0.5.0).
 */
import { randomBytes } from 'node:crypto';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import {
  declaredSecretGrants,
  effectiveModulePermissions,
  isValidModuleId,
  isValidPackId,
  modulePackAssetMimeType,
} from '../shared/modulepack';
import type {
  ModulePackManifest,
  ModulePackSecretGrant,
  PackPermission,
} from '../shared/modulepack';
import { MAX_MODULE_PACK_FILE_BYTES } from '../shared/modulepack-loader';
import type { ModulePackLoadResult } from '../shared/modulepack-loader';
import { isModulePackExecutable } from '../shared/modulepack-consent';
import type { ModulePackGrant } from '../shared/modulepack-consent';
import modulePackSdkSource from './modulepack-sdk.js?raw';

export const MODULEPACK_PROTOCOL_SCHEME = 'lmpack';

export interface ModulePackRegistryFile {
  readonly file: string;
  readonly mime: string;
}

export interface ModulePackRegistryPack {
  readonly packId: string;
  readonly packDir: string;
  readonly version: string;
  /**
   * Per-launch capability token embedded in the shell. Asset URLs are
   * `lmpack://<host>/<token>/<path>` so one pack cannot read another pack's
   * files: CSP host-source matching does not reliably pin custom schemes to
   * one host, and opaque-origin requests carry no Referer to check.
   */
  readonly token: string;
  /** Module id -> pack-relative entry file. */
  readonly modules: ReadonlyMap<string, ModulePackRegistryFile>;
  /** Pack-relative declared asset/entry path -> fixed MIME. */
  readonly files: ReadonlyMap<string, ModulePackRegistryFile>;
  /**
   * Declared secrets ({id, hosts}) from the served manifest snapshot
   * (M4a-2). Injection intersects these hosts with the grant's, so a
   * declaration that shrank since consent narrows injection without
   * re-consent, and a hand-edited manifest cannot widen it mid-launch.
   */
  readonly secrets: readonly ModulePackSecretGrant[];
  /**
   * Effective permissions per module id, resolved at snapshot time:
   * declared (module `permissions`, or the pack declaration when omitted,
   * M4b) intersected with the pack grant and the user's per-module cap
   * (D6). Main checks every capability call against this snapshot, never
   * against renderer-supplied permission data, so a hand-edited manifest
   * or grants file cannot widen a module mid-launch. At check time the
   * snapshot is additionally intersected with the current cap from the
   * live grants cache (R1, see `currentModulePermissions`), so narrowing
   * a cap applies immediately even when the re-snapshot fails or has not
   * run yet; widening still needs a re-snapshot.
   */
  readonly modulePermissions: ReadonlyMap<string, readonly PackPermission[]>;
}

export interface ModulePackRegistry {
  readonly packs: ReadonlyMap<string, ModulePackRegistryPack>;
  /** True while the pack's shell/assets are being served. */
  has(packId: string): boolean;
  /** Declared secrets of the served snapshot; empty when not served. */
  declaredSecrets(packId: string): readonly ModulePackSecretGrant[];
  /**
   * Effective permissions of one module in the served snapshot (M4b+D6),
   * intersected with the current cap when a live provider was supplied
   * (R1), or null when the pack is not served or the module id is
   * unknown. Callers treat null as permission-denied. An empty array is
   * a served module capped to no permissions; it still runs.
   */
  modulePermissions(packId: string, moduleId: string): readonly PackPermission[] | null;
  /**
   * Stops serving a pack immediately (consent revoked, disabled,
   * uninstalled, or replaced). Returns true when it was present.
   */
  revoke(packId: string): boolean;
  /**
   * Starts (or restarts) serving a pack live after grant/enable/import/
   * replace or a per-module cap change (v0.5.0). Only
   * valid+enabled+consented packs are added; the snapshot and token are
   * always fresh, so a previous instance's token stops working. When
   * `grant` is supplied it is authoritative for eligibility, granted
   * permissions and caps; otherwise the pack result's consent metadata
   * and `moduleGrants` (filled by the state controller's list) are used.
   * Returns true when the pack is now served.
   */
  add(pack: ModulePackLoadResult, grant?: ModulePackGrant): boolean;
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
  options: {
    token?: () => string;
    /**
     * Current per-module permission ceiling from the live grants cache
     * (cap when set, otherwise the pack grant; empty without a grant).
     * `modulePermissions()` intersects the snapshot with this at check
     * time (R1): a narrowed cap — from Settings or a hand-edited grants
     * file picked up by a re-read — takes effect immediately, so a
     * failed or pending re-snapshot can never keep serving the old,
     * wider permissions. It can only narrow, never widen the snapshot.
     */
    currentModulePermissions?: (
      packId: string,
      moduleId: string,
    ) => readonly PackPermission[];
  } = {},
): ModulePackRegistry {
  const registry = new Map<string, ModulePackRegistryPack>();
  const tokenFactory = options.token ?? (() => randomBytes(16).toString('hex'));
  const snapshot = (pack: ModulePackLoadResult, grantOverride?: ModulePackGrant): boolean => {
    const manifest: ModulePackManifest | undefined = pack.manifest;
    if (manifest === undefined) return false;
    const grant = grantOverride ?? grants?.[manifest.id];
    const eligible =
      grantOverride !== undefined || grants !== undefined
        ? isModulePackExecutable(pack, grant)
        : pack.status === 'ok' && pack.enabled && pack.consent === 'granted';
    if (!eligible) return false;
    // Without an explicit grant, a consented pack's declaration stands in
    // for the grant (consent means the grant covers the declaration) and
    // caps come from the controller-filled `moduleGrants`.
    const grantedPermissions = grant?.permissions ?? pack.permissions;
    const caps = grant?.modules ?? pack.moduleGrants;
    const files = new Map<string, ModulePackRegistryFile>();
    for (const asset of manifest.assets ?? []) {
      addFile(files, asset);
    }
    const modules = new Map<string, ModulePackRegistryFile>();
    const modulePermissions = new Map<string, readonly PackPermission[]>();
    for (const module of manifest.modules) {
      modulePermissions.set(
        module.id,
        effectiveModulePermissions(manifest, module, grantedPermissions, caps?.[module.id]),
      );
      const entry = addFile(files, module.entry);
      if (entry === null) continue;
      modules.set(module.id, entry);
    }
    registry.set(manifest.id, {
      packId: manifest.id,
      packDir: resolve(packsDir, pack.dirName),
      version: manifest.version,
      token: tokenFactory(),
      modules,
      files,
      secrets: declaredSecretGrants(manifest.secrets),
      modulePermissions,
    });
    return true;
  };
  for (const pack of packs) {
    if (pack.manifest !== undefined && registry.has(pack.manifest.id)) continue;
    snapshot(pack);
  }
  return {
    packs: registry,
    has: (packId) => registry.has(packId),
    declaredSecrets: (packId) => registry.get(packId)?.secrets ?? [],
    modulePermissions: (packId, moduleId) => {
      const snapshot = registry.get(packId)?.modulePermissions.get(moduleId);
      if (snapshot === undefined) return null;
      const current = options.currentModulePermissions?.(packId, moduleId);
      if (current === undefined) return snapshot;
      return snapshot.filter((permission) => current.includes(permission));
    },
    revoke: (packId) => registry.delete(packId),
    add: (pack, grant) => snapshot(pack, grant),
  };
}

export interface ModulePackProtocolRequest {
  readonly url: string;
  readonly method: string;
  /** Lower-cased request headers, when the caller can supply them. */
  readonly headers?: Readonly<Record<string, string>>;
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

/**
 * Base styles for the shell. Theme tokens arrive live from the host via the
 * bridge (`--lm-*` custom properties); the values here are only the dark
 * fallback shown before init. Modules may override everything in `#lm-root`.
 */
const SHELL_BASE_CSS = [
  ':root{color-scheme:dark;',
  '--lm-bg:#303030;--lm-surface:#3d3d3d;--lm-header:#303030;--lm-border:#1d1d1d;',
  '--lm-text:#e6e6e6;--lm-text-dim:#9d9d9d;--lm-highlight:#4772b3;--lm-active:#5680c2;',
  '--lm-danger:#d4524a;--lm-warning:#e0a030;--lm-success:#5aa469;',
  '--lm-font-ui:system-ui,sans-serif;--lm-font-mono:ui-monospace,monospace;',
  '--lm-font-size:13px;--lm-radius:4px}',
  '*{box-sizing:border-box}',
  'html,body{margin:0;padding:0;height:100%}',
  'body{background:var(--lm-bg);color:var(--lm-text);',
  'font-family:var(--lm-font-ui);font-size:var(--lm-font-size)}',
  '#lm-root{height:100%;overflow:auto}',
].join('');

/**
 * Generates the shell document: nonce'd base CSS + SDK, an empty `#lm-root`
 * for the module, and nothing else. The SDK source is a build-time constant;
 * it must never contain a closing script tag.
 */
export function buildModulePackShellHtml(nonce: string, token: string): string {
  if (modulePackSdkSource.includes('</script')) {
    throw new Error('module pack SDK source must not contain </script');
  }
  return [
    '<!doctype html>\n<html><head><meta charset="utf-8">',
    `<meta name="lm-token" content="${token}">`,
    `<style nonce="${nonce}">${SHELL_BASE_CSS}</style>`,
    '</head><body><div id="lm-root"></div>',
    `<script nonce="${nonce}">\n${modulePackSdkSource}\n</script>`,
    '</body></html>\n',
  ].join('');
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
  // Cross-pack reads: CSP host-source matching does not reliably pin custom
  // schemes to one host, so a request referred from another pack's shell or
  // entry is refused here as well. Opaque-origin requests normally carry no
  // Referer, so this rarely fires; it is auxiliary defense behind the token.
  // The host renderer (file://) loading the shell itself is not a pack
  // referer and stays allowed.
  const referer = request.headers?.['referer'];
  if (referer !== undefined && referer.startsWith(PACK_FILES_PREFIX)) {
    const refererHost = referer.slice(PACK_FILES_PREFIX.length).split('/')[0] ?? '';
    if (refererHost !== parsed.host) return errorResponse(403, 'Forbidden');
  }
  const pack = registry.packs.get(parsed.host);
  if (pack === undefined) return errorResponse(404, 'Not Found');

  // Second, token-independent defense: the shell is only ever an iframe
  // navigation, and assets are never documents/frames. Measured on
  // Electron's protocol.handle: Sec-Fetch-Dest is not sent for this custom
  // scheme at all, so a missing header must be allowed; when present, a
  // mismatching destination is refused.
  const fetchDest = request.headers?.['sec-fetch-dest'];
  if (parsed.kind === 'shell') {
    if (fetchDest !== undefined && fetchDest !== 'iframe') {
      return errorResponse(403, 'Forbidden');
    }
    const module = pack.modules.get(parsed.moduleId);
    if (module === undefined) return errorResponse(404, 'Not Found');
    const inspected = await inspectServedFile(pack.packDir, module.file.split('/'));
    // Replaced/revoked while inspecting: never serve the new snapshot's
    // files to a request that started under the old one (v0.5.0).
    if (registry.packs.get(parsed.host) !== pack) return errorResponse(404, 'Not Found');
    if (inspected.kind === 'missing') return errorResponse(404, 'Not Found');
    if (inspected.kind === 'forbidden' || inspected.kind === 'too-large') {
      return errorResponse(403, 'Forbidden');
    }
    const nonce = (options.nonce ?? (() => randomBytes(16).toString('base64')))();
    const html = Buffer.from(buildModulePackShellHtml(nonce, pack.token), 'utf8');
    return {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': String(html.length),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Access-Control-Allow-Origin': '*',
        // Keep the pack host in subresource Referer so cross-pack reads can
        // be refused above; same-origin here means same lmpack host.
        'Referrer-Policy': 'same-origin',
        'Content-Security-Policy': buildModulePackCsp(parsed.host, nonce),
      },
      body: method === 'HEAD' ? null : html,
    };
  }

  if (fetchDest === 'document' || fetchDest === 'iframe' || fetchDest === 'frame') {
    return errorResponse(403, 'Forbidden');
  }
  // Asset URLs carry the pack's per-launch token as the first segment;
  // without it (including another pack guessing the path) nothing is served.
  if (parsed.segments[0] !== pack.token) return errorResponse(404, 'Not Found');
  const relative = parsed.segments.slice(1).join('/');
  const registered = pack.files.get(relative);
  if (registered === undefined) return errorResponse(404, 'Not Found');
  if (registered.file !== relative) return errorResponse(404, 'Not Found');
  const inspected = await inspectServedFile(pack.packDir, parsed.segments.slice(1));
  if (inspected.kind === 'missing') return errorResponse(404, 'Not Found');
  if (inspected.kind === 'forbidden') return errorResponse(403, 'Forbidden');
  if (inspected.kind === 'too-large') return errorResponse(413, 'Payload Too Large');
  let bytes: Buffer;
  try {
    bytes = await readFile(inspected.abs);
  } catch {
    return errorResponse(404, 'Not Found');
  }
  if (registry.packs.get(parsed.host) !== pack) return errorResponse(404, 'Not Found');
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
      'Referrer-Policy': 'same-origin',
    },
    body: method === 'HEAD' ? null : bytes,
  };
}
