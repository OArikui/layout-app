// Focus restoration for overlays (dialog, menu). The element that had focus when an overlay
// opened may have been removed or hidden by the action that closed it (for example a header
// that was hidden, or an area hidden while another one is maximized). Focusing such an element
// silently drops focus on <body>, so fall back to the area and finally to #screen.

const AREA_SELECTOR = '.area[data-area-id]';

/** True when the element and all its ancestors are rendered. */
export function isElementVisible(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    if (node.hidden || node.getAttribute('aria-hidden') === 'true') return false;
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
  }
  return true;
}

/** A visible element that can receive programmatic focus (tabindex -1 is enough). */
export function isFocusableTarget(el: HTMLElement | null): el is HTMLElement {
  if (!el || !isElementVisible(el)) return false;
  if (el.hasAttribute('disabled')) return false;
  if (el.hasAttribute('tabindex')) return Number.parseInt(el.getAttribute('tabindex') ?? '', 10) >= -1;
  if (el.isContentEditable) return true;
  if (el instanceof HTMLAnchorElement) return el.hasAttribute('href');
  return /^(BUTTON|INPUT|SELECT|TEXTAREA)$/.test(el.tagName);
}

/** Area that owned the focus when an overlay opened; a visible area is the fallback. */
export function captureFocusArea(el: HTMLElement | null): HTMLElement | null {
  const owner = el?.closest<HTMLElement>(AREA_SELECTOR);
  if (owner?.isConnected) return owner;
  return (
    document.querySelector<HTMLElement>(`#screen ${AREA_SELECTOR}.maximized`) ??
    document.querySelector<HTMLElement>(`#screen ${AREA_SELECTOR}`)
  );
}

export interface FocusRestoreOptions {
  /** Area of the hovered/last focused area, used when the remembered element is unusable. */
  area?: HTMLElement | null;
  /** Last-resort container, normally #screen. */
  root?: HTMLElement | null;
}

/**
 * Focus the remembered element when it is still connected, visible and focusable; otherwise
 * focus the area, then the screen container. Returns the element that actually received focus.
 */
export function restoreFocus(remembered: HTMLElement | null, options: FocusRestoreOptions = {}): HTMLElement | null {
  const root = options.root ?? document.getElementById('screen');
  const candidates: Array<HTMLElement | null> = [remembered, options.area ?? null, root];
  for (const candidate of candidates) {
    if (!isFocusableTarget(candidate)) continue;
    candidate.focus();
    if (document.activeElement === candidate) return candidate;
  }
  return null;
}
