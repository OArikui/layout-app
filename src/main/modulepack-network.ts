/**
 * Main-proxied `network.fetch` for module packs (M3c-4), transport option A:
 * main resolves DNS itself, requires every resolved address to classify as
 * public, then connects to a validated IP while SNI and certificate
 * verification stay bound to the host name. The renderer/iframe never opens
 * a socket, cookies are neither sent nor stored, and nothing is cached.
 *
 * Proxy/CA (v0.5.0, owner assumed a proxy environment 2027-01-02): the
 * route follows the `network.proxy` setting — `system` (default) asks
 * Chromium via `session.resolveProxy` per hop, `off` is always direct,
 * an explicit http(s) URL is used as-is — and `network.ca` defaults to
 * the OS certificate store unioned with the bundled roots, so corporate
 * CAs verify. Through a proxy the connection is an HTTP CONNECT tunnel
 * with end-to-end TLS to the origin: SNI/certificate verification stay
 * bound to the host name, but the proxy resolves the name and picks the
 * final IP, so the pinned-IP guarantee does not hold for the last hop.
 * For a named host main does not consult local DNS at all on this route
 * (owner-approved 2027-01-02): fake-IP proxies make local DNS answer
 * with a non-public placeholder (e.g. 198.18.0.0/15), split-DNS names
 * may not resolve locally at all, and the local result would be unused
 * because the proxy re-resolves. What still binds is the granted-host
 * exact match per hop, end-to-end TLS by host name, and the secret host
 * checks; the accepted tradeoff is that the proxy may resolve a granted
 * name to a non-public address and main cannot detect it. IP-literal
 * hosts stay strict on both routes: a non-public literal fails with
 * `host-not-allowed` (literals are in any case not declarable or
 * granted hosts and URL normalization rejects them; the classification
 * in `fetchOnce` is defense in depth if that ever loosens). The direct
 * route is unchanged: main resolves DNS, every address must be public,
 * and the connection is pinned to a validated IP. SOCKS system proxies
 * and proxy authentication are not supported and fail closed instead of
 * silently going direct.
 *
 * Secret injection (M4a-2): with `auth`, main decrypts the declared secret
 * just before sending each hop and sets the requested header. Eligibility
 * is re-evaluated per hop against the live grant and the served manifest
 * snapshot: the destination host must be in both the granted and the
 * declared host list for that secret (intersection, so a declaration that
 * shrank since consent narrows injection without re-consent). A redirect
 * hop outside that set is sent without the header; the first hop fails
 * with `host-not-allowed` instead. The plaintext is never logged, never
 * put in an error message, and error text from the transport is replaced
 * with a generic message whenever `auth` is present, so a Node error that
 * echoes header content cannot leak the value.
 */
import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import type { RequestOptions } from 'node:https';
import { Agent as HttpAgent, request as httpRequest } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import {
  NETWORK_MAX_BODY_BYTES,
  NETWORK_MAX_RESPONSE_BYTES,
  validateNetworkFetchRequest,
} from '../shared/modulepack-bridge';
import type {
  ModulePackNetworkErrorReason,
  ModulePackNetworkFetchRequest,
  ModulePackNetworkFetchResponse,
  ModulePackNetworkFetchResult,
} from '../shared/modulepack-loader';
import type { ModulePackSecretGrant, PackPermission } from '../shared/modulepack';
import {
  NETWORK_DEFAULTS,
  parseProxySetting,
} from '../shared/network-settings';
import type {
  NetworkCaMode,
  NetworkSettingsValues,
  ProxyEndpoint,
} from '../shared/network-settings';
import { classifyAddress, isHostAllowed, normalizeNetworkUrl } from './network-policy';
import { loadCaCertificates, openProxyTunnel, parseResolveProxyResult } from './network-route';

export type { ProxyEndpoint };

export const NETWORK_MAX_CONCURRENT_PER_PACK = 4;
export const NETWORK_MAX_CONCURRENT_GLOBAL = 16;
export const NETWORK_RATE_PER_MINUTE = 60;
export const NETWORK_MAX_REDIRECTS = 5;
export const NETWORK_DEFAULT_TIMEOUT_MS = 30_000;
export const NETWORK_MAX_ADDRESS_ATTEMPTS = 4;

/** Connect-stage failures that may fall back to the next validated address. */
const CONNECT_FAILURE_CODES = new Set([
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
]);

export interface NetworkResolvedAddress {
  readonly address: string;
  readonly family: number;
}

export interface NetworkTransportRequest {
  /** Host name for SNI / certificate verification / Host header. */
  readonly host: string;
  /**
   * Validated IP literal to connect to (never re-resolved by transport).
   * Present on the direct route only; absent when `proxy` is set, because
   * the proxy resolves `host` itself and the transport must not connect
   * to a locally resolved address instead.
   */
  readonly ip?: string;
  readonly family?: number;
  readonly path: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly signal: AbortSignal;
  /**
   * CONNECT proxy for this hop, decided by the controller from the
   * `network.proxy` setting. Absent means direct to the pinned `ip`;
   * present means the proxy resolves `host` itself (no IP pinning).
   */
  readonly proxy?: ProxyEndpoint;
  /**
   * CA roots for origin (and https-proxy) verification from the
   * `network.ca` setting. Absent means Node's bundled store.
   */
  readonly ca?: readonly string[];
}

export interface NetworkTransportResponse {
  readonly status: number;
  readonly statusText: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: AsyncIterable<Uint8Array>;
  /** Releases the connection when the body will not be read to the end. */
  readonly dispose?: () => void;
}

export type NetworkResolve = (host: string) => Promise<readonly NetworkResolvedAddress[]>;
export type NetworkTransport = (
  request: NetworkTransportRequest,
) => Promise<NetworkTransportResponse>;

export interface ModulePackNetworkLogEntry {
  readonly packId: string;
  readonly method: string;
  readonly host: string;
  readonly status: number;
  readonly bytes: number;
}

export interface ModulePackNetworkOptions {
  /** True while `lmpack://` serves the pack in this launch (registry). */
  readonly isServed: (packId: string) => boolean;
  readonly grantedPermissions: (packId: string) => readonly PackPermission[];
  /**
   * Declared permissions of the calling module from the served snapshot
   * (M4b); null when the pack is not served or the module is unknown.
   * `network.fetch` needs `network` here, `auth` additionally `secrets`,
   * on top of the pack grant — never renderer-supplied permission data.
   */
  readonly modulePermissions: (
    packId: string,
    moduleId: string,
  ) => readonly PackPermission[] | null;
  /** Granted hosts from the consent record, never the manifest. */
  readonly grantedHosts: (packId: string) => readonly string[];
  /** Granted secret declarations from the consent record (M4a-2). */
  readonly grantedSecrets?: (packId: string) => readonly ModulePackSecretGrant[];
  /**
   * Declared secrets from the served manifest snapshot (M4a-2). Injection
   * requires the host in granted ∩ declared; see the file header.
   */
  readonly declaredSecrets?: (packId: string) => readonly ModulePackSecretGrant[];
  /**
   * Decrypts one secret for injection (the M4a-1 store's `resolve`, which
   * waits on the shared queue). Null means unset or unavailable. Called
   * only after eligibility checks, just before sending, and eligibility
   * is re-checked after it resolves.
   */
  readonly resolveSecret?: (packId: string, secretId: string) => Promise<string | null>;
  readonly appVersion: string;
  /**
   * Live `network.proxy` / `network.ca` settings (v0.5.0), read per hop
   * so a settings change applies without restart. Defaults to
   * system/system; without `resolveProxy` below, `system` means direct
   * (unit tests, and any embedding without Chromium session access).
   */
  readonly networkSettings?: () => NetworkSettingsValues;
  /**
   * Chromium `session.resolveProxy` for `network.proxy: system`.
   * Production injects the default session's; the result is parsed per
   * hop and SOCKS/unparsable answers fail closed.
   */
  readonly resolveProxy?: (url: string) => Promise<string>;
  /** CA roots per mode; defaults to `loadCaCertificates`. */
  readonly caCertificates?: (mode: NetworkCaMode) => readonly string[] | undefined;
  readonly resolve?: NetworkResolve;
  readonly transport?: NetworkTransport;
  readonly now?: () => number;
  readonly log?: (entry: ModulePackNetworkLogEntry) => void;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
}

export interface ModulePackNetworkController {
  fetch(
    packId: string,
    moduleId: string,
    request: unknown,
  ): Promise<ModulePackNetworkFetchResult>;
  /** Aborts every in-flight request of a pack (revoke/disable/uninstall/replace). */
  abortPack(packId: string): void;
}

class NetworkFailure extends Error {
  readonly reason: ModulePackNetworkErrorReason;
  constructor(reason: ModulePackNetworkErrorReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

function fail(reason: ModulePackNetworkErrorReason, message: string): never {
  throw new NetworkFailure(reason, message);
}

/**
 * The host of `url` when it is a non-public IP literal, else null. URL
 * parsing first canonicalizes number-like forms (`0x7f.0.0.1`,
 * `2130706433`) to dotted IPv4, so those are caught too. Used to report
 * a non-public literal target as `host-not-allowed` (the same reason a
 * non-public DNS answer gets on the direct route) instead of the
 * generic `invalid-params` that URL normalization produces for every
 * IP-literal host; a public literal keeps the existing rejection.
 */
function nonPublicIpLiteralHost(url: string): string | null {
  let hostname: string;
  try {
    hostname = new URL(url).hostname;
  } catch {
    return null;
  }
  const host =
    hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  if (isIP(host) === 0) return null;
  return classifyAddress(host) === 'public' ? null : host;
}

const productionResolve: NetworkResolve = async (host) => {
  const addresses = await lookup(host, { all: true });
  return addresses.map((entry) => ({ address: entry.address, family: entry.family }));
};

/** Production DNS resolution; exported for the e2e stub seam in main. */
export const resolveNetworkHost: NetworkResolve = productionResolve;

/**
 * Lookup override that always answers with the one validated IP.
 * Node 20+ enables `autoSelectFamily` by default, which calls lookup with
 * `options.all: true` and expects an array of `{address, family}`; answering
 * with a bare string there breaks the connection. Handle both shapes.
 */
export function createPinnedLookup(ip: string, family: number) {
  return (
    _hostname: string,
    options: { all?: boolean | undefined },
    callback: (
      error: NodeJS.ErrnoException | null,
      address: string | Array<{ address: string; family: number }>,
      family?: number,
    ) => void,
  ): void => {
    if (options?.all) {
      callback(null, [{ address: ip, family }]);
    } else {
      callback(null, ip, family);
    }
  };
}

/**
 * Production HTTPS transport. `ca` and `port` overrides exist only so unit
 * tests can point it at a local self-signed server; they are deliberately
 * not part of the public `createModulePackNetwork` options, and production
 * calls this with no arguments (port 443; CA roots arrive per request from
 * the `network.ca` setting). Direct requests connect to the pinned IP;
 * proxied requests open a CONNECT tunnel and layer origin TLS over it.
 */
export function createHttpsTransport(
  overrides: { ca?: string; port?: number } = {},
): NetworkTransport {
  return async (transportRequest) => {
    // Direct connections are pinned to the validated IP; without one
    // there is nothing safe to connect to (never re-resolve here).
    // Proxied requests carry no IP: the CONNECT authority is the host
    // name and the proxy resolves it.
    const directPin =
      transportRequest.ip !== undefined && transportRequest.family !== undefined
        ? { ip: transportRequest.ip, family: transportRequest.family }
        : undefined;
    if (transportRequest.proxy === undefined && directPin === undefined) {
      throw new Error('direct transport requires a pinned ip');
    }
    const port = overrides.port ?? 443;
    const ca = overrides.ca ?? transportRequest.ca;
    let proxyAgent: HttpAgent | undefined;
    if (transportRequest.proxy !== undefined) {
      const tunnel = await openProxyTunnel(
        transportRequest.proxy,
        transportRequest.host,
        port,
        transportRequest.signal,
        ca,
      );
      // End-to-end TLS to the origin over the tunnel: the proxy only
      // relays bytes, SNI/certificate stay bound to the host name.
      const tlsSocket = tlsConnect({
        socket: tunnel,
        servername: transportRequest.host,
        rejectUnauthorized: true,
        ...(ca === undefined ? {} : { ca: ca as string | string[] }),
      });
      // Wait for the handshake before handing the socket to
      // http.request: writing into a TLSSocket before secureConnect
      // would put plaintext HTTP on the tunnel. Certificate failures
      // reject here, before any header (or secret) is sent.
      await new Promise<void>((resolveSecure, rejectSecure) => {
        const onAbort = (): void => {
          tlsSocket.destroy(new Error('request aborted'));
        };
        if (transportRequest.signal.aborted) onAbort();
        else transportRequest.signal.addEventListener('abort', onAbort, { once: true });
        tlsSocket.once('secureConnect', () => {
          transportRequest.signal.removeEventListener('abort', onAbort);
          resolveSecure();
        });
        tlsSocket.once('error', (error: Error) => {
          transportRequest.signal.removeEventListener('abort', onAbort);
          rejectSecure(error);
        });
      });
      // http.request ignores a `createConnection` request option (and
      // https.request would wrap TLS a second time); an Agent whose
      // createConnection returns the established TLS socket is the
      // supported seam (verified against Node 24).
      proxyAgent = new HttpAgent();
      proxyAgent.createConnection = (() => tlsSocket) as typeof proxyAgent.createConnection;
    }
    return new Promise<NetworkTransportResponse>((resolve, reject) => {
      // Proxied: the tunnel socket is already origin TLS, so plain
      // http.request rides it. Direct: https.request creates TLS to
      // the pinned IP.
      const send = proxyAgent === undefined ? httpsRequest : httpRequest;
      const req = send(
        {
          host: transportRequest.host,
          servername: transportRequest.host,
          port,
          path: transportRequest.path,
          method: transportRequest.method,
          headers: { ...transportRequest.headers },
          agent: proxyAgent ?? false,
          // Certificate verification stays on, bound to `servername` above;
          // only the socket destination is pinned (direct) or tunneled.
          rejectUnauthorized: true,
          ...(ca === undefined ? {} : { ca }),
          signal: transportRequest.signal,
          ...(proxyAgent === undefined && directPin !== undefined
            ? {
                // One validated address per attempt; fallback across
                // addresses is handled by the caller, not by
                // happy-eyeballs racing. `autoSelectFamily` is forwarded
                // to net.connect at runtime but is not yet in the https
                // RequestOptions type.
                autoSelectFamily: false,
                lookup: createPinnedLookup(directPin.ip, directPin.family),
              }
            : {}),
        } as RequestOptions & { autoSelectFamily?: boolean },
        (res: IncomingMessage) => {
          resolve({
            status: res.statusCode ?? 0,
            statusText: res.statusMessage ?? '',
            headers: res.headers,
            body: res as AsyncIterable<Uint8Array>,
            dispose: () => res.destroy(),
          });
        },
      );
      // Reject with the original error so `err.code` survives for the
      // caller's connect-failure fallback decision.
      req.on('error', reject);
      if (transportRequest.body !== undefined) req.write(transportRequest.body);
      req.end();
    });
  };
}

const productionTransport: NetworkTransport = createHttpsTransport();

interface InFlight {
  readonly controller: AbortController;
  disposed: boolean;
  timedOut: boolean;
}

interface TokenBucket {
  tokens: number;
  updatedAt: number;
}

const MAX_RESPONSE_HEADERS = 64;
const MAX_RESPONSE_HEADER_VALUE_LENGTH = 8192;

function sanitizeResponseHeaders(
  headers: Readonly<Record<string, string | string[] | undefined>>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    const key = name.toLowerCase();
    // Cookies are never stored or exposed to pack code.
    if (key === 'set-cookie') continue;
    if (Object.keys(result).length >= MAX_RESPONSE_HEADERS) break;
    const text = Array.isArray(value) ? value.join(', ') : value;
    result[key] = text.slice(0, MAX_RESPONSE_HEADER_VALUE_LENGTH);
  }
  return result;
}

export function createModulePackNetwork(
  options: ModulePackNetworkOptions,
): ModulePackNetworkController {
  const resolve = options.resolve ?? productionResolve;
  const transport = options.transport ?? productionTransport;
  const now = options.now ?? Date.now;
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer =
    options.clearTimer ??
    ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const log =
    options.log ??
    ((entry: ModulePackNetworkLogEntry) => {
      // Only these fields are ever logged: no path/query/headers/body.
      console.warn(
        `modulepack network pack=${entry.packId} method=${entry.method} host=${entry.host} status=${entry.status} bytes=${entry.bytes}`,
      );
    });

  const inFlight = new Map<string, Set<InFlight>>();
  const concurrentByPack = new Map<string, number>();
  let concurrentGlobal = 0;
  const buckets = new Map<string, TokenBucket>();

  function takeToken(packId: string): boolean {
    const at = now();
    let bucket = buckets.get(packId);
    if (bucket === undefined) {
      bucket = { tokens: NETWORK_RATE_PER_MINUTE, updatedAt: at };
      buckets.set(packId, bucket);
    }
    const refill = ((at - bucket.updatedAt) / 60_000) * NETWORK_RATE_PER_MINUTE;
    bucket.tokens = Math.min(NETWORK_RATE_PER_MINUTE, bucket.tokens + Math.max(0, refill));
    bucket.updatedAt = at;
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }

  function requirePermission(packId: string, moduleId: string): void {
    if (
      !options.isServed(packId) ||
      !options.grantedPermissions(packId).includes('network') ||
      !(options.modulePermissions(packId, moduleId)?.includes('network') ?? false)
    ) {
      fail('permission-denied', 'network permission is not granted to this module');
    }
  }

  interface RouteDecision {
    readonly proxy?: ProxyEndpoint;
    readonly ca?: readonly string[];
  }

  /**
   * Route for one hop from the live settings. Decided before DNS and
   * before any secret is decrypted, and re-decided on every redirect
   * hop (the system proxy answer can differ per URL). An invalid
   * setting, a resolver failure, or an unsupported (SOCKS) system proxy
   * fails closed: never silently direct, never silently proxied.
   */
  async function decideRoute(entry: InFlight, url: string): Promise<RouteDecision> {
    const settings = options.networkSettings?.() ?? NETWORK_DEFAULTS;
    const ca = (options.caCertificates ?? loadCaCertificates)(settings.ca);
    const parsed = parseProxySetting(settings.proxy);
    switch (parsed.kind) {
      case 'invalid':
        fail(
          'network-error',
          'network proxy setting is invalid (use system, off, or an http(s) proxy URL)',
        );
        break;
      case 'off':
        return { ...(ca === undefined ? {} : { ca }) };
      case 'explicit':
        return {
          proxy: { protocol: parsed.protocol, host: parsed.host, port: parsed.port },
          ...(ca === undefined ? {} : { ca }),
        };
      case 'system': {
        if (options.resolveProxy === undefined) {
          return { ...(ca === undefined ? {} : { ca }) };
        }
        let answer: string;
        try {
          answer = await withAbort(entry, options.resolveProxy(url));
        } catch (error) {
          if (error instanceof NetworkFailure) throw error;
          if (entry.disposed) fail('disposed', 'pack was unloaded');
          if (entry.timedOut) fail('timeout', 'request timed out');
          fail('network-error', 'system proxy resolution failed');
        }
        const resolved = parseResolveProxyResult(answer);
        if (resolved.kind === 'direct') return { ...(ca === undefined ? {} : { ca }) };
        if (resolved.kind === 'proxy') {
          return {
            proxy: { protocol: resolved.protocol, host: resolved.host, port: resolved.port },
            ...(ca === undefined ? {} : { ca }),
          };
        }
        fail(
          'network-error',
          `system proxy type is not supported: ${resolved.scheme || 'unknown'} (only HTTP(S) CONNECT proxies)`,
        );
      }
    }
  }

  type AuthEligibility =
    | { eligible: true }
    | { eligible: false; reason: ModulePackNetworkErrorReason; message: string };

  /**
   * Whether `auth` may inject for `host` right now. All inputs come from
   * main's own grant cache and served snapshot, never from the renderer.
   * The host must be in granted ∩ declared for the secret: widening either
   * side alone (hand-edited manifest, stale grant) never injects, while a
   * shrunk declaration narrows injection without re-consent.
   */
  function checkAuth(
    packId: string,
    moduleId: string,
    auth: NonNullable<ModulePackNetworkFetchRequest['auth']>,
    host: string,
  ): AuthEligibility {
    if (
      !options.grantedPermissions(packId).includes('secrets') ||
      !(options.modulePermissions(packId, moduleId)?.includes('secrets') ?? false)
    ) {
      return {
        eligible: false,
        reason: 'permission-denied',
        message: 'secrets permission is not granted to this module',
      };
    }
    const declared = (options.declaredSecrets?.(packId) ?? []).find(
      (entry) => entry.id === auth.secret,
    );
    if (declared === undefined) {
      return {
        eligible: false,
        reason: 'invalid-params',
        message: 'auth secret is not declared by this pack',
      };
    }
    const granted = (options.grantedSecrets?.(packId) ?? []).find(
      (entry) => entry.id === auth.secret,
    );
    if (granted === undefined) {
      return {
        eligible: false,
        reason: 'permission-denied',
        message: 'auth secret is not granted to this pack',
      };
    }
    if (!declared.hosts.includes(host) || !granted.hosts.includes(host)) {
      return {
        eligible: false,
        reason: 'host-not-allowed',
        message: `host is not allowed for this secret: ${host}`,
      };
    }
    return { eligible: true };
  }

  /** Races a promise against unload/timeout so a hung DNS lookup or a
   * transport that ignores the signal cannot outlive either. */
  function withAbort<T>(entry: InFlight, promise: Promise<T>): Promise<T> {
    promise.catch(() => undefined);
    if (entry.controller.signal.aborted) {
      return Promise.reject(
        new NetworkFailure(
          entry.disposed ? 'disposed' : 'timeout',
          entry.disposed ? 'pack was unloaded' : 'request timed out',
        ),
      );
    }
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => {
        reject(
          new NetworkFailure(
            entry.disposed ? 'disposed' : 'timeout',
            entry.disposed ? 'pack was unloaded' : 'request timed out',
          ),
        );
      };
      entry.controller.signal.addEventListener('abort', onAbort, { once: true });
    });
    // Do not accumulate one listener per hop/attempt on the shared signal.
    const cleanup = (): void => {
      if (onAbort !== undefined) {
        entry.controller.signal.removeEventListener('abort', onAbort);
      }
    };
    return Promise.race([promise, aborted]).then(
      (value) => {
        cleanup();
        return value;
      },
      (error: unknown) => {
        cleanup();
        throw error;
      },
    );
  }

  async function fetchOnce(
    packId: string,
    moduleId: string,
    request: ModulePackNetworkFetchRequest,
    entry: InFlight,
  ): Promise<ModulePackNetworkFetchResponse> {
    let method = request.method ?? 'GET';
    let body = request.body;
    let headers: Array<[string, string]> = Object.entries(request.headers ?? {});
    let target = normalizeNetworkUrl(request.url);
    if (!target.ok) {
      const literal = target.reason === 'invalid-host' ? nonPublicIpLiteralHost(request.url) : null;
      if (literal !== null) {
        fail('host-not-allowed', `resolved address is not public: ${literal}`);
      }
      fail('invalid-params', `url rejected: ${target.reason}`);
    }

    for (let hop = 0; ; hop += 1) {
      if (entry.disposed) fail('disposed', 'pack was unloaded');
      if (entry.timedOut) fail('timeout', 'request timed out');
      requirePermission(packId, moduleId);
      if (!isHostAllowed(target.host, options.grantedHosts(packId))) {
        fail('host-not-allowed', `host is not in the granted list: ${target.host}`);
      }
      // Secret injection is re-evaluated on every hop. The first hop fails
      // when the secret may not go to this host; a redirect hop outside the
      // secret's hosts is sent without the header (the redirect itself is
      // judged by the network grant rules above). Losing the permission or
      // the declaration mid-flight always fails.
      let injectAuth = false;
      if (request.auth !== undefined) {
        const check = checkAuth(packId, moduleId, request.auth, target.host);
        if (check.eligible) {
          injectAuth = true;
        } else if (hop === 0 || check.reason !== 'host-not-allowed') {
          fail(check.reason, check.message);
        }
      }
      // Route before DNS/secret handling; re-decided per hop, because
      // the route decides whether local DNS is consulted at all.
      const route = await decideRoute(entry, target.href);
      // One entry per transport call. Direct entries carry the validated
      // IP to pin; a proxied entry carries none (the proxy resolves the
      // host name, see the file header).
      type Attempt =
        | { readonly ip: string; readonly family: number }
        | { readonly ip?: undefined; readonly family?: undefined };
      let attempts: readonly Attempt[];
      const literalFamily = isIP(target.host);
      if (literalFamily !== 0) {
        // IP-literal host: strict on both routes, no DNS involved. URL
        // normalization and the grant rules currently keep literals
        // from reaching this loop at all; this classification is the
        // defense in depth that keeps a non-public literal blocked if
        // those layers ever loosen, while a public literal connects to
        // itself directly or is handed to the proxy by name.
        if (classifyAddress(target.host) !== 'public') {
          fail('host-not-allowed', `resolved address is not public: ${target.host}`);
        }
        attempts = route.proxy === undefined ? [{ ip: target.host, family: literalFamily }] : [{}];
      } else if (route.proxy !== undefined) {
        // Named host through a proxy: local DNS is not consulted, so a
        // fake-IP placeholder answer, a split-DNS name that only the
        // proxy can resolve, and a local lookup failure or empty answer
        // all proceed to the single proxied transport call.
        attempts = [{}];
      } else {
        let addresses: readonly NetworkResolvedAddress[];
        try {
          addresses = await withAbort(entry, resolve(target.host));
        } catch (error) {
          if (entry.disposed) fail('disposed', 'pack was unloaded');
          if (entry.timedOut) fail('timeout', 'request timed out');
          fail(
            'network-error',
            `dns lookup failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        if (addresses.length === 0) {
          fail('network-error', 'dns lookup returned no addresses');
        }
        // Every address must be public: a mixed answer is a rebinding
        // smell, not something to pick the good half from.
        for (const address of addresses) {
          if (classifyAddress(address.address) !== 'public') {
            fail('host-not-allowed', `resolved address is not public: ${target.host}`);
          }
        }
        attempts = addresses
          .slice(0, NETWORK_MAX_ADDRESS_ATTEMPTS)
          .map((address) => ({ ip: address.address, family: address.family }));
      }
      const url = new URL(target.href);
      const sendHeaders: Record<string, string> = {};
      for (const [name, value] of headers) sendHeaders[name] = value;
      sendHeaders['Accept-Encoding'] = 'identity';
      sendHeaders['User-Agent'] = `LayoutApp-ModulePack/${options.appVersion} (${packId})`;
      sendHeaders['Connection'] = 'close';
      if (body !== undefined) {
        sendHeaders['Content-Length'] = String(new TextEncoder().encode(body).length);
      }
      if (injectAuth && request.auth !== undefined) {
        const auth = request.auth;
        const resolveSecret = options.resolveSecret;
        if (resolveSecret === undefined) {
          fail('secret-unavailable', 'secret is unavailable');
        }
        // Decrypt just before sending. `resolve` waits on the shared
        // module-pack queue; the request timeout (started when the fetch
        // was accepted) covers that wait, and an unload during the wait
        // settles this fetch as `disposed` without sending. The queued
        // decrypt itself cannot be cancelled, but its result is discarded.
        let value: string | null;
        try {
          value = await withAbort(entry, resolveSecret(packId, auth.secret));
        } catch (error) {
          if (error instanceof NetworkFailure) throw error;
          if (entry.disposed) fail('disposed', 'pack was unloaded');
          if (entry.timedOut) fail('timeout', 'request timed out');
          // Never surface the store's error text next to a secret.
          fail('secret-unavailable', 'secret is unavailable');
        }
        if (value === null) {
          fail('secret-unavailable', 'secret is unavailable');
        }
        // The grant or declaration may have changed while waiting on the
        // queue (revoke also aborts, but check rather than assume).
        if (entry.disposed) fail('disposed', 'pack was unloaded');
        if (entry.timedOut) fail('timeout', 'request timed out');
        requirePermission(packId, moduleId);
        if (!isHostAllowed(target.host, options.grantedHosts(packId))) {
          fail('host-not-allowed', `host is not in the granted list: ${target.host}`);
        }
        const recheck = checkAuth(packId, moduleId, auth, target.host);
        if (!recheck.eligible) fail(recheck.reason, recheck.message);
        const headerValue = `${auth.prefix ?? ''}${value}`;
        // Only printable ASCII may be sent. Stored values are already
        // restricted to printable ASCII (M4b) and `resolve` deletes older
        // entries that are not, so this is defense in depth: anything else
        // reads as unavailable rather than being mangled into header bytes
        // or letting Node throw with the value in its message.
        if (!/^[\x20-\x7e]+$/.test(headerValue)) {
          fail('secret-unavailable', 'secret is unavailable');
        }
        sendHeaders[auth.header] = headerValue;
      }

      // Address fallback (direct only): every address was verified public
      // above; only a connect-stage failure moves to the next address
      // (max 4). TLS errors and anything after a response never fall
      // back. A proxied hop has exactly one attempt. The entry's single
      // timeout covers all attempts.
      let response: NetworkTransportResponse | undefined;
      let lastError: unknown;
      for (let index = 0; index < attempts.length; index += 1) {
        const attempt = attempts[index] as Attempt;
        try {
          response = await withAbort(
            entry,
            transport({
              host: target.host,
              ...(attempt.ip === undefined ? {} : { ip: attempt.ip, family: attempt.family }),
              path: `${url.pathname}${url.search}`,
              method,
              headers: sendHeaders,
              ...(body === undefined ? {} : { body }),
              signal: entry.controller.signal,
              ...(route.proxy === undefined ? {} : { proxy: route.proxy }),
              ...(route.ca === undefined ? {} : { ca: route.ca }),
            }),
          );
          break;
        } catch (error) {
          lastError = error;
          if (entry.disposed) fail('disposed', 'pack was unloaded');
          if (entry.timedOut) fail('timeout', 'request timed out');
          const code = (error as { code?: unknown } | null)?.code;
          const connectFailure =
            typeof code === 'string' && CONNECT_FAILURE_CODES.has(code);
          if (!connectFailure || index === attempts.length - 1) break;
        }
      }
      if (response === undefined) {
        // With `auth`, the transport error text is dropped: a Node header
        // error may echo header content, and the value must not leak.
        fail(
          'network-error',
          request.auth !== undefined
            ? 'request failed'
            : `request failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
        );
      }

      const location = response.headers['location'] ?? response.headers['Location'];
      const redirectTo = typeof location === 'string' ? location : undefined;
      const isRedirect =
        redirectTo !== undefined && [301, 302, 303, 307, 308].includes(response.status);
      if (isRedirect) {
        response.dispose?.();
        if (hop >= NETWORK_MAX_REDIRECTS) {
          fail('network-error', 'too many redirects');
        }
        let next: URL;
        try {
          next = new URL(redirectTo, target.href);
        } catch {
          fail('network-error', 'redirect location is not a valid URL');
        }
        const normalized = normalizeNetworkUrl(next.href);
        if (!normalized.ok) {
          fail('host-not-allowed', `redirect target rejected: ${normalized.reason}`);
        }
        if (!isHostAllowed(normalized.host, options.grantedHosts(packId))) {
          fail('host-not-allowed', `redirect host is not granted: ${normalized.host}`);
        }
        if (normalized.host !== target.host) {
          headers = headers.filter(([name]) => name.toLowerCase() !== 'authorization');
        }
        if (
          response.status === 303 ||
          ((response.status === 301 || response.status === 302) && method === 'POST')
        ) {
          if (method !== 'HEAD') method = 'GET';
          body = undefined;
          headers = headers.filter(
            ([name]) => !['content-type', 'content-length'].includes(name.toLowerCase()),
          );
        }
        target = normalized;
        continue;
      }

      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        for await (const chunk of response.body) {
          total += chunk.byteLength;
          if (total > NETWORK_MAX_RESPONSE_BYTES) {
            response.dispose?.();
            fail('network-error', 'response exceeds 2 MiB');
          }
          chunks.push(chunk);
        }
      } catch (error) {
        if (error instanceof NetworkFailure) throw error;
        if (entry.disposed) fail('disposed', 'pack was unloaded');
        if (entry.timedOut) fail('timeout', 'request timed out');
        fail(
          'network-error',
          request.auth !== undefined
            ? 'response read failed'
            : `response read failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      log({ packId, method, host: target.host, status: response.status, bytes: total });
      return {
        status: response.status,
        statusText: response.statusText.slice(0, 256),
        headers: sanitizeResponseHeaders(response.headers),
        body: new TextDecoder('utf-8').decode(bytes),
        url: target.href,
      };
    }
  }

  return {
    async fetch(packId, moduleId, rawRequest) {
      let authSpecified = false;
      try {
        requirePermission(packId, moduleId);
        const request = validateNetworkFetchRequest(rawRequest);
        if (request === null) {
          fail('invalid-params', 'network.fetch params are invalid');
        }
        authSpecified = request.auth !== undefined;
        // Reject malformed/ungranted destinations before spending rate or
        // concurrency budget; fetchOnce re-checks every hop anyway.
        const target = normalizeNetworkUrl(request.url);
        if (!target.ok) {
          const literal =
            target.reason === 'invalid-host' ? nonPublicIpLiteralHost(request.url) : null;
          if (literal !== null) {
            fail('host-not-allowed', `resolved address is not public: ${literal}`);
          }
          fail('invalid-params', `url rejected: ${target.reason}`);
        }
        if (!isHostAllowed(target.host, options.grantedHosts(packId))) {
          fail('host-not-allowed', `host is not in the granted list: ${target.host}`);
        }
        if (request.auth !== undefined) {
          const check = checkAuth(packId, moduleId, request.auth, target.host);
          if (!check.eligible) fail(check.reason, check.message);
        }
        if ((concurrentByPack.get(packId) ?? 0) >= NETWORK_MAX_CONCURRENT_PER_PACK) {
          fail('rate-limited', 'too many concurrent requests for this pack');
        }
        if (concurrentGlobal >= NETWORK_MAX_CONCURRENT_GLOBAL) {
          fail('rate-limited', 'too many concurrent requests');
        }
        if (!takeToken(packId)) {
          fail('rate-limited', 'request rate limit exceeded for this pack');
        }
        const entry: InFlight = {
          controller: new AbortController(),
          disposed: false,
          timedOut: false,
        };
        let packEntries = inFlight.get(packId);
        if (packEntries === undefined) {
          packEntries = new Set();
          inFlight.set(packId, packEntries);
        }
        packEntries.add(entry);
        concurrentByPack.set(packId, (concurrentByPack.get(packId) ?? 0) + 1);
        concurrentGlobal += 1;
        // The timeout starts when the fetch is accepted and covers DNS,
        // any secret-resolve queue wait, transport and redirects as one
        // budget (M4a-2: queue waiting is not free time).
        const timeoutMs = request.timeoutMs ?? NETWORK_DEFAULT_TIMEOUT_MS;
        const timer = setTimer(() => {
          entry.timedOut = true;
          entry.controller.abort();
        }, timeoutMs);
        try {
          const value = await fetchOnce(packId, moduleId, request, entry);
          return { ok: true, value };
        } finally {
          clearTimer(timer);
          packEntries.delete(entry);
          if (packEntries.size === 0) inFlight.delete(packId);
          const remaining = (concurrentByPack.get(packId) ?? 1) - 1;
          if (remaining <= 0) concurrentByPack.delete(packId);
          else concurrentByPack.set(packId, remaining);
          concurrentGlobal -= 1;
        }
      } catch (error) {
        if (error instanceof NetworkFailure) {
          return { ok: false, reason: error.reason, message: error.message };
        }
        return {
          ok: false,
          reason: 'network-error',
          // With `auth`, unknown error text is dropped for the same reason
          // as transport errors: it must never carry the secret value.
          message: authSpecified
            ? 'request failed'
            : error instanceof Error
              ? error.message
              : String(error),
        };
      }
    },
    abortPack(packId) {
      const entries = inFlight.get(packId);
      if (entries === undefined) return;
      for (const entry of entries) {
        entry.disposed = true;
        entry.controller.abort();
      }
    },
  };
}

export { NETWORK_MAX_BODY_BYTES, NETWORK_MAX_RESPONSE_BYTES };
