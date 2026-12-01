/**
 * Pure visibility computation for editor areas.
 *
 * No DOM or globals: the caller supplies the active/mounted ids, sizes, maximized id and
 * whether the window itself is visible. Every transition (render, maximize/restore,
 * workspace switch, resize, window visibilitychange) is a different input to this function.
 */

export interface AreaSize {
  w: number;
  h: number;
}

export interface VisibilityInput {
  /** Ids present in the active workspace's layout tree. */
  workspaceAreaIds: readonly string[];
  /** Ids that currently have a mounted view (non-active workspaces are not mounted). */
  mountedAreaIds: readonly string[];
  /** Maximize/fullscreen shows only this area; null means no area is maximized. */
  maximizedId: string | null;
  /** Pixel sizes of the areas (a zero-size area is hidden). */
  sizes: ReadonlyMap<string, AreaSize>;
  /** `document.visibilityState === 'visible'`; false also covers a minimized window. */
  windowVisible: boolean;
}

/**
 * Returns a boolean for every id mentioned in the input. Unmounted areas are hidden;
 * their state is preserved by `saveState` and restored when they are mounted again.
 */
export function computeVisibleAreas(input: VisibilityInput): ReadonlyMap<string, boolean> {
  const workspace = new Set(input.workspaceAreaIds);
  const mounted = new Set(input.mountedAreaIds);
  const ids = new Set([...workspace, ...mounted]);
  const result = new Map<string, boolean>();
  for (const id of ids) {
    const size = input.sizes.get(id);
    result.set(
      id,
      workspace.has(id) &&
        mounted.has(id) &&
        (input.maximizedId === null || input.maximizedId === id) &&
        size !== undefined &&
        size.w > 0 &&
        size.h > 0 &&
        input.windowVisible,
    );
  }
  return result;
}
