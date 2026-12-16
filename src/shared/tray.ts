/**
 * Tray-related helpers shared by the renderer settings, the preload bridge and main.
 *
 * The tray itself lives in the main process (Electron only). These small types and
 * pure functions keep the renderer from importing Electron just to describe what it
 * wants, and let the env overrides be unit tested without launching an app.
 */

export interface TrayOptions {
  /** Closing the main window hides it to the tray instead of quitting. */
  closeToTray: boolean;
}

export type TrayLang = 'ja' | 'en';

export interface TrayLabels {
  readonly show: string;
  readonly hide: string;
  readonly quit: string;
}

/** Tray menu labels in the UI language read at startup (ADR-0008). */
export function trayLabels(lang: TrayLang): TrayLabels {
  if (lang === 'en') {
    return { show: 'Show', hide: 'Hide to tray', quit: 'Quit' };
  }
  return { show: '表示', hide: 'トレイに隠す', quit: '終了' };
}

/** Close-to-tray is on by default (ADR-0008). */
export const DEFAULT_TRAY_OPTIONS: Readonly<TrayOptions> = { closeToTray: true };

export interface TrayEnvironment {
  readonly LAYOUTAPP_E2E?: string | undefined;
  readonly LAYOUTAPP_TRAY?: string | undefined;
}

export interface TrayEnvState {
  /** `LAYOUTAPP_E2E=1`: E2E runs close to quit unless a tray test overrides it. */
  readonly e2e: boolean;
  /** `LAYOUTAPP_TRAY=0|1`: explicit toggle for the tray and close-to-tray. */
  readonly tray: boolean | undefined;
}

function parseToggle(raw: string | undefined): boolean | undefined {
  if (raw === undefined) return undefined;
  const value = raw.trim().toLowerCase();
  if (value === '1' || value === 'true' || value === 'on' || value === 'yes') return true;
  if (value === '0' || value === 'false' || value === 'off' || value === 'no') return false;
  return undefined;
}

export function parseTrayEnv(env: TrayEnvironment): TrayEnvState {
  return {
    e2e: parseToggle(env.LAYOUTAPP_E2E) === true,
    tray: parseToggle(env.LAYOUTAPP_TRAY),
  };
}

/**
 * Whether the tray icon should exist. `LAYOUTAPP_TRAY=0` disables the tray (tests or
 * environments without a tray); every other value keeps it enabled. Creation itself
 * is still best effort and may fail on a platform without tray support.
 */
export function trayEnabledFromEnv(env: TrayEnvironment): boolean {
  return parseTrayEnv(env).tray !== false;
}

/**
 * Resolves the effective close-to-tray setting:
 * - `LAYOUTAPP_TRAY=0|1` always wins (tests / explicit override),
 * - `LAYOUTAPP_E2E=1` makes existing close-to-quit E2E runs quit unless a tray test
 *   sets `LAYOUTAPP_TRAY=1`,
 * - otherwise the stored setting is used (default true from the schema).
 */
export function closeToTrayFromEnv(env: TrayEnvironment, stored: boolean): boolean {
  const state = parseTrayEnv(env);
  if (state.tray !== undefined) return state.tray;
  if (state.e2e) return false;
  return stored;
}

export function isTrayOptions(value: unknown): value is TrayOptions {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>).closeToTray === 'boolean'
  );
}
