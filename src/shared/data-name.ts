/**
 * Validation for data names (the stem of `<name>.json`).
 *
 * The same rules run in the main process (before touching the file system) and
 * in `BrowserHost`, so a name that works in the browser also works in Electron.
 * Rules mirror the previous prototype's `safe_name` (reference/tauri-m2/lib.rs.txt):
 * no empty names, no leading '.', no '..', no path separators or reserved
 * characters, no control characters, and at most 120 characters.
 */

export const MAX_DATA_NAME_LENGTH = 120;

const RESERVED_CHARACTERS = /[\\/:*?"<>|]/;
const CONTROL_CHARACTERS = /\p{Cc}/u;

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
  return true;
}

/** Returns the name unchanged when valid; throws `InvalidDataNameError` otherwise. */
export function assertValidDataName(value: unknown): string {
  if (!isValidDataName(value)) throw new InvalidDataNameError(value);
  return value;
}
