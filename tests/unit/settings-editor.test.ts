// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { createFakeHost } from './fake-host';
import type { SettingSection } from '../../src/renderer/settings/schema';
import { SettingsStore } from '../../src/renderer/settings/store';
import {
  collectEditorSections,
  createEditorSettings,
} from '../../src/renderer/settings/editor-settings';
import { getEditor, registerBuiltinEditors } from '../../src/renderer/editors';

const sections: SettingSection[] = [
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

async function makeStore(): Promise<SettingsStore> {
  return SettingsStore.create(createFakeHost(), [], { clock: sections });
}

describe('editor settings bridge', () => {
  it('uses schema defaults without a store', () => {
    const handle = createEditorSettings(null, 'clock', sections);
    expect(handle.api.get('hour24')).toBe(true);
    const off = handle.api.onChange(() => undefined);
    off();
    handle.dispose();
  });

  it('reads stored per-editor-type values', async () => {
    const store = await makeStore();
    store.setEditor('clock', 'showSeconds', true);
    const handle = createEditorSettings(store, 'clock', sections);
    expect(handle.api.get('hour24')).toBe(true);
    expect(handle.api.get('showSeconds')).toBe(true);
    handle.dispose();
    await store.saveNow();
  });

  it('notifies only for this editor and can be unsubscribed', async () => {
    const store = await makeStore();
    const handle = createEditorSettings(store, 'clock', sections);
    const seen: Array<[string, unknown]> = [];
    const off = handle.api.onChange((key, value) => seen.push([key, value]));

    store.setEditor('clock', 'showSeconds', true);
    store.set('uiFontSize', 30);
    expect(seen).toEqual([['showSeconds', true]]);

    off();
    store.setEditor('clock', 'hour24', false);
    expect(seen).toHaveLength(1);
    handle.dispose();
    await store.saveNow();
  });

  it('removes listeners even when the editor never calls its own unsubscribe', async () => {
    const store = await makeStore();
    const handle = createEditorSettings(store, 'clock', sections);
    let calls = 0;
    handle.api.onChange(() => {
      calls += 1;
    });
    store.setEditor('clock', 'showSeconds', true);
    expect(calls).toBe(1);

    handle.dispose();
    store.setEditor('clock', 'showSeconds', false);
    expect(calls).toBe(1);
    await store.saveNow();
  });

  it('collects settings only from editors that declare them', () => {
    registerBuiltinEditors();
    const collected = collectEditorSections();
    expect(Object.keys(collected)).toContain('clock');
    expect(getEditor('clock')?.settings).toBeDefined();
  });
});
