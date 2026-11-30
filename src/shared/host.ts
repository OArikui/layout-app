/**
 * Host boundary shared by the renderer, the preload bridge and the tests.
 *
 * The renderer must only use this interface (never `electron` or Node modules).
 * `ElectronHost` (preload) and `BrowserHost` (localStorage) implement it; see
 * docs/DESIGN.md 3.2.
 */

export type HostKind = 'electron' | 'browser';

export interface HostAPI {
  readonly kind: HostKind;
  /** Label of the current window (the main window is 'main'). */
  readonly windowLabel: string;

  /** Returns the stored text, or null when the name does not exist. */
  load(name: string): Promise<string | null>;
  /** Atomically stores text under a validated name. */
  save(name: string, text: string): Promise<void>;
  /** Removes a stored name; missing names are ignored. */
  remove(name: string): Promise<void>;
  /** Stored names that start with `prefix` (the prefix is included), sorted. */
  list(prefix: string): Promise<string[]>;

  /** Absolute path of the data directory (a placeholder in the browser). */
  dataPath(): Promise<string>;

  /** Labels of the extra windows that were open when the app last exited. */
  listWindows(): Promise<string[]>;
  /** Opens (or focuses) an extra window. */
  openWindow(label: string, title: string): Promise<void>;

  setFullscreen(on: boolean): Promise<void>;
  isFullscreen(): Promise<boolean>;

  /** Called when the app is about to quit; the handler should save its state. */
  onBeforeQuit(handler: () => Promise<void> | void): void;
  quit(): Promise<void>;
}
