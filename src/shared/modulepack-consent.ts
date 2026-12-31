import type { PackPermission } from './modulepack';

export type ModulePackConsent = 'granted' | 'required';

export interface ModulePackGrant {
  permissions: PackPermission[];
  version: string;
  grantedAt: string;
}

export interface ModulePackConsentTarget {
  readonly status: 'ok' | 'invalid';
  readonly enabled: boolean;
  readonly permissions: readonly PackPermission[];
}

export function grantAllowsPermissions(
  grant: ModulePackGrant | undefined,
  permissions: readonly PackPermission[],
): boolean {
  if (grant === undefined) return false;
  return permissions.every((permission) => grant.permissions.includes(permission));
}

export function isModulePackExecutable(
  pack: ModulePackConsentTarget,
  grant: ModulePackGrant | undefined,
): boolean {
  return pack.status === 'ok' && pack.enabled && grantAllowsPermissions(grant, pack.permissions);
}

/**
 * Consent is about the recorded grant only: a disabled pack can still be
 * consented (and revocable). Whether it may actually run is
 * `isModulePackExecutable`, which additionally requires valid + enabled.
 */
export function modulePackConsentFor(
  pack: ModulePackConsentTarget,
  grant: ModulePackGrant | undefined,
): ModulePackConsent {
  return grantAllowsPermissions(grant, pack.permissions) ? 'granted' : 'required';
}
