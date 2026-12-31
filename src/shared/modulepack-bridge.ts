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

export const MODULEPACK_BRIDGE_PROTOCOL = 1;

/** Hard limits applied to every inbound message before it is acted on. */
export const BRIDGE_MAX_METHOD_LENGTH = 64;
export const BRIDGE_MAX_STRING_LENGTH = 4096;
export const BRIDGE_MAX_LOG_MESSAGE_LENGTH = 1024;
export const BRIDGE_MAX_COMMAND_ID_LENGTH = 128;
export const BRIDGE_MAX_REGISTERED_COMMANDS = 256;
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
  const bad = (id: number | null, detail: string): ParseBridgeMessageResult => ({
    ok: false,
    id,
    code: 'bad-request',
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
    if (!isRecord(raw['params']) || !isBoundedBridgeValue(raw['params'])) {
      return bad(id, 'invalid params');
    }
    message.params = raw['params'];
  }
  if (raw['result'] !== undefined) {
    if (!isBoundedBridgeValue(raw['result'])) return bad(id, 'invalid result');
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
