// Pure first-letter type-ahead for listboxes and menus.

export interface TypeAheadItem {
  label: string;
  disabled?: boolean;
  /** Non-selectable group headings are skipped. */
  header?: boolean;
}

/** Prefix search over enabled, non-header items starting after `from` and wrapping. */
export function findTypeAhead<T extends TypeAheadItem>(items: T[], prefix: string, from: number): number {
  if (!prefix || items.length === 0) return -1;
  const lower = prefix.toLowerCase();
  const scan = (needle: string): number => {
    if (!needle) return -1;
    for (let step = 1; step <= items.length; step += 1) {
      let idx = (from + step) % items.length;
      if (idx < 0) idx += items.length;
      const item = items[idx];
      if (item && !item.header && !item.disabled && item.label.toLowerCase().startsWith(needle)) {
        return idx;
      }
    }
    return -1;
  };
  const full = scan(lower);
  return full >= 0 ? full : scan(lower.slice(-1));
}
