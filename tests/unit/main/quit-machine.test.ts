// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createQuitMachine } from '../../../src/main/window-logic';

interface Scheduled {
  readonly fn: () => void;
  readonly ms: number;
}

function setup() {
  const scheduled: Scheduled[] = [];
  let nextHandle = 0;
  const schedule = vi.fn((fn: () => void, ms: number) => {
    nextHandle += 1;
    scheduled.push({ fn, ms });
    return nextHandle;
  });
  const cancel = vi.fn((_handle: number) => undefined);
  const quit = vi.fn(() => undefined);
  const machine = createQuitMachine({ schedule, cancel, quit, timeoutMs: 1500 });
  return {
    machine,
    schedule,
    cancel,
    quit,
    fireTimeout: (): void => {
      const first = scheduled[0];
      if (!first) throw new Error('no timeout scheduled');
      first.fn();
    },
  };
}

describe('quit state machine', () => {
  it('sets the quitting flag and arms a 1.5 s timeout on the first request', () => {
    const s = setup();
    expect(s.machine.start(['main', 'win-a'])).toBe(true);
    expect(s.machine.quitting).toBe(true);
    expect(s.schedule).toHaveBeenCalledTimes(1);
    expect(s.schedule.mock.calls[0]?.[1]).toBe(1500);
    expect(s.quit).not.toHaveBeenCalled();
  });

  it('quits once when all renderers acknowledge', () => {
    const s = setup();
    s.machine.start(['main', 'win-a']);
    s.machine.ack('main');
    expect(s.quit).not.toHaveBeenCalled();
    s.machine.ack('win-a');
    expect(s.quit).toHaveBeenCalledTimes(1);
    expect(s.cancel).toHaveBeenCalledTimes(1);
  });

  it('quits at the timeout when one renderer never acknowledges', () => {
    const s = setup();
    s.machine.start(['main', 'win-a']);
    s.machine.ack('main');
    expect(s.quit).not.toHaveBeenCalled();
    s.fireTimeout();
    expect(s.quit).toHaveBeenCalledTimes(1);
  });

  it('passes a second before-quit through and never quits twice', () => {
    const s = setup();
    expect(s.machine.start(['main'])).toBe(true);
    expect(s.machine.start(['main'])).toBe(false);
    s.machine.ack('main');
    expect(s.quit).toHaveBeenCalledTimes(1);
    s.fireTimeout();
    s.machine.ack('main');
    expect(s.quit).toHaveBeenCalledTimes(1);
  });

  it('does not wait for an ack from a window closed during quitting', () => {
    const s = setup();
    s.machine.start(['main', 'win-a']);
    s.machine.windowClosed('win-a');
    expect(s.quit).not.toHaveBeenCalled();
    s.machine.ack('main');
    expect(s.quit).toHaveBeenCalledTimes(1);
  });

  it('ignores acks before quitting and after finishing', () => {
    const s = setup();
    s.machine.ack('main');
    expect(s.quit).not.toHaveBeenCalled();
    s.machine.start(['main']);
    s.fireTimeout();
    s.machine.ack('main');
    expect(s.quit).toHaveBeenCalledTimes(1);
  });
});
