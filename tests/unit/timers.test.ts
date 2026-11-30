import { describe, expect, it } from 'vitest';
import { createTimerScheduler } from '../../src/renderer/timers';
import type { TimerDeps } from '../../src/renderer/timers';

/** Deterministic clock with injectable timer functions (no real timers, no DOM). */
function fakeClock(): { deps: TimerDeps; advance(ms: number): void } {
  let nowMs = 0;
  let seq = 0;
  const pending = new Map<number, { at: number; fn: () => void }>();
  const deps: TimerDeps = {
    now: () => nowMs,
    setTimeout: (fn, ms) => {
      const id = ++seq;
      pending.set(id, { at: nowMs + ms, fn });
      return id;
    },
    clearTimeout: (handle) => {
      pending.delete(handle as number);
    },
    requestAnimationFrame: (fn) => {
      const id = ++seq;
      pending.set(id, { at: nowMs + 16, fn: () => fn(nowMs) });
      return id;
    },
    cancelAnimationFrame: (handle) => {
      pending.delete(handle as number);
    },
  };
  const advance = (ms: number): void => {
    const target = nowMs + ms;
    // Callbacks may re-arm intervals, so always pick the earliest due entry.
    for (let guard = 0; guard < 10_000; guard += 1) {
      let nextId: number | undefined;
      let nextAt = Infinity;
      for (const [id, item] of pending) {
        if (item.at <= target && item.at < nextAt) {
          nextId = id;
          nextAt = item.at;
        }
      }
      if (nextId === undefined) break;
      const item = pending.get(nextId);
      pending.delete(nextId);
      nowMs = nextAt;
      item?.fn();
    }
    nowMs = target;
  };
  return { deps, advance };
}

describe('visibility-linked timer scheduler', () => {
  it('fires intervals while visible and pauses them while hidden (catchUp: once)', () => {
    const clock = fakeClock();
    const scheduler = createTimerScheduler(clock.deps);
    let calls = 0;
    scheduler.setInterval(() => {
      calls += 1;
    }, 1000);

    clock.advance(1000);
    expect(calls).toBe(1);
    scheduler.setVisible(false);
    clock.advance(5000);
    expect(calls).toBe(1); // hidden callbacks never fire
    scheduler.setVisible(true);
    expect(calls).toBe(2); // default catchUp refreshes the display once
    clock.advance(999);
    expect(calls).toBe(2);
    clock.advance(1);
    expect(calls).toBe(3);
  });

  it('honours catchUp: none', () => {
    const clock = fakeClock();
    const scheduler = createTimerScheduler(clock.deps);
    let calls = 0;
    scheduler.setInterval(() => {
      calls += 1;
    }, 1000, { catchUp: 'none' });

    clock.advance(1000);
    scheduler.setVisible(false);
    scheduler.setVisible(true);
    expect(calls).toBe(1); // no immediate fire on resume
    clock.advance(1000);
    expect(calls).toBe(2);
  });

  it('preserves the remaining time of a paused timeout', () => {
    const clock = fakeClock();
    const scheduler = createTimerScheduler(clock.deps);
    let calls = 0;
    scheduler.setTimeout(() => {
      calls += 1;
    }, 1000);

    clock.advance(400);
    scheduler.setVisible(false);
    clock.advance(5000);
    expect(calls).toBe(0);
    scheduler.setVisible(true);
    clock.advance(599);
    expect(calls).toBe(0);
    clock.advance(1);
    expect(calls).toBe(1);
  });

  it('does not start timers created while hidden until visible', () => {
    const clock = fakeClock();
    const scheduler = createTimerScheduler(clock.deps, false);
    expect(scheduler.isVisible()).toBe(false);
    let timeoutCalls = 0;
    let intervalCalls = 0;
    scheduler.setTimeout(() => {
      timeoutCalls += 1;
    }, 1000);
    scheduler.setInterval(() => {
      intervalCalls += 1;
    }, 500);

    clock.advance(2000);
    expect(timeoutCalls).toBe(0);
    expect(intervalCalls).toBe(0);
    scheduler.setVisible(true);
    expect(intervalCalls).toBe(1); // catchUp: once
    clock.advance(1000);
    expect(timeoutCalls).toBe(1);
    expect(intervalCalls).toBeGreaterThanOrEqual(2);
  });

  it('pauses rAF while hidden and requests a new frame on resume', () => {
    const clock = fakeClock();
    const scheduler = createTimerScheduler(clock.deps);
    const times: number[] = [];
    scheduler.requestAnimationFrame((time) => times.push(time));

    scheduler.setVisible(false);
    clock.advance(1000);
    expect(times).toEqual([]);
    scheduler.setVisible(true);
    clock.advance(16);
    expect(times.length).toBe(1);
    expect(typeof times[0]).toBe('number');
  });

  it('clear(id) and dispose() cancel every pending callback', () => {
    const clock = fakeClock();
    const scheduler = createTimerScheduler(clock.deps);
    let intervalCalls = 0;
    let timeoutCalls = 0;
    const interval = scheduler.setInterval(() => {
      intervalCalls += 1;
    }, 1000);
    scheduler.setTimeout(() => {
      timeoutCalls += 1;
    }, 1000);
    scheduler.clear(interval);
    clock.advance(2000);
    expect(intervalCalls).toBe(0);
    expect(timeoutCalls).toBe(1);

    const second = scheduler.setInterval(() => {
      intervalCalls += 1;
    }, 1000);
    expect(second).not.toBe(interval); // opaque, unique ids
    scheduler.dispose();
    clock.advance(10_000);
    expect(timeoutCalls).toBe(1);
    expect(intervalCalls).toBe(0);
    scheduler.setVisible(true); // no-op after dispose
    clock.advance(10_000);
    expect(intervalCalls).toBe(0);
  });
});
