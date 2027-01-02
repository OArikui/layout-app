/**
 * Network settings for module-pack `network.fetch` (v0.5.0 proxy/CA):
 * how main routes the HTTPS connection and which CA roots verify it.
 * Pure data and helpers shared by the renderer settings UI, the preload
 * bridge and the main process (same shape as `shared/resources.ts`).
 *
 * Stored in settings.json under flat dotted keys:
 * - `network.proxy`: `system` (OS/Chromium proxy config, the default),
 *   `off` (always direct), or an explicit `http://host[:port]` /
 *   `https://host[:port]` proxy URL. Credentials in the URL are refused:
 *   settings.json is plaintext, and proxy authentication (Basic/Negotiate)
 *   is not supported yet.
 * - `network.ca`: `system` (OS certificate store unioned with the bundled
 *   roots, the default, so corporate/internal CAs installed in the OS
 *   store verify) or `bundled` (Node's bundled roots only). Trusting a
 *   corporate CA also lets an intercepting proxy that can issue
 *   certificates from it read the traffic, including injected secrets;
 *   Settings and docs/module-api.md say so where the choice is made.
 */

export const NETWORK_KEYS = {
  proxy: 'network.proxy',
  ca: 'network.ca',
} as const;

export const NETWORK_CA_MODES = ['system', 'bundled'] as const;
export type NetworkCaMode = (typeof NETWORK_CA_MODES)[number];

export interface NetworkSettingsValues {
  /** Raw `network.proxy` string; parse with `parseProxySetting`. */
  proxy: string;
  ca: NetworkCaMode;
}

export const NETWORK_DEFAULTS: NetworkSettingsValues = { proxy: 'system', ca: 'system' };

export interface ProxyEndpoint {
  readonly protocol: 'http' | 'https';
  readonly host: string;
  readonly port: number;
}

export type ProxySetting =
  | { readonly kind: 'system' }
  | { readonly kind: 'off' }
  | ({ readonly kind: 'explicit' } & ProxyEndpoint)
  /**
   * Unusable value. Callers must fail the fetch rather than silently
   * choosing a route: silently going direct could bypass a corporate
   * egress policy the user meant to configure, and silently using the
   * system proxy could send traffic somewhere unexpected.
   */
  | { readonly kind: 'invalid' };

const MAX_PROXY_SETTING_LENGTH = 512;

export function parseProxySetting(value: unknown): ProxySetting {
  if (value === undefined) return { kind: 'system' };
  if (typeof value !== 'string') return { kind: 'invalid' };
  const text = value.trim();
  if (text.length === 0 || text.length > MAX_PROXY_SETTING_LENGTH) return { kind: 'invalid' };
  const lower = text.toLowerCase();
  if (lower === 'system') return { kind: 'system' };
  if (lower === 'off') return { kind: 'off' };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { kind: 'invalid' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { kind: 'invalid' };
  if (url.username !== '' || url.password !== '') return { kind: 'invalid' };
  if (url.pathname !== '/' && url.pathname !== '') return { kind: 'invalid' };
  if (url.search !== '' || url.hash !== '') return { kind: 'invalid' };
  if (url.hostname === '') return { kind: 'invalid' };
  const protocol = url.protocol === 'https:' ? 'https' : 'http';
  const port = url.port === '' ? (protocol === 'https' ? 443 : 80) : Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { kind: 'invalid' };
  // URL keeps IPv6 brackets in hostname; socket APIs want them stripped.
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
  return { kind: 'explicit', protocol, host, port };
}

export function isNetworkCaMode(value: unknown): value is NetworkCaMode {
  return typeof value === 'string' && (NETWORK_CA_MODES as readonly string[]).includes(value);
}

/**
 * Reads the known values through an injected getter (SettingsStore in the
 * renderer, the sync startup reader in main). A missing proxy defaults to
 * `system`; a present-but-unusable proxy string is passed through raw so
 * the fetch path can fail visibly instead of silently rerouting. A bad
 * `ca` value falls back to `system` (the wider, OS-respecting store).
 */
export function readNetworkSettings(get: (key: string) => unknown): NetworkSettingsValues {
  const proxy = get(NETWORK_KEYS.proxy);
  const ca = get(NETWORK_KEYS.ca);
  return {
    proxy: typeof proxy === 'string' ? proxy : NETWORK_DEFAULTS.proxy,
    ca: isNetworkCaMode(ca) ? ca : NETWORK_DEFAULTS.ca,
  };
}

/** Strict shape check for the renderer -> main IPC payload. */
export function isNetworkSettingsValues(value: unknown): value is NetworkSettingsValues {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 2 || !('proxy' in record) || !('ca' in record)) return false;
  return (
    typeof record.proxy === 'string' &&
    record.proxy.length <= MAX_PROXY_SETTING_LENGTH &&
    isNetworkCaMode(record.ca)
  );
}
