/**
 * Route selection helpers for module-pack `network.fetch` (v0.5.0):
 * parsing Chromium's `session.resolveProxy` answer, opening an HTTP
 * CONNECT tunnel through a proxy, and loading CA roots.
 *
 * Defense boundary when a proxy is used: the proxy resolves the origin
 * host name and chooses the final IP, so main's pinned-IP guarantee does
 * not hold for the last hop, and for a named host main does not consult
 * local DNS at all (fake-IP placeholders and split-DNS names must not
 * block the proxied route; the proxy may resolve a granted name to a
 * non-public address undetectably). What still holds: the
 * declared/granted host check, strict classification of IP-literal
 * hosts, end-to-end TLS through the CONNECT tunnel with SNI and
 * certificate verification bound to the origin host name, and
 * per-redirect-hop revalidation of all of the above. See
 * docs/module-api.md and the header of modulepack-network.ts.
 */
import { connect as netConnect } from 'node:net';
import type { Socket } from 'node:net';
import { connect as tlsConnect, getCACertificates } from 'node:tls';
import type { NetworkCaMode, ProxyEndpoint } from '../shared/network-settings';

export type ResolvedProxy =
  | { readonly kind: 'direct' }
  | ({ readonly kind: 'proxy' } & ProxyEndpoint)
  /**
   * SOCKS, PAC leftovers or anything unparsable. The caller fails the
   * fetch: falling back to DIRECT would silently bypass the system
   * proxy policy the OS/Chromium resolved for this URL.
   */
  | { readonly kind: 'unsupported'; readonly scheme: string };

/**
 * Parses a `session.resolveProxy(url)` result such as
 * `PROXY proxy.corp.example:3128; DIRECT`, `HTTPS host:8443`,
 * `SOCKS5 host:1080` or `DIRECT`. The first entry is Chromium's
 * preferred route; later entries are fallbacks we deliberately do not
 * walk (a failed first proxy fails the fetch instead of silently
 * rerouting). Only HTTP(S) CONNECT proxies are supported.
 */
export function parseResolveProxyResult(text: string): ResolvedProxy {
  const first = text.split(';')[0]?.trim() ?? '';
  if (first === '') return { kind: 'unsupported', scheme: '' };
  const [schemeRaw, authority, ...rest] = first.split(/\s+/);
  const scheme = (schemeRaw ?? '').toUpperCase();
  if (scheme === 'DIRECT' && authority === undefined) return { kind: 'direct' };
  if ((scheme !== 'PROXY' && scheme !== 'HTTPS') || authority === undefined || rest.length > 0) {
    return { kind: 'unsupported', scheme };
  }
  const match = /^(?:\[([^\]]+)\]|([^:\s]+)):(\d{1,5})$/.exec(authority);
  if (match === null) return { kind: 'unsupported', scheme };
  const host = match[1] ?? match[2] ?? '';
  const port = Number(match[3]);
  if (host === '' || port < 1 || port > 65535) return { kind: 'unsupported', scheme };
  return { kind: 'proxy', protocol: scheme === 'HTTPS' ? 'https' : 'http', host, port };
}

export type CaCertificateLoader = (kind: 'system' | 'default') => readonly string[];

const defaultCaLoader: CaCertificateLoader = (kind) => getCACertificates(kind);

let cachedSystemCa: readonly string[] | undefined;
let systemCaCacheFilled = false;

/**
 * CA roots for one fetch. `bundled` returns undefined (Node's default
 * store). `system` unions the OS store with the bundled roots: corporate
 * CAs installed in the OS store verify, and public roots keep working
 * even where the OS store is sparse. Any loader failure or an empty
 * system store falls back to undefined (bundled) rather than failing
 * every fetch. The production result is cached for the process; adding
 * a CA to the OS store takes effect on restart.
 */
export function loadCaCertificates(
  mode: NetworkCaMode,
  load: CaCertificateLoader = defaultCaLoader,
): readonly string[] | undefined {
  if (mode === 'bundled') return undefined;
  const useCache = load === defaultCaLoader;
  if (useCache && systemCaCacheFilled) return cachedSystemCa;
  let result: readonly string[] | undefined;
  try {
    const system = load('system');
    if (system.length === 0) {
      result = undefined;
    } else {
      const seen = new Set<string>();
      const union: string[] = [];
      for (const cert of [...system, ...load('default')]) {
        if (seen.has(cert)) continue;
        seen.add(cert);
        union.push(cert);
      }
      result = union;
    }
  } catch {
    result = undefined;
  }
  if (useCache) {
    cachedSystemCa = result;
    systemCaCacheFilled = true;
  }
  return result;
}

const MAX_CONNECT_RESPONSE_BYTES = 16 * 1024;

/**
 * Opens a TCP socket to the proxy (TLS first for an `https` proxy,
 * verified against `ca` / the default store with the proxy host name),
 * issues `CONNECT targetHost:targetPort`, and resolves with the raw
 * tunnel socket on a 200. The caller layers origin TLS over it, so the
 * proxy never sees plaintext. Proxy authentication is not supported: a
 * 407 (or any non-200) rejects with the status in the message.
 * `signal` aborts at any stage by destroying the socket.
 */
export function openProxyTunnel(
  proxy: ProxyEndpoint,
  targetHost: string,
  targetPort: number,
  signal: AbortSignal,
  ca?: string | readonly string[],
): Promise<Socket> {
  return new Promise<Socket>((resolve, reject) => {
    let settled = false;
    let socket: Socket;
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      socket.destroy();
      reject(error);
    };
    const onAbort = (): void => {
      fail(new Error('proxy connect aborted'));
    };
    if (signal.aborted) {
      reject(new Error('proxy connect aborted'));
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });

    const onConnected = (): void => {
      const authority = `${targetHost}:${targetPort}`;
      socket.write(
        `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\nProxy-Connection: close\r\n\r\n`,
      );
      let buffer = Buffer.alloc(0);
      const onData = (chunk: Buffer): void => {
        buffer = Buffer.concat([buffer, chunk]);
        const headerEnd = buffer.indexOf('\r\n\r\n');
        if (headerEnd === -1) {
          if (buffer.length > MAX_CONNECT_RESPONSE_BYTES) {
            socket.removeListener('data', onData);
            fail(new Error('proxy CONNECT response too large'));
          }
          return;
        }
        socket.removeListener('data', onData);
        const head = buffer.subarray(0, headerEnd).toString('latin1');
        const statusLine = head.split('\r\n')[0] ?? '';
        const status = /^HTTP\/\d(?:\.\d)? (\d{3})(?: |$)/.exec(statusLine)?.[1];
        if (status !== '200') {
          fail(
            new Error(
              `proxy CONNECT failed: ${statusLine.slice(0, 128) || 'no status line'}`,
            ),
          );
          return;
        }
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        // Bytes past the header block already belong to the origin TLS
        // stream; hand them back to the socket before the caller reads.
        const rest = buffer.subarray(headerEnd + 4);
        if (rest.length > 0) socket.unshift(rest);
        resolve(socket);
      };
      socket.on('data', onData);
    };

    if (proxy.protocol === 'https') {
      socket = tlsConnect({
        host: proxy.host,
        port: proxy.port,
        servername: proxy.host,
        rejectUnauthorized: true,
        ...(ca === undefined ? {} : { ca: ca as string | string[] }),
      });
      socket.once('secureConnect', onConnected);
    } else {
      socket = netConnect({ host: proxy.host, port: proxy.port });
      socket.once('connect', onConnected);
    }
    socket.once('error', (error: Error) => fail(error));
    socket.once('close', () => {
      if (!settled) fail(new Error('proxy connection closed during CONNECT'));
    });
  });
}
