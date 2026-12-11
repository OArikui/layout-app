/**
 * Validation for data names (the stem of `<name>.json`) and for folder names
 * the app creates for storage categories.
 *
 * The same rules run in the main process (before touching the file system) and
 * in `BrowserHost`, so a name that works in the browser also works in Electron.
 * Rules mirror the previous prototype's `safe_name` (reference/tauri-m2/lib.rs.txt):
 * no empty names, no leading '.', no '..', no path separators or reserved
 * characters, no control characters, and at most 120 characters.
 *
 * Windows device names (CON, PRN, AUX, NUL, COM1-9, LPT1-9) and names ending
 * with a dot or space are rejected on every platform: data written on Linux must
 * remain openable on Windows.
 */

export const MAX_DATA_NAME_LENGTH = 120;

const RESERVED_CHARACTERS = /[\\/:*?"<>|]/;
const CONTROL_CHARACTERS = /\p{Cc}/u;
const WINDOWS_RESERVED_BASE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** The part before the first dot (`nul.json` -> `nul`), as Windows reserves it. */
function baseBeforeFirstDot(value: string): string {
  const dot = value.indexOf('.');
  return dot === -1 ? value : value.slice(0, dot);
}

/** True for a Windows reserved device name, with or without an extension. */
export function isWindowsReservedName(value: string): boolean {
  return WINDOWS_RESERVED_BASE.test(baseBeforeFirstDot(value));
}

/** Windows silently drops trailing dots/spaces; treat them as invalid. */
export function hasTrailingDotOrSpace(value: string): boolean {
  return value.endsWith('.') || value.endsWith(' ');
}

export class InvalidDataNameError extends Error {
  constructor(name: unknown) {
    super(`invalid name: ${String(name)}`);
    this.name = 'InvalidDataNameError';
  }
}

export function isValidDataName(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length === 0) return false;
  if (Array.from(value).length > MAX_DATA_NAME_LENGTH) return false;
  if (value.startsWith('.')) return false;
  if (value.includes('..')) return false;
  if (RESERVED_CHARACTERS.test(value)) return false;
  if (CONTROL_CHARACTERS.test(value)) return false;
  if (hasTrailingDotOrSpace(value)) return false;
  if (/^[. ]+$/.test(value)) return false;
  if (isWindowsReservedName(value)) return false;
  return true;
}

/** Returns the name unchanged when valid; throws `InvalidDataNameError` otherwise. */
export function assertValidDataName(value: unknown): string {
  if (!isValidDataName(value)) throw new InvalidDataNameError(value);
  return value;
}
