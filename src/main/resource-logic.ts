/**
 * Pure resource-saving rules (T16). No Electron imports so the decision logic and
 * the save barrier can be unit tested with fake clocks.
 */
import { releaseDelayMs } from '../shared/resources';
import type { ReleaseWhenHidden } from '../shared/resources';

export interface ResourceDecisionInput {
  /** Every registered window is hidden to the tray (or minimized). */
  windowsHidden: boolean;
  /** When the app became fully hidden, or null when it is not hidden. */
  hiddenSince: number | null;
  now: number;
  releaseWhenHidden: ReleaseWhenHidden;
  lowerPriorityWhenHidden: boolean;
  /** E2E only: overrides the preset delay. */
  releaseMsOverride?: number | null;
}

export interface ResourceDecision {
  /** Destroy renderer windows now (their layouts are already flushed). */
  release: boolean;
  /** Keep the windows alive. */
  keep: boolean;
  lowerPriority: boolean;
  restorePriority: boolean;
  /** Clear caches once per hidden period; the caller tracks "already done". */
  trimMemory: boolean;
}

/**
 * Turns visibility + policy into actions. Hidden windows that have not waited long
 * enough are kept; a visible app always restores priority.
 */
export function decideResources(input: ResourceDecisionInput): ResourceDecision {
  if (!input.windowsHidden || input.hiddenSince === null) {
    return {
      release: false,
      keep: true,
      lowerPriority: false,
      restorePriority: true,
      trimMemory: false,
    };
  }
  const delay = releaseDelayMs(input.releaseWhenHidden, input.releaseMsOverride);
  const elapsed = Math.max(0, input.now - input.hiddenSince);
  const release = delay !== null && elapsed >= delay;
  return {
    release,
    keep: !release,
    lowerPriority: input.lowerPriorityWhenHidden,
    restorePriority: !input.lowerPriorityWhenHidden,
    trimMemory: true,
  };
}

export const DEFAULT_FLUSH_TIMEOUT_MS = 1500;

export interface FlushBarrierOptions<THandle = unknown> {
  schedule(fn: () => void, ms: number): THandle;
  cancel(handle: THandle): void;
  /** Called exactly once with `true` only when every window acknowledged success. */
  onDone(success: boolean): void;
  timeoutMs?: number;
}

export interface FlushBarrier {
  /** Returns false when a flush is already running (callers share the result). */
  start(labels: readonly string[]): boolean;
  ack(label: string, success: boolean): void;
  windowClosed(label: string): void;
  isActive(): boolean;
}

/**
 * One-shot barrier used before destroying windows: every renderer must confirm that
 * its layout was saved. Unlike the quit machine, failure is recoverable (keep the
 * windows and retry later), so success is reported separately.
 */
export function createFlushBarrier<THandle>(
  options: FlushBarrierOptions<THandle>,
): FlushBarrier {
  const timeoutMs = options.timeoutMs ?? DEFAULT_FLUSH_TIMEOUT_MS;
  let active = false;
  let finished = false;
  let failed = false;
  let pending = new Set<string>();
  let timer: THandle | undefined;

  function finish(): void {
    if (finished) return;
    finished = true;
    active = false;
    if (timer !== undefined) {
      options.cancel(timer);
      timer = undefined;
    }
    try {
      options.onDone(!failed);
    } catch (error) {
      console.error('flush completion handler failed', error);
    }
  }

  function settle(label: string, success: boolean): void {
    if (!active || finished) return;
    if (!pending.has(label)) return;
    pending.delete(label);
    if (!success) failed = true;
    if (pending.size === 0) finish();
  }

  return {
    start(labels: readonly string[]): boolean {
      if (active) return false;
      active = true;
      finished = false;
      failed = false;
      pending = new Set(labels);
      timer = options.schedule(() => {
        // A renderer that never answers must not block release forever, but the
        // release must not proceed either: its layout may be unsaved.
        failed = true;
        finish();
      }, timeoutMs);
      if (pending.size === 0) finish();
      return true;
    },

    ack(label: string, success: boolean): void {
      settle(label, success);
    },

    windowClosed(label: string): void {
      // A window that disappeared did not save anything reliable.
      settle(label, false);
    },

    isActive(): boolean {
      return active;
    },
  };
}
