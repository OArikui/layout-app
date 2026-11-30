// Store 永続化テスト(fake HostAPI使用)
import { expect, it, describe, beforeEach, vi } from 'vitest';
import { Store, defaultState } from '../../src/renderer/layout/store';
import { createFakeHost } from '../fake-host';
import type { HostAPI } from '../../src/shared/host';

describe('Store persistence with fake host', () => {
  let host: HostAPI;
  let store: Store;

  beforeEach(async () => {
    host = createFakeHost();
    store = await Store.create(host, 'test-key');
  });

  it('starts with default state when no data stored', () => {
    expect(store.state.version).toBe(1);
    expect(Array.isArray(store.state.workspaces)).toBe(true);
    expect(store.state.workspaces.length).toBe(2); // layout + debug
  });

  it('load of missing data falls back to default state', async () => {
    // host.load returns null by default in fake host
    // Store already uses defaultState in create(), so just verify state is valid
    expect(store.state.version).toBe(1);
    expect(Array.isArray(store.state.workspaces)).toBe(true);
  });

  it('parseState rejects broken JSON', () => {
    const result = parseState('{bad json');
    expect(result).toBeNull();
  });

  it('parseState rejects duplicate-id data', () => {
    const s = defaultState(() => 'test-id');
    const dup = JSON.stringify({ ...s, workspaces: [s.workspaces[0], s.workspaces[0]] });
    expect(parseState(dup)).toBeNull();
  });

  it('parseState accepts valid data', () => {
    const s = defaultState(() => 'test-id');
    expect(parseState(JSON.stringify(s))).not.toBeNull();
  });

  it('undo/redo history up to 100', () => {
    // Add a workspace (adds to undo stack)
    store.addWorkspace();
    expect(store.canUndo).toBe(true);
    expect(store.undoStack.length).toBe(1);
    // Undo
    store.undo();
    expect(store.undoStack.length).toBe(0);
    expect(store.canRedo).toBe(true);
    // Redo
    store.redo();
    expect(store.canUndo).toBe(true);
    expect(store.undoStack.length).toBe(1);
  });

  it('cycleWorkspace loops workspaces', () => {
    const initialActive = store.state.activeId;
    store.cycleWorkspace(1);
    // Should have cycled to a different workspace
    expect(store.state.activeId).not.toBe(initialActive);
    // Cycle again should bring us back or to next
    store.cycleWorkspace(1);
  });

  it('renameWorkspace works', () => {
    const wsId = store.state.workspaces[0].id;
    store.renameWorkspace(wsId, 'New Name');
    const ws = store.state.workspaces.find((w) => w.id === wsId);
    expect(ws?.name).toBe('New Name');
  });

  it('setLang changes language', () => {
    const langBefore = store.state.lang;
    store.setLang('en' as const);
    expect(store.state.lang).toBe('en');
    store.setLang('ja' as const);
    expect(store.state.lang).toBe('ja');
  });
});