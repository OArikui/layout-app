import { describe, expect, it, vi } from 'vitest';
import { createFlushBarrier, decideResources } from '../../../src/main/resource-logic';

describe('decideResources', () => {
  const base = {
    windowsHidden: true,
    hiddenSince: 1_000,
    now: 1_000,
    releaseWhenHidden: '15min' as const,
    lowerPriorityWhenHidden: true,
  };

  it('keeps windows visible and restores priority when not hidden', () => {
    expect(decideResources({ ...base, windowsHidden: false, hiddenSince: null })).toEqual({
      release: false,
      keep: true,
      lowerPriority: false,
      restorePriority: true,
      trimMemory: false,
    });
  });

  it('waits for the preset delay before releasing', () => {
    const decision = decideResources({ ...base, now: 1_000 + 60_000 });
    expect(decision.release).toBe(false);
    expect(decision.keep).toBe(true);
    expect(decision.lowerPriority).toBe(true);
    expect(decision.trimMemory).toBe(true);
  });

  it('releases once the hidden time reaches the delay', () => {
    const decision = decideResources({ ...base, now: 1_000 + 15 * 60_000 });
    expect(decision.release).toBe(true);
    expect(decision.keep).toBe(false);
  });

  it('never releases with the never preset', () => {
    const decision = decideResources({
      ...base,
      releaseWhenHidden: 'never',
      now: 1_000 + 30 * 24 * 60 * 60_000,
    });
    expect(decision.release).toBe(false);
    expect(decision.keep).toBe(true);
  });

  it('honors the E2E override and the immediately value', () => {
    expect(decideResources({ ...base, now: 1_500, releaseMsOverride: 400 }).release).toBe(true);
    expect(
      decideResources({
        ...base,
        releaseWhenHidden: 'immediately',
        now: 1_000,
      }).release,
    ).toBe(true);
  });

  it('does not lower priority when the option is off', () => {
    const decision = decideResources({ ...base, lowerPriorityWhenHidden: false });
    expect(decision.lowerPriority).toBe(false);
    expect(decision.restorePriority).toBe(true);
  });
});

describe('createFlushBarrier', () => {
  function create() {
    vi.useFakeTimers();
    const done = vi.fn();
    const barrier = createFlushBarrier({
      schedule: (fn, ms) => setTimeout(fn, ms),
      cancel: (handle) => clearTimeout(handle),
      timeoutMs: 1000,
      onDone: done,
    });
    return { barrier, done };
  }

  it('succeeds only when every window acknowledges success', () => {
    const { barrier, done } = create();
    expect(barrier.start(['main', 'win-a'])).toBe(true);
    barrier.ack('main', true);
    expect(done).not.toHaveBeenCalled();
    barrier.ack('win-a', true);
    expect(done).toHaveBeenCalledWith(true);
    vi.useRealTimers();
  });

  it('fails when one window reports a failed save', () => {
    const { barrier, done } = create();
    barrier.start(['main', 'win-a']);
    barrier.ack('main', true);
    barrier.ack('win-a', false);
    expect(done).toHaveBeenCalledWith(false);
    vi.useRealTimers();
  });

  it('fails on timeout and ignores late acknowledgements', () => {
    const { barrier, done } = create();
    barrier.start(['main']);
    vi.advanceTimersByTime(1000);
    expect(done).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledWith(false);
    barrier.ack('main', true);
    expect(done).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('treats a window that disappeared as an unknown save', () => {
    const { barrier, done } = create();
    barrier.start(['main', 'win-a']);
    barrier.ack('main', true);
    barrier.windowClosed('win-a');
    expect(done).toHaveBeenCalledWith(false);
    vi.useRealTimers();
  });

  it('does not start twice and can start again after completion', () => {
    const { barrier, done } = create();
    barrier.start(['main']);
    expect(barrier.start(['main'])).toBe(false);
    barrier.ack('main', true);
    expect(done).toHaveBeenCalledWith(true);
    expect(barrier.start(['main'])).toBe(true);
    vi.useRealTimers();
  });

  it('completes immediately for an empty label list', () => {
    const { barrier, done } = create();
    expect(barrier.start([])).toBe(true);
    expect(done).toHaveBeenCalledWith(true);
    vi.useRealTimers();
  });
});
