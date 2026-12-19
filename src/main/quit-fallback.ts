/**
 * Last-resort hard exit timer for the quit flow. Pure (no Electron import) so the
 * behavior is unit tested; main wires it to `app.exit(0)`.
 *
 * ADR-0008: the lingering-process report could not be reproduced on v0.2.0 (GUI
 * verification found 0 leftover processes). This fallback only protects against a
 * graceful quit that gets stuck after the normal 1.5 s save timeout.
 */

export const DEFAULT_HARD_EXIT_MS = 3000;

export interface QuitFallbackOptions<THandle = unknown> {
  readonly delayMs: number;
  schedule(fn: () => void, ms: number): THandle;
  cancel(handle: THandle): void;
  forceExit(): void;
}

export interface QuitFallback {
  /** Start the countdown once; repeated calls keep the first timer. */
  arm(): void;
  /** Cancel a pending countdown (the app is exiting normally). */
  cancel(): void;
}

export function createQuitFallback<THandle>(
  options: QuitFallbackOptions<THandle>,
): QuitFallback {
  let handle: THandle | undefined;
  let fired = false;

  return {
    arm(): void {
      if (handle !== undefined || fired) return;
      handle = options.schedule(() => {
        handle = undefined;
        fired = true;
        options.forceExit();
      }, options.delayMs);
    },

    cancel(): void {
      if (handle === undefined) return;
      options.cancel(handle);
      handle = undefined;
    },
  };
}
