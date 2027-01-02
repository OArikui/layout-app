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
    // 'panel' declares everything; any other module id declares nothing,
    // so per-module narrowing tests can use a sibling id (M4b).
    modulePermissions: (_packId, moduleId): PackPermission[] =>
      moduleId === 'panel'
        ? ['commands', 'settings', 'storage', 'network', 'files', 'secrets']
        : [],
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


  it('validates auth strictly (M4a-2)', () => {
    const base = { url: 'https://api.example.com/' };
    expect(
      validateNetworkFetchRequest({
        ...base,
        auth: { secret: 'api_key', header: 'Authorization', prefix: 'Bearer ' },
      }),
    ).toEqual({
      ...base,
      auth: { secret: 'api_key', header: 'Authorization', prefix: 'Bearer ' },
    });
    expect(
      validateNetworkFetchRequest({ ...base, auth: { secret: 'api_key', header: 'X-Api-Key' } }),
    ).not.toBeNull();
    expect(
      validateNetworkFetchRequest({
        ...base,
        auth: { secret: 'api_key', header: 'X-Api-Key', prefix: '' },
      }),
    ).not.toBeNull();
    expect(
      validateNetworkFetchRequest({
        ...base,
        auth: { secret: 'api_key', header: 'X-Api-Key', prefix: 'x'.repeat(32) },
      }),
    ).not.toBeNull();
    for (const auth of [
      { secret: 'api_key' },
      { header: 'Authorization' },
      { secret: 'api_key', header: 'Authorization', extra: 1 },
      { secret: 'API_KEY', header: 'Authorization' },
      { secret: '1key', header: 'Authorization' },
      { secret: '', header: 'Authorization' },
      { secret: 'api_key', header: '' },
      { secret: 'api_key', header: 'Bad Header' },
      { secret: 'api_key', header: 'Host' },
      { secret: 'api_key', header: 'cookie' },
      { secret: 'api_key', header: 'Content-Length' },
      { secret: 'api_key', header: 'Proxy-Authorization' },
      { secret: 'api_key', header: 'Sec-Fetch-Dest' },
      { secret: 'api_key', header: 'User-Agent' },
      { secret: 'api_key', header: 'Connection' },
      { secret: 'api_key', header: 'Authorization', prefix: 'x'.repeat(33) },
      { secret: 'api_key', header: 'Authorization', prefix: 'Bearer\r\n' },
      { secret: 'api_key', header: 'Authorization', prefix: '鍵 ' },
      { secret: 'api_key', header: 'Authorization', prefix: 42 },
      'api_key',
      null,
    ]) {
      expect(validateNetworkFetchRequest({ ...base, auth })).toBeNull();
    }
    // Collision with a pack-supplied header is case-insensitive.
    expect(
      validateNetworkFetchRequest({
        ...base,
        headers: { authorization: 'Bearer <redacted>' },
        auth: { secret: 'api_key', header: 'Authorization', prefix: 'Bearer ' },
      }),
    ).toBeNull();
    expect(
      validateNetworkFetchRequest({
        ...base,
        headers: { 'X-Other': 'v' },
        auth: { secret: 'api_key', header: 'Authorization', prefix: 'Bearer ' },
      }),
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
    const result = await network.fetch('acme.network', 'panel', {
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
        network.fetch('acme.network', 'panel', { url: 'https://api.example.com/' }),
      ).resolves.toMatchObject({ ok: false, reason: 'permission-denied' });
    }
    expect(resolve).not.toHaveBeenCalled();
  });

  it('rejects ungranted hosts and malformed URLs distinctly', async () => {
    const { network, requests } = makeNetwork();
    await expect(
      network.fetch('acme.network', 'panel', { url: 'https://evil.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'host-not-allowed' });
    await expect(
      network.fetch('acme.network', 'panel', { url: 'https://sub.api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'host-not-allowed' });
    await expect(
      network.fetch('acme.network', 'panel', { url: 'http://api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'invalid-params' });
    await expect(
      network.fetch('acme.network', 'panel', { url: 'https://user@api.example.com/' }),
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
        network.fetch('acme.network', 'panel', { url: 'https://api.example.com/' }),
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
      dnsFail.fetch('acme.network', 'panel', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'network-error' });
    const tlsFail = makeNetwork({
      transport: async () => {
        throw new Error('certificate expired');
      },
    }).network;
    await expect(
      tlsFail.fetch('acme.network', 'panel', { url: 'https://api.example.com/' }),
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
    const result = await network.fetch('acme.network', 'panel', {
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
    await network.fetch('acme.network', 'panel', {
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
      escape.fetch('acme.network', 'panel', { url: 'https://api.example.com/' }),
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
      network.fetch('acme.network', 'panel', { url: 'https://api.example.com/loop' }),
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
      big.fetch('acme.network', 'panel', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'network-error' });

    const cookie = makeNetwork({
      transport: async () => response({ headers: { 'set-cookie': ['a=b', 'c=d'], 'x-ok': '1' } }),
    }).network;
    const result = await cookie.fetch('acme.network', 'panel', {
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
      network.fetch('acme.network', 'panel', { url: 'https://api.example.com/' }),
    );
    await expect(
      network.fetch('acme.network', 'panel', { url: 'https://api.example.com/' }),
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
        globalPending.push(globalNet.fetch(packId, 'panel', { url: 'https://api.example.com/' }));
      }
    }
    await expect(
      globalNet.fetch('e.pack', 'panel', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'rate-limited' });
    releaseGlobal?.();
    await Promise.all(globalPending);

    let now = 0;
    const rated = makeNetwork({ now: () => now }).network;
    for (let i = 0; i < 60; i += 1) {
      await rated.fetch('acme.network', 'panel', { url: 'https://api.example.com/' });
    }
    await expect(
      rated.fetch('acme.network', 'panel', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'rate-limited' });
    now += 60_000;
    await expect(
      rated.fetch('acme.network', 'panel', { url: 'https://api.example.com/' }),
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
    const pending = network.fetch('acme.network', 'panel', {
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
    const pending = network.fetch('acme.network', 'panel', { url: 'https://api.example.com/' });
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
      network.fetch('acme.network', 'panel', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'permission-denied' });
  });
  it('abortPack also settles a hung DNS lookup', async () => {
    const { network } = makeNetwork({
      resolve: () => new Promise(() => undefined),
    });
    const pending = network.fetch('acme.network', 'panel', { url: 'https://api.example.com/' });
    network.abortPack('acme.network');
    await expect(pending).resolves.toMatchObject({ ok: false, reason: 'disposed' });
  });
});

describe('secret injection (M4a-2)', () => {
  const FAKE_SECRET = 'sk-fake-injection-123';
  const authRequest = {
    url: 'https://api.example.com/v1/items',
    auth: { secret: 'api_key', header: 'Authorization', prefix: 'Bearer ' },
  };

  function makeAuthNetwork(overrides: Partial<ModulePackNetworkOptions> = {}) {
    const resolveSecret = vi.fn(async () => FAKE_SECRET as string | null);
    const made = makeNetwork({
      grantedPermissions: (): PackPermission[] => ['network', 'secrets'],
      grantedSecrets: () => [{ id: 'api_key', hosts: ['api.example.com'] }],
      declaredSecrets: () => [{ id: 'api_key', hosts: ['api.example.com'] }],
      resolveSecret,
      ...overrides,
    });
    return { ...made, resolveSecret };
  }

  it('injects prefix + value just before sending, nowhere else', async () => {
    const { network, requests, logs, resolveSecret } = makeAuthNetwork();
    const result = await network.fetch('acme.secrets', 'panel', authRequest);
    expect(result).toMatchObject({ ok: true, value: { status: 200, body: 'hello' } });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.headers['Authorization']).toBe(`Bearer ${FAKE_SECRET}`);
    expect(resolveSecret).toHaveBeenCalledWith('acme.secrets', 'api_key');
    // The value appears in neither the response nor the log entry.
    expect(JSON.stringify(result)).not.toContain(FAKE_SECRET);
    expect(JSON.stringify(logs)).not.toContain(FAKE_SECRET);
  });

  it('injects without a prefix into a custom header', async () => {
    const { network, requests } = makeAuthNetwork();
    await network.fetch('acme.secrets', 'panel', {
      url: 'https://api.example.com/',
      auth: { secret: 'api_key', header: 'X-Api-Key' },
    });
    expect(requests[0]?.headers['X-Api-Key']).toBe(FAKE_SECRET);
    expect(requests[0]?.headers['Authorization']).toBeUndefined();
  });

  it('fails host-not-allowed outside the secret hosts, before resolving', async () => {
    const { network, requests, resolveSecret } = makeAuthNetwork();
    // other.example.com is a granted network host, but not a secret host.
    await expect(
      network.fetch('acme.secrets', 'panel', { ...authRequest, url: 'https://other.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'host-not-allowed' });
    expect(requests).toHaveLength(0);
    expect(resolveSecret).not.toHaveBeenCalled();
  });

  it('requires the host in granted and declared (intersection)', async () => {
    // Declaration shrank since consent: granted still lists both hosts.
    const shrunkDeclared = makeAuthNetwork({
      grantedSecrets: () => [
        { id: 'api_key', hosts: ['api.example.com', 'other.example.com'] },
      ],
    });
    await expect(
      shrunkDeclared.network.fetch('acme.secrets', 'panel', {
        ...authRequest,
        url: 'https://other.example.com/',
      }),
    ).resolves.toMatchObject({ ok: false, reason: 'host-not-allowed' });
    // Grant is narrower than the declaration (hand-edited manifest).
    const shrunkGrant = makeAuthNetwork({
      declaredSecrets: () => [
        { id: 'api_key', hosts: ['api.example.com', 'other.example.com'] },
      ],
    });
    await expect(
      shrunkGrant.network.fetch('acme.secrets', 'panel', {
        ...authRequest,
        url: 'https://other.example.com/',
      }),
    ).resolves.toMatchObject({ ok: false, reason: 'host-not-allowed' });
    expect(shrunkDeclared.requests).toHaveLength(0);
    expect(shrunkGrant.requests).toHaveLength(0);
  });

  it('distinguishes missing permission, undeclared and ungranted secrets', async () => {
    const noPermission = makeAuthNetwork({
      grantedPermissions: (): PackPermission[] => ['network'],
    });
    await expect(noPermission.network.fetch('acme.secrets', 'panel', authRequest)).resolves.toMatchObject(
      { ok: false, reason: 'permission-denied' },
    );
    const undeclared = makeAuthNetwork({ declaredSecrets: () => [] });
    await expect(undeclared.network.fetch('acme.secrets', 'panel', authRequest)).resolves.toMatchObject({
      ok: false,
      reason: 'invalid-params',
    });
    const ungranted = makeAuthNetwork({ grantedSecrets: () => [] });
    await expect(ungranted.network.fetch('acme.secrets', 'panel', authRequest)).resolves.toMatchObject({
      ok: false,
      reason: 'permission-denied',
    });
    for (const made of [noPermission, undeclared, ungranted]) {
      expect(made.requests).toHaveLength(0);
      expect(made.resolveSecret).not.toHaveBeenCalled();
    }
  });

  it('omits the header on redirect hops outside the secret hosts', async () => {
    const seen: NetworkTransportRequest[] = [];
    const transport: NetworkTransport = async (request) => {
      seen.push(request);
      if (request.host === 'api.example.com' && request.path === '/start') {
        return response({
          status: 302,
          headers: { location: 'https://other.example.com/mid' },
          body: bodyOf(''),
        });
      }
      if (request.host === 'other.example.com') {
        return response({
          status: 302,
          headers: { location: 'https://api.example.com/final' },
          body: bodyOf(''),
        });
      }
      return response({ body: bodyOf('landed') });
    };
    const { network, resolveSecret } = makeAuthNetwork({ transport });
    const result = await network.fetch('acme.secrets', 'panel', {
      url: 'https://api.example.com/start',
      auth: { secret: 'api_key', header: 'X-Api-Key' },
    });
    expect(result).toMatchObject({ ok: true, value: { body: 'landed' } });
    expect(seen.map((entry) => entry.headers['X-Api-Key'])).toEqual([
      FAKE_SECRET,
      undefined,
      FAKE_SECRET,
    ]);
    // Resolved per eligible hop, never cached across hops.
    expect(resolveSecret).toHaveBeenCalledTimes(2);
  });

  it('reports unset/unavailable secrets as secret-unavailable without sending', async () => {
    const unset = makeAuthNetwork({ resolveSecret: async () => null });
    const unsetResult = await unset.network.fetch('acme.secrets', 'panel', authRequest);
    expect(unsetResult).toMatchObject({ ok: false, reason: 'secret-unavailable' });
    expect(unset.requests).toHaveLength(0);

    const throwing = makeAuthNetwork({
      resolveSecret: async () => {
        throw new Error(`decrypt failed for ${FAKE_SECRET}`);
      },
    });
    const throwResult = await throwing.network.fetch('acme.secrets', 'panel', authRequest);
    expect(throwResult).toMatchObject({ ok: false, reason: 'secret-unavailable' });
    expect(JSON.stringify(throwResult)).not.toContain(FAKE_SECRET);
    expect(throwing.requests).toHaveLength(0);

    const noResolver = makeNetwork({
      grantedPermissions: (): PackPermission[] => ['network', 'secrets'],
      grantedSecrets: () => [{ id: 'api_key', hosts: ['api.example.com'] }],
      declaredSecrets: () => [{ id: 'api_key', hosts: ['api.example.com'] }],
    });
    await expect(noResolver.network.fetch('acme.secrets', 'panel', authRequest)).resolves.toMatchObject({
      ok: false,
      reason: 'secret-unavailable',
    });
  });

  it('refuses non-ASCII or control-char values as secret-unavailable', async () => {
    for (const value of ['鍵-123', 'sk-1\r\nInjected: 1', 'sk-1\t2']) {
      const { network, requests } = makeAuthNetwork({
        resolveSecret: async () => value,
      });
      const result = await network.fetch('acme.secrets', 'panel', authRequest);
      expect(result).toMatchObject({ ok: false, reason: 'secret-unavailable' });
      expect(JSON.stringify(result)).not.toContain(value);
      expect(requests).toHaveLength(0);
    }
  });

  it('never leaks the value through transport error text', async () => {
    const { network, logs } = makeAuthNetwork({
      transport: async () => {
        throw new Error(`Invalid character in header content: Bearer ${FAKE_SECRET}`);
      },
    });
    const result = await network.fetch('acme.secrets', 'panel', authRequest);
    expect(result).toEqual({ ok: false, reason: 'network-error', message: 'request failed' });
    expect(JSON.stringify(result)).not.toContain(FAKE_SECRET);
    expect(JSON.stringify(logs)).not.toContain(FAKE_SECRET);
  });

  it('rejects a pack header colliding with the injection header', async () => {
    const { network, requests, resolveSecret } = makeAuthNetwork();
    await expect(
      network.fetch('acme.secrets', 'panel', {
        ...authRequest,
        headers: { authorization: 'Bearer <redacted>' },
      }),
    ).resolves.toMatchObject({ ok: false, reason: 'invalid-params' });
    expect(requests).toHaveLength(0);
    expect(resolveSecret).not.toHaveBeenCalled();
  });

  it('aborts while waiting for the secret queue (unload)', async () => {
    const { network, requests } = makeAuthNetwork({
      resolveSecret: () => new Promise<string | null>(() => undefined),
    });
    const pending = network.fetch('acme.secrets', 'panel', authRequest);
    await vi.waitFor(() => undefined);
    network.abortPack('acme.secrets');
    await expect(pending).resolves.toMatchObject({ ok: false, reason: 'disposed' });
    expect(requests).toHaveLength(0);
  });

  it('counts the secret queue wait in the request timeout', async () => {
    let fire: (() => void) | undefined;
    const { network, requests } = makeAuthNetwork({
      setTimer: (fn) => {
        fire = fn;
        return 1;
      },
      clearTimer: () => undefined,
      resolveSecret: () => new Promise<string | null>(() => undefined),
    });
    const pending = network.fetch('acme.secrets', 'panel', { ...authRequest, timeoutMs: 1000 });
    await vi.waitFor(() => expect(fire).toBeDefined());
    fire?.();
    await expect(pending).resolves.toMatchObject({ ok: false, reason: 'timeout' });
    expect(requests).toHaveLength(0);
  });

  it('re-checks grant and host after resolving', async () => {
    let permissions: PackPermission[] = ['network', 'secrets'];
    const revoked = makeAuthNetwork({
      grantedPermissions: () => permissions,
      resolveSecret: async () => {
        permissions = ['network'];
        return FAKE_SECRET;
      },
    });
    const revokedResult = await revoked.network.fetch('acme.secrets', 'panel', authRequest);
    expect(revokedResult).toMatchObject({ ok: false, reason: 'permission-denied' });
    expect(JSON.stringify(revokedResult)).not.toContain(FAKE_SECRET);
    expect(revoked.requests).toHaveLength(0);

    let grantedHosts = ['api.example.com', 'other.example.com'];
    const hostRevoked = makeAuthNetwork({
      grantedHosts: () => grantedHosts,
      resolveSecret: async () => {
        grantedHosts = ['other.example.com'];
        return FAKE_SECRET;
      },
    });
    await expect(
      hostRevoked.network.fetch('acme.secrets', 'panel', authRequest),
    ).resolves.toMatchObject({ ok: false, reason: 'host-not-allowed' });
    expect(hostRevoked.requests).toHaveLength(0);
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
    const seen: Array<string | undefined> = [];
    const { network } = makeNetwork({
      resolve: threeAddresses,
      transport: async (request) => {
        seen.push(request.ip);
        if (seen.length === 1) throw codedError('ECONNREFUSED');
        return response({ body: bodyOf('second') });
      },
    });
    await expect(
      network.fetch('acme.network', 'panel', { url: 'https://api.example.com/' }),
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
        network.fetch('acme.network', 'panel', { url: 'https://api.example.com/' }),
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
      network.fetch('acme.network', 'panel', { url: 'https://api.example.com/' }),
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
    const pending = network.fetch('acme.network', 'panel', {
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


  it('injects the secret header over a real TLS socket (M4a-2)', async () => {
    const seenAuth: Array<string | undefined> = [];
    server = createServer({ cert, key }, (req, res) => {
      seenAuth.push(req.headers.authorization);
      if (req.url === '/redirect') {
        res.writeHead(302, { location: '/final' });
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('injected-ok');
    });
    await new Promise<void>((resolveListen) =>
      server?.listen(0, '127.0.0.1', resolveListen),
    );
    const port = (server.address() as AddressInfo).port;
    const httpsTransport = createHttpsTransport({ ca: cert, port });
    // The controller only connects to public addresses, so the test
    // transport rewrites the pinned IP to loopback; SNI, Host and
    // certificate verification still bind to api.example.com, and the
    // header travels over the real socket.
    const transport: NetworkTransport = (request) =>
      httpsTransport({ ...request, ip: '127.0.0.1', family: 4 });
    const logs: unknown[] = [];
    const network = createModulePackNetwork({
      isServed: () => true,
      grantedPermissions: (): PackPermission[] => ['network', 'secrets'],
      modulePermissions: (): PackPermission[] => ['network', 'secrets'],
      grantedHosts: () => ['api.example.com'],
      grantedSecrets: () => [{ id: 'api_key', hosts: ['api.example.com'] }],
      declaredSecrets: () => [{ id: 'api_key', hosts: ['api.example.com'] }],
      resolveSecret: async () => 'sk-tls-fake-456',
      appVersion: '0.4.0',
      resolve: async () => [{ address: '93.184.216.34', family: 4 }],
      transport,
      log: (entry) => logs.push(entry),
    });
    const result = await network.fetch('acme.secrets', 'panel', {
      url: 'https://api.example.com/redirect',
      auth: { secret: 'api_key', header: 'Authorization', prefix: 'Bearer ' },
    });
    expect(result).toMatchObject({
      ok: true,
      value: { status: 200, body: 'injected-ok', url: 'https://api.example.com/final' },
    });
    // Same-host redirect hop is injected again.
    expect(seenAuth).toEqual(['Bearer sk-tls-fake-456', 'Bearer sk-tls-fake-456']);
    expect(JSON.stringify(result)).not.toContain('sk-tls-fake-456');
    expect(JSON.stringify(logs)).not.toContain('sk-tls-fake-456');
  });

  it('fails when the certificate host name does not match', async () => {
    const { port } = await startServer();
    const transport = createHttpsTransport({ ca: cert, port });
    await expect(transport(transportRequest('other.example.com'))).rejects.toMatchObject({
      code: 'ERR_TLS_CERT_ALTNAME_INVALID',
    });
  });
});

describe('per-module permissions (M4b)', () => {
  it('denies a module that does not declare network even when the pack is granted', async () => {
    const { network, requests } = makeNetwork();
    // 'quiet' declares nothing in the harness; 'panel' declares everything.
    await expect(
      network.fetch('acme.network', 'quiet', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'permission-denied' });
    expect(requests).toHaveLength(0);
    // The sibling module is unaffected.
    await expect(
      network.fetch('acme.network', 'panel', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: true });
    expect(requests).toHaveLength(1);
  });

  it('denies an unknown module id (no declaration in the served snapshot)', async () => {
    const { network, requests } = makeNetwork({ modulePermissions: () => null });
    await expect(
      network.fetch('acme.network', 'panel', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: false, reason: 'permission-denied' });
    expect(requests).toHaveLength(0);
  });

  it('needs the module to declare secrets for auth, not just network', async () => {
    const resolveSecret = vi.fn(async () => 'sk-module-fake' as string | null);
    const { network, requests } = makeNetwork({
      grantedPermissions: (): PackPermission[] => ['network', 'secrets'],
      // 'panel' declares network only; 'vault' declares both.
      modulePermissions: (_packId, moduleId): PackPermission[] =>
        moduleId === 'vault' ? ['network', 'secrets'] : ['network'],
      grantedSecrets: () => [{ id: 'api_key', hosts: ['api.example.com'] }],
      declaredSecrets: () => [{ id: 'api_key', hosts: ['api.example.com'] }],
      resolveSecret,
    });
    const auth = { secret: 'api_key', header: 'Authorization', prefix: 'Bearer ' };
    // Plain fetch works for the network-only module...
    await expect(
      network.fetch('acme.secrets', 'panel', { url: 'https://api.example.com/' }),
    ).resolves.toMatchObject({ ok: true });
    // ...but auth is permission-denied and the secret is never resolved.
    await expect(
      network.fetch('acme.secrets', 'panel', { url: 'https://api.example.com/', auth }),
    ).resolves.toMatchObject({ ok: false, reason: 'permission-denied' });
    expect(resolveSecret).not.toHaveBeenCalled();
    // The sibling declaring secrets injects normally.
    await expect(
      network.fetch('acme.secrets', 'vault', { url: 'https://api.example.com/', auth }),
    ).resolves.toMatchObject({ ok: true });
    expect(requests.at(-1)?.headers['Authorization']).toBe('Bearer ' + 'sk-module-fake');
  });
});
