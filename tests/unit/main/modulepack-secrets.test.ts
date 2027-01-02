// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  createModulePackSecrets,
  isValidSecretValue,
  modulePackSecretsName,
  parseModulePackSecrets,
  serializeModulePackSecrets,
} from '../../../src/main/modulepack-secrets';
import type { SafeStorageLike } from '../../../src/main/modulepack-secrets';
import { createModulePackQueue } from '../../../src/main/modulepack-state';

/** Reversible fake cipher: ciphertext never contains the plaintext. */
function fakeSafeStorage(overrides: Partial<SafeStorageLike> = {}): SafeStorageLike {
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: (value) => Buffer.from(`cipher:${Buffer.from(value).toString('base64')}`),
    decryptString: (encrypted) => {
      const text = Buffer.from(encrypted).toString('utf8');
      if (!text.startsWith('cipher:')) throw new Error('decrypt failed');
      return Buffer.from(text.slice('cipher:'.length), 'base64').toString('utf8');
    },
    ...overrides,
  };
}

function makeStore(
  safeStorage: SafeStorageLike = fakeSafeStorage(),
  options: { appReady?: boolean; platform?: NodeJS.Platform } = {},
) {
  const files = new Map<string, string>();
  const store = {
    load: async (name: string) => files.get(name) ?? null,
    save: async (name: string, text: string) => {
      files.set(name, text);
    },
    remove: async (name: string) => {
      files.delete(name);
    },
  };
  let appReady = options.appReady ?? true;
  const queue = createModulePackQueue();
  const inner = createModulePackSecrets({
    store,
    queue,
    safeStorage,
    isAppReady: () => appReady,
    platform: options.platform ?? 'win32',
    warn: () => {},
  });
  // The store's mutating methods assume the caller holds the shared queue;
  // wrap them the way production callers do.
  const secrets = {
    status: (packId: string, ids: readonly string[]) =>
      queue(() => inner.statusWithinExclusive(packId, ids)),
    set: (packId: string, id: string, value: string) =>
      queue(() => inner.setWithinExclusive(packId, id, value)),
    clear: (packId: string, id: string) => queue(() => inner.clearWithinExclusive(packId, id)),
    prune: (packId: string, keepIds: string[]) =>
      queue(() => inner.pruneWithinExclusive(packId, new Set(keepIds))),
    deletePackSecrets: (packId: string) =>
      queue(() => inner.deletePackSecretsWithinExclusive(packId)),
    snapshot: (packId: string) => queue(() => inner.snapshotWithinExclusive(packId)),
    restore: (packId: string, text: string | null) =>
      queue(() => inner.restoreWithinExclusive(packId, text)),
    resolve: (packId: string, id: string) => inner.resolve(packId, id),
    has: (packId: string, id: string) => inner.has(packId, id),
  };
  return {
    secrets,
    files,
    setAppReady: (ready: boolean) => {
      appReady = ready;
    },
    text: () => files.get(modulePackSecretsName('acme.tools')) ?? null,
  };
}

describe('module pack secrets store (M4a-1)', () => {
  it('round-trips a value through ciphertext only and reports presence without values', async () => {
    const { secrets, text } = makeStore();
    await expect(secrets.status('acme.tools', ['api_key'])).resolves.toEqual({
      ok: true,
      protection: 'os-protected',
      platform: 'win32',
      secrets: [{ id: 'api_key', set: false, broken: false }],
    });
    await expect(secrets.set('acme.tools', 'api_key', 'sk-live-123')).resolves.toEqual({
      ok: true,
      protection: 'os-protected',
      platform: 'win32',
    });
    // Written immediately (no debounce) and never in plaintext.
    expect(text()).not.toBeNull();
    expect(text()).not.toContain('sk-live-123');
    expect(parseModulePackSecrets(text() as string)).not.toBeNull();
    const status = await secrets.status('acme.tools', ['api_key', 'other_key']);
    expect(status).toEqual({
      ok: true,
      protection: 'os-protected',
      platform: 'win32',
      secrets: [
        { id: 'api_key', set: true, broken: false },
        { id: 'other_key', set: false, broken: false },
      ],
    });
    expect(JSON.stringify(status)).not.toContain('sk-live-123');
    await expect(secrets.resolve('acme.tools', 'api_key')).resolves.toBe('sk-live-123');
    await expect(secrets.resolve('acme.tools', 'other_key')).resolves.toBeNull();
  });

  it('decrypts on every resolve and status check and never caches', async () => {
    const decryptString = vi.fn(fakeSafeStorage().decryptString);
    const { secrets } = makeStore(fakeSafeStorage({ decryptString }));
    await secrets.set('acme.tools', 'api_key', 'value-1');
    // Status decrypts in main only, to surface broken entries (D5 follow-up);
    // the value itself never leaves main.
    await secrets.status('acme.tools', ['api_key']);
    expect(decryptString).toHaveBeenCalledTimes(1);
    await expect(secrets.resolve('acme.tools', 'api_key')).resolves.toBe('value-1');
    await expect(secrets.resolve('acme.tools', 'api_key')).resolves.toBe('value-1');
    expect(decryptString).toHaveBeenCalledTimes(3);
  });

  it('is unavailable before app ready and stores nothing (startup order)', async () => {
    const encryptString = vi.fn(fakeSafeStorage().encryptString);
    const { secrets, text, setAppReady } = makeStore(fakeSafeStorage({ encryptString }), {
      appReady: false,
    });
    await expect(secrets.set('acme.tools', 'api_key', 'value-1')).resolves.toEqual({
      ok: false,
      reason: 'unavailable',
      platform: 'win32',
    });
    await expect(secrets.status('acme.tools', ['api_key'])).resolves.toEqual({
      ok: false,
      reason: 'unavailable',
      platform: 'win32',
    });
    await expect(secrets.resolve('acme.tools', 'api_key')).resolves.toBeNull();
    expect(encryptString).not.toHaveBeenCalled();
    expect(text()).toBeNull();
    setAppReady(true);
    await expect(secrets.set('acme.tools', 'api_key', 'value-1')).resolves.toEqual({
      ok: true,
      protection: 'os-protected',
      platform: 'win32',
    });
  });

  it('allows plaintext-equivalent Linux backends with a warning state (D5)', async () => {
    const noEncryption = makeStore(fakeSafeStorage({ isEncryptionAvailable: () => false }));
    await expect(noEncryption.secrets.set('acme.tools', 'api_key', 'v')).resolves.toEqual({
      ok: false,
      reason: 'unavailable',
      platform: 'win32',
    });
    expect(noEncryption.text()).toBeNull();

    for (const backend of ['basic_text', 'unknown'] as const) {
      const linux = makeStore(fakeSafeStorage({ getSelectedStorageBackend: () => backend }), {
        platform: 'linux',
      });
      await expect(linux.secrets.set('acme.tools', 'api_key', 'v')).resolves.toEqual({
        ok: true,
        protection: 'plaintext-equivalent',
        platform: 'linux',
      });
      expect(linux.text()).not.toBeNull();
      expect(linux.text()).not.toContain('"v"');
      await expect(linux.secrets.status('acme.tools', ['api_key'])).resolves.toEqual({
        ok: true,
        protection: 'plaintext-equivalent',
        platform: 'linux',
        secrets: [{ id: 'api_key', set: true, broken: false }],
      });
      await expect(linux.secrets.has('acme.tools', 'api_key')).resolves.toBe(true);
      await expect(linux.secrets.resolve('acme.tools', 'api_key')).resolves.toBe('v');
    }

    // A Linux backend that cannot be identified at all stays unavailable:
    // the protection level cannot even be reported to the user.
    const full = fakeSafeStorage();
    const linuxNoBackend = makeStore(
      {
        isEncryptionAvailable: full.isEncryptionAvailable,
        encryptString: full.encryptString,
        decryptString: full.decryptString,
      },
      { platform: 'linux' },
    );
    await expect(linuxNoBackend.secrets.set('acme.tools', 'api_key', 'v')).resolves.toEqual({
      ok: false,
      reason: 'unavailable',
      platform: 'linux',
    });
    expect(linuxNoBackend.text()).toBeNull();

    const linuxOk = makeStore(fakeSafeStorage(), { platform: 'linux' });
    await expect(linuxOk.secrets.set('acme.tools', 'api_key', 'v')).resolves.toEqual({
      ok: true,
      protection: 'os-protected',
      platform: 'linux',
    });

    // The Linux backend is not consulted on other platforms.
    const windows = makeStore(fakeSafeStorage({ getSelectedStorageBackend: () => 'basic_text' }), {
      platform: 'win32',
    });
    await expect(windows.secrets.set('acme.tools', 'api_key', 'v')).resolves.toEqual({
      ok: true,
      protection: 'os-protected',
      platform: 'win32',
    });
  });

  it('validates values: length, printable ASCII only, surrounding whitespace', async () => {
    const { secrets, text } = makeStore();
    for (const value of [
      '',
      'x'.repeat(4097),
      'a\nb',
      'a\tb',
      ' leading',
      'trailing ',
      // Non-ASCII can never become a header byte string (M4b).
      'caf\u00e9',
      '\u30ad\u30fc',
      'a\u007fb',
    ]) {
      await expect(secrets.set('acme.tools', 'api_key', value)).resolves.toEqual({
        ok: false,
        reason: 'invalid-params',
      });
    }
    expect(text()).toBeNull();
    await expect(secrets.set('acme.tools', 'api_key', 'x'.repeat(4096))).resolves.toEqual({
      ok: true,
      protection: 'os-protected',
      platform: 'win32',
    });
    expect(isValidSecretValue('a b')).toBe(true);
    expect(isValidSecretValue('~!@#$%^&*()_+-=[]{}|;:,.<>?/`')).toBe(true);
    expect(isValidSecretValue('caf\u00e9')).toBe(false);
    expect(isValidSecretValue(42)).toBe(false);
  });

  it('deletes a pre-M4b non-ASCII entry on resolve, like an undecryptable one', async () => {
    const { secrets, files, text } = makeStore();
    // Seed ciphertext for a value stored before the printable-ASCII rule.
    const cipher = fakeSafeStorage().encryptString('caf\u00e9-key');
    files.set(
      modulePackSecretsName('acme.tools'),
      serializeModulePackSecrets({ api_key: Buffer.from(cipher).toString('base64') }),
    );
    await expect(secrets.resolve('acme.tools', 'api_key')).resolves.toBeNull();
    expect(text()).toBeNull();
    await expect(secrets.has('acme.tools', 'api_key')).resolves.toBe(false);
  });

  it('treats a corrupt store file as unset and removes it', async () => {
    const { secrets, files, text } = makeStore();
    files.set(modulePackSecretsName('acme.tools'), '{"version":1,"entries":{"api_key":42}}');
    await expect(secrets.status('acme.tools', ['api_key'])).resolves.toEqual({
      ok: true,
      protection: 'os-protected',
      platform: 'win32',
      secrets: [{ id: 'api_key', set: false, broken: true }],
    });
    expect(text()).toBeNull();

    files.set(modulePackSecretsName('acme.tools'), 'not json');
    await expect(secrets.resolve('acme.tools', 'api_key')).resolves.toBeNull();
    expect(text()).toBeNull();
  });

  it('treats decrypt failure as unset and deletes the entry', async () => {
    const { secrets, files, text } = makeStore();
    await secrets.set('acme.tools', 'api_key', 'value-1');
    await secrets.set('acme.tools', 'other_key', 'value-2');
    const parsed = parseModulePackSecrets(text() as string);
    if (!parsed) throw new Error('expected stored secrets');
    parsed['api_key'] = Buffer.from('garbage').toString('base64');
    files.set(modulePackSecretsName('acme.tools'), serializeModulePackSecrets(parsed));
    // Status surfaces the broken entry, deletes it, and reports unset;
    // the healthy sibling entry is kept.
    await expect(secrets.status('acme.tools', ['api_key', 'other_key'])).resolves.toEqual({
      ok: true,
      protection: 'os-protected',
      platform: 'win32',
      secrets: [
        { id: 'api_key', set: false, broken: true },
        { id: 'other_key', set: true, broken: false },
      ],
    });
    const after = parseModulePackSecrets(text() as string);
    expect(after?.['api_key']).toBeUndefined();
    expect(after?.['other_key']).toBeDefined();
    await expect(secrets.has('acme.tools', 'api_key')).resolves.toBe(false);
    await expect(secrets.resolve('acme.tools', 'api_key')).resolves.toBeNull();
    // A second status no longer reports it broken: it is simply unset.
    await expect(secrets.status('acme.tools', ['api_key'])).resolves.toEqual({
      ok: true,
      protection: 'os-protected',
      platform: 'win32',
      secrets: [{ id: 'api_key', set: false, broken: false }],
    });
  });

  it('status and has delete entries whose decrypted value is invalid', async () => {
    const { secrets, files, text } = makeStore();
    const cipher = fakeSafeStorage().encryptString('caf\u00e9-key');
    files.set(
      modulePackSecretsName('acme.tools'),
      serializeModulePackSecrets({ api_key: Buffer.from(cipher).toString('base64') }),
    );
    await expect(secrets.has('acme.tools', 'api_key')).resolves.toBe(false);
    expect(text()).toBeNull();

    files.set(
      modulePackSecretsName('acme.tools'),
      serializeModulePackSecrets({ api_key: Buffer.from(cipher).toString('base64') }),
    );
    await expect(secrets.status('acme.tools', ['api_key'])).resolves.toEqual({
      ok: true,
      protection: 'os-protected',
      platform: 'win32',
      secrets: [{ id: 'api_key', set: false, broken: true }],
    });
    expect(text()).toBeNull();
  });

  it('clears, prunes and deletes even while unavailable', async () => {
    let available = true;
    const { secrets, text } = makeStore(
      fakeSafeStorage({ isEncryptionAvailable: () => available }),
    );
    await secrets.set('acme.tools', 'api_key', 'value-1');
    await secrets.set('acme.tools', 'other_key', 'value-2');
    available = false;
    await expect(secrets.clear('acme.tools', 'api_key')).resolves.toEqual({ ok: true });
    expect(parseModulePackSecrets(text() as string)).not.toHaveProperty('api_key');
    await expect(secrets.prune('acme.tools', [])).resolves.toEqual({ ok: true });
    expect(text()).toBeNull();

    available = true;
    await secrets.set('acme.tools', 'api_key', 'value-1');
    available = false;
    await expect(secrets.deletePackSecrets('acme.tools')).resolves.toEqual({ ok: true });
    expect(text()).toBeNull();
  });

  it('snapshots and restores the exact ciphertext for installer rollback', async () => {
    const { secrets, text } = makeStore();
    await expect(secrets.snapshot('acme.tools')).resolves.toBeNull();
    await secrets.set('acme.tools', 'api_key', 'value-1');
    const snapshot = await secrets.snapshot('acme.tools');
    expect(snapshot).toBe(text());
    await secrets.deletePackSecrets('acme.tools');
    expect(text()).toBeNull();
    await expect(secrets.restore('acme.tools', snapshot)).resolves.toEqual({ ok: true });
    expect(text()).toBe(snapshot);
    await expect(secrets.resolve('acme.tools', 'api_key')).resolves.toBe('value-1');
    await expect(secrets.restore('acme.tools', null)).resolves.toEqual({ ok: true });
    expect(text()).toBeNull();
  });

  it('rejects invalid pack and secret ids without writing', async () => {
    const { secrets, files } = makeStore();
    await expect(secrets.set('../evil', 'api_key', 'v')).resolves.toEqual({
      ok: false,
      reason: 'invalid-params',
    });
    await expect(secrets.set('acme.tools', 'Bad Id', 'v')).resolves.toEqual({
      ok: false,
      reason: 'invalid-params',
    });
    await expect(secrets.status('acme.tools', ['Bad Id'])).resolves.toEqual({
      ok: false,
      reason: 'invalid-params',
    });
    expect(files.size).toBe(0);
  });

  it('has() reports presence only while encryption is usable (M4a-2)', async () => {
    const decryptString = vi.fn(fakeSafeStorage().decryptString);
    const { secrets, setAppReady } = makeStore(fakeSafeStorage({ decryptString }));
    await expect(secrets.has('acme.tools', 'api_key')).resolves.toBe(false);
    await secrets.set('acme.tools', 'api_key', 'sk-has-123');
    await expect(secrets.has('acme.tools', 'api_key')).resolves.toBe(true);
    await expect(secrets.has('acme.tools', 'other_key')).resolves.toBe(false);
    // has decrypts in main so a broken entry cannot read as present.
    expect(decryptString).toHaveBeenCalledTimes(1);
    // Unavailable encryption reads as absent: injection would fail anyway.
    setAppReady(false);
    await expect(secrets.has('acme.tools', 'api_key')).resolves.toBe(false);
    setAppReady(true);
    await secrets.clear('acme.tools', 'api_key');
    await expect(secrets.has('acme.tools', 'api_key')).resolves.toBe(false);
  });

  it('strictly parses the stored file shape', () => {
    const good = serializeModulePackSecrets({
      api_key: Buffer.from('cipher').toString('base64'),
    });
    expect(parseModulePackSecrets(good)).not.toBeNull();
    for (const text of [
      '{"version":2,"entries":{}}',
      '{"version":1,"entries":{},"extra":true}',
      '{"version":1,"entries":{"Bad Id":"YQ=="}}',
      '{"version":1,"entries":{"api_key":"not base64!"}}',
      '{"version":1,"entries":{"api_key":""}}',
      '[]',
      'null',
    ]) {
      expect(parseModulePackSecrets(text)).toBeNull();
    }
  });
});
