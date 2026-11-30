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
