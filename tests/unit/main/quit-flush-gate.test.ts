// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createQuitFlushGate } from '../../../src/main/window-logic';

function makeGate(overrides: {
  hasPending: () => boolean;
  flush: () => Promise<void>;
}) {
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const quit = vi.fn();
  const gate = createQuitFlushGate({
    hasPending: overrides.hasPending,
    flush: overrides.flush,
    quit,
    schedule: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    cancel: () => undefined,
    warn: () => undefined,
  });
  return { gate, quit, timers };
}

describe('quit flush gate (M3c-2 review)', () => {
  it('passes through immediately when nothing is pending', () => {
    const { gate, quit } = makeGate({
      hasPending: () => false,
      flush: async () => undefined,
    });
    expect(gate.handleBeforeQuit()).toBe(false);
    expect(quit).not.toHaveBeenCalled();
  });

  it('holds the quit until the flush finishes, then re-issues it once', async () => {
    let pending = true;
    let release: () => void = () => undefined;
    const { gate, quit } = makeGate({
      hasPending: () => pending,
      flush: () =>
        new Promise<void>((resolve) => {
          release = () => {
            pending = false;
            resolve();
          };
        }),
    });
    expect(gate.handleBeforeQuit()).toBe(true);
    // Repeated before-quit while flushing is still held, not passed.
    expect(gate.handleBeforeQuit()).toBe(true);
    expect(quit).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));
    // The re-issued quit passes through.
    expect(gate.handleBeforeQuit()).toBe(false);
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('quits at the timeout when the flush never finishes', async () => {
    const { gate, quit, timers } = makeGate({
      hasPending: () => true,
      flush: () => new Promise<void>(() => undefined),
    });
    expect(gate.handleBeforeQuit()).toBe(true);
    expect(timers).toHaveLength(1);
    expect(timers[0]?.ms).toBeLessThanOrEqual(3000);
    timers[0]?.fn();
    expect(quit).toHaveBeenCalledTimes(1);
    expect(gate.handleBeforeQuit()).toBe(false);
  });

  it('quits after a flush failure instead of hanging', async () => {
    let pending = true;
    const { gate, quit } = makeGate({
      hasPending: () => pending,
      flush: async () => {
        pending = false;
        throw new Error('disk full');
      },
    });
    expect(gate.handleBeforeQuit()).toBe(true);
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));
    expect(gate.handleBeforeQuit()).toBe(false);
  });

  it('flushes work queued while the first flush was running', async () => {
    let pendingCount = 2;
    const flush = vi.fn(async () => {
      pendingCount -= 1;
    });
    const { gate, quit } = makeGate({
      hasPending: () => pendingCount > 0,
      flush,
    });
    expect(gate.handleBeforeQuit()).toBe(true);
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));
    expect(flush).toHaveBeenCalledTimes(2);
  });
});
