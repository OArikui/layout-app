/**
 * Network host declaration rules (M3c-3). Pure and Node-free so the manifest
 * validator (shared with the renderer) and the consent model can use them.
 * Address classification lives in main (`network-policy.ts`) because it needs
 * `node:net`; nothing here performs I/O.
 */

/** A pack may declare at most this many network hosts. */
export const MAX_NETWORK_HOSTS = 8;
export const MAX_NETWORK_HOST_LENGTH = 253;

const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const BLOCKED_SUFFIXES = ['.local', '.localhost', '.internal'] as const;

/**
 * Exact lowercase ASCII host names only: no wildcards, ports, schemes, paths,
 * IP literals, `localhost`, or local/internal suffixes. Uppercase is rejected
 * rather than normalized, so what the user consents to is what is stored.
 * Punycode (`xn--…`) labels are ordinary ASCII labels and are allowed.
 */
export function isValidNetworkHost(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > MAX_NETWORK_HOST_LENGTH) return false;
  if (!value.includes('.')) return false;
  if (value === 'localhost') return false;
  for (const suffix of BLOCKED_SUFFIXES) {
    if (value.endsWith(suffix)) return false;
  }
  const labels = value.split('.');
  // An all-numeric dotted name is an IPv4 literal (or a malformed one);
  // either way it is not a declarable host name.
  if (labels.every((label) => /^[0-9]+$/.test(label))) return false;
  // The final label (TLD) must start with a letter, as every real TLD does.
  // This also keeps number-like names (0x7f.0.0.1) out of declarations,
  // grants and consent dialogs, not just out of request URLs.
  if (!/^[a-z]/.test(labels[labels.length - 1] ?? '')) return false;
  for (const label of labels) {
    if (!HOST_LABEL_RE.test(label)) return false;
  }
  return true;
}

/**
 * Validates a declared host list and returns it sorted ascending with
 * duplicates removed, or null when any entry is invalid or the count is
 * outside 1..MAX_NETWORK_HOSTS.
 */
export function normalizeNetworkHosts(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  if (value.length === 0 || value.length > MAX_NETWORK_HOSTS) return null;
  const hosts: string[] = [];
  for (const entry of value) {
    if (!isValidNetworkHost(entry)) return null;
    if (!hosts.includes(entry)) hosts.push(entry);
  }
  hosts.sort();
  return hosts;
}

/** Exact-match allowlist check; subdomains are never implied. */
export function isHostAllowed(host: string, hosts: readonly string[]): boolean {
  return hosts.includes(host);
}

export type NormalizeNetworkUrlResult =
  | { readonly ok: true; readonly host: string; readonly href: string }
  | {
      readonly ok: false;
      readonly reason:
        'invalid-url' | 'unsupported-scheme' | 'userinfo' | 'fragment' | 'port' | 'invalid-host';
    };

const MAX_NETWORK_URL_LENGTH = 4096;

/**
 * Normalizes a candidate request URL for the future network.fetch (M3c-4):
 * https only, port absent or 443, no userinfo, no fragment, and a host that
 * is already a valid lowercase ASCII network host (IDN and uppercase are
 * rejected, not converted). Path and query are preserved.
 */
export function normalizeNetworkUrl(value: unknown): NormalizeNetworkUrlResult {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_NETWORK_URL_LENGTH) {
    return { ok: false, reason: 'invalid-url' };
  }
  if (value.includes('#')) return { ok: false, reason: 'fragment' };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, reason: 'invalid-url' };
  }
  if (url.protocol !== 'https:') return { ok: false, reason: 'unsupported-scheme' };
  if (url.username !== '' || url.password !== '') return { ok: false, reason: 'userinfo' };
  if (url.port !== '' && url.port !== '443') return { ok: false, reason: 'port' };
  // The raw authority must already be the lowercase ASCII host: URL parsing
  // lowercases and punycodes, which would hide an IDN/uppercase declaration.
  const authority = /^https:\/\/([^/?#]+)/.exec(value)?.[1];
  if (authority === undefined) return { ok: false, reason: 'invalid-url' };
  const rawHost = authority.replace(/:443$/, '');
  if (rawHost !== url.hostname || !isValidNetworkHost(rawHost)) {
    return { ok: false, reason: 'invalid-host' };
  }
  return { ok: true, host: rawHost, href: url.href };
}
