/**
 * Window labels shared by main, preload and tests.
 *
 * The main window is `main`; extra windows are `win-` followed by 1..40 lowercase
 * ASCII letters/digits. One regex rules every layer (the previous prototype also
 * allowed uppercase and extra dashes; we deliberately keep the stricter rule).
 */

export const WINDOW_LABEL_ARG_PREFIX = '--layoutapp-window=';

const EXTRA_WINDOW_LABEL = /^win-[a-z0-9]{1,40}$/;

export class InvalidWindowLabelError extends Error {
  constructor(value: unknown) {
    super(`invalid window label: ${String(value)}`);
    this.name = 'InvalidWindowLabelError';
  }
}

export function isValidExtraWindowLabel(value: unknown): value is string {
  return typeof value === 'string' && EXTRA_WINDOW_LABEL.test(value);
}

export function isValidWindowLabel(value: unknown): value is string {
  return value === 'main' || isValidExtraWindowLabel(value);
}

/** Accepts `main` only where a window label (not necessarily an extra one) is needed. */
export function requireWindowLabel(value: unknown): string {
  if (!isValidWindowLabel(value)) throw new InvalidWindowLabelError(value);
  return value;
}

/** For commands that create a window: `main` is not an extra window. */
export function requireExtraWindowLabel(value: unknown): string {
  if (!isValidExtraWindowLabel(value)) throw new InvalidWindowLabelError(value);
  return value;
}

/**
 * Reads the label main passes via `webPreferences.additionalArguments`.
 * Missing or invalid arguments fall back to `main` (e.g. a plain-browser build).
 */
export function windowLabelFromArgs(argv: readonly string[]): string {
  const arg = argv.find((value) => value.startsWith(WINDOW_LABEL_ARG_PREFIX));
  const label = arg?.slice(WINDOW_LABEL_ARG_PREFIX.length);
  return isValidWindowLabel(label) ? label : 'main';
}
