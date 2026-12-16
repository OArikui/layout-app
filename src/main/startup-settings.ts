/**
 * Settings that the main process must know before (or without) a renderer:
 * `closeToTray` and, from T16, GPU/low-memory switches. `settings.json` normally
 * belongs to the renderer, so this module resolves the same storage path
 * synchronously and only reads; the renderer stays the single writer.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseStorageLocation } from '../shared/storage';
import type { TrayLang } from '../shared/tray';
import { resolveStorage } from './storage-resolve';

export interface StartupSettingsEnvironment {
  readonly LAYOUTAPP_DATA?: string | undefined;
  readonly PORTABLE_EXECUTABLE_DIR?: string | undefined;
}

export interface StartupSettingsInput {
  readonly env: StartupSettingsEnvironment;
  readonly argv: readonly string[];
  readonly userData: string;
  readonly portableDir?: string | undefined;
}

export interface StartupSettings {
  /** The `app` object of settings.json (empty when missing or corrupt). */
  readonly app: Readonly<Record<string, unknown>>;
  /** UI language from the main window layout (used for tray labels). */
  readonly lang: TrayLang;
  readonly settingsPath: string;
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The bootstrap file is never moved, so only its two possible homes matter. */
function findLocationPath(userData: string, portableDir: string | undefined): string | null {
  const candidates: string[] = [];
  const portable = portableDir?.trim();
  if (portable) candidates.push(join(portable, 'data', 'location.json'));
  candidates.push(join(userData, 'location.json'));
  return candidates.find((path) => existsSync(path)) ?? null;
}

/**
 * Reads settings.json without creating anything. Every failure falls back to
 * defaults: startup must never depend on these files being valid.
 */
export function readStartupSettings(input: StartupSettingsInput): StartupSettings {
  const locationPath = findLocationPath(input.userData, input.portableDir);
  let location = null;
  if (locationPath) {
    try {
      location = parseStorageLocation(readFileSync(locationPath, 'utf8')).location;
    } catch {
      location = null;
    }
  }

  const resolved = resolveStorage({
    env: input.env,
    argv: input.argv,
    location,
    portableDir: input.portableDir,
    userData: input.userData,
  });

  const settingsPath = join(resolved.categories.settings.path, 'settings.json');
  const settingsRaw = readJson(settingsPath);
  const app = isRecord(settingsRaw) && isRecord(settingsRaw.app) ? settingsRaw.app : {};

  const layoutRaw = readJson(join(resolved.categories.layouts.path, 'layout.main.json'));
  const lang =
    isRecord(layoutRaw) && (layoutRaw.lang === 'ja' || layoutRaw.lang === 'en')
      ? layoutRaw.lang
      : 'ja';

  return { app, lang, settingsPath };
}

/** Boolean field from settings.json, with a strict default (never coerce strings). */
export function startupBoolean(
  settings: StartupSettings,
  key: string,
  fallback: boolean,
): boolean {
  const value = settings.app[key];
  return typeof value === 'boolean' ? value : fallback;
}
