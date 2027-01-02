/**
 * Module pack API v1 (M3b-2; storage M3c-2, network M3c-4, files M3c-5,
 * secrets M4a-1/M4a-2, per-module permissions M4b, folders M4c). Copy
 * this file into a pack for editor types; the runtime object is the
 * `api` argument passed to `activate(api)`.
 * Secrets are manifest-declared and entered in Settings only; the pack
 * cannot read values. It can check presence (`api.secrets.has`) and ask
 * main to inject a value into a network.fetch header (`auth`).
 * See docs/module-api.md for the full description.
 */

export type ModuleLang = 'ja' | 'en';
export type ModuleLogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface ModuleThemeTokens {
  bg?: string;
  surface?: string;
  header?: string;
  border?: string;
  text?: string;
  'text-dim'?: string;
  highlight?: string;
  active?: string;
  danger?: string;
  warning?: string;
  success?: string;
  'font-ui'?: string;
  'font-mono'?: string;
  'font-size'?: string;
  radius?: string;
  [name: string]: string | undefined;
}

export interface ModuleCommandsApi {
  /** Registers a command handler. Requires the `commands` permission. */
  register(id: string, handler: () => void | Promise<void>): Promise<void>;
  /** Unregisters a command. Requires the `commands` permission. */
  unregister(id: string): Promise<void>;
}

export interface ModuleSettingsApi {
  /**
   * Current values of this module's own declared settings (read-only).
   * Requires the `settings` permission.
   */
  get(): Promise<Record<string, unknown>>;
  /** Subscribes to settings changes; returns an unsubscribe function. */
  onChange(listener: (values: Record<string, unknown>) => void): () => void;
}

export interface ModuleStorageApi {
  /**
   * Reads one key from this module's private storage; `null` when absent.
   * Requires the `storage` permission.
   */
  get(key: string): Promise<unknown>;
  /**
   * Writes a JSON-safe value (max 256 KiB serialized; 512 keys per module;
   * 5 MiB per pack). Rejects with `quota-exceeded` beyond the limits.
   * Writes are write-through and budgeted per pack (600 writes and
   * 32 MiB of rewritten pack bytes per trailing minute; excess rejects
   * with `rate-limited`, a failed save with `write-failed`).
   * Requires the `storage` permission.
   */
  set(key: string, value: unknown): Promise<void>;
  /**
   * Removes one key (same write budget as `set`; removing an absent
   * key writes nothing and consumes no budget).
   * Requires the `storage` permission.
   */
  remove(key: string): Promise<void>;
  /** Lists this module's keys, sorted. Requires the `storage` permission. */
  keys(): Promise<string[]>;
}

export interface ModuleNetworkFetchAuth {
  /** Declared secret id; the value never reaches pack code. */
  secret: string;
  /** Header main sets to `prefix + value`; same name rules/denylist as headers. */
  header: string;
  /** Printable ASCII, max 32 chars (for example `Bearer `). */
  prefix?: string;
}

export interface ModuleNetworkFetchInit {
  method?: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Max 32; Host/Cookie/Origin/Referer/Proxy-/Sec- prefixed etc. are rejected. */
  headers?: Record<string, string>;
  /** String body, max 1 MiB; not allowed for GET/HEAD. */
  body?: string;
  /** Whole-request timeout, 1000-60000 (default 30000). */
  timeoutMs?: number;
  /**
   * Secret injection (M4a-2): main decrypts just before sending and sets
   * the header, only for hosts in the secret's granted and declared host
   * lists. A redirect hop outside them is sent without the header.
   * Requires the `network` and `secrets` permissions. Must not collide
   * with a pack-supplied header of the same name.
   */
  auth?: ModuleNetworkFetchAuth;
}

export interface ModuleNetworkFetchResponse {
  status: number;
  ok: boolean;
  statusText: string;
  /** Lowercase names; never contains set-cookie. */
  headers: Record<string, string>;
  /** UTF-8 text, max 2 MiB. */
  body: string;
  /** Final URL after redirects. */
  url: string;
  json(): unknown;
}

export interface ModuleNetworkApi {
  /**
   * HTTPS to a host granted at consent time, proxied by main (direct
   * connections DNS-checked and pinned to a validated public IP,
   * certificate verified by host name; no cookies, no cache; proxy/CA
   * follow the app settings `network.proxy` / `network.ca`, and through
   * a proxy the proxy resolves the name — local DNS is not consulted for
   * a named host — and picks the final IP). Rejects with an
   * Error carrying `code`: host-not-allowed / secret-unavailable /
   * network-error / timeout / permission-denied / rate-limited /
   * invalid-params / disposed. Requires the `network` permission
   * (plus `secrets` when `auth` is given).
   */
  fetch(url: string, init?: ModuleNetworkFetchInit): Promise<ModuleNetworkFetchResponse>;
}

export interface ModuleFileFilter {
  /** At most 64 characters. */
  description: string;
  /** 1-16 extensions, lowercase alphanumeric, no dot and no `*`. */
  extensions: string[];
}

export interface ModuleFilesOpenOptions {
  /** At most 8 filters; narrows the dialog, never widens it. */
  accept?: ModuleFileFilter[];
}

export interface ModuleFilesSaveOptions {
  /**
   * Bare file name only (no separators, `:`, control characters, Windows
   * reserved names, trailing dot/space; at most 128 characters). The
   * folder is always chosen by the user in the dialog.
   */
  suggestedName?: string;
  accept?: ModuleFileFilter[];
}

export interface ModuleOpenedFile {
  /** Opaque read handle for this launch; never a path. */
  handle: string;
  /** Base name of the chosen file. */
  name: string;
  size: number;
}

export interface ModuleSavedFile {
  /** Opaque write handle for this launch; never a path. */
  handle: string;
  name: string;
}

export interface ModuleFilesApi {
  /**
   * Opens the native file picker in main. Resolves to `null` when the
   * user cancels. The dialog title is host-built from the pack name; a
   * hidden module or unfocused window is refused with
   * `permission-denied`. Requires the `files` permission.
   */
  open(options?: ModuleFilesOpenOptions): Promise<ModuleOpenedFile | null>;
  /** Like `open`, for a save destination. Requires the `files` permission. */
  save(options?: ModuleFilesSaveOptions): Promise<ModuleSavedFile | null>;
  /**
   * Reads the whole chosen file as UTF-8 text (max 1 MiB; BOM stripped;
   * invalid UTF-8 rejects with `invalid-encoding`).
   * Requires the `files` permission.
   */
  readText(handle: string): Promise<{ text: string; size: number }>;
  /**
   * Atomically replaces the chosen file with UTF-8 text (max 1 MiB).
   * Requires the `files` permission.
   */
  writeText(handle: string, text: string): Promise<void>;
  /** Revokes a handle; succeeds even when a well-formed handle does not exist. */
  release(handle: string): Promise<void>;
}

export interface ModuleOpenedFolder {
  /** Opaque folder handle for this launch; never a path. */
  handle: string;
  /** Base name of the chosen folder. */
  name: string;
}

export interface ModuleFolderEntry {
  name: string;
  kind: 'file' | 'dir';
  /** Present for files only. */
  size?: number;
}

export interface ModuleFoldersApi {
  /**
   * Opens the native directory picker in main (read-only). Resolves to
   * `null` when the user cancels. A drive root, a protected directory
   * (data dir, install dir, resources), any ancestor of one, or the
   * home directory itself needs the user's explicit confirmation in a
   * main-side native warning dialog; declining rejects with
   * `path-denied`. A credential directory (`.ssh` and similar) or a
   * folder inside one is always refused. The dialog title is host-built from the
   * pack name; a hidden module or unfocused window is refused with
   * `permission-denied`. Dialog budget is shared with `files`.
   * Requires the `folders` permission.
   */
  open(): Promise<ModuleOpenedFolder | null>;
  /**
   * Lists one level inside the chosen folder, sorted by name. `path` is
   * a `/`-separated relative path (omitted/empty means the root; depth
   * at most 16, at most 512 characters; `.`/`..`/empty segments, `:`,
   * backslashes, control characters, Windows reserved names and
   * trailing dot/space reject with `invalid-params`). More than 1000
   * entries rejects with `quota-exceeded` (never truncated). Symlinks,
   * junctions and special files are excluded, never followed.
   * Requires the `folders` permission.
   */
  list(
    handle: string,
    options?: { path?: string },
  ): Promise<ModuleFolderEntry[]>;
  /**
   * Reads a file inside the chosen folder as UTF-8 text (max 1 MiB;
   * BOM stripped; invalid UTF-8 rejects with `invalid-encoding`).
   * Credential locations (`.ssh`, `.gnupg`, `.aws`, `.azure`, `.kube`,
   * `.env*`, `id_rsa*`, `*.pem`, `*.key`, `*.pfx`, `*.kdbx`, and the
   * app's own `modulepack.secrets.*` files in any path segment,
   * case-insensitive) reject with `path-denied` — including through a
   * user-confirmed broad-folder handle — as does
   * any symlink/junction in the route. Losing the permission mid-read
   * rejects with `disposed` and returns no text. Read volume is limited to
   * 32 MiB/minute per pack (`rate-limited`).
   * Requires the `folders` permission.
   */
  readText(handle: string, path: string): Promise<{ text: string; size: number }>;
  /** Revokes a handle; succeeds even when a well-formed handle does not exist. */
  release(handle: string): Promise<void>;
}

export interface ModuleSecretsApi {
  /**
   * True when a usable value is stored for the declared secret id and
   * encryption is usable (`false` does not distinguish unset, broken,
   * and encryption unavailable). Undeclared ids reject with
   * `invalid-params`. There is deliberately no method that returns a
   * value; inject with network.fetch `auth` instead. Requires the
   * `secrets` permission, declared by this module too (M4b). Rate
   * limited to 120 calls/minute per pack (`rate-limited`).
   */
  has(id: string): Promise<boolean>;
}

export interface ModuleLogApi {
  write(level: ModuleLogLevel, message: string): Promise<void>;
  debug(message: string): Promise<void>;
  info(message: string): Promise<void>;
  warn(message: string): Promise<void>;
  error(message: string): Promise<void>;
}

export interface ModuleApi {
  readonly packId: string;
  readonly moduleId: string;
  readonly lang: ModuleLang;
  /** Element to render into (`#lm-root` inside the sandboxed iframe). */
  readonly root: HTMLElement;
  readonly theme: ModuleThemeTokens;
  /** Builds the URL of a declared asset of this pack. */
  assetUrl(path: string): string;
  readonly commands: ModuleCommandsApi;
  readonly settings: ModuleSettingsApi;
  readonly storage: ModuleStorageApi;
  readonly network: ModuleNetworkApi;
  readonly files: ModuleFilesApi;
  readonly folders: ModuleFoldersApi;
  readonly secrets: ModuleSecretsApi;
  readonly log: ModuleLogApi;
  onThemeChange(listener: (tokens: ModuleThemeTokens) => void): () => void;
  onLangChange(listener: (lang: ModuleLang) => void): () => void;
  onVisibilityChange(listener: (visible: boolean) => void): () => void;
  onDispose(listener: () => void): () => void;
}

/** Entry module contract: export `activate`, optionally `deactivate`. */
export interface ModuleEntry {
  activate(api: ModuleApi): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}
