/**
 * Bridge protocol v1 between the host renderer and a sandboxed module pack
 * iframe (M3b-2). Pure validation only: no DOM, no Electron. The pack side
 * speaks this protocol through the SDK embedded in the `lmpack://` shell;
 * the host side validates every message as untrusted input.
 *
 * Wire format: `{ v: 1, id, kind, method, params?, result?, error? }` over a
 * transferred MessagePort. `id` is a non-negative integer for requests and
 * responses, and `null` for events.
 */

import { isValidSecretId } from './modulepack';
import type {
  ModulePackFileFilter,
  ModulePackFilesRequest,
  ModulePackFoldersRequest,
} from './modulepack-loader';

export const MODULEPACK_BRIDGE_PROTOCOL = 1;

/** Hard limits applied to every inbound message before it is acted on. */
export const BRIDGE_MAX_METHOD_LENGTH = 64;
export const BRIDGE_MAX_STRING_LENGTH = 4096;
export const BRIDGE_MAX_LOG_MESSAGE_LENGTH = 1024;
export const BRIDGE_MAX_COMMAND_ID_LENGTH = 128;
export const BRIDGE_MAX_REGISTERED_COMMANDS = 256;
/** Private storage limits (M3c-2); enforced again in main. */
export const STORAGE_MAX_KEY_LENGTH = 128;
export const STORAGE_MAX_VALUE_BYTES = 256 * 1024;
export const STORAGE_MAX_KEYS_PER_MODULE = 512;
export const STORAGE_MAX_PACK_BYTES = 5 * 1024 * 1024;
/**
 * Write-through budget per pack per trailing minute (enforced in main,
 * excess is `rate-limited`). Writes rewrite the whole pack file, so a
 * write is charged the larger of its value bytes and the pack total
 * after the write. The count (600) stays above the 512-key module
 * quota so filling a module in one burst is possible; the byte budget
 * matches the folders read budget and bounds a max-size pack to about
 * six full rewrites a minute.
 */
export const STORAGE_WRITE_RATE_PER_MINUTE = 600;
export const STORAGE_WRITE_BYTES_PER_MINUTE = 32 * 1024 * 1024;
/** Network fetch limits (M3c-4); enforced again in main. */
export const NETWORK_MAX_BODY_BYTES = 1024 * 1024;
export const NETWORK_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const NETWORK_MAX_HEADERS = 32;
export const NETWORK_MAX_HEADER_NAME_LENGTH = 64;
export const NETWORK_MAX_HEADER_VALUE_LENGTH = 1024;
export const NETWORK_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type NetworkMethod = (typeof NETWORK_METHODS)[number];
/** User-chosen file limits (M3c-5); enforced again in main. */
export const FILES_MAX_TEXT_BYTES = 1024 * 1024;
export const FILES_MAX_FILTERS = 8;
export const FILES_MAX_FILTER_EXTENSIONS = 16;
export const FILES_MAX_FILTER_DESCRIPTION_LENGTH = 64;
export const FILES_MAX_SUGGESTED_NAME_LENGTH = 128;
export const FILES_MAX_HANDLES_PER_PACK = 32;
/** User-chosen folder limits (M4c, read-only); enforced again in main. */
export const FOLDERS_MAX_TEXT_BYTES = 1024 * 1024;
export const FOLDERS_MAX_HANDLES_PER_PACK = 8;
export const FOLDERS_MAX_LIST_ENTRIES = 1000;
export const FOLDERS_MAX_PATH_LENGTH = 512;
export const FOLDERS_MAX_PATH_DEPTH = 16;
export const FOLDERS_MAX_SEGMENT_LENGTH = 255;
/** Text bytes one pack may read through folders per trailing minute. */
export const FOLDERS_READ_BYTES_PER_MINUTE = 32 * 1024 * 1024;
/** Messages per second allowed from one module instance before rate limiting. */
export const BRIDGE_RATE_LIMIT_PER_SECOND = 200;
/** Forwarded keys (`input.keydown`) accepted per second from one instance. */
export const BRIDGE_KEYDOWN_LIMIT_PER_SECOND = 20;
/** Sustained flooding beyond this many messages per second disconnects. */
export const BRIDGE_ABUSE_LIMIT_PER_SECOND = 1000;
/** Host -> iframe request timeout. */
export const BRIDGE_REQUEST_TIMEOUT_MS = 10_000;

export type BridgeErrorCode =
  | 'bad-request'
  | 'unknown-method'
  | 'invalid-params'
  | 'permission-denied'
  | 'rate-limited'
  | 'quota-exceeded'
  | 'write-failed'
  | 'host-not-allowed'
  | 'secret-unavailable'
  | 'network-error'
  | 'invalid-handle'
  | 'path-denied'
  | 'file-error'
  | 'invalid-encoding'
  | 'timeout'
  | 'disposed'
  | 'internal';

export interface BridgeError {
  code: BridgeErrorCode;
  message: string;
}

export type BridgeKind = 'request' | 'response' | 'event';

export interface BridgeMessage {
  v: typeof MODULEPACK_BRIDGE_PROTOCOL;
  id: number | null;
  kind: BridgeKind;
  method: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: BridgeError;
}

/** Methods the iframe may call on the host (requests). */
export const BRIDGE_HOST_METHODS = [
  'commands.register',
  'commands.unregister',
  'settings.get',
  'storage.get',
  'storage.set',
  'storage.remove',
  'storage.keys',
  'network.fetch',
  'secrets.has',
  'files.open',
  'files.save',
  'files.readText',
  'files.writeText',
  'files.release',
  'folders.open',
  'folders.list',
  'folders.readText',
  'folders.release',
  'log.write',
] as const;
export type BridgeHostMethod = (typeof BRIDGE_HOST_METHODS)[number];

/** Events the iframe may send to the host. */
export const BRIDGE_MODULE_EVENTS = [
  'lifecycle.ready',
  'lifecycle.error',
  'input.keydown',
] as const;
export type BridgeModuleEvent = (typeof BRIDGE_MODULE_EVENTS)[number];

/** Events the host sends to the iframe. */
export const BRIDGE_HOST_EVENTS = [
  'command.invoke',
  'settings.changed',
  'lifecycle.visible',
  'lifecycle.dispose',
  'theme.changed',
  'lang.changed',
] as const;
export type BridgeHostEvent = (typeof BRIDGE_HOST_EVENTS)[number];

/** Host -> iframe request used by the watchdog; the SDK always answers it. */
export const BRIDGE_PING_METHOD = 'lifecycle.ping';

export const BRIDGE_LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type BridgeLogLevel = (typeof BRIDGE_LOG_LEVELS)[number];

const METHOD_RE = /^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)*$/;
const COMMAND_ID_RE = /^[A-Za-z][A-Za-z0-9._-]*$/;

export function isValidBridgeCommandId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= BRIDGE_MAX_COMMAND_ID_LENGTH &&
    COMMAND_ID_RE.test(value)
  );
}

const STORAGE_KEY_RE = /^[A-Za-z][A-Za-z0-9._-]*$/;

/** Storage keys use the command-id character set, at most 128 chars. */
export function isValidStorageKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= STORAGE_MAX_KEY_LENGTH &&
    STORAGE_KEY_RE.test(value)
  );
}

const utf8Encoder = new TextEncoder();

/** UTF-8 byte length of the JSON serialization, or null when not JSON-safe. */
export function storageValueBytes(value: unknown): number | null {
  if (!isJsonStorageValue(value, 0)) return null;
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    return null;
  }
  if (text === undefined) return null;
  return utf8Encoder.encode(text).length;
}

/**
 * JSON-only value check for private storage: no undefined/functions/symbols/
 * bigint, no non-finite numbers, no cycles (depth cap), plain objects only.
 * Unlike isBoundedBridgeValue this allows one large string, bounded by the
 * serialized-size cap the caller checks with storageValueBytes.
 */
export function isJsonStorageValue(value: unknown, depth = 0): boolean {
  if (depth > 32) return false;
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return true; // size capped via serialized bytes
  if (Array.isArray(value)) {
    return value.every((item) => isJsonStorageValue(item, depth + 1));
  }
  if (isRecord(value)) {
    return Object.entries(value).every(
      ([key, item]) => key.length <= 256 && isJsonStorageValue(item, depth + 1),
    );
  }
  return false;
}

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

const NETWORK_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const NETWORK_HEADER_DENYLIST = new Set([
  'host',
  'cookie',
  'origin',
  'referer',
  'content-length',
  'transfer-encoding',
  'upgrade',
  'connection',
  'accept-encoding',
  'expect',
  'te',
  'trailer',
  'keep-alive',
  // Set by main, never by pack code.
  'user-agent',
]);

/** Secret injection request (M4a-2): main adds `prefix + value` as `header`. */
export interface NetworkFetchAuth {
  /** Declared secret id; the value itself never crosses the bridge. */
  secret: string;
  header: string;
  /** Printable ASCII, at most 32 chars (for example `Bearer `). */
  prefix?: string;
}

export const NETWORK_AUTH_PREFIX_MAX_LENGTH = 32;

export interface ValidatedNetworkFetchRequest {
  url: string;
  method?: NetworkMethod;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  auth?: NetworkFetchAuth;
}

/** Same header-name rules for pack headers and the injection header. */
export function isValidNetworkHeaderName(name: unknown): name is string {
  if (typeof name !== 'string') return false;
  const lower = name.toLowerCase();
  return (
    name.length > 0 &&
    name.length <= NETWORK_MAX_HEADER_NAME_LENGTH &&
    NETWORK_HEADER_NAME_RE.test(name) &&
    !NETWORK_HEADER_DENYLIST.has(lower) &&
    !lower.startsWith('proxy-') &&
    !lower.startsWith('sec-')
  );
}

/**
 * Strict `network.fetch` params validation, shared by the bridge, the IPC
 * boundary and main. The body may be up to 1 MiB of UTF-8, far beyond the
 * generic bridge string bound, so this method has its own size rules.
 * Returns a clean copy, or null when anything is off.
 */
export function validateNetworkFetchRequest(
  value: unknown,
): ValidatedNetworkFetchRequest | null {
  if (!isRecord(value)) return null;
  const allowed = new Set(['url', 'method', 'headers', 'body', 'timeoutMs', 'auth']);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) return null;
  }
  const url = value['url'];
  if (typeof url !== 'string' || url.length === 0 || url.length > 4096) return null;
  const result: ValidatedNetworkFetchRequest = { url };
  const method = value['method'];
  if (method !== undefined) {
    if (typeof method !== 'string' || !(NETWORK_METHODS as readonly string[]).includes(method)) {
      return null;
    }
    result.method = method as NetworkMethod;
  }
  const headers = value['headers'];
  if (headers !== undefined) {
    if (!isRecord(headers)) return null;
    const entries = Object.entries(headers);
    if (entries.length > NETWORK_MAX_HEADERS) return null;
    const clean: Record<string, string> = {};
    const seen = new Set<string>();
    for (const [name, headerValue] of entries) {
      const lower = name.toLowerCase();
      if (
        !isValidNetworkHeaderName(name) ||
        seen.has(lower) ||
        typeof headerValue !== 'string' ||
        headerValue.length > NETWORK_MAX_HEADER_VALUE_LENGTH ||
        hasControlCharacter(headerValue)
      ) {
        return null;
      }
      seen.add(lower);
      clean[name] = headerValue;
    }
    result.headers = clean;
  }
  const body = value['body'];
  if (body !== undefined) {
    if (typeof body !== 'string') return null;
    if (result.method === 'GET' || result.method === 'HEAD' || result.method === undefined) {
      return null;
    }
    if (new TextEncoder().encode(body).length > NETWORK_MAX_BODY_BYTES) return null;
    result.body = body;
  }
  const timeoutMs = value['timeoutMs'];
  if (timeoutMs !== undefined) {
    if (
      typeof timeoutMs !== 'number' ||
      !Number.isInteger(timeoutMs) ||
      timeoutMs < 1000 ||
      timeoutMs > 60_000
    ) {
      return null;
    }
    result.timeoutMs = timeoutMs;
  }
  const auth = value['auth'];
  if (auth !== undefined) {
    if (!isRecord(auth)) return null;
    const keys = Object.keys(auth);
    // Exact field set: secret and header are required, prefix optional.
    if (
      !keys.every((key) => key === 'secret' || key === 'header' || key === 'prefix') ||
      !('secret' in auth) ||
      !('header' in auth)
    ) {
      return null;
    }
    if (!isValidSecretId(auth['secret'])) return null;
    if (!isValidNetworkHeaderName(auth['header'])) return null;
    const prefix = auth['prefix'];
    if (
      prefix !== undefined &&
      (typeof prefix !== 'string' ||
        prefix.length > NETWORK_AUTH_PREFIX_MAX_LENGTH ||
        !/^[\x20-\x7e]*$/.test(prefix))
    ) {
      return null;
    }
    // The injected header must not collide with a pack-supplied one
    // (case-insensitive): which value would win must never be ambiguous.
    const headerLower = (auth['header'] as string).toLowerCase();
    if (
      result.headers !== undefined &&
      Object.keys(result.headers).some((name) => name.toLowerCase() === headerLower)
    ) {
      return null;
    }
    result.auth = {
      secret: auth['secret'],
      header: auth['header'],
      ...(prefix === undefined ? {} : { prefix }),
    };
  }
  return result;
}

const FILE_HANDLE_RE = /^fh_[A-Za-z0-9_-]{22}$/;

/** Opaque file handle issued by main (`fh_` + base64url of 16 random bytes). */
export function isValidFileHandle(value: unknown): value is string {
  return typeof value === 'string' && FILE_HANDLE_RE.test(value);
}

const FILE_EXTENSION_RE = /^[a-z0-9]{1,16}$/;

/**
 * Strict `accept` filter validation shared by the bridge, IPC and main.
 * Extensions carry no dot and no `*`: a pack can narrow the dialog, never
 * widen it to "all files" by declaration. Returns a clean copy or null.
 */
export function validateFileAccept(value: unknown): ModulePackFileFilter[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > FILES_MAX_FILTERS) {
    return null;
  }
  const filters: ModulePackFileFilter[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return null;
    const keys = Object.keys(entry).sort().join(',');
    if (keys !== 'description,extensions') return null;
    const description = entry['description'];
    const extensions = entry['extensions'];
    if (
      typeof description !== 'string' ||
      description.length === 0 ||
      description.length > FILES_MAX_FILTER_DESCRIPTION_LENGTH ||
      hasControlCharacter(description) ||
      !Array.isArray(extensions) ||
      extensions.length === 0 ||
      extensions.length > FILES_MAX_FILTER_EXTENSIONS ||
      !extensions.every(
        (extension) => typeof extension === 'string' && FILE_EXTENSION_RE.test(extension),
      )
    ) {
      return null;
    }
    filters.push({ description, extensions: [...(extensions as string[])] });
  }
  return filters;
}

const WINDOWS_RESERVED_FILE_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  ...Array.from({ length: 9 }, (_, i) => `COM${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `LPT${i + 1}`),
]);

/**
 * A suggested save name is a bare file name, never a path. Anything that
 * could escape the dialog's folder choice, address an alternate data
 * stream, or hit a Windows reserved device name is rejected outright
 * (never silently rewritten).
 */
export function isValidSuggestedFileName(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false;
  if (value.length > FILES_MAX_SUGGESTED_NAME_LENGTH) return false;
  if (/[/\\:]/.test(value) || hasControlCharacter(value)) return false;
  if (value.endsWith('.') || value.endsWith(' ')) return false;
  const base = value.split('.')[0] ?? '';
  if (WINDOWS_RESERVED_FILE_NAMES.has(base.toUpperCase())) return false;
  return true;
}

function isHandleField(value: unknown): value is string {
  // Shape only; whether the handle exists and belongs to the caller is
  // main's `invalid-handle` decision, so malformed strings pass through.
  return typeof value === 'string' && value.length > 0 && value.length <= 128;
}

/**
 * Exact-field validation of one files request, shared by the bridge
 * (pack params, `allowDialogTitle: false` — pack code never sets the
 * dialog title), the IPC boundary and main (`allowDialogTitle: true`,
 * title built by the host renderer). The writeText size cap is checked by
 * callers so it can report `quota-exceeded` instead of `invalid-params`.
 */
export function validateFilesRequest(
  value: unknown,
  allowDialogTitle: boolean,
): ModulePackFilesRequest | null {
  if (!isRecord(value)) return null;
  const keys = new Set(Object.keys(value));
  const exact = (allowed: string[], required: string[]): boolean =>
    required.every((key) => keys.has(key)) &&
    [...keys].every((key) => allowed.includes(key));
  const dialogTitle = value['dialogTitle'];
  if (
    dialogTitle !== undefined &&
    (!allowDialogTitle || typeof dialogTitle !== 'string' || dialogTitle.length > 512)
  ) {
    return null;
  }
  const title = dialogTitle === undefined ? {} : { dialogTitle: dialogTitle as string };
  switch (value['op']) {
    case 'open': {
      if (!exact(['op', 'accept', 'dialogTitle'], ['op'])) return null;
      if (value['accept'] === undefined) return { op: 'open', ...title };
      const accept = validateFileAccept(value['accept']);
      return accept === null ? null : { op: 'open', accept, ...title };
    }
    case 'save': {
      if (!exact(['op', 'suggestedName', 'accept', 'dialogTitle'], ['op'])) return null;
      const suggestedName = value['suggestedName'];
      if (suggestedName !== undefined && !isValidSuggestedFileName(suggestedName)) return null;
      const name = suggestedName === undefined ? {} : { suggestedName };
      if (value['accept'] === undefined) return { op: 'save', ...name, ...title };
      const accept = validateFileAccept(value['accept']);
      return accept === null ? null : { op: 'save', ...name, accept, ...title };
    }
    case 'readText':
    case 'release': {
      if (!exact(['op', 'handle'], ['op', 'handle']) || !isHandleField(value['handle'])) {
        return null;
      }
      return { op: value['op'], handle: value['handle'] };
    }
    case 'writeText': {
      if (
        !exact(['op', 'handle', 'text'], ['op', 'handle', 'text']) ||
        !isHandleField(value['handle']) ||
        typeof value['text'] !== 'string'
      ) {
        return null;
      }
      return { op: 'writeText', handle: value['handle'], text: value['text'] };
    }
    default:
      return null;
  }
}

/** Bridge method -> files op, for pack-supplied params (no `op` field). */
export const FILES_BRIDGE_OPS = {
  'files.open': 'open',
  'files.save': 'save',
  'files.readText': 'readText',
  'files.writeText': 'writeText',
  'files.release': 'release',
} as const;

const FOLDER_HANDLE_RE = /^fd_[A-Za-z0-9_-]{22}$/;

/** Opaque folder handle issued by main (`fd_` + base64url of 16 random bytes). */
export function isValidFolderHandle(value: unknown): value is string {
  return typeof value === 'string' && FOLDER_HANDLE_RE.test(value);
}

/**
 * A relative path inside a chosen folder (M4c): `/`-separated segments,
 * never absolute and never escaping. Each segment rejects `.`/`..`/empty,
 * `:` (drive/ADS), `\`, control characters, Windows reserved device names
 * and a trailing dot/space (which Windows would silently trim, addressing
 * a different entry than the pack named). Rejected outright, never
 * rewritten. `allowEmpty` is for `list`, where empty means the root.
 */
export function isValidFolderRelativePath(value: unknown, allowEmpty: boolean): value is string {
  if (typeof value !== 'string') return false;
  if (value.length === 0) return allowEmpty;
  if (value.length > FOLDERS_MAX_PATH_LENGTH) return false;
  const segments = value.split('/');
  if (segments.length > FOLDERS_MAX_PATH_DEPTH) return false;
  for (const segment of segments) {
    if (
      segment.length === 0 ||
      segment.length > FOLDERS_MAX_SEGMENT_LENGTH ||
      segment === '.' ||
      segment === '..' ||
      /[\\:]/.test(segment) ||
      hasControlCharacter(segment) ||
      segment.endsWith('.') ||
      segment.endsWith(' ')
    ) {
      return false;
    }
    const base = segment.split('.')[0] ?? '';
    if (WINDOWS_RESERVED_FILE_NAMES.has(base.toUpperCase())) return false;
  }
  return true;
}

/**
 * Exact-field validation of one folders request, shared by the bridge
 * (pack params, `allowDialogTitle: false`), the IPC boundary and main
 * (`allowDialogTitle: true`, title built by the host renderer). A pack
 * can never supply an absolute path: `open` has no path field at all and
 * `list`/`readText` paths must pass isValidFolderRelativePath.
 */
export function validateFoldersRequest(
  value: unknown,
  allowDialogTitle: boolean,
): ModulePackFoldersRequest | null {
  if (!isRecord(value)) return null;
  const keys = new Set(Object.keys(value));
  const exact = (allowed: string[], required: string[]): boolean =>
    required.every((key) => keys.has(key)) && [...keys].every((key) => allowed.includes(key));
  const dialogTitle = value['dialogTitle'];
  if (
    dialogTitle !== undefined &&
    (!allowDialogTitle || typeof dialogTitle !== 'string' || dialogTitle.length > 512)
  ) {
    return null;
  }
  const title = dialogTitle === undefined ? {} : { dialogTitle: dialogTitle as string };
  switch (value['op']) {
    case 'open': {
      if (!exact(['op', 'dialogTitle'], ['op'])) return null;
      return { op: 'open', ...title };
    }
    case 'list': {
      if (!exact(['op', 'handle', 'path'], ['op', 'handle'])) return null;
      if (!isValidFolderHandle(value['handle'])) return null;
      const path = value['path'];
      if (path === undefined) return { op: 'list', handle: value['handle'] };
      if (!isValidFolderRelativePath(path, true)) return null;
      return { op: 'list', handle: value['handle'], path };
    }
    case 'readText': {
      if (!exact(['op', 'handle', 'path'], ['op', 'handle', 'path'])) return null;
      if (!isValidFolderHandle(value['handle'])) return null;
      if (!isValidFolderRelativePath(value['path'], false)) return null;
      return { op: 'readText', handle: value['handle'], path: value['path'] };
    }
    case 'release': {
      if (!exact(['op', 'handle'], ['op', 'handle']) || !isValidFolderHandle(value['handle'])) {
        return null;
      }
      return { op: 'release', handle: value['handle'] };
    }
    default:
      return null;
  }
}

/** Bridge method -> folders op, for pack-supplied params (no `op` field). */
export const FOLDERS_BRIDGE_OPS = {
  'folders.open': 'open',
  'folders.list': 'list',
  'folders.readText': 'readText',
  'folders.release': 'release',
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Bounds the size of an arbitrary JSON-ish value coming from the iframe so a
 * hostile module cannot make the host walk an unbounded structure. Depth,
 * key count, array length and string length are all capped.
 */
export function isBoundedBridgeValue(value: unknown, depth = 0): boolean {
  if (depth > 6) return false;
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return value.length <= BRIDGE_MAX_STRING_LENGTH;
  if (Array.isArray(value)) {
    return value.length <= 256 && value.every((item) => isBoundedBridgeValue(item, depth + 1));
  }
  if (isRecord(value)) {
    const keys = Object.keys(value);
    return (
      keys.length <= 256 &&
      keys.every((key) => key.length <= 256 && isBoundedBridgeValue(value[key], depth + 1))
    );
  }
  return false;
}

export type ParseBridgeMessageResult =
  | { ok: true; message: BridgeMessage }
  | { ok: false; id: number | null; code: BridgeErrorCode; detail: string };

/**
 * Parses and shape-validates one inbound envelope. Unknown fields are
 * rejected so the protocol cannot silently grow unreviewed surface.
 */
export function parseBridgeMessage(raw: unknown): ParseBridgeMessageResult {
  const bad = (
    id: number | null,
    detail: string,
    code: BridgeErrorCode = 'bad-request',
  ): ParseBridgeMessageResult => ({
    ok: false,
    id,
    code,
    detail,
  });
  if (!isRecord(raw)) return bad(null, 'message must be an object');
  const rawId = raw['id'];
  const id = typeof rawId === 'number' && Number.isSafeInteger(rawId) && rawId >= 0 ? rawId : null;
  const allowed = new Set(['v', 'id', 'kind', 'method', 'params', 'result', 'error']);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) return bad(id, `unknown field: ${key}`);
  }
  if (raw['v'] !== MODULEPACK_BRIDGE_PROTOCOL) return bad(id, 'unsupported protocol version');
  const kind = raw['kind'];
  if (kind !== 'request' && kind !== 'response' && kind !== 'event') {
    return bad(id, 'invalid kind');
  }
  if (kind === 'event') {
    if (rawId !== null) return bad(null, 'event id must be null');
  } else if (id === null) {
    return bad(null, 'request/response id must be a non-negative integer');
  }
  const method = raw['method'];
  if (
    typeof method !== 'string' ||
    method.length === 0 ||
    method.length > BRIDGE_MAX_METHOD_LENGTH ||
    !METHOD_RE.test(method)
  ) {
    return bad(id, 'invalid method');
  }
  const message: BridgeMessage = {
    v: MODULEPACK_BRIDGE_PROTOCOL,
    id: kind === 'event' ? null : id,
    kind,
    method,
  };
  if (raw['params'] !== undefined) {
    // storage.set carries one JSON value up to 256 KiB serialized, far beyond
    // the generic bridge bounds; validate it with the storage rules instead.
    // The host core and main re-check key, shape and quota before persisting.
    const filesOp =
      kind === 'request'
        ? FILES_BRIDGE_OPS[method as keyof typeof FILES_BRIDGE_OPS]
        : undefined;
    const foldersOp =
      kind === 'request'
        ? FOLDERS_BRIDGE_OPS[method as keyof typeof FOLDERS_BRIDGE_OPS]
        : undefined;
    const paramsOk =
      filesOp !== undefined
        ? isRecord(raw['params']) &&
          !('op' in raw['params']) &&
          validateFilesRequest({ ...raw['params'], op: filesOp }, false) !== null
        : foldersOp !== undefined
        ? isRecord(raw['params']) &&
          !('op' in raw['params']) &&
          validateFoldersRequest({ ...raw['params'], op: foldersOp }, false) !== null
        : method === 'network.fetch' && kind === 'request'
        ? validateNetworkFetchRequest(raw['params']) !== null
        : method === 'storage.set' && kind === 'request'
        ? isRecord(raw['params']) &&
          Object.keys(raw['params']).every((key) => key === 'key' || key === 'value') &&
          isValidStorageKey(raw['params']['key']) &&
          'value' in raw['params'] &&
          (storageValueBytes(raw['params']['value']) ?? Infinity) <= STORAGE_MAX_VALUE_BYTES
        : isRecord(raw['params']) && isBoundedBridgeValue(raw['params']);
    if (!paramsOk) {
      const oversized =
        method === 'storage.set' &&
        kind === 'request' &&
        isRecord(raw['params']) &&
        'value' in raw['params'] &&
        (storageValueBytes(raw['params']['value']) ?? 0) > STORAGE_MAX_VALUE_BYTES;
      if (oversized) return bad(id, 'storage value exceeds 256 KiB', 'quota-exceeded');
      return bad(
        id,
        'invalid params',
        method.startsWith('storage.') ||
          method.startsWith('files.') ||
          method.startsWith('folders.') ||
          method.startsWith('secrets.') ||
          method === 'network.fetch'
          ? 'invalid-params'
          : 'bad-request',
      );
    }
    if (
      method === 'files.writeText' &&
      kind === 'request' &&
      isRecord(raw['params']) &&
      typeof raw['params']['text'] === 'string' &&
      new TextEncoder().encode(raw['params']['text']).length > FILES_MAX_TEXT_BYTES
    ) {
      return bad(id, 'file text exceeds 1 MiB', 'quota-exceeded');
    }
    message.params = raw['params'] as Record<string, unknown>;
  }
  if (raw['result'] !== undefined) {
    // A network.fetch response body may be up to 2 MiB; it gets its own bound
    // instead of the generic bridge value limits.
    const resultOk =
      method === 'folders.list'
        ? // A listing carries up to 1000 entries, beyond the generic array
          // bound; each entry gets its exact shape instead.
          Array.isArray(raw['result']) &&
          raw['result'].length <= FOLDERS_MAX_LIST_ENTRIES &&
          raw['result'].every(
            (entry) =>
              isRecord(entry) &&
              (Object.keys(entry).sort().join(',') === 'kind,name' ||
                Object.keys(entry).sort().join(',') === 'kind,name,size') &&
              typeof entry['name'] === 'string' &&
              entry['name'].length > 0 &&
              entry['name'].length <= FOLDERS_MAX_SEGMENT_LENGTH &&
              (entry['kind'] === 'file' || entry['kind'] === 'dir') &&
              (entry['size'] === undefined ||
                (entry['kind'] === 'file' &&
                  typeof entry['size'] === 'number' &&
                  Number.isSafeInteger(entry['size']) &&
                  (entry['size'] as number) >= 0)),
          )
        : method === 'files.readText' || method === 'folders.readText'
          ? // A readText result carries up to 1 MiB of text, far beyond the
            // generic bridge string bound; it gets its own exact shape.
            isRecord(raw['result']) &&
            Object.keys(raw['result']).sort().join(',') === 'size,text' &&
            typeof raw['result']['text'] === 'string' &&
            new TextEncoder().encode(raw['result']['text']).length <= FILES_MAX_TEXT_BYTES &&
            typeof raw['result']['size'] === 'number' &&
            Number.isSafeInteger(raw['result']['size']) &&
            (raw['result']['size'] as number) >= 0
          : method === 'network.fetch'
            ? isRecord(raw['result']) &&
              typeof raw['result']['status'] === 'number' &&
              typeof raw['result']['body'] === 'string' &&
              new TextEncoder().encode(raw['result']['body']).length <=
                NETWORK_MAX_RESPONSE_BYTES &&
              isBoundedBridgeValue({ ...raw['result'], body: '' })
            : isBoundedBridgeValue(raw['result']);
    if (!resultOk) return bad(id, 'invalid result');
    message.result = raw['result'];
  }
  if (raw['error'] !== undefined) {
    const error = raw['error'];
    if (
      !isRecord(error) ||
      typeof error['code'] !== 'string' ||
      error['code'].length > 64 ||
      typeof error['message'] !== 'string' ||
      error['message'].length > BRIDGE_MAX_STRING_LENGTH
    ) {
      return bad(id, 'invalid error');
    }
    message.error = {
      code: error['code'] as BridgeErrorCode,
      message: error['message'],
    };
  }
  if (kind === 'response' && message.error === undefined && raw['result'] === undefined) {
    // A response with neither result nor error is still well-formed (void).
    message.result = null;
  }
  return { ok: true, message };
}

export function bridgeResponse(id: number, method: string, result: unknown): BridgeMessage {
  return { v: MODULEPACK_BRIDGE_PROTOCOL, id, kind: 'response', method, result };
}

export function bridgeErrorResponse(
  id: number,
  method: string,
  code: BridgeErrorCode,
  message: string,
): BridgeMessage {
  return {
    v: MODULEPACK_BRIDGE_PROTOCOL,
    id,
    kind: 'response',
    method,
    error: { code, message },
  };
}

export function bridgeEvent(
  method: BridgeHostEvent | BridgeModuleEvent,
  params: Record<string, unknown>,
): BridgeMessage {
  return { v: MODULEPACK_BRIDGE_PROTOCOL, id: null, kind: 'event', method, params };
}

/** Host-side command id for a manifest keymap entry (`module:<storedId>:<command>`). */
export function moduleHostCommandId(storedEditorId: string, command: string): string {
  return `module:${storedEditorId}:${command}`;
}
