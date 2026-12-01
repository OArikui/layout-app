/**
 * Per-editor timer scheduler.
 *
 * Pure with respect to the DOM: the host injects the clock and timer functions so this
 * module can be unit-tested with fake timers. All timers are paused while the editor is
 * hidden and resumed when it becomes visible again.
 */

/** Options for `setInterval`. */
export interface TimerOptions {
  /** Default 'once': fire once when resuming so a hidden display refreshes immediately. */
  catchUp?: 'none' | 'once';
}

declare const timerIdBrand: unique symbol;
/** Opaque handle returned by the scheduler; only `clear()` accepts it. */
export type TimerId = string & { readonly [timerIdBrand]: 'TimerId' };

/** Host-provided clock/timer functions (browser globals in production, fakes in tests). */
export interface TimerDeps {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  requestAnimationFrame(fn: (time: number) => void): unknown;
  cancelAnimationFrame(handle: unknown): void;
}

export interface TimerScheduler {
  setInterval(fn: () => void, ms: number, options?: TimerOptions): TimerId;
  setTimeout(fn: () => void, ms: number): TimerId;
  requestAnimationFrame(fn: (time: number) => void): TimerId;
  clear(id: TimerId): void;
  setVisible(visible: boolean): void;
  isVisible(): boolean;
  dispose(): void;
}

interface ArmToken {
  cancelled: boolean;
}

interface Entry {
  kind: 'interval' | 'timeout' | 'raf';
  fn: (time: number) => void;
  ms: number;
  catchUp: 'none' | 'once';
  state: 'running' | 'paused';
  handle: unknown;
  token: ArmToken | undefined;
  /** Milliseconds left; for an interval this is the delay until the next fire while running. */
  remaining: number;
  /** Clock reading when the current delay started, used to compute the remaining time on pause. */
  startedAt: number;
}

export function createTimerScheduler(deps: TimerDeps, initialVisible = true): TimerScheduler {
  const entries = new Map<TimerId, Entry>();
  let visible = initialVisible;
  let disposed = false;
  let counter = 0;

  const nextId = (): TimerId => {
    counter += 1;
    return `t${counter}` as TimerId;
  };

  /** One editor's throwing callback must not stop the other timers. */
  const call = (entry: Entry, time: number): void => {
    try {
      entry.fn(time);
    } catch (err) {
      console.warn('timer callback failed', err);
    }
  };

  /** Cancel the underlying handle and mark its callback token as stale. */
  const cancelHandle = (entry: Entry): void => {
    const token = entry.token;
    if (token) token.cancelled = true;
    entry.token = undefined;
    const handle = entry.handle;
    entry.handle = undefined;
    if (handle === undefined) return;
    if (entry.kind === 'raf') deps.cancelAnimationFrame(handle);
    else deps.clearTimeout(handle);
  };

  /** Arm a paused entry. The delay is `entry.remaining` (full period for a fresh interval). */
  const arm = (id: TimerId, entry: Entry): void => {
    if (disposed || !visible || entry.state !== 'paused' || !entries.has(id)) return;
    const token: ArmToken = { cancelled: false };
    entry.state = 'running';
    entry.token = token;
    entry.startedAt = deps.now();
    if (entry.kind === 'raf') {
      entry.handle = deps.requestAnimationFrame((time) => {
        if (token.cancelled || disposed || !visible || !entries.has(id)) return;
        entry.token = undefined;
        entry.handle = undefined;
        entry.state = 'paused';
        entries.delete(id);
        call(entry, time);
      });
      return;
    }
    entry.handle = deps.setTimeout(() => {
      if (token.cancelled || disposed || !visible || !entries.has(id)) return;
      entry.token = undefined;
      entry.handle = undefined;
      entry.state = 'paused';
      if (entry.kind === 'timeout') {
        entries.delete(id);
        call(entry, deps.now());
        return;
      }
      // A regular interval fire starts a fresh full period (catchUp applies to resume only).
      entry.remaining = entry.ms;
      call(entry, deps.now());
      arm(id, entry);
    }, entry.remaining);
  };

  const register = (
    kind: Entry['kind'],
    fn: (time: number) => void,
    ms: number,
    catchUp: 'none' | 'once',
  ): TimerId => {
    const id = nextId();
    const entry: Entry = {
      kind,
      fn,
      ms,
      catchUp,
      state: 'paused',
      handle: undefined,
      token: undefined,
      remaining: kind === 'raf' ? 0 : ms,
      startedAt: deps.now(),
    };
    entries.set(id, entry);
    arm(id, entry);
    return id;
  };

  const pause = (): void => {
    for (const entry of entries.values()) {
      if (entry.state !== 'running') continue;
      if (entry.kind !== 'raf') {
        const elapsed = Math.max(0, deps.now() - entry.startedAt);
        entry.remaining = Math.max(0, entry.remaining - elapsed);
      }
      cancelHandle(entry);
      entry.state = 'paused';
    }
  };

  const resume = (): void => {
    for (const [id, entry] of entries) {
      if (entry.state !== 'paused') continue;
      // Intervals refresh their display once on resume unless the author opts out.
      if (entry.kind === 'interval' && entry.catchUp === 'once') {
        entry.remaining = entry.ms;
        call(entry, deps.now());
        if (!entries.has(id) || !visible || disposed) continue;
      }
      arm(id, entry);
    }
  };

  return {
    setInterval(fn, ms, options) {
      return register('interval', fn, ms, options?.catchUp ?? 'once');
    },
    setTimeout(fn, ms) {
      return register('timeout', fn, ms, 'none');
    },
    requestAnimationFrame(fn) {
      return register('raf', fn, 0, 'none');
    },
    clear(id) {
      const entry = entries.get(id);
      if (!entry) return;
      cancelHandle(entry);
      entries.delete(id);
    },
    setVisible(next) {
      if (disposed || next === visible) return;
      visible = next;
      if (visible) resume();
      else pause();
    },
    isVisible() {
      return visible;
    },
    dispose() {
      if (disposed) return;
      for (const entry of entries.values()) cancelHandle(entry);
      entries.clear();
      disposed = true;
    },
  };
}
