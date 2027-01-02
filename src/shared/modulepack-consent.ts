import { declaredSecretGrants } from './modulepack';
import type { ModulePackSecret, ModulePackSecretGrant, PackPermission } from './modulepack';

export type { ModulePackSecretGrant };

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
  /**
   * Granted secret declarations (ids ascending, hosts sorted/unique).
   * Present exactly when `permissions` includes `secrets` (M4a-1); values
   * are never recorded here. Same rationale as `hosts`: a hand-edited
   * manifest cannot add a secret or widen its hosts without fresh consent.
   */
  secrets?: ModulePackSecretGrant[];
  /**
   * User-set per-module permission caps (D6, grants v2): module id -> the
   * most that module may use, always a subset of `permissions`. A module
   * with no entry inherits the whole pack grant; an empty array means no
   * permissions (execution itself is still allowed). Absent when the user
   * set no caps. Consent (`modulePackConsentFor`) stays pack-wide and
   * ignores caps: capping a module never needs re-consent.
   */
  modules?: Record<string, PackPermission[]>;
  version: string;
  grantedAt: string;
}

export interface ModulePackConsentTarget {
  readonly status: 'ok' | 'invalid';
  readonly enabled: boolean;
  readonly permissions: readonly PackPermission[];
  /** Declared network hosts (or via `manifest.network.hosts`). */
  readonly networkHosts?: readonly string[];
  /** Declared secrets as {id, hosts} (or via `manifest.secrets`). */
  readonly secrets?: readonly ModulePackSecretGrant[];
  /** Manifest version the grant must be bound to (or via `manifest`). */
  readonly version?: string | null;
  readonly manifest?: {
    readonly version: string;
    readonly network?: { readonly hosts: readonly string[] };
    readonly secrets?: readonly ModulePackSecret[];
  };
}

function targetVersion(pack: ModulePackConsentTarget): string | null {
  return pack.version ?? pack.manifest?.version ?? null;
}

function targetHosts(pack: ModulePackConsentTarget): readonly string[] {
  return pack.networkHosts ?? pack.manifest?.network?.hosts ?? [];
}

function targetSecrets(pack: ModulePackConsentTarget): readonly ModulePackSecretGrant[] {
  return pack.secrets ?? declaredSecretGrants(pack.manifest?.secrets);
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
  secrets: readonly ModulePackSecretGrant[] = [],
): boolean {
  if (grant === undefined) return false;
  if (version !== undefined && grant.version !== version) return false;
  if (!permissions.every((permission) => grant.permissions.includes(permission))) return false;
  if (permissions.includes('network')) {
    const grantedHosts = grant.hosts ?? [];
    if (grantedHosts.length === 0) return false;
    if (!hosts.every((host) => grantedHosts.includes(host))) return false;
  }
  if (permissions.includes('secrets')) {
    const grantedSecrets = grant.secrets ?? [];
    if (grantedSecrets.length === 0 || secrets.length === 0) return false;
    for (const declared of secrets) {
      const granted = grantedSecrets.find((entry) => entry.id === declared.id);
      if (granted === undefined) return false;
      if (!declared.hosts.every((host) => granted.hosts.includes(host))) return false;
    }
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
    grantAllowsPermissions(
      grant,
      pack.permissions,
      targetVersion(pack),
      targetHosts(pack),
      targetSecrets(pack),
    )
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
  return grantAllowsPermissions(
    grant,
    pack.permissions,
    targetVersion(pack),
    targetHosts(pack),
    targetSecrets(pack),
  )
    ? 'granted'
    : 'required';
}
