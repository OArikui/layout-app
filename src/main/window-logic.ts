/**
 * Pure window/quit rules. This module must not import Electron (or touch globals)
 * so the rules can be unit tested without launching an app; `windows.ts` wires
 * them to BrowserWindow and `app`.
 */
import { isValidExtraWindowLabel } from '../shared/window-label';

export const DEFAULT_QUIT_TIMEOUT_MS = 1500;
const WINDOW_DATA_PREFIX = 'layout.';
const EXTRA_WINDOW_DATA_PREFIX = 'layout.win-';

export function layoutDataName(label: string): string {
  return `${WINDOW_DATA_PREFIX}${label}`;
}

/** Data stems of extra windows whose layout should be restored on the next start. */
export function windowLabelsFromDataNames(names: readonly string[]): string[] {
  const labels: string[] = [];
  for (const name of names) {
    if (!name.startsWith(EXTRA_WINDOW_DATA_PREFIX)) continue;
    const label = name.slice(WINDOW_DATA_PREFIX.length);
    if (isValidExtraWindowLabel(label)) labels.push(label);
  }
  return labels.sort();
}

/**
 * An extra window closed on its own forgets its layout; during quitting the
 * layout is kept so `listWindows()` restores it next time.
 */
export function shouldDiscardWindowLayout(label: string, quitting: boolean): boolean {
  return label !== 'main' && !quitting;
}

export interface QuitMachineOptions<THandle = unknown> {
  /** Starts the overall timeout; the callback finishes the quit. */
  schedule(fn: () => void, ms: number): THandle;
  cancel(handle: THandle): void;
  /** Called exactly once, when every renderer acknowledged or the timeout fired. */
  quit(): void;
  timeoutMs?: number;
}

export interface QuitMachine {
  readonly quitting: boolean;
  /** Returns false on a second quit request (so it passes through to Electron). */
  start(labels: readonly string[]): boolean;
  /** A renderer finished saving. */
  ack(label: string): void;
  /** The window went away during quitting; no acknowledgement will arrive. */
  windowClosed(label: string): void;
}

/**
 * Quit state machine: first request sets the flag and arms a 1.5 s safety timer,
 * each window must acknowledge once, then the real `quit()` runs a single time.
 */
export function createQuitMachine<THandle>(options: QuitMachineOptions<THandle>): QuitMachine {
  const timeoutMs = options.timeoutMs ?? DEFAULT_QUIT_TIMEOUT_MS;
  let quitting = false;
  let finished = false;
  let pending = new Set<string>();
  let timer: THandle | undefined;

  function finish(): void {
    if (finished) return;
    finished = true;
    if (timer !== undefined) {
      options.cancel(timer);
      timer = undefined;
    }
    options.quit();
  }

  function settle(label: string): void {
    if (!quitting || finished) return;
    pending.delete(label);
    if (pending.size === 0) finish();
  }

  return {
    get quitting(): boolean {
      return quitting;
    },

    start(labels: readonly string[]): boolean {
      if (quitting) return false;
      quitting = true;
      pending = new Set(labels);
      timer = options.schedule(finish, timeoutMs);
      if (pending.size === 0) finish();
      return true;
    },

    ack: settle,
    windowClosed: settle,
  };
}

/** Data stem for persisted window geometry (`window.<label>.json`). */
export function geometryDataName(label: string): string {
  return `window.${label}`;
}

export function windowLabelFromGeometryName(name: string): string | null {
  if (!name.startsWith('window.')) return null;
  const label = name.slice('window.'.length);
  if (label === 'main' || isValidExtraWindowLabel(label)) return label;
  return null;
}

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowGeometry {
  bounds: WindowBounds;
  maximized: boolean;
  fullscreen: boolean;
}

export interface DisplayBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RestoredWindowGeometry {
  /** null lets Electron choose a position (fresh default). */
  x: number | null;
  y: number | null;
  width: number;
  height: number;
  maximized: boolean;
  fullscreen: boolean;
}

const MIN_WIDTH = 320;
const MIN_HEIGHT = 200;
const MAX_SIZE = 10_000;
const MIN_VISIBLE_WIDTH = 80;
const MIN_VISIBLE_HEIGHT = 40;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parses `window.<label>.json`. Unknown shapes are ignored (defaults are used) so
 * a hand-edited or corrupt file can never stop a window from opening.
 */
export function parseWindowGeometry(text: string | null): WindowGeometry | null {
  if (text === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.bounds)) return null;
  const b = raw.bounds;
  if (
    !isFiniteNumber(b.x) ||
    !isFiniteNumber(b.y) ||
    !isFiniteNumber(b.width) ||
    !isFiniteNumber(b.height)
  ) {
    return null;
  }
  return {
    bounds: { x: b.x, y: b.y, width: b.width, height: b.height },
    maximized: raw.maximized === true,
    fullscreen: raw.fullscreen === true,
  };
}

function visibleOverlap(a: WindowBounds, b: DisplayBounds): boolean {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width >= MIN_VISIBLE_WIDTH && height >= MIN_VISIBLE_HEIGHT;
}

/**
 * A stored rectangle is only reused when at least 80x40 px of the window is still
 * on a connected display. A monitor that was unplugged must not leave the window
 * invisible (the old backlog item). An empty display list keeps the geometry:
 * display enumeration can fail temporarily, and losing the position would be worse.
 */
export function sanitizeWindowGeometry(
  stored: WindowGeometry | null,
  displays: readonly DisplayBounds[],
  fallback: { width: number; height: number },
): RestoredWindowGeometry {
  const fallbackGeometry: RestoredWindowGeometry = {
    x: null,
    y: null,
    width: fallback.width,
    height: fallback.height,
    maximized: false,
    fullscreen: false,
  };
  if (stored === null) return fallbackGeometry;

  const { x, y, width, height } = stored.bounds;
  if (![x, y, width, height].every(Number.isInteger)) return fallbackGeometry;
  if (Math.abs(x) > 100_000 || Math.abs(y) > 100_000) return fallbackGeometry;
  if (width < MIN_WIDTH || height < MIN_HEIGHT || width > MAX_SIZE || height > MAX_SIZE) {
    return fallbackGeometry;
  }

  if (displays.length > 0 && !displays.some((display) => visibleOverlap(stored.bounds, display))) {
    return fallbackGeometry;
  }

  return {
    x,
    y,
    width,
    height,
    maximized: stored.maximized,
    fullscreen: stored.fullscreen,
  };
}

export const DEFAULT_QUIT_FLUSH_TIMEOUT_MS = 2500;

export interface QuitFlushGateOptions<THandle = unknown> {
  /** True while debounced work has not reached disk yet. */
  hasPending(): boolean;
  /** Flushes pending work; may reject (logged, quit proceeds). */
  flush(): Promise<void>;
  /** Re-issues the quit once flushing finished or timed out. */
  quit(): void;
  schedule(fn: () => void, ms: number): THandle;
  cancel(handle: THandle): void;
  /** Upper bound for the wait (default 2.5 s, inside the 3 s hard exit). */
  timeoutMs?: number;
  warn?: (message: string, error?: unknown) => void;
}

export interface QuitFlushGate {
  /**
   * Handles one `before-quit`. Returns true when the quit must be held
   * (the caller calls `event.preventDefault()`); false lets it pass.
   * The first quit with pending work is held until the flush settles or
   * the timeout fires, then `quit()` re-issues it and that second quit
   * passes through. This covers windowless quits (last window closed,
   * no renderer flush barrier) where an unawaited flush would race exit.
   */
  handleBeforeQuit(): boolean;
}

export function createQuitFlushGate<THandle>(
  options: QuitFlushGateOptions<THandle>,
): QuitFlushGate {
  const timeoutMs = options.timeoutMs ?? DEFAULT_QUIT_FLUSH_TIMEOUT_MS;
  const warn = options.warn ?? ((message: string) => console.warn(message));
  let state: 'idle' | 'waiting' | 'done' = 'idle';

  function finish(): void {
    if (state === 'done') return;
    state = 'done';
    options.quit();
  }

  return {
    handleBeforeQuit(): boolean {
      if (state === 'done') return false;
      if (state === 'waiting') return true; // hold repeats while flushing
      let pending: boolean;
      try {
        pending = options.hasPending();
      } catch (error) {
        warn('could not check pending storage flush', error);
        return false;
      }
      if (!pending) return false;
      state = 'waiting';
      const timer = options.schedule(() => {
        warn('storage flush did not finish before quit timeout; quitting anyway');
        finish();
      }, timeoutMs);
      void (async () => {
        // Loop: work queued while flushing (a last set from a still-open
        // window) is flushed too, bounded by the timeout above.
        // Bounded: a failing write stays dirty, and retrying it in a tight
        // loop until the timeout would only hammer the disk.
        for (let attempt = 0; attempt < 3 && options.hasPending(); attempt += 1) {
          await options.flush();
        }
      })()
        .catch((error: unknown) => warn('could not flush module pack storage', error))
        .finally(() => {
          options.cancel(timer);
          finish();
        });
      return true;
    },
  };
}
