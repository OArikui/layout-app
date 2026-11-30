# Open questions

Append entries as `- YYYY-MM-DD (who): question / assumption taken`. The owner or Claude resolves them.

- 2026-11-29 (Claude): UI framework for editors (Svelte/Solid/React/plain DOM) — v0.1.0 uses plain DOM + own widgets.
- 2026-11-29 (Claude): task data format (JSON files vs SQLite) — not needed before v0.2.
- 2026-11-29 (Claude): whether Blender icons/assets may be used — until decided, do not use them.
- 2026-11-29 (Claude): app license — undecided (public repo without a LICENSE file = all rights reserved).
- 2026-11-29 (Claude): version label — the requirement doc and tasks use `0.1.0` (valid semver).
- 2026-11-30 (opencode): T03 passes the window label to the preload via
  `webPreferences.additionalArguments` (`--layoutapp-window=<label>`) so `HostAPI.windowLabel` is
  correct before T06 creates extra windows. Assumption: this argument is only set by main.
- 2026-11-30 (opencode): `BrowserHost` applies the same data-name validation as the Electron host
  (stricter than the reference prototype, which did not validate in the browser). Assumption:
  identical behavior in browser dev and Electron is worth rejecting invalid names in both.
- 2026-11-30 (opencode): `HostAPI.onBeforeQuit` is not emitted by the Electron main
  process in T03. The preload registers a `host:before-quit` listener, but main never sends
  it, so quit-time saving must not depend on it yet. T06 must wire `app.on('before-quit')`
  to send the event to every window and wait up to 1.5 s before quitting. Documented here
  instead of leaving a silent no-op.
- 2026-11-29 (opencode, T02): `AreaNode.header` is typed `HeaderMode | undefined` (reference: `header?: HeaderMode`).
  Reason: `exactOptionalPropertyTypes` rejects `header: n.header` when the value may be `undefined`
  (split/clone/singleAreaRoot copy it through). Runtime behavior is unchanged; JSON omits the key either way.
  If the owner prefers keeping the reference type exactly, the copies need conditional spreads instead.
- 2026-11-29 (opencode, T02): `genId()` in `layout/ops.ts` is not a pure function (module-level counter +
  `Date.now()` + `Math.random()`), so tests cannot assert exact ids and output is not reproducible. It is
  ported unchanged from the reference; if `layout/` must be fully pure, id generation should move to a caller
  or take an id factory (T04/T05 decision).
- 2026-11-30 (owner): T02 `header?: HeaderMode | undefined` — accepted as-is. Keeping
  `exactOptionalPropertyTypes` makes this the correct shape, and JSON persistence omits the key, so runtime
  behavior is unchanged. No code change.
- 2026-11-30 (owner): T02 `genId()` — keep the ported implementation for now. In T04, `Store` will accept an
  injectable id factory (defaulting to `genId`) so tests can supply deterministic ids. Resolves the two T02
  questions above.

- 2026-11-30 (opencode, T05): topbar.ts still uses a native <select> for language switching and dialog.ts uses <input type="text"> for the preset name. Kept per prototype; T07 replaces them with own widgets.
- 2026-11-30 (opencode, T05): HostAPI.onBeforeQuit is not emitted by Electron main yet (T06). In addition to the debounced save and the onBeforeQuit registration, T05 also saves on visibilitychange (hidden) and pagehide so layout changes are not lost on close.
- 2026-11-30 (opencode, T06): resolved — the 2026-11-30 T03 question about `onBeforeQuit`: Electron main now sends `host:before-quit` to every window on quit, the preload acknowledges with `host:before-quit-done` after all handlers settle, and main waits up to 1.5 s before the real quit.
- 2026-11-30 (opencode, T06): resolved — the 2026-11-30 T05 note about the missing quit event: quit-time saving now goes through that event; the visibilitychange/pagehide saves remain as a safety net. Extra windows restore from `layout.win-*` files and are discarded when closed on their own.
