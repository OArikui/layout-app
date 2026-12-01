// Single overlay root for popups. It lives on document.body so area overflow cannot clip menus.

const OVERLAY_CLASS = 'ui-overlay';

/** Returns the shared popup host, creating it on first use. */
export function overlayRoot(): HTMLElement {
  const found = document.body.querySelector(`.${OVERLAY_CLASS}`);
  if (found instanceof HTMLElement) return found;
  const root = document.createElement('div');
  root.className = OVERLAY_CLASS;
  document.body.append(root);
  return root;
}

/**
 * Keyboard ownership while a popup is open. A capture-phase listener on window runs before the
 * global Screen keymap, so shortcuts and hover-focus dispatch cannot fire behind a popup.
 */
export type PopupKeyHandler = (e: KeyboardEvent) => boolean;

interface Owner {
  handler: PopupKeyHandler;
  close: () => void;
}

let owner: Owner | null = null;
let installed = false;

function onKeyDown(e: KeyboardEvent): void {
  if (!owner) return;
  // IME composition is never a popup command.
  if (e.isComposing) return;
  const handled = owner.handler(e);
  // The popup owns the keyboard: even unhandled keys must not reach Screen.onKey.
  e.stopImmediatePropagation();
  if (handled) e.preventDefault();
}

function install(): void {
  if (installed) return;
  window.addEventListener('keydown', onKeyDown, true);
  installed = true;
}

/**
 * Takes ownership for a popup. Any previous owner is closed first, so only one popup owns keys.
 * `close` is called exactly once when a different owner takes over.
 */
export function acquireKeyboardOwner(next: Owner): void {
  if (owner && owner !== next) owner.close();
  owner = next;
  install();
}

/** Releases ownership only if `next` is still the current owner (stale destroys are harmless). */
export function releaseKeyboardOwner(next: Owner): void {
  if (owner === next) owner = null;
}
