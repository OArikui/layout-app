import type { PackPermission } from './modulepack';

export type ModulePackConsent = 'granted' | 'required';

export interface ModulePackGrant {
  permissions: PackPermission[];
  /**
   * Granted network hosts (sorted, unique). Present exactly when
   * `permissions` includes `network` (M3c-3). Recorded in the grant rather
   * than read from the manifest at check time, so hand-editing a placed
   * pack's manifest cannot widen its hosts without fresh consent.
   */
  hosts?: string[];
  version: string;
  grantedAt: string;
}

export interface ModulePackConsentTarget {
  readonly status: 'ok' | 'invalid';
  readonly enabled: boolean;
  readonly permissions: readonly PackPermission[];
  /** Declared network hosts (or via `manifest.network.hosts`). */
  readonly networkHosts?: readonly string[];
  /** Manifest version the grant must be bound to (or via `manifest`). */
  readonly version?: string | null;
  readonly manifest?: {
    readonly version: string;
    readonly network?: { readonly hosts: readonly string[] };
  };
}

function targetVersion(pack: ModulePackConsentTarget): string | null {
  return pack.version ?? pack.manifest?.version ?? null;
}

function targetHosts(pack: ModulePackConsentTarget): readonly string[] {
  return pack.networkHosts ?? pack.manifest?.network?.hosts ?? [];
}

/**
 * A grant only counts for the exact pack version it was recorded for, so
 * swapping in a different build of the same pack id (e.g. by hand-placing a
 * folder over a stale grant) requires fresh consent. Declared network hosts
 * must likewise be a subset of the granted hosts: adding a host requires
 * fresh consent, removing one does not.
 */
export function grantAllowsPermissions(
  grant: ModulePackGrant | undefined,
  permissions: readonly PackPermission[],
  version?: string | null,
  hosts: readonly string[] = [],
): boolean {
  if (grant === undefined) return false;
  if (version !== undefined && grant.version !== version) return false;
  if (!permissions.every((permission) => grant.permissions.includes(permission))) return false;
  if (permissions.includes('network')) {
    const grantedHosts = grant.hosts ?? [];
    if (grantedHosts.length === 0) return false;
    if (!hosts.every((host) => grantedHosts.includes(host))) return false;
  }
  return true;
}

export function isModulePackExecutable(
  pack: ModulePackConsentTarget,
  grant: ModulePackGrant | undefined,
): boolean {
  return (
    pack.status === 'ok' &&
    pack.enabled &&
    grantAllowsPermissions(grant, pack.permissions, targetVersion(pack), targetHosts(pack))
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
  return grantAllowsPermissions(grant, pack.permissions, targetVersion(pack), targetHosts(pack))
    ? 'granted'
    : 'required';
}
