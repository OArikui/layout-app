// Unique area display names (v0.5.0, owner request 2027-01-02).
//
// Names are derived at render time, never persisted: the base is the
// module name in the current language, duplicates within one workspace
// get " (2)", " (3)", ... in tree order, and closing an area renumbers
// the rest with no gaps. Grouping is by displayed string, so same-titled
// modules from different packs still get distinct names.

export interface AreaNameInput {
  readonly id: string;
  readonly baseLabel: string;
}

export function areaDisplayNames(
  areas: readonly AreaNameInput[],
): ReadonlyMap<string, string> {
  const counts = new Map<string, number>();
  const used = new Set<string>();
  const names = new Map<string, string>();
  for (const area of areas) {
    let count = (counts.get(area.baseLabel) ?? 0) + 1;
    let name = count === 1 ? area.baseLabel : `${area.baseLabel} (${count})`;
    // A module literally titled "メモ (2)" must not collide with a
    // numbered duplicate of "メモ"; bump until free.
    while (used.has(name)) {
      count += 1;
      name = `${area.baseLabel} (${count})`;
    }
    counts.set(area.baseLabel, count);
    used.add(name);
    names.set(area.id, name);
  }
  return names;
}
