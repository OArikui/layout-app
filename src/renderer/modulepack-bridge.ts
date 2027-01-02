/**
 * Host side of bridge protocol v1 (M3b-2), separated from the DOM layer so
 * validation, permissions, rate limiting and timeouts are unit-testable.
 * Every inbound message is untrusted: the iframe runs pack code.
 */
import {
  BRIDGE_ABUSE_LIMIT_PER_SECOND,
  BRIDGE_HOST_METHODS,
  BRIDGE_KEYDOWN_LIMIT_PER_SECOND,
  BRIDGE_LOG_LEVELS,
  BRIDGE_MAX_LOG_MESSAGE_LENGTH,
  BRIDGE_MAX_REGISTERED_COMMANDS,
  BRIDGE_MODULE_EVENTS,
  BRIDGE_PING_METHOD,
  BRIDGE_RATE_LIMIT_PER_SECOND,
  BRIDGE_REQUEST_TIMEOUT_MS,
  bridgeErrorResponse,
  bridgeEvent,
  bridgeResponse,
  isValidBridgeCommandId,
  isValidStorageKey,
  parseBridgeMessage,
  storageValueBytes,
  validateFilesRequest,
  validateFoldersRequest,
  validateNetworkFetchRequest,
  FILES_BRIDGE_OPS,
  FOLDERS_BRIDGE_OPS,
  FILES_MAX_TEXT_BYTES,
  STORAGE_MAX_VALUE_BYTES,
} from '../shared/modulepack-bridge';
import type {
  BridgeErrorCode,
  BridgeHostEvent,
  BridgeLogLevel,
  BridgeMessage,
} from '../shared/modulepack-bridge';
import { isValidSecretId } from '../shared/modulepack';
import type { PackPermission } from '../shared/modulepack';
import type {
  ModulePackFilesRequest,
  ModulePackFilesResult,
  ModulePackFoldersRequest,
  ModulePackFoldersResult,
  ModulePackNetworkFetchRequest,
  ModulePackNetworkFetchResult,
  ModulePackSecretHasResult,
  ModulePackStorageRequest,
  ModulePackStorageResult,
} from '../shared/modulepack-loader';

export interface ModulePackBridgeOptions {
  /**
   * Effective permissions of this module instance (M4b): module declaration
   * (or pack declaration when omitted) ∩ granted, computed by the caller.
   * Main re-checks the live grant and the module declaration regardless.
   */
  permissions: readonly PackPermission[];
  /** Current values of this module's own settings (read-only snapshot). */
  settingsValues: () => Record<string, unknown>;
  /** Forwards one private-storage operation to main (permission re-checked there). */
  storage: (request: ModulePackStorageRequest) => Promise<ModulePackStorageResult>;
  /** Forwards one network.fetch to main (grant/hosts re-checked there). */
  networkFetch: (
    request: ModulePackNetworkFetchRequest,
  ) => Promise<ModulePackNetworkFetchResult>;
  /** Forwards one files operation to main (grant/handles re-checked there). */
  files: (request: ModulePackFilesRequest) => Promise<ModulePackFilesResult>;
  /** Forwards one folders operation to main (grant/handles re-checked there). */
  folders?: (request: ModulePackFoldersRequest) => Promise<ModulePackFoldersResult>;
  /** Secret presence check forwarded to main (grant/declared re-checked there). */
  secretsHas: (secretId: string) => Promise<ModulePackSecretHasResult>;
  /**
   * Whether this module instance is currently visible. A hidden module
   * must not pop a native file dialog (M3c-5).
   */
  isVisible?: () => boolean;
  /** Whether the host window has focus; same dialog rule as visibility. */
  isWindowFocused?: () => boolean;
  /**
   * Host-built dialog title from the manifest name and locale. Pack code
   * has no way to set it.
   */
  fileDialogTitle?: (op: 'open' | 'save') => string;
  /** Host-built folder dialog title; same rule as `fileDialogTitle`. */
  folderDialogTitle?: () => string;
  /** Sink for `log.write`; already length/rate limited by the core. */
  onLog: (level: BridgeLogLevel, message: string) => void;
  /** Module -> host events (`lifecycle.ready`, `input.keydown`, ...). */
  onEvent: (method: string, params: Record<string, unknown>) => void;
  /** Called once when flooding forces a disconnect. */
  onAbuse: () => void;
  /** Injectable clock for deterministic rate-limit tests. */
  now?: () => number;
  /** Injectable timers for deterministic timeout tests. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error & { code: BridgeErrorCode }) => void;
  timer: unknown;
}

function bridgeError(code: BridgeErrorCode, message: string): Error & { code: BridgeErrorCode } {
  const error = new Error(message) as Error & { code: BridgeErrorCode };
  error.code = code;
  return error;
}

export class ModulePackBridgeCore {
  private readonly options: ModulePackBridgeOptions;
  private readonly registered = new Set<string>();
  private readonly pending = new Map<number, PendingRequest>();
  private nextRequestId = 1;
  private messageTimes: number[] = [];
  private keydownTimes: number[] = [];
  private ready = false;
  private disposed = false;
  private abuseNotified = false;

  constructor(options: ModulePackBridgeOptions) {
    this.options = options;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  /** Local command ids the module has registered through the bridge. */
  registeredCommands(): ReadonlySet<string> {
    return this.registered;
  }

  hasCommand(command: string): boolean {
    return this.registered.has(command);
  }

  /**
   * Handles one inbound message. Returns the response to post back, or null
   * for events/responses (and after dispose/abuse, when nothing is answered).
   */
  handleMessage(raw: unknown): BridgeMessage | Promise<BridgeMessage> | null {
    if (this.disposed) return null;
    // Flood check first: while flooding, do not spend time parsing.
    const rate = this.checkRate();
    if (rate === 'abuse') {
      this.disconnectForAbuse();
      return null;
    }
    const parsed = parseBridgeMessage(raw);
    if (!parsed.ok) {
      if (parsed.id === null) return null;
      return bridgeErrorResponse(parsed.id, 'unknown', parsed.code, parsed.detail);
    }
    const message = parsed.message;
    if (rate === 'limited') {
      if (message.kind === 'request' && message.id !== null) {
        return bridgeErrorResponse(message.id, message.method, 'rate-limited', 'too many messages');
      }
      return null;
    }
    if (message.kind === 'response') {
      this.settleResponse(message);
      return null;
    }
    if (message.kind === 'event') {
      if ((BRIDGE_MODULE_EVENTS as readonly string[]).includes(message.method)) {
        if (message.method === 'lifecycle.ready') this.ready = true;
        if (message.method === 'input.keydown' && !this.acceptKeydown(message.params ?? {})) {
          return null;
        }
        this.options.onEvent(message.method, message.params ?? {});
      }
      return null;
    }
    // request
    const id = message.id ?? 0;
    const respond = (result: unknown): BridgeMessage =>
      bridgeResponse(id, message.method, result);
    const fail = (error: unknown): BridgeMessage => {
      const code =
        error instanceof Error && 'code' in error
          ? (error as Error & { code: BridgeErrorCode }).code
          : 'internal';
      const text = error instanceof Error ? error.message : String(error);
      return bridgeErrorResponse(id, message.method, code, text.slice(0, 512));
    };
    try {
      const result = this.dispatch(message.method, message.params ?? {});
      return result instanceof Promise ? result.then(respond, fail) : respond(result);
    } catch (error) {
      return fail(error);
    }
  }

  /**
   * Forwarded keys are untrusted (pack code can forge bridge messages):
   * only after lifecycle.ready, only Ctrl/Alt/Meta chords or F1-F24, and at
   * most BRIDGE_KEYDOWN_LIMIT_PER_SECOND. Excess/invalid keys are dropped.
   */
  private acceptKeydown(params: Record<string, unknown>): boolean {
    if (!this.ready) return false;
    const code = params['code'];
    const key = params['key'];
    if (typeof code !== 'string' || code.length === 0 || code.length > 32) return false;
    if (typeof key !== 'string' || key.length === 0 || key.length > 32) return false;
    const modified =
      params['ctrlKey'] === true || params['altKey'] === true || params['metaKey'] === true;
    if (!modified && !/^F(?:[1-9]|1\d|2[0-4])$/.test(code)) return false;
    const now = (this.options.now ?? Date.now)();
    const cutoff = now - 1000;
    this.keydownTimes = this.keydownTimes.filter((time) => time > cutoff);
    if (this.keydownTimes.length >= BRIDGE_KEYDOWN_LIMIT_PER_SECOND) return false;
    this.keydownTimes.push(now);
    return true;
  }

  private dispatch(method: string, params: Record<string, unknown>): unknown | Promise<unknown> {
    if (!(BRIDGE_HOST_METHODS as readonly string[]).includes(method)) {
      throw bridgeError('unknown-method', `unknown method: ${method}`);
    }
    switch (method) {
      case 'commands.register': {
        this.requirePermission('commands');
        const id = params['id'];
        if (!isValidBridgeCommandId(id) || Object.keys(params).length !== 1) {
          throw bridgeError('invalid-params', 'commands.register expects { id }');
        }
        if (!this.registered.has(id) && this.registered.size >= BRIDGE_MAX_REGISTERED_COMMANDS) {
          throw bridgeError('invalid-params', 'too many registered commands');
        }
        this.registered.add(id);
        return null;
      }
      case 'commands.unregister': {
        this.requirePermission('commands');
        const id = params['id'];
        if (!isValidBridgeCommandId(id) || Object.keys(params).length !== 1) {
          throw bridgeError('invalid-params', 'commands.unregister expects { id }');
        }
        this.registered.delete(id);
        return null;
      }
      case 'settings.get': {
        this.requirePermission('settings');
        if (Object.keys(params).length !== 0) {
          throw bridgeError('invalid-params', 'settings.get expects no params');
        }
        return this.options.settingsValues();
      }
      case 'storage.get':
      case 'storage.remove': {
        this.requirePermission('storage');
        const key = params['key'];
        if (!isValidStorageKey(key) || Object.keys(params).length !== 1) {
          throw bridgeError('invalid-params', `${method} expects { key }`);
        }
        return this.storageResult({ op: method === 'storage.get' ? 'get' : 'remove', key });
      }
      case 'storage.set': {
        this.requirePermission('storage');
        const key = params['key'];
        if (!isValidStorageKey(key) || Object.keys(params).length !== 2 || !('value' in params)) {
          throw bridgeError('invalid-params', 'storage.set expects { key, value }');
        }
        const bytes = storageValueBytes(params['value']);
        if (bytes === null) {
          throw bridgeError('invalid-params', 'storage.set value must be a JSON value');
        }
        if (bytes > STORAGE_MAX_VALUE_BYTES) {
          throw bridgeError('quota-exceeded', 'storage value exceeds 256 KiB');
        }
        return this.storageResult({ op: 'set', key, value: params['value'] });
      }
      case 'storage.keys': {
        this.requirePermission('storage');
        if (Object.keys(params).length !== 0) {
          throw bridgeError('invalid-params', 'storage.keys expects no params');
        }
        return this.storageResult({ op: 'keys' });
      }
      case 'network.fetch': {
        this.requirePermission('network');
        const request = validateNetworkFetchRequest(params);
        if (request === null) {
          throw bridgeError('invalid-params', 'network.fetch params are invalid');
        }
        // Injection additionally needs the `secrets` permission; main
        // re-checks the live grant, declaration and host regardless.
        if (request.auth !== undefined) this.requirePermission('secrets');
        return this.networkResult(request);
      }
      case 'secrets.has': {
        this.requirePermission('secrets');
        const id = params['id'];
        if (!isValidSecretId(id) || Object.keys(params).length !== 1) {
          throw bridgeError('invalid-params', 'secrets.has expects { id }');
        }
        return this.secretsHasResult(id);
      }
      case 'files.open':
      case 'files.save':
      case 'files.readText':
      case 'files.writeText':
      case 'files.release': {
        this.requirePermission('files');
        const op = FILES_BRIDGE_OPS[method];
        if ('op' in params || 'dialogTitle' in params) {
          throw bridgeError('invalid-params', `${method} params are invalid`);
        }
        const request = validateFilesRequest({ ...params, op }, false);
        if (request === null) {
          throw bridgeError('invalid-params', `${method} params are invalid`);
        }
        if (
          request.op === 'writeText' &&
          new TextEncoder().encode(request.text).length > FILES_MAX_TEXT_BYTES
        ) {
          throw bridgeError('quota-exceeded', 'file text exceeds 1 MiB');
        }
        if (request.op === 'open' || request.op === 'save') {
          // A native dialog from a hidden module or an unfocused window
          // would appear out of nowhere; refuse before it reaches main.
          const visible = this.options.isVisible?.() ?? true;
          const focused = this.options.isWindowFocused?.() ?? true;
          if (!visible || !focused) {
            throw bridgeError('permission-denied', 'module is not visible or focused');
          }
          const dialogTitle = this.options.fileDialogTitle?.(request.op);
          return this.filesResult(
            dialogTitle === undefined ? request : { ...request, dialogTitle },
          );
        }
        return this.filesResult(request);
      }
      case 'folders.open':
      case 'folders.list':
      case 'folders.readText':
      case 'folders.release': {
        this.requirePermission('folders');
        const op = FOLDERS_BRIDGE_OPS[method];
        if ('op' in params || 'dialogTitle' in params) {
          throw bridgeError('invalid-params', `${method} params are invalid`);
        }
        const request = validateFoldersRequest({ ...params, op }, false);
        if (request === null) {
          throw bridgeError('invalid-params', `${method} params are invalid`);
        }
        if (request.op === 'open') {
          // Same dialog rule as files: a hidden module or an unfocused
          // window must not pop a native folder dialog.
          const visible = this.options.isVisible?.() ?? true;
          const focused = this.options.isWindowFocused?.() ?? true;
          if (!visible || !focused) {
            throw bridgeError('permission-denied', 'module is not visible or focused');
          }
          const dialogTitle = this.options.folderDialogTitle?.();
          return this.foldersResult(
            dialogTitle === undefined ? request : { ...request, dialogTitle },
          );
        }
        return this.foldersResult(request);
      }
      case 'log.write': {
        const level = params['level'];
        const text = params['message'];
        if (
          typeof level !== 'string' ||
          !(BRIDGE_LOG_LEVELS as readonly string[]).includes(level) ||
          typeof text !== 'string' ||
          text.length > BRIDGE_MAX_LOG_MESSAGE_LENGTH ||
          Object.keys(params).length !== 2
        ) {
          throw bridgeError('invalid-params', 'log.write expects { level, message }');
        }
        this.options.onLog(level as BridgeLogLevel, text);
        return null;
      }
      default:
        throw bridgeError('unknown-method', `unknown method: ${method}`);
    }
  }

  private async storageResult(request: ModulePackStorageRequest): Promise<unknown> {
    const result = await this.options.storage(request);
    if (this.disposed) throw bridgeError('disposed', 'bridge disposed');
    if (!result.ok) {
      // Every storage reason is its own bridge code (including
      // `write-failed` and `rate-limited`) except `unsupported`, which
      // is a host wiring gap and reads as `internal` to the pack.
      const code: BridgeErrorCode =
        result.reason === 'unsupported' ? 'internal' : result.reason;
      throw bridgeError(code, `storage operation failed: ${result.reason}`);
    }
    return result.value;
  }

  private async networkResult(
    request: ModulePackNetworkFetchRequest,
  ): Promise<unknown> {
    const result = await this.options.networkFetch(request);
    if (this.disposed) throw bridgeError('disposed', 'bridge disposed');
    if (!result.ok) {
      const code: BridgeErrorCode =
        result.reason === 'unsupported' ? 'internal' : result.reason;
      throw bridgeError(code, result.message);
    }
    return result.value;
  }

  private async secretsHasResult(secretId: string): Promise<unknown> {
    const result = await this.options.secretsHas(secretId);
    if (this.disposed) throw bridgeError('disposed', 'bridge disposed');
    if (!result.ok) {
      const code: BridgeErrorCode =
        result.reason === 'unsupported' ? 'internal' : result.reason;
      throw bridgeError(code, result.message);
    }
    return result.value;
  }

  private async foldersResult(request: ModulePackFoldersRequest): Promise<unknown> {
    const forward =
      this.options.folders ??
      (async () =>
        ({
          ok: false,
          reason: 'unsupported',
          message: 'folders are unavailable',
        }) as ModulePackFoldersResult);
    const result = await forward(request);
    if (this.disposed) throw bridgeError('disposed', 'bridge disposed');
    if (!result.ok) {
      const code: BridgeErrorCode = result.reason === 'unsupported' ? 'internal' : result.reason;
      throw bridgeError(code, result.message);
    }
    return result.value;
  }

  private async filesResult(request: ModulePackFilesRequest): Promise<unknown> {
    const result = await this.options.files(request);
    if (this.disposed) throw bridgeError('disposed', 'bridge disposed');
    if (!result.ok) {
      const code: BridgeErrorCode =
        result.reason === 'unsupported' ? 'internal' : result.reason;
      throw bridgeError(code, result.message);
    }
    return result.value;
  }

  private requirePermission(permission: PackPermission): void {
    if (!this.options.permissions.includes(permission)) {
      throw bridgeError('permission-denied', `permission not granted: ${permission}`);
    }
  }

  /**
   * Builds a `command.invoke` event when the module registered the command;
   * otherwise warns and returns null (the key does nothing).
   */
  invokeCommand(command: string, warn: (message: string) => void): BridgeMessage | null {
    if (this.disposed) return null;
    if (!this.registered.has(command)) {
      warn(`module command "${command}" is not registered; ignoring`);
      return null;
    }
    return bridgeEvent('command.invoke', { id: command });
  }

  event(method: BridgeHostEvent, params: Record<string, unknown>): BridgeMessage {
    return bridgeEvent(method, params);
  }

  /**
   * Sends a host -> iframe request through `post` and resolves with the
   * response result. Rejects with a coded error on timeout/dispose/error
   * response. Used for the watchdog ping.
   */
  request(
    method: string,
    params: Record<string, unknown>,
    post: (message: BridgeMessage) => void,
    timeoutMs: number = BRIDGE_REQUEST_TIMEOUT_MS,
  ): Promise<unknown> {
    if (this.disposed) {
      return Promise.reject(bridgeError('disposed', 'bridge disposed'));
    }
    const id = this.nextRequestId;
    this.nextRequestId += 1;
    const setTimer = this.options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimer(() => {
        this.pending.delete(id);
        reject(bridgeError('timeout', `request timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        post({ v: 1, id, kind: 'request', method, params });
      } catch (error) {
        this.pending.delete(id);
        (this.options.clearTimer ?? clearTimeout)(timer as never);
        reject(bridgeError('internal', error instanceof Error ? error.message : String(error)));
      }
    });
  }

  ping(post: (message: BridgeMessage) => void): Promise<unknown> {
    return this.request(BRIDGE_PING_METHOD, {}, post);
  }

  private settleResponse(message: BridgeMessage): void {
    if (message.id === null) return;
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    (this.options.clearTimer ?? clearTimeout)(pending.timer as never);
    if (message.error) {
      pending.reject(bridgeError(message.error.code, message.error.message));
    } else {
      pending.resolve(message.result ?? null);
    }
  }

  private checkRate(): 'ok' | 'limited' | 'abuse' {
    const now = (this.options.now ?? Date.now)();
    const cutoff = now - 1000;
    this.messageTimes = this.messageTimes.filter((time) => time > cutoff);
    this.messageTimes.push(now);
    if (this.messageTimes.length > BRIDGE_ABUSE_LIMIT_PER_SECOND) return 'abuse';
    if (this.messageTimes.length > BRIDGE_RATE_LIMIT_PER_SECOND) return 'limited';
    return 'ok';
  }

  private disconnectForAbuse(): void {
    this.dispose();
    if (!this.abuseNotified) {
      this.abuseNotified = true;
      this.options.onAbuse();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const pending of this.pending.values()) {
      (this.options.clearTimer ?? clearTimeout)(pending.timer as never);
      pending.reject(bridgeError('disposed', 'bridge disposed'));
    }
    this.pending.clear();
    this.registered.clear();
  }
}
