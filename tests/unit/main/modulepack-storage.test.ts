// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDataStore } from '../../../src/main/data';
import {
  createModulePackStorage,
  modulePackDataBackupName,
  modulePackDataName,
  parseModulePackData,
} from '../../../src/main/modulepack-storage';
import { createModulePackQueue } from '../../../src/main/modulepack-state';
import {
  STORAGE_MAX_KEYS_PER_MODULE,
  STORAGE_MAX_PACK_BYTES,
  STORAGE_MAX_VALUE_BYTES,
} from '../../../src/shared/modulepack-bridge';

let root: string;
let store: ReturnType<typeof createDataStore>;
let allowed: boolean;
let warnings: string[];

function makeStorage() {
  return createModulePackStorage({
    store,
    queue: createModulePackQueue(),
    canAccess: () => allowed,
    warn: (message) => warnings.push(message),
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'layout-app-modulepack-storage-'));
  store = createDataStore(root);
  allowed = true;
  warnings = [];
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('module pack private storage (M3c-2)', () => {
  it('round-trips values per module namespace and persists on flush', async () => {
    const storage = makeStorage();
    await expect(
      storage.operate('acme.tools', 'panel', { op: 'get', key: 'count' }),
    ).resolves.toEqual({ ok: true, value: null });
    await expect(
      storage.operate('acme.tools', 'panel', { op: 'set', key: 'count', value: 3 }),
    ).resolves.toEqual({ ok: true, value: null });
    await storage.operate('acme.tools', 'panel', {
      op: 'set',
      key: 'note',
      value: { text: 'hi', tags: ['a'] },
    });
    await storage.operate('acme.tools', 'other', { op: 'set', key: 'count', value: 9 });

    await expect(
      storage.operate('acme.tools', 'panel', { op: 'get', key: 'count' }),
    ).resolves.toEqual({ ok: true, value: 3 });
    await expect(storage.operate('acme.tools', 'panel', { op: 'keys' })).resolves.toEqual({
      ok: true,
      value: ['count', 'note'],
    });
    await expect(
      storage.operate('acme.tools', 'other', { op: 'get', key: 'count' }),
    ).resolves.toEqual({ ok: true, value: 9 });

    // Write-through: a completed set is already on disk, with no flush
    // or debounce window in which a crash could lose it.
    expect(storage.hasPendingFlush()).toBe(false);
    const text = await store.load(modulePackDataName('acme.tools'));
    expect(text).not.toBeNull();
    expect(parseModulePackData(text ?? '')?.modules['panel']?.['count']).toBe(3);
    expect(await storage.usageBytes('acme.tools')).toBeGreaterThan(0);

    await storage.operate('acme.tools', 'panel', { op: 'remove', key: 'count' });
    await expect(
      storage.operate('acme.tools', 'panel', { op: 'get', key: 'count' }),
    ).resolves.toEqual({ ok: true, value: null });
  });

  it('persists set and remove before they resolve (no debounce window)', async () => {
    const storage = makeStorage();
    await storage.operate('acme.tools', 'panel', { op: 'set', key: 'a', value: 1 });
    expect(await store.load(modulePackDataName('acme.tools'))).toContain('"a": 1');
    await storage.operate('acme.tools', 'panel', { op: 'set', key: 'a', value: 2 });
    expect(await store.load(modulePackDataName('acme.tools'))).toContain('"a": 2');
    await storage.operate('acme.tools', 'panel', { op: 'remove', key: 'a' });
    expect(await store.load(modulePackDataName('acme.tools'))).not.toContain('"a"');
    expect(storage.hasPendingFlush()).toBe(false);
  });

  it('reports write-failed and rolls back when persistence fails', async () => {
    let failSave = false;
    const flakyStore = {
      load: (name: string) => store.load(name),
      save: async (name: string, text: string) => {
        if (failSave) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
        return store.save(name, text);
      },
      remove: (name: string) => store.remove(name),
    };
    const storage = createModulePackStorage({
      store: flakyStore,
      queue: createModulePackQueue(),
      canAccess: () => true,
      warn: (message) => warnings.push(message),
    });
    await storage.operate('acme.tools', 'panel', { op: 'set', key: 'a', value: 1 });
    failSave = true;
    await expect(
      storage.operate('acme.tools', 'panel', { op: 'set', key: 'a', value: 2 }),
    ).resolves.toEqual({ ok: false, reason: 'write-failed' });
    await expect(
      storage.operate('acme.tools', 'panel', { op: 'set', key: 'b', value: 3 }),
    ).resolves.toEqual({ ok: false, reason: 'write-failed' });
    await expect(
      storage.operate('acme.tools', 'panel', { op: 'remove', key: 'a' }),
    ).resolves.toEqual({ ok: false, reason: 'write-failed' });
    // Memory and disk agree on the last persisted state.
    await expect(storage.operate('acme.tools', 'panel', { op: 'get', key: 'a' })).resolves.toEqual(
      { ok: true, value: 1 },
    );
    await expect(storage.operate('acme.tools', 'panel', { op: 'keys' })).resolves.toEqual({
      ok: true,
      value: ['a'],
    });
    expect(await store.load(modulePackDataName('acme.tools'))).toContain('"a": 1');
    expect(storage.hasPendingFlush()).toBe(false);
    failSave = false;
    await expect(
      storage.operate('acme.tools', 'panel', { op: 'set', key: 'a', value: 2 }),
    ).resolves.toEqual({ ok: true, value: null });
    expect(await store.load(modulePackDataName('acme.tools'))).toContain('"a": 2');
  });

  it('denies operations without access, including right after revoke', async () => {
    const storage = makeStorage();
    await storage.operate('acme.tools', 'panel', { op: 'set', key: 'a', value: 1 });
    allowed = false;
    await expect(
      storage.operate('acme.tools', 'panel', { op: 'set', key: 'a', value: 2 }),
    ).resolves.toEqual({ ok: false, reason: 'permission-denied' });
    await expect(
      storage.operate('acme.tools', 'panel', { op: 'get', key: 'a' }),
    ).resolves.toEqual({ ok: false, reason: 'permission-denied' });
    await expect(storage.operate('acme.tools', 'panel', { op: 'keys' })).resolves.toEqual({
      ok: false,
      reason: 'permission-denied',
    });
    // User-initiated deletion does not need pack consent.
    await expect(storage.deletePackData('acme.tools')).resolves.toEqual({ ok: true });
    expect(await store.load(modulePackDataName('acme.tools'))).toBeNull();
  });

  it('passes the module id to canAccess so narrowing denies one module only (M4b)', async () => {
    const seen: Array<[string, string]> = [];
    const storage = createModulePackStorage({
      store,
      queue: createModulePackQueue(),
      // Mirrors the main wiring: pack granted, but 'quiet' does not
      // declare `storage` in the served snapshot.
      canAccess: (packId, moduleId) => {
        seen.push([packId, moduleId]);
        return moduleId !== 'quiet';
      },
      warn: (message) => warnings.push(message),
    });
    await expect(
      storage.operate('acme.tools', 'quiet', { op: 'set', key: 'a', value: 1 }),
    ).resolves.toEqual({ ok: false, reason: 'permission-denied' });
    await expect(
      storage.operate('acme.tools', 'panel', { op: 'set', key: 'a', value: 1 }),
    ).resolves.toEqual({ ok: true, value: null });
    expect(seen).toContainEqual(['acme.tools', 'quiet']);
    expect(seen).toContainEqual(['acme.tools', 'panel']);
  });

  it('enforces key, value, key-count and pack quotas without corrupting data', async () => {
    const storage = makeStorage();
    await expect(
      storage.operate('acme.tools', 'panel', { op: 'set', key: 'bad key!', value: 1 }),
    ).resolves.toEqual({ ok: false, reason: 'invalid-params' });
    await expect(
      storage.operate('acme.tools', 'panel', {
        op: 'set',
        key: 'big',
        value: 'x'.repeat(STORAGE_MAX_VALUE_BYTES),
      }),
    ).resolves.toEqual({ ok: false, reason: 'quota-exceeded' });
    await expect(
      storage.operate('acme.tools', 'panel', {
        op: 'set',
        key: 'fn',
        value: () => 1,
      }),
    ).resolves.toEqual({ ok: false, reason: 'invalid-params' });

    for (let i = 0; i < STORAGE_MAX_KEYS_PER_MODULE; i += 1) {
      const result = await storage.operate('acme.tools', 'panel', {
        op: 'set',
        key: `k${i}`,
        value: i,
      });
      expect(result.ok).toBe(true);
    }
    await expect(
      storage.operate('acme.tools', 'panel', { op: 'set', key: 'oneMore', value: 1 }),
    ).resolves.toEqual({ ok: false, reason: 'quota-exceeded' });
    // Replacing an existing key still works at the key cap.
    await expect(
      storage.operate('acme.tools', 'panel', { op: 'set', key: 'k0', value: 42 }),
    ).resolves.toEqual({ ok: true, value: null });

    // Pack quota: fill with near-max values in another module.
    const chunk = 'y'.repeat(STORAGE_MAX_VALUE_BYTES - 1024);
    let filled = 0;
    for (let i = 0; i < 32; i += 1) {
      const result = await storage.operate('acme.tools', 'bulk', {
        op: 'set',
        key: `chunk${i}`,
        value: chunk,
      });
      if (!result.ok) {
        expect(result).toEqual({ ok: false, reason: 'quota-exceeded' });
        break;
      }
      filled += 1;
    }
    expect(filled).toBeGreaterThan(0);
    expect(filled * (STORAGE_MAX_VALUE_BYTES - 1024)).toBeLessThanOrEqual(
      STORAGE_MAX_PACK_BYTES,
    );
    await storage.flush();
    const text = await store.load(modulePackDataName('acme.tools'));
    expect(parseModulePackData(text ?? '')).not.toBeNull();
  });

  it('backs up a corrupt file, warns once, and treats storage as empty', async () => {
    await store.save(modulePackDataName('acme.tools'), '{corrupt');
    const storage = makeStorage();
    await expect(storage.operate('acme.tools', 'panel', { op: 'keys' })).resolves.toEqual({
      ok: true,
      value: [],
    });
    await expect(storage.operate('acme.tools', 'panel', { op: 'keys' })).resolves.toEqual({
      ok: true,
      value: [],
    });
    expect(await store.load(modulePackDataBackupName('acme.tools'))).toBe('{corrupt');
    expect(warnings).toHaveLength(1);
    // The primary is only overwritten when the pack writes new data.
    expect(await store.load(modulePackDataName('acme.tools'))).toBe('{corrupt');
    await storage.operate('acme.tools', 'panel', { op: 'set', key: 'a', value: 1 });
    await storage.flush();
    expect(parseModulePackData((await store.load(modulePackDataName('acme.tools'))) ?? ''))
      .not.toBeNull();
  });

  it('rejects tampered files that exceed quotas or use bad keys', () => {
    expect(parseModulePackData('{"version":1,"modules":{"panel":{"bad key":1}}}')).toBeNull();
    expect(parseModulePackData('{"version":2,"modules":{}}')).toBeNull();
    expect(parseModulePackData('{"version":1,"modules":{},"extra":true}')).toBeNull();
    expect(
      parseModulePackData(
        JSON.stringify({
          version: 1,
          modules: { panel: { big: 'x'.repeat(STORAGE_MAX_VALUE_BYTES) } },
        }),
      ),
    ).toBeNull();
    expect(parseModulePackData('{"version":1,"modules":{"panel":{"a":1}}}')).not.toBeNull();
  });

  it('snapshot/delete/restore round-trips for uninstall rollback', async () => {
    const storage = makeStorage();
    await storage.operate('acme.tools', 'panel', { op: 'set', key: 'a', value: 'keep' });
    const snapshot = await storage.snapshotPackDataWithinExclusive('acme.tools');
    expect(snapshot).toContain('keep');
    await expect(storage.deletePackDataWithinExclusive('acme.tools')).resolves.toEqual({
      ok: true,
    });
    expect(await store.load(modulePackDataName('acme.tools'))).toBeNull();
    await expect(
      storage.restorePackDataWithinExclusive('acme.tools', snapshot),
    ).resolves.toEqual({ ok: true });
    await expect(
      storage.operate('acme.tools', 'panel', { op: 'get', key: 'a' }),
    ).resolves.toEqual({ ok: true, value: 'keep' });
    await expect(storage.deletePackData('builtin')).resolves.toEqual({
      ok: false,
      reason: 'builtin',
    });
    await expect(storage.deletePackData('../escape')).resolves.toEqual({
      ok: false,
      reason: 'invalid-pack-id',
    });
  });

  it('treats constructor as an ordinary key and module id', async () => {
    const storage = makeStorage();
    await expect(
      storage.operate('acme.tools', 'constructor', { op: 'get', key: 'constructor' }),
    ).resolves.toEqual({ ok: true, value: null });
    await storage.operate('acme.tools', 'constructor', {
      op: 'set',
      key: 'constructor',
      value: { nested: true },
    });
    await expect(
      storage.operate('acme.tools', 'constructor', { op: 'get', key: 'constructor' }),
    ).resolves.toEqual({ ok: true, value: { nested: true } });
    await storage.flush();
    const text = await store.load(modulePackDataName('acme.tools'));
    expect(parseModulePackData(text ?? '')?.modules['constructor']?.['constructor']).toEqual({
      nested: true,
    });
    await storage.operate('acme.tools', 'constructor', { op: 'remove', key: 'constructor' });
    await expect(
      storage.operate('acme.tools', 'constructor', { op: 'keys' }),
    ).resolves.toEqual({ ok: true, value: [] });
  });

  it('deleted data stays deleted', async () => {
    const storage = makeStorage();
    await storage.operate('acme.tools', 'panel', { op: 'set', key: 'a', value: 1 });
    await storage.deletePackData('acme.tools');
    await storage.flush();
    expect(await store.load(modulePackDataName('acme.tools'))).toBeNull();
  });

  it('pack quota boundary is exact and the running total tracks overwrite/remove', async () => {
    const storage = makeStorage();
    // Each value serializes to exactly STORAGE_MAX_VALUE_BYTES (quotes incl.).
    const chunk = 'y'.repeat(STORAGE_MAX_VALUE_BYTES - 2);
    const chunks = STORAGE_MAX_PACK_BYTES / STORAGE_MAX_VALUE_BYTES;
    for (let i = 0; i < chunks; i += 1) {
      await expect(
        storage.operate('acme.tools', 'bulk', { op: 'set', key: `c${i}`, value: chunk }),
      ).resolves.toEqual({ ok: true, value: null });
    }
    expect(await storage.usageBytes('acme.tools')).toBe(STORAGE_MAX_PACK_BYTES);
    // One more byte anywhere exceeds the pack quota.
    await expect(
      storage.operate('acme.tools', 'bulk', { op: 'set', key: 'extra', value: 1 }),
    ).resolves.toEqual({ ok: false, reason: 'quota-exceeded' });
    // Overwriting with the same size still fits (delta, not double count).
    await expect(
      storage.operate('acme.tools', 'bulk', { op: 'set', key: 'c0', value: chunk }),
    ).resolves.toEqual({ ok: true, value: null });
    // Shrinking frees exactly the difference; removing frees the rest.
    await storage.operate('acme.tools', 'bulk', { op: 'set', key: 'c0', value: 's' });
    expect(await storage.usageBytes('acme.tools')).toBe(
      STORAGE_MAX_PACK_BYTES - STORAGE_MAX_VALUE_BYTES + 3,
    );
    await storage.operate('acme.tools', 'bulk', { op: 'remove', key: 'c1' });
    expect(await storage.usageBytes('acme.tools')).toBe(
      STORAGE_MAX_PACK_BYTES - 2 * STORAGE_MAX_VALUE_BYTES + 3,
    );
    await expect(
      storage.operate('acme.tools', 'bulk', { op: 'set', key: 'extra', value: chunk }),
    ).resolves.toEqual({ ok: true, value: null });
  });

  it('usageBytes counts serialized value bytes, not the formatted file size', async () => {
    const storage = makeStorage();
    await storage.operate('acme.tools', 'panel', { op: 'set', key: 'a', value: 'hi' });
    await storage.operate('acme.tools', 'panel', { op: 'set', key: 'n', value: 42 });
    // '"hi"' = 4 bytes, '42' = 2 bytes; keys/formatting do not count.
    expect(await storage.usageBytes('acme.tools')).toBe(6);
    await storage.flush();
    expect(await storage.usageBytes('acme.tools')).toBe(6);
  });

  it('a non-ENOENT load failure fails the operation and never overwrites the file', async () => {
    await store.save(
      modulePackDataName('acme.tools'),
      JSON.stringify({ version: 1, modules: { panel: { a: 'keep' } } }),
    );
    let failuresLeft = 1;
    const flakyStore = {
      load: async (name: string) => {
        if (failuresLeft > 0) {
          failuresLeft -= 1;
          throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
        }
        return store.load(name);
      },
      save: (name: string, text: string) => store.save(name, text),
      remove: (name: string) => store.remove(name),
    };
    const storage = createModulePackStorage({
      store: flakyStore,
      queue: createModulePackQueue(),
      canAccess: () => true,
      warn: (message) => warnings.push(message),
    });
    await expect(
      storage.operate('acme.tools', 'panel', { op: 'set', key: 'a', value: 'clobber' }),
    ).resolves.toEqual({ ok: false, reason: 'internal' });
    // The unread file is untouched, and the next operation retries the load.
    expect(await store.load(modulePackDataName('acme.tools'))).toContain('keep');
    await expect(
      storage.operate('acme.tools', 'panel', { op: 'get', key: 'a' }),
    ).resolves.toEqual({ ok: true, value: 'keep' });
  });

  it('hasPendingFlush stays false with write-through storage (quit gate)', async () => {
    const storage = makeStorage();
    expect(storage.hasPendingFlush()).toBe(false);
    await storage.operate('acme.tools', 'panel', { op: 'set', key: 'a', value: 1 });
    expect(storage.hasPendingFlush()).toBe(false);
    await storage.flush();
    expect(storage.hasPendingFlush()).toBe(false);
  });
});
