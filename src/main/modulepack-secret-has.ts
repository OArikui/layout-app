/**
 * Pack-facing secret presence check (M4a-2, bridge `secrets.has`), extracted
 * from the main-process wiring in M4b so the authorization order and the
 * rate limit are unit-testable.
 *
 * Authorization is derived entirely from main's own state: the pack must be
 * served this launch, `secrets` must be in the live grant, the calling
 * module must declare `secrets` in the served snapshot (M4b narrowing), the
 * id must be declared, and the declaration must be granted. Renderer input
 * is only the pack/module/secret identity, never permission data. An
 * undeclared id is `invalid-params`; every other refusal is
 * `permission-denied`, checked before the declaration so a module without
 * `secrets` cannot probe which ids exist.
 *
 * `has` reaches the shared queue and the stored file on every call, so
 * authorized calls are rate limited per pack (M4b): at most
 * `SECRET_HAS_RATE_PER_MINUTE` inside a trailing minute, then
 * `rate-limited`. Refused calls do not consume the budget.
 *
 * The boolean deliberately does not distinguish "not set" from
 * "encryption unavailable" or "stored entry was broken" (all read as
 * false; the store deletes a broken entry so Settings status and `has`
 * agree). See the threat-model note in ADR-0010 / docs/module-api.md.
 */
import type { ModulePackSecretGrant, PackPermission } from '../shared/modulepack';
import type { ModulePackSecretHasResult } from '../shared/modulepack-loader';

export const SECRET_HAS_RATE_PER_MINUTE = 120;

export interface ModulePackSecretHasDeps {
  /** True while `lmpack://` serves the pack in this launch (registry). */
  readonly isServed: (packId: string) => boolean;
  /** Live granted permissions from the consent cache. */
  readonly grantedPermissions: (packId: string) => readonly PackPermission[];
  /** Granted secret declarations from the consent record. */
  readonly grantedSecrets: (packId: string) => readonly ModulePackSecretGrant[];
  /** Declared secrets from the served manifest snapshot. */
  readonly declaredSecrets: (packId: string) => readonly ModulePackSecretGrant[];
  /**
   * Declared permissions of the calling module from the served snapshot
   * (M4b); null when the pack is not served or the module is unknown.
   */
  readonly modulePermissions: (
    packId: string,
    moduleId: string,
  ) => readonly PackPermission[] | null;
  /** Presence from the secret store; decrypts in main only, never returns a value. */
  readonly has: (packId: string, secretId: string) => Promise<boolean>;
  /** Injectable clock for deterministic rate-limit tests. */
  readonly now?: () => number;
}

export interface ModulePackSecretHas {
  (
    packId: string,
    moduleId: string,
    secretId: string,
  ): Promise<ModulePackSecretHasResult>;
  /** Drops the pack's rate-limit window (revoke/disable/uninstall). */
  abortPack(packId: string): void;
}

export function createModulePackSecretHas(deps: ModulePackSecretHasDeps): ModulePackSecretHas {
  const now = deps.now ?? Date.now;
  /** Authorized call times per pack inside the trailing minute. */
  const callTimes = new Map<string, number[]>();

  function takeBudget(packId: string): boolean {
    const at = now();
    const cutoff = at - 60_000;
    const times = (callTimes.get(packId) ?? []).filter((time) => time > cutoff);
    if (times.length >= SECRET_HAS_RATE_PER_MINUTE) {
      callTimes.set(packId, times);
      return false;
    }
    times.push(at);
    callTimes.set(packId, times);
    return true;
  }

  const secretHas = (async (packId, moduleId, secretId) => {
    const denied: ModulePackSecretHasResult = {
      ok: false,
      reason: 'permission-denied',
      message: 'secrets permission is not granted to this module',
    };
    if (!deps.isServed(packId) || !deps.grantedPermissions(packId).includes('secrets')) {
      return denied;
    }
    const declared = deps.modulePermissions(packId, moduleId);
    if (declared === null || !declared.includes('secrets')) return denied;
    if (!deps.declaredSecrets(packId).some((entry) => entry.id === secretId)) {
      return {
        ok: false,
        reason: 'invalid-params',
        message: 'secret is not declared by this pack',
      };
    }
    if (!deps.grantedSecrets(packId).some((entry) => entry.id === secretId)) {
      return denied;
    }
    if (!takeBudget(packId)) {
      return {
        ok: false,
        reason: 'rate-limited',
        message: 'secrets.has rate limit exceeded for this pack',
      };
    }
    return { ok: true, value: await deps.has(packId, secretId) };
  }) as ModulePackSecretHas;
  secretHas.abortPack = (packId: string): void => {
    callTimes.delete(packId);
  };
  return secretHas;
}
