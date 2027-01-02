// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ModulePackBridgeCore } from '../../src/renderer/modulepack-bridge';
import {
  BRIDGE_ABUSE_LIMIT_PER_SECOND,
  BRIDGE_RATE_LIMIT_PER_SECOND,
  parseBridgeMessage,
} from '../../src/shared/modulepack-bridge';
import type { BridgeMessage } from '../../src/shared/modulepack-bridge';
import type { PackPermission } from '../../src/shared/modulepack';

function makeCore(
  permissions: PackPermission[] = ['commands', 'settings'],
  overrides: Partial<ConstructorParameters<typeof ModulePackBridgeCore>[0]> = {},
) {
  const logs: Array<[string, string]> = [];
  const events: Array<[string, Record<string, unknown>]> = [];
  const core = new ModulePackBridgeCore({
    permissions,
    settingsValues: () => ({ wrap: true }),
    storage: async () => ({ ok: true, value: null }),
    networkFetch: async () => ({
      ok: true,
      value: {
        status: 200,
        statusText: 'OK',
        headers: {},
        body: '{"a":1}',
        url: 'https://api.example.com/',
      },
    }),
    files: async () => ({ ok: true, value: null }),
    folders: async () => ({ ok: true, value: null }),
    secretsHas: async () => ({ ok: true, value: true }),
    onLog: (level, message) => logs.push([level, message]),
    onEvent: (method, params) => events.push([method, params]),
    onAbuse: vi.fn(),
    ...overrides,
  });
  return { core, logs, events };
}

function request(id: number, method: string, params: Record<string, unknown> = {}): BridgeMessage {
  return { v: 1, id, kind: 'request', method, params };
}

describe('parseBridgeMessage', () => {
  it('accepts well-formed envelopes and rejects malformed ones', () => {
    expect(parseBridgeMessage(request(1, 'settings.get')).ok).toBe(true);
    expect(
      parseBridgeMessage({ v: 1, id: null, kind: 'event', method: 'lifecycle.ready' }).ok,
    ).toBe(true);
    for (const raw of [
      null,
      'x',
      { v: 2, id: 1, kind: 'request', method: 'settings.get' },
      { v: 1, id: -1, kind: 'request', method: 'settings.get' },
      { v: 1, id: 1, kind: 'event', method: 'lifecycle.ready' },
      { v: 1, id: 1, kind: 'request', method: 'Bad Method' },
      { v: 1, id: 1, kind: 'request', method: 'settings.get', extra: true },
      { v: 1, id: 1, kind: 'request', method: 'settings.get', params: [] },
      {
        v: 1,
        id: 1,
        kind: 'request',
        method: 'log.write',
        params: { message: 'x'.repeat(5000) },
      },
    ]) {
      expect(parseBridgeMessage(raw).ok).toBe(false);
    }
  });
});

describe('ModulePackBridgeCore', () => {
  it('registers/unregisters commands and invokes only registered ones', () => {
    const { core } = makeCore();
    expect(core.handleMessage(request(1, 'commands.register', { id: 'toggle' }))).toMatchObject({
      kind: 'response',
      id: 1,
      result: null,
    });
    expect(core.hasCommand('toggle')).toBe(true);
    const warn = vi.fn();
    expect(core.invokeCommand('toggle', warn)).toMatchObject({
      kind: 'event',
      method: 'command.invoke',
      params: { id: 'toggle' },
    });
    expect(core.invokeCommand('missing', warn)).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
    core.handleMessage(request(2, 'commands.unregister', { id: 'toggle' }));
    expect(core.hasCommand('toggle')).toBe(false);
    expect(core.invokeCommand('toggle', warn)).toBeNull();
  });

  it('enforces permissions per method', () => {
    const { core } = makeCore(['commands']);
    expect(core.handleMessage(request(1, 'settings.get'))).toMatchObject({
      error: { code: 'permission-denied' },
    });
    const noCommands = makeCore([]).core;
    expect(
      noCommands.handleMessage(request(1, 'commands.register', { id: 'toggle' })),
    ).toMatchObject({ error: { code: 'permission-denied' } });
    // log.write needs no permission.
    expect(
      noCommands.handleMessage(request(2, 'log.write', { level: 'info', message: 'hi' })),
    ).toMatchObject({ result: null });
  });

  it('returns own settings values and validates params strictly', () => {
    const { core, logs } = makeCore();
    expect(core.handleMessage(request(1, 'settings.get'))).toMatchObject({
      result: { wrap: true },
    });
    expect(core.handleMessage(request(2, 'settings.get', { key: 'wrap' }))).toMatchObject({
      error: { code: 'invalid-params' },
    });
    expect(core.handleMessage(request(3, 'nope.nope'))).toMatchObject({
      error: { code: 'unknown-method' },
    });
    expect(core.handleMessage(request(4, 'commands.register', { id: 'bad id!' }))).toMatchObject({
      error: { code: 'invalid-params' },
    });
    expect(
      core.handleMessage(request(5, 'log.write', { level: 'info', message: 'x'.repeat(1025) })),
    ).toMatchObject({ error: { code: 'invalid-params' } });
    core.handleMessage(request(6, 'log.write', { level: 'warn', message: 'careful' }));
    expect(logs).toEqual([['warn', 'careful']]);
  });

  it('forwards only known module events', () => {
    const { core, events } = makeCore();
    const event = (method: string, params: Record<string, unknown>) =>
      core.handleMessage({ v: 1, id: null, kind: 'event', method, params });
    event('lifecycle.ready', {});
    event('input.keydown', { code: 'KeyR', key: 'r', ctrlKey: true });
    event('evil.event', {});
    expect(events).toEqual([
      ['lifecycle.ready', {}],
      ['input.keydown', { code: 'KeyR', key: 'r', ctrlKey: true }],
    ]);
  });

  it('contains forged forwarded keys: ready gate, chord/F-key only, 20/s cap', () => {
    let now = 1_000_000;
    const { core, events } = makeCore(['commands', 'settings'], { now: () => now });
    const key = (params: Record<string, unknown>) =>
      core.handleMessage({ v: 1, id: null, kind: 'event', method: 'input.keydown', params });
    const forwarded = () => events.filter(([method]) => method === 'input.keydown').length;
    // Before lifecycle.ready everything is dropped, even valid chords.
    key({ code: 'KeyN', key: 'n', ctrlKey: true, altKey: true });
    expect(forwarded()).toBe(0);
    core.handleMessage({ v: 1, id: null, kind: 'event', method: 'lifecycle.ready', params: {} });
    // Plain keys, shift-only, Escape and malformed params are dropped.
    key({ code: 'KeyR', key: 'r' });
    key({ code: 'KeyR', key: 'R', shiftKey: true });
    key({ code: 'Escape', key: 'Escape' });
    key({ code: 42, key: 'x', ctrlKey: true });
    key({ code: 'F25', key: 'F25' });
    expect(forwarded()).toBe(0);
    // Chords and F-keys pass.
    key({ code: 'KeyN', key: 'n', ctrlKey: true, altKey: true });
    key({ code: 'F11', key: 'F11' });
    key({ code: 'F24', key: 'F24' });
    expect(forwarded()).toBe(3);
    // Cap: 20 per second, excess dropped, window resets.
    for (let i = 0; i < 30; i += 1) key({ code: 'KeyR', key: 'r', ctrlKey: true });
    expect(forwarded()).toBe(20);
    now += 1_001;
    key({ code: 'KeyR', key: 'r', ctrlKey: true });
    expect(forwarded()).toBe(21);
  });

  it('rate-limits beyond the per-second budget and disconnects on abuse', () => {
    let now = 1_000_000;
    const onAbuse = vi.fn();
    const { core } = makeCore(['commands', 'settings'], { now: () => now, onAbuse });
    let limited: BridgeMessage | Promise<BridgeMessage> | null = null;
    for (let i = 0; i < BRIDGE_RATE_LIMIT_PER_SECOND + 1; i += 1) {
      limited = core.handleMessage(request(i, 'settings.get'));
    }
    expect(limited).toMatchObject({ error: { code: 'rate-limited' } });
    expect(core.isDisposed).toBe(false);
    // After the window passes, requests work again.
    now += 1_001;
    expect(core.handleMessage(request(9999, 'settings.get'))).toMatchObject({
      result: { wrap: true },
    });

    const flood = makeCore(['commands', 'settings'], { now: () => now, onAbuse });
    for (let i = 0; i < BRIDGE_ABUSE_LIMIT_PER_SECOND + 1; i += 1) {
      flood.core.handleMessage(request(i, 'settings.get'));
    }
    expect(flood.core.isDisposed).toBe(true);
    expect(onAbuse).toHaveBeenCalledOnce();
    expect(flood.core.handleMessage(request(1, 'settings.get'))).toBeNull();
  });

  it('times out host requests and rejects pending ones on dispose', async () => {
    const timers: Array<() => void> = [];
    const { core } = makeCore(['commands', 'settings'], {
      setTimer: (fn) => {
        timers.push(fn);
        return timers.length;
      },
      clearTimer: () => undefined,
    });
    const posted: BridgeMessage[] = [];
    const ping = core.ping((message) => posted.push(message));
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ kind: 'request', method: 'lifecycle.ping' });
    const rejection = expect(ping).rejects.toMatchObject({ code: 'timeout' });
    timers[0]?.();
    await rejection;

    const second = core.ping((message) => posted.push(message));
    const disposed = expect(second).rejects.toMatchObject({ code: 'disposed' });
    core.dispose();
    await disposed;
    await expect(core.ping(() => undefined)).rejects.toMatchObject({ code: 'disposed' });
  });

  it('resolves host requests from matching responses only', async () => {
    const { core } = makeCore();
    const posted: BridgeMessage[] = [];
    const ping = core.ping((message) => posted.push(message));
    const id = posted[0]?.id ?? -1;
    core.handleMessage({
      v: 1,
      id: id + 99,
      kind: 'response',
      method: 'lifecycle.ping',
      result: 'x',
    });
    core.handleMessage({ v: 1, id, kind: 'response', method: 'lifecycle.ping', result: 'pong' });
    await expect(ping).resolves.toBe('pong');
  });
});

describe('bridge storage methods (M3c-2)', () => {
  it('forwards storage operations and maps errors', async () => {
    const seen: unknown[] = [];
    const { core } = makeCore(['storage'], {
      storage: async (request) => {
        seen.push(request);
        if (request.op === 'get') return { ok: true, value: 7 };
        if (request.op === 'keys') return { ok: true, value: ['a'] };
        return { ok: true, value: null };
      },
    });
    await expect(core.handleMessage(request(1, 'storage.get', { key: 'count' }))).resolves.toMatchObject({ result: 7 });
    await expect(core.handleMessage(request(2, 'storage.set', { key: 'count', value: { n: 1 } }))).resolves.toMatchObject({ result: null });
    await expect(core.handleMessage(request(3, 'storage.keys'))).resolves.toMatchObject({ result: ['a'] });
    await expect(core.handleMessage(request(4, 'storage.remove', { key: 'count' }))).resolves.toMatchObject({ result: null });
    expect(seen).toEqual([
      { op: 'get', key: 'count' },
      { op: 'set', key: 'count', value: { n: 1 } },
      { op: 'keys' },
      { op: 'remove', key: 'count' },
    ]);
  });

  it('maps storage write-failed and rate-limited to their own bridge codes', async () => {
    const failed = makeCore(['storage'], {
      storage: async () => ({ ok: false, reason: 'write-failed' }),
    }).core;
    await expect(
      failed.handleMessage(request(1, 'storage.set', { key: 'a', value: 1 })),
    ).resolves.toMatchObject({ error: { code: 'write-failed' } });
    const limited = makeCore(['storage'], {
      storage: async () => ({ ok: false, reason: 'rate-limited' }),
    }).core;
    await expect(
      limited.handleMessage(request(1, 'storage.set', { key: 'a', value: 1 })),
    ).resolves.toMatchObject({ error: { code: 'rate-limited' } });
  });

  it('denies storage without the permission and rejects bad params', async () => {
    const { core } = makeCore(['commands']);
    expect(core.handleMessage(request(1, 'storage.get', { key: 'a' }))).toMatchObject({
      error: { code: 'permission-denied' },
    });
    const { core: withStorage } = makeCore(['storage']);
    expect(withStorage.handleMessage(request(1, 'storage.get', { key: 'bad key' }))).toMatchObject({
      error: { code: 'invalid-params' },
    });
    expect(
      withStorage.handleMessage(request(2, 'storage.set', { key: 'a', value: 1, extra: true })),
    ).toMatchObject({ error: { code: 'invalid-params' } });
    expect(
      withStorage.handleMessage(
        request(3, 'storage.set', { key: 'a', value: 'x'.repeat(300 * 1024) }),
      ),
    ).toMatchObject({ error: { code: 'quota-exceeded' } });
  });

  it('parseBridgeMessage accepts a large storage value but not unknown fields', () => {
    const big = 'x'.repeat(100 * 1024);
    expect(
      parseBridgeMessage(request(1, 'storage.set', { key: 'a', value: big })).ok,
    ).toBe(true);
    expect(
      parseBridgeMessage({ v: 1, id: 1, kind: 'request', method: 'storage.set', params: { key: 'a', value: big, extra: 1 } }).ok,
    ).toBe(false);
    expect(
      parseBridgeMessage(request(2, 'storage.set', { key: 'a', value: 'x'.repeat(300 * 1024) })).ok,
    ).toBe(false);
  });
  it('network.fetch needs the network permission and forwards to main (M3c-4)', async () => {
    const denied = makeCore(['commands']).core;
    expect(
      denied.handleMessage(request(1, 'network.fetch', { url: 'https://api.example.com/' })),
    ).toMatchObject({ error: { code: 'permission-denied' } });

    const { core } = makeCore(['network']);
    await expect(
      core.handleMessage(request(2, 'network.fetch', { url: 'https://api.example.com/' })),
    ).resolves.toMatchObject({ result: { status: 200, body: '{"a":1}' } });
    expect(
      core.handleMessage(
        request(3, 'network.fetch', {
          url: 'https://api.example.com/',
          headers: { Cookie: 'a=b' },
        }),
      ),
    ).toMatchObject({ error: { code: 'invalid-params' } });

    const failing = makeCore(['network'], {
      networkFetch: async () => ({
        ok: false,
        reason: 'host-not-allowed',
        message: 'host is not in the granted list: evil.example.com',
      }),
    }).core;
    await expect(
      failing.handleMessage(request(4, 'network.fetch', { url: 'https://evil.example.com/' })),
    ).resolves.toMatchObject({ error: { code: 'host-not-allowed' } });
  });

  it('parseBridgeMessage accepts a 1 MiB network body and 2 MiB response', () => {
    expect(
      parseBridgeMessage(
        request(1, 'network.fetch', {
          url: 'https://api.example.com/',
          method: 'POST',
          body: 'x'.repeat(1024 * 1024),
        }),
      ).ok,
    ).toBe(true);
    expect(
      parseBridgeMessage(
        request(2, 'network.fetch', {
          url: 'https://api.example.com/',
          method: 'POST',
          body: 'x'.repeat(1024 * 1024 + 1),
        }),
      ).ok,
    ).toBe(false);
    expect(
      parseBridgeMessage({
        v: 1,
        id: 3,
        kind: 'response',
        method: 'network.fetch',
        result: { status: 200, body: 'x'.repeat(2 * 1024 * 1024) },
      }).ok,
    ).toBe(true);
    expect(
      parseBridgeMessage({
        v: 1,
        id: 4,
        kind: 'response',
        method: 'network.fetch',
        result: { status: 200, body: 'x'.repeat(2 * 1024 * 1024 + 1) },
      }).ok,
    ).toBe(false);
  });

});

describe('bridge secrets methods (M4a-2)', () => {
  it('secrets.has needs the secrets permission and forwards the id', async () => {
    const denied = makeCore(['network']).core;
    expect(denied.handleMessage(request(1, 'secrets.has', { id: 'api_key' }))).toMatchObject({
      error: { code: 'permission-denied' },
    });

    const seen: string[] = [];
    const { core } = makeCore(['network', 'secrets'], {
      secretsHas: async (id) => {
        seen.push(id);
        return { ok: true, value: false };
      },
    });
    await expect(core.handleMessage(request(2, 'secrets.has', { id: 'api_key' }))).resolves.toMatchObject(
      { result: false },
    );
    expect(seen).toEqual(['api_key']);
    for (const params of [{}, { id: 'API_KEY' }, { id: 42 }, { id: 'api_key', extra: 1 }]) {
      expect(
        core.handleMessage(request(3, 'secrets.has', params as Record<string, unknown>)),
      ).toMatchObject({ error: { code: 'invalid-params' } });
    }
  });

  it('secrets.has propagates undeclared as invalid-params', async () => {
    const { core } = makeCore(['secrets'], {
      secretsHas: async () => ({
        ok: false,
        reason: 'invalid-params',
        message: 'secret is not declared by this pack',
      }),
    });
    await expect(
      core.handleMessage(request(1, 'secrets.has', { id: 'nope' })),
    ).resolves.toMatchObject({ error: { code: 'invalid-params' } });
    expect(
      parseBridgeMessage({ v: 1, id: 2, kind: 'request', method: 'secrets.has', params: 'x' }),
    ).toMatchObject({ ok: false, code: 'invalid-params' });
  });

  it('network.fetch auth needs both network and secrets permissions', async () => {
    const auth = { secret: 'api_key', header: 'Authorization', prefix: 'Bearer ' };
    const params = { url: 'https://api.example.com/', auth };
    const networkOnly = makeCore(['network']).core;
    expect(networkOnly.handleMessage(request(1, 'network.fetch', params))).toMatchObject({
      error: { code: 'permission-denied' },
    });

    const forwarded: unknown[] = [];
    const { core } = makeCore(['network', 'secrets'], {
      networkFetch: async (fetchRequest) => {
        forwarded.push(fetchRequest);
        return {
          ok: true,
          value: {
            status: 200,
            statusText: 'OK',
            headers: {},
            body: '{}',
            url: 'https://api.example.com/',
          },
        };
      },
    });
    await expect(core.handleMessage(request(2, 'network.fetch', params))).resolves.toMatchObject({
      result: { status: 200 },
    });
    expect(forwarded).toEqual([{ url: 'https://api.example.com/', auth }]);
    // A colliding pack header is invalid-params at the bridge too.
    expect(
      core.handleMessage(
        request(3, 'network.fetch', {
          ...params,
          headers: { authorization: 'Bearer <redacted>' },
        }),
      ),
    ).toMatchObject({ error: { code: 'invalid-params' } });
  });

  it('propagates secret-unavailable as its own bridge code', async () => {
    const { core } = makeCore(['network', 'secrets'], {
      networkFetch: async () => ({
        ok: false,
        reason: 'secret-unavailable',
        message: 'secret is unavailable',
      }),
    });
    await expect(
      core.handleMessage(
        request(1, 'network.fetch', {
          url: 'https://api.example.com/',
          auth: { secret: 'api_key', header: 'Authorization' },
        }),
      ),
    ).resolves.toMatchObject({ error: { code: 'secret-unavailable' } });
  });
});

describe('bridge files methods (M3c-5)', () => {
  it('needs the files permission and forwards with a host-built title', async () => {
    const denied = makeCore(['commands']).core;
    expect(denied.handleMessage(request(1, 'files.open'))).toMatchObject({
      error: { code: 'permission-denied' },
    });

    const seen: unknown[] = [];
    const { core } = makeCore(['files'], {
      files: async (request) => {
        seen.push(request);
        if (request.op === 'open') return { ok: true, value: { handle: 'fh_x', name: 'a.txt', size: 1 } };
        if (request.op === 'readText') return { ok: true, value: { text: 'hi', size: 2 } };
        return { ok: true, value: null };
      },
      fileDialogTitle: (op) => `Acme — ${op}`,
    });
    await expect(
      core.handleMessage(
        request(2, 'files.open', { accept: [{ description: 'Text', extensions: ['txt'] }] }),
      ),
    ).resolves.toMatchObject({ result: { name: 'a.txt' } });
    await expect(
      core.handleMessage(request(3, 'files.save', { suggestedName: 'out.txt' })),
    ).resolves.toMatchObject({ result: null });
    await expect(
      core.handleMessage(request(4, 'files.readText', { handle: 'fh_x' })),
    ).resolves.toMatchObject({ result: { text: 'hi', size: 2 } });
    await expect(
      core.handleMessage(request(5, 'files.writeText', { handle: 'fh_x', text: 'yo' })),
    ).resolves.toMatchObject({ result: null });
    await expect(
      core.handleMessage(request(6, 'files.release', { handle: 'fh_x' })),
    ).resolves.toMatchObject({ result: null });
    expect(seen).toEqual([
      { op: 'open', accept: [{ description: 'Text', extensions: ['txt'] }], dialogTitle: 'Acme — open' },
      { op: 'save', suggestedName: 'out.txt', dialogTitle: 'Acme — save' },
      { op: 'readText', handle: 'fh_x' },
      { op: 'writeText', handle: 'fh_x', text: 'yo' },
      { op: 'release', handle: 'fh_x' },
    ]);
  });

  it('refuses dialogs while hidden or unfocused, but not handle operations', async () => {
    for (const overrides of [{ isVisible: () => false }, { isWindowFocused: () => false }]) {
      const { core } = makeCore(['files'], overrides);
      expect(core.handleMessage(request(1, 'files.open'))).toMatchObject({
        error: { code: 'permission-denied', message: 'module is not visible or focused' },
      });
      expect(core.handleMessage(request(2, 'files.save'))).toMatchObject({
        error: { code: 'permission-denied', message: 'module is not visible or focused' },
      });
      await expect(
        core.handleMessage(request(3, 'files.release', { handle: 'fh_x' })),
      ).resolves.toMatchObject({ result: null });
    }
  });

  it('rejects pack-supplied dialogTitle, paths and unknown fields', async () => {
    const { core } = makeCore(['files']);
    for (const [method, params] of [
      ['files.open', { dialogTitle: 'spoofed' }],
      ['files.open', { path: '/etc/passwd' }],
      ['files.save', { defaultPath: '/tmp/x.txt' }],
      ['files.save', { suggestedName: '../x.txt' }],
      ['files.readText', { handle: 'fh_x', extra: 1 }],
      ['files.writeText', { handle: 'fh_x', text: 'x', op: 'open' }],
    ] as const) {
      expect(core.handleMessage(request(1, method, { ...params }))).toMatchObject({
        error: { code: 'invalid-params' },
      });
    }
  });

  it('maps files error reasons to bridge codes', async () => {
    const { core } = makeCore(['files'], {
      files: async () => ({ ok: false, reason: 'path-denied', message: 'protected' }),
    });
    await expect(core.handleMessage(request(1, 'files.open'))).resolves.toMatchObject({
      error: { code: 'path-denied', message: 'protected' },
    });
  });

  it('parseBridgeMessage bounds files params and readText results', () => {
    expect(
      parseBridgeMessage(request(1, 'files.writeText', { handle: 'fh_x', text: 'x'.repeat(1024 * 1024) })).ok,
    ).toBe(true);
    const oversized = parseBridgeMessage(
      request(2, 'files.writeText', { handle: 'fh_x', text: 'x'.repeat(1024 * 1024 + 1) }),
    );
    expect(oversized).toMatchObject({ ok: false, code: 'quota-exceeded' });
    expect(
      parseBridgeMessage(request(3, 'files.open', { dialogTitle: 'spoofed' })),
    ).toMatchObject({ ok: false, code: 'invalid-params' });
    expect(
      parseBridgeMessage(request(4, 'files.readText', { handle: 'fh_x', path: '/etc/passwd' })).ok,
    ).toBe(false);
    expect(
      parseBridgeMessage({
        v: 1,
        id: 5,
        kind: 'response',
        method: 'files.readText',
        result: { text: 'x'.repeat(1024 * 1024), size: 1024 * 1024 },
      }).ok,
    ).toBe(true);
    expect(
      parseBridgeMessage({
        v: 1,
        id: 6,
        kind: 'response',
        method: 'files.readText',
        result: { text: 'x'.repeat(1024 * 1024 + 1), size: 1024 * 1024 + 1 },
      }).ok,
    ).toBe(false);
  });
});

describe('bridge folders methods (M4c)', () => {
  it('needs the folders permission and forwards with a host-built title', async () => {
    const denied = makeCore(['files']).core;
    expect(denied.handleMessage(request(1, 'folders.open'))).toMatchObject({
      error: { code: 'permission-denied' },
    });

    const seen: unknown[] = [];
    const { core } = makeCore(['folders'], {
      folders: async (request) => {
        seen.push(request);
        if (request.op === 'open') return { ok: true, value: { handle: 'fd_AAAAAAAAAAAAAAAAAAAAAA', name: 'work' } };
        if (request.op === 'list') {
          return { ok: true, value: [{ name: 'notes.txt', kind: 'file', size: 6 }] };
        }
        if (request.op === 'readText') return { ok: true, value: { text: 'hi', size: 2 } };
        return { ok: true, value: null };
      },
      folderDialogTitle: () => 'Acme — Open a folder',
    });
    await expect(core.handleMessage(request(2, 'folders.open'))).resolves.toMatchObject({
      result: { name: 'work' },
    });
    await expect(
      core.handleMessage(request(3, 'folders.list', { handle: 'fd_AAAAAAAAAAAAAAAAAAAAAA' })),
    ).resolves.toMatchObject({ result: [{ name: 'notes.txt', kind: 'file', size: 6 }] });
    await expect(
      core.handleMessage(request(4, 'folders.list', { handle: 'fd_AAAAAAAAAAAAAAAAAAAAAA', path: 'sub' })),
    ).resolves.toMatchObject({ result: [{ name: 'notes.txt', kind: 'file', size: 6 }] });
    await expect(
      core.handleMessage(request(5, 'folders.readText', { handle: 'fd_AAAAAAAAAAAAAAAAAAAAAA', path: 'notes.txt' })),
    ).resolves.toMatchObject({ result: { text: 'hi', size: 2 } });
    await expect(
      core.handleMessage(request(6, 'folders.release', { handle: 'fd_AAAAAAAAAAAAAAAAAAAAAA' })),
    ).resolves.toMatchObject({ result: null });
    expect(seen).toEqual([
      { op: 'open', dialogTitle: 'Acme — Open a folder' },
      { op: 'list', handle: 'fd_AAAAAAAAAAAAAAAAAAAAAA' },
      { op: 'list', handle: 'fd_AAAAAAAAAAAAAAAAAAAAAA', path: 'sub' },
      { op: 'readText', handle: 'fd_AAAAAAAAAAAAAAAAAAAAAA', path: 'notes.txt' },
      { op: 'release', handle: 'fd_AAAAAAAAAAAAAAAAAAAAAA' },
    ]);
  });

  it('refuses the folder dialog while hidden or unfocused, but not handle operations', async () => {
    for (const overrides of [{ isVisible: () => false }, { isWindowFocused: () => false }]) {
      const { core } = makeCore(['folders'], overrides);
      expect(core.handleMessage(request(1, 'folders.open'))).toMatchObject({
        error: { code: 'permission-denied', message: 'module is not visible or focused' },
      });
      await expect(
        core.handleMessage(request(2, 'folders.list', { handle: 'fd_AAAAAAAAAAAAAAAAAAAAAA' })),
      ).resolves.toMatchObject({ result: null });
    }
  });

  it('rejects pack-supplied dialogTitle, absolute paths and traversal', async () => {
    const { core } = makeCore(['folders']);
    for (const [method, params] of [
      ['folders.open', { dialogTitle: 'spoofed' }],
      ['folders.open', { path: '/home/user' }],
      ['folders.list', { handle: 'fd_AAAAAAAAAAAAAAAAAAAAAA', path: '../secret' }],
      ['folders.list', { handle: 'fd_AAAAAAAAAAAAAAAAAAAAAA', path: '/etc' }],
      ['folders.readText', { handle: 'fd_AAAAAAAAAAAAAAAAAAAAAA', path: 'sub\\..\\secret' }],
      ['folders.readText', { handle: 'fd_AAAAAAAAAAAAAAAAAAAAAA', path: '' }],
      ['folders.readText', { handle: 'fd_AAAAAAAAAAAAAAAAAAAAAA' }],
      ['folders.release', { handle: 'fd_AAAAAAAAAAAAAAAAAAAAAA', extra: 1 }],
    ] as const) {
      expect(core.handleMessage(request(1, method, { ...params }))).toMatchObject({
        error: { code: 'invalid-params' },
      });
    }
  });

  it('maps folders error reasons and bounds list/readText results', async () => {
    const { core } = makeCore(['folders'], {
      folders: async () => ({ ok: false, reason: 'path-denied', message: 'protected' }),
    });
    await expect(core.handleMessage(request(1, 'folders.open'))).resolves.toMatchObject({
      error: { code: 'path-denied', message: 'protected' },
    });
    const entries = Array.from({ length: 1000 }, (_, i) => ({
      name: `f${i}.txt`,
      kind: 'file',
      size: 1,
    }));
    expect(
      parseBridgeMessage({
        v: 1,
        id: 2,
        kind: 'response',
        method: 'folders.list',
        result: entries,
      }).ok,
    ).toBe(true);
    expect(
      parseBridgeMessage({
        v: 1,
        id: 3,
        kind: 'response',
        method: 'folders.list',
        result: [...entries, { name: 'x.txt', kind: 'file', size: 1 }],
      }).ok,
    ).toBe(false);
    expect(
      parseBridgeMessage({
        v: 1,
        id: 4,
        kind: 'response',
        method: 'folders.list',
        result: [{ name: 'sub', kind: 'dir', size: 3 }],
      }).ok,
    ).toBe(false);
    expect(
      parseBridgeMessage({
        v: 1,
        id: 5,
        kind: 'response',
        method: 'folders.readText',
        result: { text: 'x'.repeat(1024 * 1024 + 1), size: 1024 * 1024 + 1 },
      }).ok,
    ).toBe(false);
  });
});

describe('per-module effective permissions (M4b)', () => {
  it('denies every capability the narrowed module did not declare, sibling unaffected', async () => {
    // Pack granted everything; this module declared only `storage`, so the
    // bridge receives the effective set ['storage'].
    const { core: quiet } = makeCore(['storage']);
    const denied: Array<[string, Record<string, unknown>]> = [
      ['commands.register', { id: 'toggle' }],
      ['settings.get', {}],
      ['network.fetch', { url: 'https://api.example.com/' }],
      [
        'network.fetch',
        {
          url: 'https://api.example.com/',
          auth: { secret: 'api_key', header: 'Authorization' },
        },
      ],
      ['secrets.has', { id: 'api_key' }],
      ['files.open', {}],
      ['folders.open', {}],
    ];
    let id = 1;
    for (const [method, params] of denied) {
      expect(quiet.handleMessage(request(id, method, params))).toMatchObject({
        error: { code: 'permission-denied' },
      });
      id += 1;
    }
    await expect(
      quiet.handleMessage(request(id, 'storage.get', { key: 'count' })),
    ).resolves.toMatchObject({ result: null });

    // The sibling module with the full effective set is unaffected.
    const { core: panel } = makeCore([
      'commands',
      'settings',
      'storage',
      'network',
      'files',
      'secrets',
    ]);
    await expect(
      panel.handleMessage(request(1, 'network.fetch', { url: 'https://api.example.com/' })),
    ).resolves.toMatchObject({ result: { status: 200 } });
    await expect(
      panel.handleMessage(request(2, 'secrets.has', { id: 'api_key' })),
    ).resolves.toMatchObject({ result: true });
  });

  it('propagates secrets.has rate limiting from main as rate-limited', async () => {
    const { core } = makeCore(['secrets'], {
      secretsHas: async () => ({
        ok: false,
        reason: 'rate-limited',
        message: 'secrets.has rate limit exceeded for this pack',
      }),
    });
    await expect(
      core.handleMessage(request(1, 'secrets.has', { id: 'api_key' })),
    ).resolves.toMatchObject({ error: { code: 'rate-limited' } });
  });
});
