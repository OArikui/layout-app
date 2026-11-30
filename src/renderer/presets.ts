// レイアウトのプリセット保存/読込(HostAPI の 'preset.<名前>' に保存)
import type { HostAPI } from '../shared/host';
import { assertValidDataName } from '../shared/data-name';
import { cloneWithNewIds, genId } from './layout/ops';
import { parseState } from './layout/store';
import type { Store } from './layout/store';
import type { Workspace } from './layout/types';

const PREFIX = 'preset.';

export function sanitizePresetName(raw: string): string | null {
  // eslint-disable-next-line no-control-regex
  const name = raw.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '');
  return name.length > 0 && name.length <= 80 ? name : null;
}

/** data-name バリデーションもかける(既存の sanitizePresetName にプラス) */
export function validatePresetName(raw: string): string | null {
  const name = sanitizePresetName(raw);
  if (!name) return null;
  try {
    assertValidDataName(name);
  } catch {
    return null;
  }
  return name;
}

export async function listPresets(host: HostAPI): Promise<string[]> {
  const names = await host.list(PREFIX);
  return names.filter((n) => n.startsWith(PREFIX)).map((n) => n.slice(PREFIX.length));
}

export async function savePreset(host: HostAPI, store: Store, rawName: string): Promise<string | null> {
  const name = validatePresetName(rawName);
  if (!name) return null;
  store.beforeSerialize();
  await host.save(PREFIX + name, JSON.stringify(store.state));
  return name;
}

/** 読込:ID を振り直して現在のウィンドウのワークスペースを置き換える */
export async function loadPreset(host: HostAPI, store: Store, name: string): Promise<boolean> {
  const text = await host.load(PREFIX + name);
  if (!text) return false;
  const state = parseState(text);
  if (!state) return false;
  const workspaces: Workspace[] = state.workspaces.map((w) => ({
    id: genId('w'),
    name: w.name,
    root: cloneWithNewIds(w.root),
  }));
  store.replaceWorkspaces(workspaces);
  return true;
}

export async function deletePreset(host: HostAPI, name: string): Promise<void> {
  await host.remove(PREFIX + name);
}