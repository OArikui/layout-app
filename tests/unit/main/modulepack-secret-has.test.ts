// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  createModulePackSecretHas,
  SECRET_HAS_RATE_PER_MINUTE,
} from '../../../src/main/modulepack-secret-has';
import type { ModulePackSecretHasDeps } from '../../../src/main/modulepack-secret-has';
import type { PackPermission } from '../../../src/shared/modulepack';

function makeHas(overrides: Partial<ModulePackSecretHasDeps> = {}) {
  let clock = 1_000_000;
  const has = vi.fn(async () => true);
  const secretHas = createModulePackSecretHas({
    isServed: () => true,
    grantedPermissions: (): PackPermission[] => ['network', 'secrets'],
    grantedSecrets: () => [{ id: 'api_key', hosts: ['api.example.com'] }],
    declaredSecrets: () => [{ id: 'api_key', hosts: ['api.example.com'] }],
    // 'panel' declares secrets; 'quiet' narrows it away (M4b).
    modulePermissions: (_packId, moduleId): PackPermission[] =>
      moduleId === 'panel' ? ['network', 'secrets'] : ['network'],
    has,
    now: () => clock,
    ...overrides,
  });
  return {
    secretHas,
    has,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe('modulePackSecretHas (M4a-2, module check + rate limit M4b)', () => {
  it('returns presence for a served, granted, declaring module', async () => {
    const { secretHas, has } = makeHas();
    await expect(secretHas('acme.secrets', 'panel', 'api_key')).resolves.toEqual({
      ok: true,
      value: true,
    });
    expect(has).toHaveBeenCalledWith('acme.secrets', 'api_key');
  });

  it('denies when the pack is not served this launch', async () => {
    const { secretHas, has } = makeHas({ isServed: () => false });
    await expect(secretHas('acme.secrets', 'panel', 'api_key')).resolves.toMatchObject({
      ok: false,
      reason: 'permission-denied',
    });
    expect(has).not.toHaveBeenCalled();
  });

  it('denies when the pack grant lacks the secrets permission', async () => {
    const { secretHas, has } = makeHas({
      grantedPermissions: (): PackPermission[] => ['network'],
    });
    await expect(secretHas('acme.secrets', 'panel', 'api_key')).resolves.toMatchObject({
      ok: false,
      reason: 'permission-denied',
    });
    expect(has).not.toHaveBeenCalled();
  });

  it('denies a module that does not declare secrets, sibling unaffected', async () => {
    const { secretHas, has } = makeHas();
    await expect(secretHas('acme.secrets', 'quiet', 'api_key')).resolves.toMatchObject({
      ok: false,
      reason: 'permission-denied',
    });
    expect(has).not.toHaveBeenCalled();
    await expect(secretHas('acme.secrets', 'panel', 'api_key')).resolves.toEqual({
      ok: true,
      value: true,
    });
  });

  it('denies an unknown module id (no declaration in the served snapshot)', async () => {
    const { secretHas } = makeHas({ modulePermissions: () => null });
    await expect(secretHas('acme.secrets', 'panel', 'api_key')).resolves.toMatchObject({
      ok: false,
      reason: 'permission-denied',
    });
  });

  it('reports an undeclared secret id as invalid-params', async () => {
    const { secretHas, has } = makeHas();
    await expect(secretHas('acme.secrets', 'panel', 'nope')).resolves.toMatchObject({
      ok: false,
      reason: 'invalid-params',
    });
    expect(has).not.toHaveBeenCalled();
  });

  it('denies a declared secret that is not in the grant', async () => {
    const { secretHas, has } = makeHas({ grantedSecrets: () => [] });
    await expect(secretHas('acme.secrets', 'panel', 'api_key')).resolves.toMatchObject({
      ok: false,
      reason: 'permission-denied',
    });
    expect(has).not.toHaveBeenCalled();
  });

  it('rate limits authorized calls per pack at 120 per minute', async () => {
    const { secretHas, has, advance } = makeHas();
    for (let i = 0; i < SECRET_HAS_RATE_PER_MINUTE; i += 1) {
      await expect(secretHas('acme.secrets', 'panel', 'api_key')).resolves.toMatchObject({
        ok: true,
      });
    }
    await expect(secretHas('acme.secrets', 'panel', 'api_key')).resolves.toMatchObject({
      ok: false,
      reason: 'rate-limited',
    });
    expect(has).toHaveBeenCalledTimes(SECRET_HAS_RATE_PER_MINUTE);
    // Another pack has its own budget.
    await expect(secretHas('acme.other', 'panel', 'api_key')).resolves.toMatchObject({
      ok: true,
    });
    // The window slides: after a minute the pack may call again.
    advance(60_001);
    await expect(secretHas('acme.secrets', 'panel', 'api_key')).resolves.toMatchObject({
      ok: true,
    });
  });

  it('does not spend the rate budget on refused calls', async () => {
    const { secretHas } = makeHas();
    for (let i = 0; i < SECRET_HAS_RATE_PER_MINUTE + 10; i += 1) {
      await expect(secretHas('acme.secrets', 'quiet', 'api_key')).resolves.toMatchObject({
        ok: false,
        reason: 'permission-denied',
      });
      await expect(secretHas('acme.secrets', 'panel', 'nope')).resolves.toMatchObject({
        ok: false,
        reason: 'invalid-params',
      });
    }
    await expect(secretHas('acme.secrets', 'panel', 'api_key')).resolves.toMatchObject({
      ok: true,
    });
  });
  it('abortPack drops the rate-limit window (M4d)', async () => {
    const { secretHas } = makeHas();
    for (let i = 0; i < SECRET_HAS_RATE_PER_MINUTE; i += 1) {
      await secretHas('acme.secrets', 'panel', 'api_key');
    }
    await expect(secretHas('acme.secrets', 'panel', 'api_key')).resolves.toMatchObject({
      ok: false,
      reason: 'rate-limited',
    });
    secretHas.abortPack('acme.secrets');
    await expect(secretHas('acme.secrets', 'panel', 'api_key')).resolves.toEqual({
      ok: true,
      value: true,
    });
  });

});
