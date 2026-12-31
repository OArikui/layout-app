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
  /** Manifest version the grant must be bound to (or via `manifest`). */
  readonly version?: string | null;
  readonly manifest?: { readonly version: string };
}

function targetVersion(pack: ModulePackConsentTarget): string | null {
  return pack.version ?? pack.manifest?.version ?? null;
}

/**
 * A grant only counts for the exact pack version it was recorded for, so
 * swapping in a different build of the same pack id (e.g. by hand-placing a
 * folder over a stale grant) requires fresh consent.
 */
export function grantAllowsPermissions(
  grant: ModulePackGrant | undefined,
  permissions: readonly PackPermission[],
  version?: string | null,
): boolean {
  if (grant === undefined) return false;
  if (version !== undefined && grant.version !== version) return false;
  return permissions.every((permission) => grant.permissions.includes(permission));
}

export function isModulePackExecutable(
  pack: ModulePackConsentTarget,
  grant: ModulePackGrant | undefined,
): boolean {
  return (
    pack.status === 'ok' &&
    pack.enabled &&
    grantAllowsPermissions(grant, pack.permissions, targetVersion(pack))
  );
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
  return grantAllowsPermissions(grant, pack.permissions, targetVersion(pack))
    ? 'granted'
    : 'required';
}
