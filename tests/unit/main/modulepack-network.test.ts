// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import type { Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createHttpsTransport,
  createModulePackNetwork,
  createPinnedLookup,
} from '../../../src/main/modulepack-network';
import type {
  ModulePackNetworkOptions,
  NetworkTransport,
  NetworkTransportRequest,
  NetworkTransportResponse,
} from '../../../src/main/modulepack-network';
import { validateNetworkFetchRequest } from '../../../src/shared/modulepack-bridge';
import type { PackPermission } from '../../../src/shared/modulepack';

function bodyOf(text: string): AsyncIterable<Uint8Array> {
  return (async function* () {
    yield new TextEncoder().encode(text);
  })();
}

function response(partial: Partial<NetworkTransportResponse> = {}): NetworkTransportResponse {
  return {
    status: 200,
    statusText: 'OK',
    headers: { 'content-type': 'text/plain' },
    body: bodyOf('hello'),
    ...partial,
  };
}

function makeNetwork(overrides: Partial<ModulePackNetworkOptions> = {}) {
  const requests: NetworkTransportRequest[] = [];
  const logs: unknown[] = [];
  const network = createModulePackNetwork({
    isServed: () => true,
    grantedPermissions: (): PackPermission[] => ['network'],
    grantedHosts: () => ['api.example.com', 'other.example.com'],
    appVersion: '0.2.0',
    resolve: async () => [{ address: '93.184.216.34', family: 4 }],
    transport: async (request) => {
      requests.push(request);
      return response();
    },
    log: (entry) => logs.push(entry),
    ...overrides,
  });
  return { network, requests, logs };
}

describe('validateNetworkFetchRequest', () => {
  it('accepts a minimal request and rejects unknown fields', () => {
    expect(validateNetworkFetchRequest({ url: 'https://api.example.com/' })).toEqual({
      url: 'https://api.example.com/',
    });
    expect(validateNetworkFetchRequest({ url: 'https://api.example.com/', extra: 1 })).toBeNull();
    expect(validateNetworkFetchRequest({ url: 42 })).toBeNull();
    expect(validateNetworkFetchRequest(null)).toBeNull();
  });

  it('rejects denylisted, duplicate, oversized and control-char headers', () => {
    const base = { url: 'https://api.example.com/' };
    for (const headers of [
      { Host: 'evil.example.com' },
      { cookie: 'a=b' },
      { 'Proxy-Authorization': 'x' },
      { 'Sec-Fetch-Dest': 'empty' },
      { 'Accept-Encoding': 'gzip' },
      { 'User-Agent': 'spoofed' },
      { Expect: '100-continue' },
      { TE: 'trailers' },
      { Trailer: 'x-checksum' },
      { 'Keep-Alive': 'timeout=5' },
      { 'X-Test': 'a', 'x-test': 'b' },
      { 'X-Test': 'x'.repeat(1025) },
      { 'X-Test': 'a\r\nInjected: 1' },
      Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`x-h${i}`, 'v'])),
    ]) {
      expect(validateNetworkFetchRequest({ ...base, headers })).toBeNull();
    }
    expect(
      validateNetworkFetchRequest({ ...base, headers: { Authorization: 'Bearer x' } }),
    ).not.toBeNull();
  });

  it('enforces method/body/timeout rules', () => {
    const base = { url: 'https://api.example.com/' };
    expect(validateNetworkFetchRequest({ ...base, method: 'get' })).toBeNull();
    expect(validateNetworkFetchRequest({ ...base, body: 'x' })).toBeNull();
    expect(validateNetworkFetchRequest({ ...base, method: 'GET', body: 'x' })).toBeNull();
    expect(validateNetworkFetchRequest({ ...base, method: 'HEAD', body: 'x' })).toBeNull();
    expect(
      validateNetworkFetchRequest({ ...base, method: 'POST', body: 'x'.repeat(1024 * 1024) }),
    ).not.toBeNull();
    expect(
      validateNetworkFetchRequest({
        ...base,
        method: 'POST',
        body: 'x'.repeat(1024 * 1024 + 1),
      }),
    ).toBeNull();
    expect(validateNetworkFetchRequest({ ...base, timeoutMs: 999 })).toBeNull();
    expect(validateNetworkFetchRequest({ ...base, timeoutMs: 60_001 })).toBeNull();
    expect(validateNetworkFetchRequest({ ...base, timeoutMs: 60_000 })).not.toBeNull();
  });
});

describe('createModulePackNetwork', () => {
  it('fetches a granted host pinned to the validated IP', async () => {
    const { network, requests, logs } = makeNetwork();
    const result = await network.fetch('acme.network', {
      url: 'https://api.example.com/v1/items?q=secret',
      headers: { Authorization: 'Bearer token' },
    });
    expect(result).toEqual({
      ok: true,
      value: {
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'text/plain' },
        body: 'hello',
        url: 'https://api.example.com/v1/items?q=secret',
      },
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      host: 'api.example.com',
      ip: '93.184.216.34',
      family: 4,
      path: '/v1/items?q=secret',
      method: 'GET',
    });
    expect(requests[0]?.headers['Accept-Encoding']).toBe('identity');
    expect(requests[0]?.headers['User-Agent']).toBe('LayoutApp-ModulePack/0.2.0 (acme.network)');
    // Logs carry no path/query/headers/body.
    expect(logs).toEqual([
      {
        packId: 'acme.network',
        method: 'GET',
        host: 'api.example.com',
        status: 200,
        bytes: 5,
      },
    ]);
  });

  it('denies without serving or grant, before any DNS', async () => {
    const resolve = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    for (const overrides of [
      { isServed: () => false },
      { grantedPermissions: (): PackPermission[] => ['commands'] },
    ]) {
      const { network } = makeNetwork({ resolve, ...overrides });
      await expect(
        network.fetch('acme.network', { url: 'https://api.example.com/' }),
      ).resolves.toMatchObject({ ok: false, reason: 'permission-denied' });
    }
    expect(resolve).not.toHaveBeenCalled();
  });

  it('rejects ungranted hosts and malformed URLs distinctly', async () => {
    const { network, requests } = makeNetwork();
    await expect(
      network.fetch('acme.network', { url: 'https://evil.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'host-not-allowed' });
    await expect(
      network.fetch('acme.network', { url: 'https://sub.api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'host-not-allowed' });
    await expect(
      network.fetch('acme.network', { url: 'http://api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'invalid-params' });
    await expect(
      network.fetch('acme.network', { url: 'https://user@api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'invalid-params' });
    expect(requests).toHaveLength(0);
  });

  it('rejects when any resolved address is not public', async () => {
    for (const addresses of [
      [{ address: '127.0.0.1', family: 4 }],
      [{ address: '169.254.169.254', family: 4 }],
      [
        { address: '93.184.216.34', family: 4 },
        { address: '10.0.0.1', family: 4 },
      ],
      [{ address: '::ffff:127.0.0.1', family: 6 }],
    ]) {
      const { network, requests } = makeNetwork({ resolve: async () => addresses });
      await expect(
        network.fetch('acme.network', { url: 'https://api.example.com/' }),
      ).resolves.toMatchObject({ ok: false, reason: 'host-not-allowed' });
      expect(requests).toHaveLength(0);
    }
  });

  it('reports DNS and transport failures as network-error', async () => {
    const dnsFail = makeNetwork({
      resolve: async () => {
        throw new Error('ENOTFOUND');
      },
    }).network;
    await expect(
      dnsFail.fetch('acme.network', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'network-error' });
    const tlsFail = makeNetwork({
      transport: async () => {
        throw new Error('certificate expired');
      },
    }).network;
    await expect(
      tlsFail.fetch('acme.network', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'network-error' });
  });

  it('follows redirects with revalidation and drops Authorization cross-host', async () => {
    const seen: NetworkTransportRequest[] = [];
    const transport: NetworkTransport = async (request) => {
      seen.push(request);
      if (request.host === 'api.example.com') {
        return response({
          status: 302,
          statusText: 'Found',
          headers: { location: 'https://other.example.com/final' },
          body: bodyOf(''),
        });
      }
      return response({ body: bodyOf('landed') });
    };
    const { network } = makeNetwork({ transport });
    const result = await network.fetch('acme.network', {
      url: 'https://api.example.com/start',
      method: 'POST',
      body: 'payload',
      headers: { Authorization: 'Bearer token', 'Content-Type': 'text/plain' },
    });
    expect(result).toMatchObject({
      ok: true,
      value: { body: 'landed', url: 'https://other.example.com/final' },
    });
    expect(seen).toHaveLength(2);
    // 302 turns POST into GET without body; cross-host drops Authorization.
    expect(seen[1]?.method).toBe('GET');
    expect(seen[1]?.body).toBeUndefined();
    expect(seen[1]?.headers['Authorization']).toBeUndefined();
    expect(seen[1]?.headers['Content-Type']).toBeUndefined();
  });

  it('keeps method/body on 307 and rejects redirects to ungranted hosts', async () => {
    const seen: NetworkTransportRequest[] = [];
    const transport: NetworkTransport = async (request) => {
      seen.push(request);
      if (seen.length === 1) {
        return response({
          status: 307,
          headers: { location: '/again' },
          body: bodyOf(''),
        });
      }
      return response();
    };
    const { network } = makeNetwork({ transport });
    await network.fetch('acme.network', {
      url: 'https://api.example.com/start',
      method: 'POST',
      body: 'payload',
    });
    expect(seen[1]).toMatchObject({ method: 'POST', body: 'payload', path: '/again' });

    const escape = makeNetwork({
      transport: async () =>
        response({
          status: 302,
          headers: { location: 'https://evil.example.com/' },
          body: bodyOf(''),
        }),
    }).network;
    await expect(
      escape.fetch('acme.network', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'host-not-allowed' });
  });

  it('stops after 5 redirects', async () => {
    let calls = 0;
    const { network } = makeNetwork({
      transport: async () => {
        calls += 1;
        return response({
          status: 302,
          headers: { location: 'https://api.example.com/loop' },
          body: bodyOf(''),
        });
      },
    });
    await expect(
      network.fetch('acme.network', { url: 'https://api.example.com/loop' }),
    ).resolves.toMatchObject({ ok: false, reason: 'network-error' });
    expect(calls).toBe(6);
  });

  it('cuts off responses over 2 MiB and strips set-cookie', async () => {
    const big = makeNetwork({
      transport: async () =>
        response({
          headers: { 'set-cookie': 'session=secret', 'x-ok': '1' },
          body: (async function* () {
            yield new Uint8Array(1024 * 1024);
            yield new Uint8Array(1024 * 1024);
            yield new Uint8Array(1);
          })(),
        }),
    }).network;
    await expect(
      big.fetch('acme.network', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'network-error' });

    const cookie = makeNetwork({
      transport: async () => response({ headers: { 'set-cookie': ['a=b', 'c=d'], 'x-ok': '1' } }),
    }).network;
    const result = await cookie.fetch('acme.network', {
      url: 'https://api.example.com/',
    });
    expect(result).toMatchObject({ ok: true, value: { headers: { 'x-ok': '1' } } });
  });

  it('enforces per-pack concurrency, global concurrency and the minute rate', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    const hanging: NetworkTransport = async () => {
      await gate;
      return response();
    };
    const { network } = makeNetwork({ transport: hanging });
    const pending = Array.from({ length: 4 }, () =>
      network.fetch('acme.network', { url: 'https://api.example.com/' }),
    );
    await expect(
      network.fetch('acme.network', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'rate-limited' });
    release?.();
    await Promise.all(pending);

    // Global cap: 4 packs x 4 concurrent fill all 16 slots.
    let releaseGlobal: (() => void) | undefined;
    const globalGate = new Promise<void>((resolveGate) => {
      releaseGlobal = resolveGate;
    });
    const globalNet = makeNetwork({
      transport: async () => {
        await globalGate;
        return response();
      },
    }).network;
    const globalPending: Array<Promise<unknown>> = [];
    for (const packId of ['a.pack', 'b.pack', 'c.pack', 'd.pack']) {
      for (let i = 0; i < 4; i += 1) {
        globalPending.push(globalNet.fetch(packId, { url: 'https://api.example.com/' }));
      }
    }
    await expect(
      globalNet.fetch('e.pack', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'rate-limited' });
    releaseGlobal?.();
    await Promise.all(globalPending);

    let now = 0;
    const rated = makeNetwork({ now: () => now }).network;
    for (let i = 0; i < 60; i += 1) {
      await rated.fetch('acme.network', { url: 'https://api.example.com/' });
    }
    await expect(
      rated.fetch('acme.network', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'rate-limited' });
    now += 60_000;
    await expect(
      rated.fetch('acme.network', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: true });
  });

  it('times out the whole request', async () => {
    let fire: (() => void) | undefined;
    const { network } = makeNetwork({
      setTimer: (fn) => {
        fire = fn;
        return 1;
      },
      clearTimer: () => undefined,
      transport: (request) =>
        new Promise((_resolve, reject) => {
          request.signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    });
    const pending = network.fetch('acme.network', {
      url: 'https://api.example.com/',
      timeoutMs: 1000,
    });
    await vi.waitFor(() => expect(fire).toBeDefined());
    fire?.();
    await expect(pending).resolves.toMatchObject({ ok: false, reason: 'timeout' });
  });

  it('abortPack disposes in-flight requests (revoke path)', async () => {
    const { network } = makeNetwork({
      transport: (request) =>
        new Promise((_resolve, reject) => {
          request.signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    });
    const pending = network.fetch('acme.network', { url: 'https://api.example.com/' });
    await vi.waitFor(() => undefined);
    network.abortPack('acme.network');
    await expect(pending).resolves.toMatchObject({ ok: false, reason: 'disposed' });
    // Other packs are unaffected.
    network.abortPack('other.pack');
  });

  it('rechecks the grant on every redirect hop', async () => {
    let granted = true;
    const { network } = makeNetwork({
      grantedPermissions: (): PackPermission[] => (granted ? ['network'] : []),
      transport: async () => {
        granted = false;
        return response({
          status: 302,
          headers: { location: 'https://api.example.com/next' },
          body: bodyOf(''),
        });
      },
    });
    await expect(
      network.fetch('acme.network', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'permission-denied' });
  });
  it('abortPack also settles a hung DNS lookup', async () => {
    const { network } = makeNetwork({
      resolve: () => new Promise(() => undefined),
    });
    const pending = network.fetch('acme.network', { url: 'https://api.example.com/' });
    network.abortPack('acme.network');
    await expect(pending).resolves.toMatchObject({ ok: false, reason: 'disposed' });
  });
});

describe('address fallback', () => {
  const threeAddresses = async () => [
    { address: '93.184.216.34', family: 4 },
    { address: '93.184.216.35', family: 4 },
    { address: '93.184.216.36', family: 4 },
  ];
  function codedError(code: string): Error {
    return Object.assign(new Error(code), { code });
  }

  it('falls back to the next address on connect failure', async () => {
    const seen: string[] = [];
    const { network } = makeNetwork({
      resolve: threeAddresses,
      transport: async (request) => {
        seen.push(request.ip);
        if (seen.length === 1) throw codedError('ECONNREFUSED');
        return response({ body: bodyOf('second') });
      },
    });
    await expect(
      network.fetch('acme.network', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: true, value: { body: 'second' } });
    expect(seen).toEqual(['93.184.216.34', '93.184.216.35']);
  });

  it('does not fall back on TLS or other non-connect errors', async () => {
    for (const error of [
      codedError('CERT_HAS_EXPIRED'),
      codedError('ERR_TLS_CERT_ALTNAME_INVALID'),
      new Error('socket hang up'),
    ]) {
      let calls = 0;
      const { network } = makeNetwork({
        resolve: threeAddresses,
        transport: async () => {
          calls += 1;
          throw error;
        },
      });
      await expect(
        network.fetch('acme.network', { url: 'https://api.example.com/' }),
      ).resolves.toMatchObject({ ok: false, reason: 'network-error' });
      expect(calls).toBe(1);
    }
  });

  it('tries at most 4 addresses', async () => {
    let calls = 0;
    const { network } = makeNetwork({
      resolve: async () =>
        Array.from({ length: 6 }, (_, i) => ({
          address: `93.184.216.${34 + i}`,
          family: 4,
        })),
      transport: async () => {
        calls += 1;
        throw codedError('EHOSTUNREACH');
      },
    });
    await expect(
      network.fetch('acme.network', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'network-error' });
    expect(calls).toBe(4);
  });

  it('shares one timeout across attempts', async () => {
    let fire: (() => void) | undefined;
    let timerCalls = 0;
    let calls = 0;
    let releaseFirst: (() => void) | undefined;
    const { network } = makeNetwork({
      resolve: threeAddresses,
      setTimer: (fn) => {
        timerCalls += 1;
        fire = fn;
        return 1;
      },
      clearTimer: () => undefined,
      transport: async () => {
        calls += 1;
        await new Promise<void>((resolveGate) => {
          releaseFirst = resolveGate;
        });
        throw codedError('ECONNREFUSED');
      },
    });
    const pending = network.fetch('acme.network', {
      url: 'https://api.example.com/',
      timeoutMs: 1000,
    });
    await vi.waitFor(() => expect(releaseFirst).toBeDefined());
    fire?.();
    releaseFirst?.();
    await expect(pending).resolves.toMatchObject({ ok: false, reason: 'timeout' });
    // No second attempt after the shared timeout fired, and no new timer.
    expect(calls).toBe(1);
    expect(timerCalls).toBe(1);
  });
});

describe('createPinnedLookup', () => {
  it('answers both all:true and all:false shapes', () => {
    const lookup = createPinnedLookup('93.184.216.34', 4);
    const all = vi.fn();
    lookup('api.example.com', { all: true }, all);
    expect(all).toHaveBeenCalledWith(null, [{ address: '93.184.216.34', family: 4 }]);
    const single = vi.fn();
    lookup('api.example.com', {}, single);
    expect(single).toHaveBeenCalledWith(null, '93.184.216.34', 4);
    const singleFalse = vi.fn();
    lookup('api.example.com', { all: false }, singleFalse);
    expect(singleFalse).toHaveBeenCalledWith(null, '93.184.216.34', 4);
  });
});

describe('createHttpsTransport (real socket, local TLS server)', () => {
  // Test-only self-signed fixture; see tests/fixtures/tls/README.md.
  // classifyAddress is not exercised here: this tests the transport alone,
  // pinned to 127.0.0.1 with SNI/Host/certificate bound to the host name.
  const fixtureDir = join(__dirname, '..', '..', 'fixtures', 'tls');
  const cert = readFileSync(join(fixtureDir, 'api.example.com-cert.pem'), 'utf8');
  const key = readFileSync(join(fixtureDir, 'api.example.com-key.pem'), 'utf8');
  let server: Server | undefined;

  afterEach(async () => {
    if (server !== undefined) {
      await new Promise<void>((resolveClose) => server?.close(() => resolveClose()));
      server = undefined;
    }
  });

  async function startServer(): Promise<{
    port: number;
    seen: Array<{ host: string | undefined; sni: string | undefined }>;
  }> {
    const seen: Array<{ host: string | undefined; sni: string | undefined }> = [];
    server = createServer({ cert, key }, (req, res) => {
      const socket = req.socket as typeof req.socket & { servername?: string };
      seen.push({ host: req.headers.host, sni: socket.servername });
      res.writeHead(201, { 'content-type': 'text/plain' });
      res.end('pinned-ok');
    });
    await new Promise<void>((resolveListen) =>
      server?.listen(0, '127.0.0.1', resolveListen),
    );
    const port = (server.address() as AddressInfo).port;
    return { port, seen };
  }

  function transportRequest(host: string) {
    return {
      host,
      ip: '127.0.0.1',
      family: 4,
      path: '/v1/items',
      method: 'GET',
      headers: { 'Accept-Encoding': 'identity' },
      signal: new AbortController().signal,
    };
  }

  it('connects to the pinned IP with Host and SNI set to the host name', async () => {
    const { port, seen } = await startServer();
    const transport = createHttpsTransport({ ca: cert, port });
    const result = await transport(transportRequest('api.example.com'));
    expect(result.status).toBe(201);
    let text = '';
    for await (const chunk of result.body) text += new TextDecoder().decode(chunk);
    expect(text).toBe('pinned-ok');
    expect(seen).toEqual([{ host: `api.example.com:${port}`, sni: 'api.example.com' }]);
  });

  it('fails when the certificate host name does not match', async () => {
    const { port } = await startServer();
    const transport = createHttpsTransport({ ca: cert, port });
    await expect(transport(transportRequest('other.example.com'))).rejects.toMatchObject({
      code: 'ERR_TLS_CERT_ALTNAME_INVALID',
    });
  });
});
