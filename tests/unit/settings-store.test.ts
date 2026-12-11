// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { categoryForDataName } from '../../src/shared/storage';
import type { HostAPI } from '../../src/shared/host';
import { createFakeHost } from './fake-host';
import type { SettingSection } from '../../src/renderer/settings/schema';
import { SettingsStore } from '../../src/renderer/settings/store';
import type { SettingsChange } from '../../src/renderer/settings/store';

const appSections: SettingSection[] = [
  {
    id: 'appearance',
    title: { ja: '外観', en: 'Appearance' },
    fields: [
      {
        key: 'theme',
        type: 'enum',
        label: { ja: 'テーマ', en: 'Theme' },
        default: 'dark',
        options: [
          { value: 'dark', label: { ja: 'Dark', en: 'Dark' } },
          { value: 'dark-contrast', label: { ja: 'Dark', en: 'Dark' } },
        ],
      },
      {
        key: 'uiFontSize',
        type: 'number',
        label: { ja: 'サイズ', en: 'Size' },
        default: 12,
        min: 10,
        max: 24,
      },
    ],
  },
];

const clockSections: SettingSection[] = [
  {
    id: 'clock',
    title: { ja: '時計', en: 'Clock' },
    fields: [
      {
        key: 'hour24',
        type: 'boolean',
        label: { ja: '24時間', en: '24-hour' },
        default: true,
      },
      {
        key: 'showSeconds',
        type: 'boolean',
        label: { ja: '秒', en: 'Seconds' },
        default: false,
      },
    ],
  },
];

interface CapturedHost {
  host: HostAPI;
  files: Map<string, string>;
  saves: Array<{ name: string; text: string }>;
}

function hostWith(initial: Record<string, string> = {}): CapturedHost {
  const files = new Map(Object.entries(initial));
  const saves: Array<{ name: string; text: string }> = [];
  const host = createFakeHost({
    load: async (name) => files.get(name) ?? null,
    save: async (name, text) => {
      files.set(name, text);
      saves.push({ name, text });
    },
  });
  return { host, files, saves };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('settings store', () => {
  it('returns schema defaults when no file exists', async () => {
    const { host } = hostWith();
    const store = await SettingsStore.create(host, appSections, { clock: clockSections });
    expect(store.get('theme')).toBe('dark');
    expect(store.get('uiFontSize')).toBe(12);
    expect(store.getEditor('clock', 'hour24')).toBe(true);
    expect(store.getEditor('clock', 'showSeconds')).toBe(false);
    expect(store.get('missing')).toBeUndefined();
  });

  it('loads values, clamps numbers and falls back on unknown enum values', async () => {
    const { host } = hostWith({
      settings: JSON.stringify({
        version: 1,
        app: { theme: 'nope', uiFontSize: 99 },
        editors: { clock: { hour24: false, showSeconds: 'yes' } },
      }),
    });
    const store = await SettingsStore.create(host, appSections, { clock: clockSections });
    expect(store.get('theme')).toBe('dark');
    expect(store.get('uiFontSize')).toBe(24);
    expect(store.getEditor('clock', 'hour24')).toBe(false);
    expect(store.getEditor('clock', 'showSeconds')).toBe(false);
  });

  it('keeps a backup of corrupt JSON and starts from defaults', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { host, files } = hostWith({ settings: '{oops' });
    const store = await SettingsStore.create(host, appSections);
    expect(store.get('theme')).toBe('dark');
    expect(files.get('settings.bak')).toBe('{oops');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('migrates the legacy flat theme file into app.theme', async () => {
    const { host, saves } = hostWith({ settings: JSON.stringify({ theme: 'dark-contrast' }) });
    const store = await SettingsStore.create(host, appSections);
    expect(store.get('theme')).toBe('dark-contrast');
    await store.saveNow();
    const written = JSON.parse(saves[saves.length - 1]?.text ?? '{}') as {
      version?: number;
      app?: { theme?: string };
    };
    expect(written.version).toBe(1);
    expect(written.app?.theme).toBe('dark-contrast');
  });

  it('emits one change per real value change and stops after unsubscribe', async () => {
    const { host } = hostWith();
    const store = await SettingsStore.create(host, appSections, { clock: clockSections });
    const changes: SettingsChange[] = [];
    const off = store.subscribe((change) => changes.push(change));

    store.set('theme', 'dark-contrast');
    store.set('theme', 'dark-contrast');
    store.setEditor('clock', 'showSeconds', true);
    expect(changes).toEqual([
      { scope: 'app', key: 'theme', value: 'dark-contrast' },
      { scope: 'editor', editorId: 'clock', key: 'showSeconds', value: true },
    ]);

    off();
    store.set('uiFontSize', 16);
    expect(changes).toHaveLength(2);
    await store.saveNow();
  });

  it('resets single fields and whole scopes to their defaults', async () => {
    const { host } = hostWith();
    const store = await SettingsStore.create(host, appSections, { clock: clockSections });
    store.set('uiFontSize', 20);
    store.setEditor('clock', 'hour24', false);

    store.reset('uiFontSize');
    expect(store.get('uiFontSize')).toBe(12);

    store.resetEditor('clock', 'hour24');
    expect(store.getEditor('clock', 'hour24')).toBe(true);

    store.set('uiFontSize', 22);
    store.resetAll('app');
    expect(store.get('uiFontSize')).toBe(12);

    store.setEditor('clock', 'showSeconds', true);
    store.resetAll('editor', 'clock');
    expect(store.getEditor('clock', 'showSeconds')).toBe(false);
    await store.saveNow();
  });

  it('debounces writes and coalesces repeated changes', async () => {
    vi.useFakeTimers();
    const { host, saves } = hostWith();
    const store = await SettingsStore.create(host, appSections);
    saves.length = 0;

    store.set('uiFontSize', 14);
    store.set('uiFontSize', 16);
    expect(saves).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(299);
    expect(saves).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(saves).toHaveLength(1);
  });

  it('routes settings.bak to the settings category', () => {
    expect(categoryForDataName('settings')).toBe('settings');
    expect(categoryForDataName('settings.bak')).toBe('settings');
  });
});
