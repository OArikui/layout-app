// Schema-driven settings (T12). Pure data plus pure helpers; no DOM.
import type { Lang } from '../layout/types';

export type SettingFieldType = 'boolean' | 'enum' | 'string' | 'number' | 'font';

export interface SettingOption {
  value: string;
  label: Record<Lang, string>;
}

export interface SettingField {
  key: string;
  type: SettingFieldType;
  label: Record<Lang, string>;
  description?: Record<Lang, string>;
  default: unknown;
  /** Options for `enum`, and presets for `font`. */
  options?: SettingOption[];
  min?: number;
  max?: number;
  step?: number;
  /** The value is only read at startup; the dialog shows a Restart button. */
  restartRequired?: boolean;
}

export interface SettingSection {
  id: string;
  title: Record<Lang, string>;
  fields: SettingField[];
}

/** Default values for a list of sections, keyed by field key. */
export function defaultsOf(sections: ReadonlyArray<SettingSection>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const section of sections) {
    for (const field of section.fields) out[field.key] = field.default;
  }
  return out;
}

/**
 * Validates and normalizes one stored value. Unknown enum values, wrong types and
 * non-finite numbers fall back to the field default; numbers are clamped to min/max.
 */
export function coerce(field: SettingField, raw: unknown): unknown {
  switch (field.type) {
    case 'boolean':
      return typeof raw === 'boolean' ? raw : field.default;
    case 'enum':
      if (typeof raw !== 'string') return field.default;
      if (field.options && !field.options.some((option) => option.value === raw)) {
        return field.default;
      }
      return raw;
    case 'number': {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) return field.default;
      let value = raw;
      if (field.min !== undefined) value = Math.max(field.min, value);
      if (field.max !== undefined) value = Math.min(field.max, value);
      return value;
    }
    case 'string':
    case 'font':
      return typeof raw === 'string' ? raw : field.default;
  }
}

export function isModified(field: SettingField, value: unknown): boolean {
  return !Object.is(value, field.default);
}

function normalizeQuery(query: string): string {
  return query.trim().toLocaleLowerCase();
}

/**
 * Search in the labels/descriptions of both languages. The UI language only decides which
 * text is shown; users may type either language (or switch without retyping the query).
 */
export function matches(field: SettingField, query: string, lang: Lang): boolean {
  const needle = normalizeQuery(query);
  if (needle.length === 0) return true;
  const other: Lang = lang === 'ja' ? 'en' : 'ja';
  const haystacks = [
    field.label[lang],
    field.label[other],
    field.description?.[lang] ?? '',
    field.description?.[other] ?? '',
  ];
  return haystacks.some((text) => text.toLocaleLowerCase().includes(needle));
}
