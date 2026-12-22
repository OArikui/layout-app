// Editor-type settings bridge: per-editor defaults + a scoped subscription that is
// always torn down with the editor (even if the editor forgets to call its own off()).
import { editorRef, listEditors } from '../editors';
import type { EditorSettings } from '../editors';
import { defaultsOf } from './schema';
import type { SettingSection } from './schema';
import type { SettingsStore } from './store';

export interface EditorSettingsHandle {
  api: EditorSettings;
  dispose(): void;
}

/** Every registered module that declares settings, keyed by its stored module id. */
export function collectEditorSections(): Record<string, SettingSection[]> {
  const out: Record<string, SettingSection[]> = {};
  for (const def of listEditors()) {
    if (def.settings && def.settings.length > 0) out[editorRef(def)] = def.settings;
  }
  return out;
}

export function createEditorSettings(
  store: SettingsStore | null | undefined,
  editorId: string,
  sections: ReadonlyArray<SettingSection> | undefined,
): EditorSettingsHandle {
  const defaults = defaultsOf(sections ?? []);
  if (!store) {
    return {
      api: {
        get: (key) => defaults[key],
        onChange: () => () => undefined,
      },
      dispose: () => undefined,
    };
  }

  const removers = new Set<() => void>();

  return {
    api: {
      get: (key) => {
        const value = store.getEditor(editorId, key);
        return value ?? defaults[key];
      },
      onChange: (listener) => {
        const unsubscribe = store.subscribe((change) => {
          if (change.scope !== 'editor' || change.editorId !== editorId) return;
          listener(change.key, change.value);
        });
        const remove = (): void => {
          unsubscribe();
          removers.delete(remove);
        };
        removers.add(remove);
        return remove;
      },
    },
    dispose(): void {
      for (const remove of [...removers]) remove();
      removers.clear();
    },
  };
}
