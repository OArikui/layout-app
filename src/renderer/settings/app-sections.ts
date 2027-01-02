// Built-in app settings sections (General, Appearance). The dialog renders these from the
// schema. Every visible string comes from i18n; theme names are data (user themes). Language is
// still stored in the layout state and therefore excluded from `settings.json`.
import { dicts } from '../i18n';
import type { Key } from '../i18n';
import type { Lang } from '../layout/types';
import { NETWORK_DEFAULTS, NETWORK_KEYS } from '../../shared/network-settings';
import { RESOURCE_DEFAULTS, RESOURCE_KEYS } from '../../shared/resources';
import { MODULE_GROUPING_KEY } from './module-grouping';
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

const resourceModeOptions: SettingOption[] = [
  { value: 'ready', label: text('settings.resources.mode.ready') },
  { value: 'balanced', label: text('settings.resources.mode.balanced') },
  { value: 'saver', label: text('settings.resources.mode.saver') },
  { value: 'custom', label: text('settings.resources.mode.custom') },
];

const releaseOptions: SettingOption[] = [
  { value: 'never', label: text('settings.resources.releaseWhenHidden.never') },
  { value: 'immediately', label: text('settings.resources.releaseWhenHidden.immediately') },
  { value: '1min', label: text('settings.resources.releaseWhenHidden.1min') },
  { value: '5min', label: text('settings.resources.releaseWhenHidden.5min') },
  { value: '15min', label: text('settings.resources.releaseWhenHidden.15min') },
  { value: '30min', label: text('settings.resources.releaseWhenHidden.30min') },
];

const backgroundEditorOptions: SettingOption[] = [
  { value: 'pause', label: text('settings.resources.backgroundEditors.pause') },
  { value: 'run', label: text('settings.resources.backgroundEditors.run') },
];

const moduleGroupingOptions: SettingOption[] = [
  { value: 'auto', label: text('settings.appearance.moduleGrouping.auto') },
  { value: 'flat', label: text('settings.appearance.moduleGrouping.flat') },
  { value: 'by-pack', label: text('settings.appearance.moduleGrouping.by-pack') },
];

/** The T16 resource section. Values are also used by the main process. */
const resourceFields: SettingField[] = [
  {
    key: RESOURCE_KEYS.mode,
    type: 'enum',
    label: text('settings.resources.mode'),
    description: text('settings.resources.modeDesc'),
    default: RESOURCE_DEFAULTS.mode,
    options: resourceModeOptions,
  },
  {
    key: RESOURCE_KEYS.releaseWhenHidden,
    type: 'enum',
    label: text('settings.resources.releaseWhenHidden'),
    description: text('settings.resources.releaseWhenHiddenDesc'),
    default: RESOURCE_DEFAULTS.releaseWhenHidden,
    options: releaseOptions,
  },
  {
    key: RESOURCE_KEYS.hardwareAcceleration,
    type: 'boolean',
    label: text('settings.resources.hardwareAcceleration'),
    description: text('settings.resources.hardwareAccelerationDesc'),
    default: RESOURCE_DEFAULTS.hardwareAcceleration,
    restartRequired: true,
  },
  {
    key: RESOURCE_KEYS.lowerPriorityWhenHidden,
    type: 'boolean',
    label: text('settings.resources.lowerPriorityWhenHidden'),
    description: text('settings.resources.lowerPriorityWhenHiddenDesc'),
    default: RESOURCE_DEFAULTS.lowerPriorityWhenHidden,
  },
  {
    key: RESOURCE_KEYS.backgroundEditors,
    type: 'enum',
    label: text('settings.resources.backgroundEditors'),
    description: text('settings.resources.backgroundEditorsDesc'),
    default: RESOURCE_DEFAULTS.backgroundEditors,
    options: backgroundEditorOptions,
  },
  {
    key: RESOURCE_KEYS.trimMemoryWhenHidden,
    type: 'boolean',
    label: text('settings.resources.trimMemoryWhenHidden'),
    description: text('settings.resources.trimMemoryWhenHiddenDesc'),
    default: RESOURCE_DEFAULTS.trimMemoryWhenHidden,
  },
  {
    key: RESOURCE_KEYS.lowMemoryMode,
    type: 'boolean',
    label: text('settings.resources.lowMemoryMode'),
    description: text('settings.resources.lowMemoryModeDesc'),
    default: RESOURCE_DEFAULTS.lowMemoryMode,
    restartRequired: true,
  },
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
        {
          key: MODULE_GROUPING_KEY,
          type: 'enum',
          label: text('settings.appearance.moduleGrouping'),
          description: text('settings.appearance.moduleGroupingDesc'),
          default: 'auto',
          options: moduleGroupingOptions,
        },
      ],
    },
    {
      id: 'network',
      title: text('settings.network'),
      fields: [
        {
          key: NETWORK_KEYS.proxy,
          type: 'string',
          label: text('settings.network.proxy'),
          description: text('settings.network.proxyDesc'),
          default: NETWORK_DEFAULTS.proxy,
        },
        {
          key: NETWORK_KEYS.ca,
          type: 'enum',
          label: text('settings.network.ca'),
          description: text('settings.network.caDesc'),
          default: NETWORK_DEFAULTS.ca,
          options: [
            { value: 'system', label: text('settings.network.ca.system') },
            { value: 'bundled', label: text('settings.network.ca.bundled') },
          ],
        },
      ],
    },
    {
      id: 'resources',
      title: text('settings.resources'),
      fields: resourceFields,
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
