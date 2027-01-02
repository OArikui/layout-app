// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createServer as createHttpsServer } from 'node:https';
import type { Server as HttpsServer } from 'node:https';
import { connect, createServer as createTcpServer } from 'node:net';
import type { AddressInfo, Server as TcpServer, Socket } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createHttpsTransport,
  createModulePackNetwork,
} from '../../../src/main/modulepack-network';
import type {
  ModulePackNetworkOptions,
  NetworkTransportRequest,
} from '../../../src/main/modulepack-network';
import { loadCaCertificates, parseResolveProxyResult } from '../../../src/main/network-route';
import type { PackPermission } from '../../../src/shared/modulepack';

describe('parseResolveProxyResult (Chromium session.resolveProxy output)', () => {
  it('parses DIRECT, PROXY and HTTPS entries, first entry wins', () => {
    expect(parseResolveProxyResult('DIRECT')).toEqual({ kind: 'direct' });
    expect(parseResolveProxyResult('PROXY proxy.corp.example:3128; DIRECT')).toEqual({
      kind: 'proxy',
      protocol: 'http',
      host: 'proxy.corp.example',
      port: 3128,
    });
    expect(parseResolveProxyResult('HTTPS proxy.corp.example:8443')).toEqual({
      kind: 'proxy',
      protocol: 'https',
      host: 'proxy.corp.example',
      port: 8443,
    });
    expect(parseResolveProxyResult('PROXY [::1]:3128')).toEqual({
      kind: 'proxy',
      protocol: 'http',
      host: '::1',
      port: 3128,
    });
  });

  it('reports SOCKS and garbage as unsupported instead of falling back to direct', () => {
    expect(parseResolveProxyResult('SOCKS5 proxy.corp.example:1080; DIRECT')).toEqual({
      kind: 'unsupported',
      scheme: 'SOCKS5',
    });
    expect(parseResolveProxyResult('')).toEqual({ kind: 'unsupported', scheme: '' });
    expect(parseResolveProxyResult('PROXY no-port')).toEqual({
      kind: 'unsupported',
      scheme: 'PROXY',
    });
  });
});

describe('loadCaCertificates', () => {
  it('unions system and bundled roots for system mode, deduplicated', () => {
    const load = (kind: 'system' | 'default'): string[] =>
      kind === 'system' ? ['corp-ca', 'shared'] : ['shared', 'public-ca'];
    expect(loadCaCertificates('system', load)).toEqual(['corp-ca', 'shared', 'public-ca']);
  });

  it('returns undefined for bundled mode (Node default store) and on loader failure', () => {
    expect(loadCaCertificates('bundled', () => ['x'])).toBeUndefined();
    expect(
      loadCaCertificates('system', () => {
        throw new Error('no store');
      }),
    ).toBeUndefined();
    expect(loadCaCertificates('system', () => [])).toBeUndefined();
  });
});

function makeNetwork(overrides: Partial<ModulePackNetworkOptions> = {}) {
  const requests: NetworkTransportRequest[] = [];
  const network = createModulePackNetwork({
    isServed: () => true,
    grantedPermissions: (): PackPermission[] => ['network'],
    modulePermissions: (): PackPermission[] => ['network'],
    grantedHosts: () => ['api.example.com', 'other.example.com'],
    appVersion: '0.5.0',
    resolve: async () => [{ address: '93.184.216.34', family: 4 }],
    transport: async (request) => {
      requests.push(request);
      return {
        status: 200,
        statusText: 'OK',
        headers: {},
        body: (async function* () {
          yield new TextEncoder().encode('ok');
        })(),
      };
    },
    log: () => undefined,
    ...overrides,
  });
  return { network, requests };
}

describe('network.fetch proxy routing', () => {
  it('explicit proxy: transport gets the endpoint and no pinned IP', async () => {
    const { network, requests } = makeNetwork({
      networkSettings: () => ({ proxy: 'http://proxy.corp.example:3128', ca: 'bundled' }),
    });
    await expect(
      network.fetch('acme.net', 'panel', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: true });
    expect(requests[0]?.proxy).toEqual({
      protocol: 'http',
      host: 'proxy.corp.example',
      port: 3128,
    });
    // The proxy resolves the name; main pins nothing on this route.
    expect(requests[0]?.ip).toBeUndefined();
    expect(requests[0]?.family).toBeUndefined();
  });

  it('proxied named host: local DNS failure, empty and non-public answers do not block', async () => {
    // Fake-IP proxies (198.18.0.0/15 answers) and split DNS (local lookup
    // fails, only the proxy can resolve) must both work: on the proxy route
    // main does not consult local DNS for a named host at all.
    for (const resolve of [
      async () => {
        throw new Error('ENOTFOUND api.example.com');
      },
      async () => [],
      async () => [{ address: '10.0.0.9', family: 4 }],
      async () => [{ address: '198.18.0.1', family: 4 }],
      async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ],
    ]) {
      const resolveSpy = vi.fn(resolve);
      const { network, requests } = makeNetwork({
        networkSettings: () => ({ proxy: 'http://proxy.corp.example:3128', ca: 'bundled' }),
        resolve: resolveSpy,
      });
      await expect(
        network.fetch('acme.net', 'panel', { url: 'https://api.example.com/' }),
      ).resolves.toMatchObject({ ok: true });
      expect(requests).toHaveLength(1);
      expect(requests[0]?.proxy?.host).toBe('proxy.corp.example');
      expect(requests[0]?.ip).toBeUndefined();
      expect(resolveSpy).not.toHaveBeenCalled();
    }
  });

  it('system route: DNS strictness follows the per-hop route decision', async () => {
    const dnsFail = async (): Promise<never> => {
      throw new Error('ENOTFOUND api.example.com');
    };
    const proxied = makeNetwork({
      networkSettings: () => ({ proxy: 'system', ca: 'bundled' }),
      resolveProxy: async () => 'PROXY proxy.corp.example:3128; DIRECT',
      resolve: dnsFail,
    });
    await expect(
      proxied.network.fetch('acme.net', 'panel', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: true });
    expect(proxied.requests).toHaveLength(1);

    const direct = makeNetwork({
      networkSettings: () => ({ proxy: 'system', ca: 'bundled' }),
      resolveProxy: async () => 'DIRECT',
      resolve: dnsFail,
    });
    await expect(
      direct.network.fetch('acme.net', 'panel', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'network-error' });
    expect(direct.requests).toHaveLength(0);
  });

  it('direct route stays strict: non-public and empty DNS answers are rejected', async () => {
    const privateDns = makeNetwork({
      networkSettings: () => ({ proxy: 'off', ca: 'bundled' }),
      resolve: async () => [{ address: '198.18.0.1', family: 4 }],
    });
    await expect(
      privateDns.network.fetch('acme.net', 'panel', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'host-not-allowed' });
    expect(privateDns.requests).toHaveLength(0);

    const emptyDns = makeNetwork({
      networkSettings: () => ({ proxy: 'off', ca: 'bundled' }),
      resolve: async () => [],
    });
    await expect(
      emptyDns.network.fetch('acme.net', 'panel', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'network-error' });
    expect(emptyDns.requests).toHaveLength(0);
  });

  it('IP-literal hosts stay strict on the proxy route', async () => {
    // IP literals are not declarable/granted hosts (normalizeNetworkUrl
    // rejects them); a non-public literal is still reported as
    // host-not-allowed rather than a generic parameter error, and a public
    // literal keeps the existing rejection. Neither reaches the transport,
    // even if a grant somehow listed the literal.
    for (const url of [
      'https://127.0.0.1/',
      'https://169.254.169.254/',
      'https://10.0.0.9/',
      'https://[::1]/',
      'https://[fd00::1]/',
    ]) {
      const { network, requests } = makeNetwork({
        networkSettings: () => ({ proxy: 'http://proxy.corp.example:3128', ca: 'bundled' }),
        grantedHosts: () => ['127.0.0.1', '169.254.169.254', '10.0.0.9', '::1', 'fd00::1'],
      });
      await expect(network.fetch('acme.net', 'panel', { url })).resolves.toMatchObject({
        ok: false,
        reason: 'host-not-allowed',
      });
      expect(requests).toHaveLength(0);
    }

    const publicLiteral = makeNetwork({
      networkSettings: () => ({ proxy: 'http://proxy.corp.example:3128', ca: 'bundled' }),
      grantedHosts: () => ['93.184.216.34'],
    });
    await expect(
      publicLiteral.network.fetch('acme.net', 'panel', { url: 'https://93.184.216.34/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'invalid-params' });
    expect(publicLiteral.requests).toHaveLength(0);
  });

  it('proxied redirect to a non-public IP literal is rejected before the second hop', async () => {
    const { network, requests } = makeNetwork({
      networkSettings: () => ({ proxy: 'http://proxy.corp.example:3128', ca: 'bundled' }),
      transport: async (request) => {
        requests.push(request);
        return {
          status: 302,
          statusText: 'Found',
          headers: { location: 'https://127.0.0.1/admin' },
          body: (async function* () {
            yield new TextEncoder().encode('');
          })(),
          dispose: () => undefined,
        };
      },
    });
    await expect(
      network.fetch('acme.net', 'panel', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'host-not-allowed' });
    expect(requests).toHaveLength(1);
  });

  it('system proxy: resolveProxy decides per hop; DIRECT stays pinned-direct', async () => {
    const resolveProxy = vi.fn(async (url: string) =>
      url.includes('other.example.com') ? 'DIRECT' : 'PROXY proxy.corp.example:3128; DIRECT',
    );
    const { network, requests } = makeNetwork({
      networkSettings: () => ({ proxy: 'system', ca: 'system' }),
      resolveProxy,
      caCertificates: () => ['corp-ca'],
    });
    await network.fetch('acme.net', 'panel', { url: 'https://api.example.com/' });
    expect(requests[0]?.proxy).toEqual({
      protocol: 'http',
      host: 'proxy.corp.example',
      port: 3128,
    });
    expect(requests[0]?.ca).toEqual(['corp-ca']);
    await network.fetch('acme.net', 'panel', { url: 'https://other.example.com/' });
    expect(requests[1]?.proxy).toBeUndefined();
    expect(resolveProxy).toHaveBeenCalledTimes(2);
  });

  it('off: resolveProxy is never consulted and no proxy is used', async () => {
    const resolveProxy = vi.fn(async () => 'PROXY proxy.corp.example:3128');
    const { network, requests } = makeNetwork({
      networkSettings: () => ({ proxy: 'off', ca: 'bundled' }),
      resolveProxy,
    });
    await network.fetch('acme.net', 'panel', { url: 'https://api.example.com/' });
    expect(resolveProxy).not.toHaveBeenCalled();
    expect(requests[0]?.proxy).toBeUndefined();
    expect(requests[0]?.ca).toBeUndefined();
  });

  it('fails closed on SOCKS system proxy, invalid setting, and resolver failure', async () => {
    for (const overrides of [
      {
        networkSettings: () => ({ proxy: 'system', ca: 'system' as const }),
        resolveProxy: async () => 'SOCKS5 proxy.corp.example:1080; DIRECT',
      },
      { networkSettings: () => ({ proxy: 'not a proxy', ca: 'system' as const }) },
      {
        networkSettings: () => ({ proxy: 'system', ca: 'system' as const }),
        resolveProxy: async () => {
          throw new Error('pac failed');
        },
      },
    ]) {
      const { network, requests } = makeNetwork(overrides);
      await expect(
        network.fetch('acme.net', 'panel', { url: 'https://api.example.com/' }),
      ).resolves.toMatchObject({ ok: false, reason: 'network-error' });
      expect(requests).toHaveLength(0);
    }
  });

  it('re-resolves the proxy route on redirect hops', async () => {
    const resolveProxy = vi.fn(async (url: string) =>
      url.includes('other.example.com')
        ? 'PROXY second.corp.example:8080'
        : 'PROXY first.corp.example:3128',
    );
    const seen: NetworkTransportRequest[] = [];
    const { network } = makeNetwork({
      networkSettings: () => ({ proxy: 'system', ca: 'bundled' }),
      resolveProxy,
      transport: async (request) => {
        seen.push(request);
        const redirect = request.host === 'api.example.com';
        return {
          status: redirect ? 302 : 200,
          statusText: redirect ? 'Found' : 'OK',
          headers: redirect ? { location: 'https://other.example.com/final' } : {},
          body: (async function* () {
            yield new TextEncoder().encode('ok');
          })(),
          dispose: () => undefined,
        };
      },
    });
    await expect(
      network.fetch('acme.net', 'panel', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: true, value: { url: 'https://other.example.com/final' } });
    expect(seen.map((request) => request.proxy?.host)).toEqual([
      'first.corp.example',
      'second.corp.example',
    ]);
  });
});

describe('createHttpsTransport via HTTP CONNECT proxy (real sockets)', () => {
  const fixtureDir = join(__dirname, '..', '..', 'fixtures', 'tls');
  const cert = readFileSync(join(fixtureDir, 'api.example.com-cert.pem'), 'utf8');
  const key = readFileSync(join(fixtureDir, 'api.example.com-key.pem'), 'utf8');
  let origin: HttpsServer | undefined;
  let proxyServer: TcpServer | undefined;
  const sockets = new Set<Socket>();

  afterEach(async () => {
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    await Promise.all([
      new Promise<void>((resolveClose) => origin?.close(() => resolveClose()) ?? resolveClose()),
      new Promise<void>(
        (resolveClose) => proxyServer?.close(() => resolveClose()) ?? resolveClose(),
      ),
    ]);
    origin = undefined;
    proxyServer = undefined;
  });

  async function startOrigin(): Promise<{ port: number; seen: string[] }> {
    const seen: string[] = [];
    origin = createHttpsServer({ cert, key }, (req, res) => {
      const socket = req.socket as typeof req.socket & { servername?: string };
      seen.push(`${socket.servername ?? ''} ${req.headers.host ?? ''}`);
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('via-proxy-ok');
    });
    await new Promise<void>((resolveListen) => origin?.listen(0, '127.0.0.1', resolveListen));
    return { port: (origin.address() as AddressInfo).port, seen };
  }

  /** Minimal CONNECT proxy: tunnels to 127.0.0.1:<authority port>. */
  async function startProxy(
    connectLines: string[],
    refuse = false,
  ): Promise<number> {
    proxyServer = createTcpServer((client) => {
      sockets.add(client);
      client.once('data', (chunk) => {
        const text = chunk.toString('latin1');
        const line = text.split('\r\n')[0] ?? '';
        connectLines.push(line);
        if (refuse) {
          client.end('HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n');
          return;
        }
        const authority = line.split(' ')[1] ?? '';
        const port = Number(authority.split(':').at(-1));
        const upstream = connect(port, '127.0.0.1', () => {
          client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          client.pipe(upstream);
          upstream.pipe(client);
        });
        sockets.add(upstream);
        upstream.on('error', () => client.destroy());
      });
    });
    await new Promise<void>((resolveListen) =>
      proxyServer?.listen(0, '127.0.0.1', resolveListen),
    );
    return (proxyServer.address() as AddressInfo).port;
  }

  function proxiedRequest(proxyPort: number) {
    return {
      host: 'api.example.com',
      ip: '93.184.216.34',
      family: 4,
      path: '/v1/items',
      method: 'GET',
      headers: { 'Accept-Encoding': 'identity' },
      signal: new AbortController().signal,
      proxy: { protocol: 'http' as const, host: '127.0.0.1', port: proxyPort },
    };
  }

  it('tunnels TLS end to end: CONNECT authority, SNI and Host stay the origin host', async () => {
    const { port: originPort, seen } = await startOrigin();
    const connectLines: string[] = [];
    const proxyPort = await startProxy(connectLines);
    const transport = createHttpsTransport({ ca: cert, port: originPort });
    const result = await transport(proxiedRequest(proxyPort));
    expect(result.status).toBe(200);
    let text = '';
    for await (const chunk of result.body) text += new TextDecoder().decode(chunk);
    expect(text).toBe('via-proxy-ok');
    expect(connectLines).toEqual([`CONNECT api.example.com:${originPort} HTTP/1.1`]);
    expect(seen).toEqual([`api.example.com api.example.com:${originPort}`]);
  });

  it('rejects when the proxy refuses CONNECT (407, auth unsupported)', async () => {
    const { port: originPort } = await startOrigin();
    const proxyPort = await startProxy([], true);
    const transport = createHttpsTransport({ ca: cert, port: originPort });
    await expect(transport(proxiedRequest(proxyPort))).rejects.toThrow(/407/);
  });
});
