// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { dicts } from '../../src/renderer/i18n';
import { Store } from '../../src/renderer/layout/store';
import type { LNode } from '../../src/renderer/layout/types';
import { cloneWithNewIds } from '../../src/renderer/layout/ops';
import { createFakeHost } from './fake-host';

function idsOf(root: LNode): string[] {
  const out: string[] = [];
  const walk = (n: LNode): void => {
    out.push(n.id);
    if (n.kind === 'split') {
      walk(n.a);
      walk(n.b);
    }
  };
  walk(root);
  return out;
}

function makeStore() {
  let counter = 0;
  const idFactory = (prefix: string): string => {
    counter += 1;
    return `${prefix}${counter}`;
  };
  return Store.create(createFakeHost(), 'layout.test', { idFactory });
}

describe('workspace operations', () => {
  let store: Store;

  beforeEach(async () => {
    store = await makeStore();
  });

  it('moveWorkspace reorders, clamps and records one undo step', () => {
    const first = store.state.workspaces[0]!.id;
    const second = store.state.workspaces[1]!.id;
    expect(store.canUndo).toBe(false);

    // Same index is a no-op and does not create history.
    expect(store.moveWorkspace(first, 0)).toBe(false);
    expect(store.canUndo).toBe(false);

    // Out-of-range indices clamp to the ends.
    expect(store.moveWorkspace(first, 99)).toBe(true);
    expect(store.state.workspaces.map((w) => w.id)).toEqual([second, first]);

    store.undo();
    expect(store.state.workspaces.map((w) => w.id)).toEqual([first, second]);
    store.redo();
    expect(store.state.workspaces.map((w) => w.id)).toEqual([second, first]);
  });

  it('moveWorkspace clamps negative indices to the first slot', () => {
    const first = store.state.workspaces[0]!.id;
    const second = store.state.workspaces[1]!.id;
    expect(store.moveWorkspace(second, -10)).toBe(true);
    expect(store.state.workspaces.map((w) => w.id)).toEqual([second, first]);
  });

  it('deleteWorkspace refuses to remove the last workspace', () => {
    const first = store.state.workspaces[0]!.id;
    const second = store.state.workspaces[1]!.id;
    expect(store.deleteWorkspace(second)).toBe(true);
    expect(store.state.workspaces).toHaveLength(1);
    expect(store.deleteWorkspace(first)).toBe(false);
    expect(store.state.workspaces).toHaveLength(1);
    expect(store.deleteWorkspace('missing')).toBe(false);
  });

  it('deleting the active workspace activates the neighbour and undo restores it', () => {
    const first = store.state.workspaces[0]!;
    const second = store.state.workspaces[1]!;
    expect(store.state.activeId).toBe(first.id);

    expect(store.deleteWorkspace(first.id)).toBe(true);
    expect(store.state.workspaces).toHaveLength(1);
    expect(store.state.activeId).toBe(second.id);

    store.undo();
    expect(store.state.workspaces).toHaveLength(2);
    expect(store.state.activeId).toBe(first.id);

    store.redo();
    expect(store.state.workspaces).toHaveLength(1);
    expect(store.state.activeId).toBe(second.id);
  });

  it('duplicateWorkspace inserts after the source, activates it and uses new ids', () => {
    const source = store.state.workspaces[0]!;
    const sourceIds = new Set(idsOf(source.root));

    const newId = store.duplicateWorkspace(source.id);
    expect(newId).not.toBeNull();
    const copy = store.state.workspaces.find((w) => w.id === newId);
    expect(copy).toBeDefined();
    if (!copy) throw new Error('copy not inserted');
    expect(copy.name).toBe(`${source.name} copy`);
    expect(store.state.workspaces[1]?.id).toBe(newId);
    expect(store.state.activeId).toBe(newId);

    const copyIds = idsOf(copy.root);
    expect(copyIds.some((id) => sourceIds.has(id))).toBe(false);
    expect(new Set(copyIds).size).toBe(copyIds.length);

    store.undo();
    expect(store.state.workspaces).toHaveLength(2);
    expect(store.state.activeId).toBe(source.id);
    store.redo();
    expect(store.state.workspaces).toHaveLength(3);
    expect(store.state.activeId).toBe(newId);
  });

  it('duplicateWorkspace accepts a localized copy name', () => {
    const source = store.state.workspaces[0]!;
    const newId = store.duplicateWorkspace(source.id, `${source.name}のコピー`);
    expect(store.state.workspaces.find((w) => w.id === newId)?.name).toBe(`${source.name}のコピー`);
  });

  it('cloneWithNewIds uses the injected id factory', () => {
    let counter = 0;
    const factory = (prefix: string): string => `${prefix}f${(counter += 1)}`;
    const source = store.state.workspaces[0]!.root;
    const copy = cloneWithNewIds(source, factory);
    const sourceIds = new Set(idsOf(source));
    for (const id of idsOf(copy)) {
      expect(sourceIds.has(id)).toBe(false);
      expect(id).toMatch(/^(a|s)f\d+$/);
    }
  });
});

describe('workspace i18n keys', () => {
  it('has the new tab menu strings in both languages', () => {
    const keys = [
      'tab.list',
      'tab.menu',
      'tab.rename',
      'tab.duplicate',
      'tab.moveLeft',
      'tab.moveRight',
      'tab.delete',
      'tab.new',
      'tab.copySuffix',
      'tab.deleteTitle',
      'tab.deleteMessage',
      'tab.deleteConfirm',
      'shortcut.headerToggle',
    ] as const;
    for (const key of keys) {
      expect(dicts.ja).toHaveProperty(key);
      expect(dicts.en).toHaveProperty(key);
    }
  });
});
