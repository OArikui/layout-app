/**
 * Path comparison shared by user-chosen files (M3c-5) and folders (M4c).
 * Comparisons are lexical over already-resolved real paths, with a
 * separator boundary so a sibling sharing a name prefix (`/database`)
 * is never inside a root (`/data`). Windows and macOS compare
 * case-insensitively; the platform is injectable for tests, and it also
 * selects the path grammar (win32 vs POSIX) so Windows paths can be
 * judged on any host.
 */
import { posix, win32 } from 'node:path';

/** The `node:path` implementation for one platform grammar. */
export type ModulePackPathImpl = typeof posix;

export interface ModulePackPathComparator {
  readonly platform: NodeJS.Platform;
  readonly caseInsensitive: boolean;
  /** The path grammar for the platform (`win32` on Windows, else POSIX). */
  readonly path: ModulePackPathImpl;
  /** Resolved form used for comparison (lowercased when case-insensitive). */
  normalize(path: string): string;
  samePath(a: string, b: string): boolean;
  /** True when `path` is `root` itself or below it (separator boundary). */
  isInside(path: string, root: string): boolean;
}

export function createModulePackPathComparator(
  platform: NodeJS.Platform = process.platform,
): ModulePackPathComparator {
  const caseInsensitive = platform === 'win32' || platform === 'darwin';
  const pathImpl: ModulePackPathImpl = platform === 'win32' ? win32 : posix;
  const normalize = (path: string): string => {
    const resolved = pathImpl.resolve(path);
    return caseInsensitive ? resolved.toLowerCase() : resolved;
  };
  return {
    platform,
    caseInsensitive,
    path: pathImpl,
    normalize,
    samePath: (a, b) => normalize(a) === normalize(b),
    isInside: (path, root) => {
      const target = normalize(path);
      const base = normalize(root);
      if (target === base) return true;
      const prefix = base.endsWith(pathImpl.sep) ? base : base + pathImpl.sep;
      return target.startsWith(prefix);
    },
  };
}

/**
 * Real paths of the protected roots, resolved per operation, not cached:
 * a root created (or repointed) after the first check must still be
 * judged by its current real path. A root that does not exist yet still
 * protects its lexical location (for example a not-yet-created data
 * directory). `realpath` must be `fs.realpath.native`-equivalent (see
 * the controllers' fs contract).
 */
export function resolveProtectedRoots(
  roots: readonly string[],
  realpath: (path: string) => Promise<string>,
  comparator: ModulePackPathComparator,
): Promise<string[]> {
  return Promise.all(
    roots
      .filter((root) => typeof root === 'string' && root.length > 0)
      .map(async (root) => {
        try {
          return await realpath(root);
        } catch {
          return comparator.path.resolve(root);
        }
      }),
  );
}
