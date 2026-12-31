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
    core.handleMessage({
      v: 1,
      id: null,
      kind: 'event',
      method: 'input.keydown',
      params: { code: 'KeyR', key: 'r' },
    });
    core.handleMessage({
      v: 1,
      id: null,
      kind: 'event',
      method: 'evil.event',
      params: {},
    });
    expect(events).toEqual([['input.keydown', { code: 'KeyR', key: 'r' }]]);
  });

  it('rate-limits beyond the per-second budget and disconnects on abuse', () => {
    let now = 1_000_000;
    const onAbuse = vi.fn();
    const { core } = makeCore(['commands', 'settings'], { now: () => now, onAbuse });
    let limited: BridgeMessage | null = null;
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
