// settings.json store. It goes through the routed HostAPI data store (category
// `settings`) and keeps the existing atomic-write + coalesced save behavior.
import type { HostAPI } from '../../shared/host';
import { coerce, defaultsOf } from './schema';
import type { SettingField, SettingSection } from './schema';

export const SETTINGS_FILE_VERSION = 1;
export const SETTINGS_DATA_NAME = 'settings';
export const SETTINGS_BACKUP_DATA_NAME = 'settings.bak';
const SAVE_DEBOUNCE_MS = 300;

export interface SettingsFile {
  version: 1;
  app: Record<string, unknown>;
  editors: Record<string, Record<string, unknown>>;
}

export interface SettingsChange {
  scope: 'app' | 'editor';
  editorId?: string;
  key: string;
  value: unknown;
}

export interface SettingsMigrationResult {
  file: SettingsFile;
  migrated: boolean;
}

export type SettingsMigration = (raw: unknown) => SettingsMigrationResult | null;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Version 1 is `{ version: 1, app, editors }`. T07a stored the active theme as
 * `{ theme: "dark" }`; that single-key legacy shape is migrated instead of dropped.
 */
export function migrateSettings(raw: unknown): SettingsMigrationResult | null {
  if (!isPlainObject(raw)) return null;
  if (raw.version === SETTINGS_FILE_VERSION) {
    const app = isPlainObject(raw.app) ? raw.app : {};
    const editors: Record<string, Record<string, unknown>> = {};
    if (isPlainObject(raw.editors)) {
      for (const [id, values] of Object.entries(raw.editors)) {
        if (isPlainObject(values)) editors[id] = values;
      }
    }
    return { file: { version: 1, app, editors }, migrated: false };
  }
  if (!('version' in raw) && typeof raw.theme === 'string') {
    return { file: { version: 1, app: { theme: raw.theme }, editors: {} }, migrated: true };
  }
  return null;
}

let corruptWarned = false;

function warnCorrupt(): void {
  if (corruptWarned) return;
  corruptWarned = true;
  console.warn('settings.json is corrupt or has an unknown shape; using defaults and keeping a backup');
}

interface FieldLookup {
  fields: Map<string, SettingField>;
  defaults: Record<string, unknown>;
}

function lookupOf(sections: ReadonlyArray<SettingSection>): FieldLookup {
  const fields = new Map<string, SettingField>();
  for (const section of sections) {
    for (const field of section.fields) fields.set(field.key, field);
  }
  return { fields, defaults: defaultsOf(sections) };
}

function sanitizeValues(
  lookup: FieldLookup,
  raw: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, field] of lookup.fields) {
    out[key] = raw && Object.prototype.hasOwnProperty.call(raw, key)
      ? coerce(field, raw[key])
      : field.default;
  }
  return out;
}

export interface SettingsStoreOptions {
  /** Replace the default legacy-theme migration (mainly for tests/plugins). */
  migrate?: SettingsMigration;
}

export class SettingsStore {
  private host: HostAPI;
  private file: SettingsFile;
  private appLookup: FieldLookup;
  private editorLookups: Map<string, FieldLookup>;
  private listeners = new Set<(change: SettingsChange) => void>();
  private saveTimer: number | undefined;
  private saveInFlight: Promise<void> | null = null;
  private savePending = false;

  private constructor(
    host: HostAPI,
    file: SettingsFile,
    appSections: ReadonlyArray<SettingSection>,
    editorSections: Readonly<Record<string, ReadonlyArray<SettingSection>>>,
  ) {
    this.host = host;
    this.appLookup = lookupOf(appSections);
    this.editorLookups = new Map();
    for (const [id, sections] of Object.entries(editorSections)) {
      this.editorLookups.set(id, lookupOf(sections));
    }
    this.file = { version: 1, app: {}, editors: {} };
    this.loadInto(file);
  }

  static async create(
    host: HostAPI,
    appSections: ReadonlyArray<SettingSection>,
    editorSections: Readonly<Record<string, ReadonlyArray<SettingSection>>> = {},
    options: SettingsStoreOptions = {},
  ): Promise<SettingsStore> {
    let text: string | null;
    try {
      text = await host.load(SETTINGS_DATA_NAME);
    } catch {
      text = null;
    }

    let file: SettingsFile | null = null;
    let migrated = false;
    if (text) {
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        raw = undefined;
      }
      const migrate = options.migrate ?? migrateSettings;
      const result = raw === undefined ? null : migrate(raw);
      if (result) {
        file = result.file;
        migrated = result.migrated;
      } else {
        warnCorrupt();
        try {
          await host.save(SETTINGS_BACKUP_DATA_NAME, text);
        } catch (err) {
          console.warn('settings backup failed', err);
        }
      }
    }

    const store = new SettingsStore(
      host,
      file ?? { version: 1, app: {}, editors: {} },
      appSections,
      editorSections,
    );
    if (migrated) store.scheduleSave();
    return store;
  }

  private loadInto(file: SettingsFile): void {
    this.file = {
      version: 1,
      app: sanitizeValues(this.appLookup, file.app),
      editors: {},
    };
    for (const [id, lookup] of this.editorLookups) {
      this.file.editors[id] = sanitizeValues(lookup, file.editors[id]);
    }
  }

  /** Replaces editor setting lookups after live pack changes (v0.5.0). */
  setEditorSections(
    editorSections: Readonly<Record<string, ReadonlyArray<SettingSection>>>,
  ): void {
    this.editorLookups = new Map();
    for (const [id, sections] of Object.entries(editorSections)) {
      this.editorLookups.set(id, lookupOf(sections));
    }
  }

  get(key: string): unknown {
    return this.file.app[key] ?? this.appLookup.fields.get(key)?.default;
  }

  getEditor(editorId: string, key: string): unknown {
    const lookup = this.editorLookups.get(editorId);
    if (!lookup) return undefined;
    return this.file.editors[editorId]?.[key] ?? lookup.fields.get(key)?.default;
  }

  appValues(): Record<string, unknown> {
    return { ...this.file.app };
  }

  editorValues(editorId: string): Record<string, unknown> {
    return { ...(this.file.editors[editorId] ?? {}) };
  }

  set(key: string, value: unknown): void {
    const field = this.appLookup.fields.get(key);
    if (!field) return;
    const next = coerce(field, value);
    if (Object.is(this.file.app[key], next)) return;
    this.file.app[key] = next;
    this.emit({ scope: 'app', key, value: next });
  }

  setEditor(editorId: string, key: string, value: unknown): void {
    const lookup = this.editorLookups.get(editorId);
    const field = lookup?.fields.get(key);
    if (!lookup || !field) return;
    const values = this.file.editors[editorId] ?? {};
    const next = coerce(field, value);
    if (Object.is(values[key], next)) return;
    values[key] = next;
    this.file.editors[editorId] = values;
    this.emit({ scope: 'editor', editorId, key, value: next });
  }

  reset(key: string): void {
    const field = this.appLookup.fields.get(key);
    if (!field) return;
    this.set(key, field.default);
  }

  resetEditor(editorId: string, key: string): void {
    const field = this.editorLookups.get(editorId)?.fields.get(key);
    if (!field) return;
    this.setEditor(editorId, key, field.default);
  }

  /** Resets every app field or (with editorId) one editor's fields. */
  resetAll(scope: 'app' | 'editor', editorId?: string): void {
    if (scope === 'app') {
      for (const [key, field] of this.appLookup.fields) this.set(key, field.default);
      return;
    }
    const ids = editorId === undefined ? [...this.editorLookups.keys()] : [editorId];
    for (const id of ids) {
      const lookup = this.editorLookups.get(id);
      if (!lookup) continue;
      for (const [key, field] of lookup.fields) this.setEditor(id, key, field.default);
    }
  }

  subscribe(listener: (change: SettingsChange) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(change: SettingsChange): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(change);
      } catch (err) {
        console.warn('settings listener failed', err);
      }
    }
    this.scheduleSave();
  }

  /**
   * Removes stored editor settings namespaced to an uninstalled pack and
   * flushes the whole settings file atomically. The renderer owns settings.json.
   */
  async removeModulePackEntries(packId: string): Promise<void> {
    const prefix = `${packId.toLowerCase()}/`;
    let changed = false;
    for (const id of Object.keys(this.file.editors)) {
      if (!id.toLowerCase().startsWith(prefix)) continue;
      delete this.file.editors[id];
      changed = true;
    }
    if (changed) await this.saveNow();
  }

  async saveNow(): Promise<void> {
    window.clearTimeout(this.saveTimer);
    if (this.saveInFlight) {
      this.savePending = true;
      await this.saveInFlight;
      if (this.savePending) return this.saveNow();
      return;
    }
    this.saveInFlight = this.runSaveLoop();
    try {
      await this.saveInFlight;
    } finally {
      this.saveInFlight = null;
    }
  }

  private async runSaveLoop(): Promise<void> {
    do {
      this.savePending = false;
      try {
        await this.host.save(SETTINGS_DATA_NAME, JSON.stringify(this.file));
      } catch (err) {
        console.warn('settings save failed', err);
      }
    } while (this.savePending);
    // Cleared while still in the final synchronous step, like Store.saveNow.
    this.saveInFlight = null;
  }

  private scheduleSave(): void {
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      void this.saveNow();
    }, SAVE_DEBOUNCE_MS);
  }
}
