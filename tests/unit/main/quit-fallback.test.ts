// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createQuitFallback } from '../../../src/main/quit-fallback';

function setup(delayMs = 3000) {
  const scheduled: Array<{ fn: () => void; ms: number }> = [];
  let next = 0;
  const schedule = vi.fn((fn: () => void, ms: number) => {
    next += 1;
    scheduled.push({ fn, ms });
    return next;
  });
  const cancel = vi.fn((_handle: number) => undefined);
  const forceExit = vi.fn(() => undefined);
  const fallback = createQuitFallback({ delayMs, schedule, cancel, forceExit });
  return {
    fallback,
    schedule,
    cancel,
    forceExit,
    fire: () => {
      const entry = scheduled[0];
      if (!entry) throw new Error('nothing scheduled');
      entry.fn();
    },
  };
}

describe('quit hard-exit fallback', () => {
  it('arms one timer with the configured delay and forces exit when it fires', () => {
    const s = setup();
    s.fallback.arm();
    expect(s.schedule).toHaveBeenCalledTimes(1);
    expect(s.schedule.mock.calls[0]?.[1]).toBe(3000);
    expect(s.forceExit).not.toHaveBeenCalled();
    s.fire();
    expect(s.forceExit).toHaveBeenCalledTimes(1);
  });

  it('does not stack timers or fire again after it already fired', () => {
    const s = setup();
    s.fallback.arm();
    s.fallback.arm();
    expect(s.schedule).toHaveBeenCalledTimes(1);
    s.fire();
    s.fallback.arm();
    expect(s.schedule).toHaveBeenCalledTimes(1);
    expect(s.forceExit).toHaveBeenCalledTimes(1);
  });

  it('cancels a pending timer when the app quits normally', () => {
    const s = setup();
    s.fallback.arm();
    s.fallback.cancel();
    expect(s.cancel).toHaveBeenCalledTimes(1);
    s.fallback.cancel();
    expect(s.cancel).toHaveBeenCalledTimes(1);
  });
});
