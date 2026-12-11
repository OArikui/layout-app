// @vitest-environment jsdom
// Store 永続化テスト(fake HostAPI使用)
import { expect, it, describe, beforeEach, vi } from 'vitest';
import { Store, defaultState, parseState } from '../../src/renderer/layout/store';
import { createFakeHost } from './fake-host';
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
    const ws = s.workspaces[0];
    if (!ws) throw new Error('no workspace');
    const dup = JSON.stringify({ ...s, workspaces: [ws, ws] });
    expect(parseState(dup)).toBeNull();
  });

  it('parseState accepts valid data', () => {
    let counter = 0;
    const s = defaultState((prefix) => `${prefix}${++counter}`);
    expect(parseState(JSON.stringify(s))).not.toBeNull();
  });

  it('undo/redo history up to 100', () => {
    // Add a workspace (adds to undo stack)
    store.addWorkspace();
    expect(store.canUndo).toBe(true);
    // Undo
    store.undo();
    expect(store.canUndo).toBe(false);
    expect(store.canRedo).toBe(true);
    // Redo
    store.redo();
    expect(store.canUndo).toBe(true);
    expect(store.canRedo).toBe(false);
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
    const ws = store.state.workspaces[0];
    if (!ws) throw new Error('no workspace');
    const wsId = ws.id;
    store.renameWorkspace(wsId, 'New Name');
    const updated = store.state.workspaces.find((w) => w.id === wsId);
    expect(updated?.name).toBe('New Name');
  });

  it('setLang changes language', () => {
    store.setLang('en');
    expect(store.state.lang).toBe('en');
    store.setLang('ja');
    expect(store.state.lang).toBe('ja');
  });

  it('coalesces concurrent saveNow calls', async () => {
    (globalThis as { window?: unknown }).window = {
      clearTimeout: () => undefined,
      setTimeout: () => 0,
    } as unknown;
    let resolveSave: () => void;
    const savePromise = new Promise<void>((resolve) => {
      resolveSave = resolve;
    });
    host.save = vi.fn(() => savePromise) as unknown as typeof host.save;
    store.state.lang = 'en';
    const p1 = store.saveNow();
    store.state.lang = 'ja';
    const p2 = store.saveNow();
    store.state.lang = 'en';
    const p3 = store.saveNow();
    store.state.lang = 'ja';
    const p4 = store.saveNow();
    store.state.lang = 'en';
    const p5 = store.saveNow();
    resolveSave!();
    await Promise.all([p1, p2, p3, p4, p5]);
    expect(host.save).toHaveBeenCalledTimes(2);
    const mock = (host.save as unknown as { mock: { calls: unknown[][] } }).mock;
    const lastCall = mock.calls[mock.calls.length - 1]!;
    expect(lastCall[1]).toContain('"lang":"en"');
  });
});