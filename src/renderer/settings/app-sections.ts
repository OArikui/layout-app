// Built-in app settings sections (General, Appearance). The dialog renders these from the
// schema. Every visible string comes from i18n; theme names are data (user themes). Language is
// still stored in the layout state and therefore excluded from `settings.json`.
import { dicts } from '../i18n';
import type { Key } from '../i18n';
import type { Lang } from '../layout/types';
import type { SettingField, SettingOption, SettingSection } from './schema';

export const LANGUAGE_KEY = 'language';

const SYSTEM_UI_FONT = 'system-ui, sans-serif';
const INTER_FONT = "'Inter', 'Noto Sans JP', system-ui, sans-serif";
const NOTO_FONT = "'Noto Sans JP', 'Inter', system-ui, sans-serif";
const SYSTEM_MONO_FONT = "ui-monospace, 'Cascadia Mono', 'Consolas', monospace";
const JETBRAINS_MONO_FONT = "'JetBrains Mono', 'Consolas', monospace";

/** Localized record from the i18n dictionaries (keeps UI strings out of this data file). */
function text(key: Key): Record<Lang, string> {
  return { ja: dicts.ja[key], en: dicts.en[key] };
}

function themeOption(name: string): SettingOption {
  if (name === 'dark') return { value: name, label: text('settings.appearance.themeDark') };
  if (name === 'dark-contrast') {
    return { value: name, label: text('settings.appearance.themeContrast') };
  }
  return { value: name, label: { ja: name, en: name } };
}

const language: SettingField = {
  key: LANGUAGE_KEY,
  type: 'enum',
  label: text('settings.general.language'),
  description: text('settings.general.languageDesc'),
  default: 'ja',
  options: [
    { value: 'ja', label: { ja: '日本語', en: '日本語' } },
    { value: 'en', label: { ja: 'English', en: 'English' } },
  ],
};

const uiFontOptions: SettingOption[] = [
  { value: INTER_FONT, label: { ja: 'Inter', en: 'Inter' } },
  { value: NOTO_FONT, label: { ja: 'Noto Sans JP', en: 'Noto Sans JP' } },
  { value: SYSTEM_UI_FONT, label: text('settings.appearance.fontSystem') },
];

const monoFontOptions: SettingOption[] = [
  { value: JETBRAINS_MONO_FONT, label: { ja: 'JetBrains Mono', en: 'JetBrains Mono' } },
  { value: SYSTEM_MONO_FONT, label: text('settings.appearance.fontMonoSystem') },
];

/** App sections; `themeNames` comes from `listThemeNames()` so user themes appear. */
export function buildAppSections(themeNames: ReadonlyArray<string>): SettingSection[] {
  const names = themeNames.length > 0 ? [...new Set(themeNames)] : ['dark', 'dark-contrast'];
  return [
    {
      id: 'general',
      title: text('settings.general'),
      fields: [
        language,
        {
          key: 'closeToTray',
          type: 'boolean',
          label: text('settings.general.closeToTray'),
          description: text('settings.general.closeToTrayDesc'),
          default: true,
        },
      ],
    },
    {
      id: 'appearance',
      title: text('settings.appearance'),
      fields: [
        {
          key: 'theme',
          type: 'enum',
          label: text('settings.appearance.theme'),
          description: text('settings.appearance.themeDesc'),
          default: 'dark',
          options: names.map(themeOption),
        },
        {
          key: 'uiFont',
          type: 'font',
          label: text('settings.appearance.uiFont'),
          description: text('settings.appearance.uiFontDesc'),
          default: INTER_FONT,
          options: uiFontOptions,
        },
        {
          key: 'uiFontSize',
          type: 'number',
          label: text('settings.appearance.uiFontSize'),
          description: text('settings.appearance.uiFontSizeDesc'),
          default: 12,
          min: 10,
          max: 24,
          step: 1,
        },
        {
          key: 'monoFont',
          type: 'font',
          label: text('settings.appearance.monoFont'),
          description: text('settings.appearance.monoFontDesc'),
          default: JETBRAINS_MONO_FONT,
          options: monoFontOptions,
        },
      ],
    },
  ];
}

/** Sections stored in settings.json (language lives in the layout state). */
export function storedAppSections(sections: ReadonlyArray<SettingSection>): SettingSection[] {
  return sections.map((section) => ({
    ...section,
    fields: section.fields.filter((field) => field.key !== LANGUAGE_KEY),
  }));
}

export { INTER_FONT, NOTO_FONT, SYSTEM_UI_FONT, JETBRAINS_MONO_FONT, SYSTEM_MONO_FONT };
