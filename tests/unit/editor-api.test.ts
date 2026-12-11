// @vitest-environment jsdom
/// <reference types="node" />
import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { getEditor, registerBuiltinEditors } from '../../src/renderer/editors';
import { createTimerScheduler } from '../../src/renderer/timers';
import type { TimerDeps, TimerScheduler } from '../../src/renderer/timers';

const SOURCE = join(process.cwd(), 'src', 'renderer', 'editors.ts');

// Allow only calls through the injected scheduler; window.setInterval(...) must fail too.
const DIRECT_TIMER_CALL = /(?<!ctx\.timers\.)(setInterval|setTimeout|requestAnimationFrame)\s*\(/g;

describe('editor timer API', () => {
  it('does not call browser timer functions directly in editors.ts', () => {
    const text = readFileSync(SOURCE, 'utf8');
    expect([...text.matchAll(DIRECT_TIMER_CALL)].map((m) => m[0])).toEqual([]);
    expect(text).toContain('ctx.timers.setInterval(');
  });

  it('creates the built-in clock interval through ctx.timers', () => {
    registerBuiltinEditors();
    const def = getEditor('clock');
    expect(def).toBeDefined();
    const deps: TimerDeps = {
      now: () => 0,
      setTimeout: () => 1,
      clearTimeout: () => undefined,
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => undefined,
    };
    const scheduler = createTimerScheduler(deps);
    let intervalCount = 0;
    const tracked: TimerScheduler = {
      ...scheduler,
      setInterval(fn, ms, options) {
        intervalCount += 1;
        return scheduler.setInterval(fn, ms, options);
      },
    };
    const inst =
      def?.create({
        areaId: 'a',
        state: undefined,
        timers: tracked,
        isVisible: () => true,
        settings: { get: () => undefined, onChange: () => () => undefined },
      }) ??
      (() => {
        throw new Error('clock editor not registered');
      })();
    expect(intervalCount).toBe(1);
    expect(inst.el).toBeDefined();
    inst.dispose?.();
  });
});
