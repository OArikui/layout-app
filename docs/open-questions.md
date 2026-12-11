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
  - Resolved 2026-12-01 (opencode, T07b): the language and area editor selectors are now own `Dropdown` widgets, the preset name uses `TextField`, and dialog/menu buttons use `Button`. No native `<select>` or `showMenu` remains in the renderer; `widgets.spec.ts` checks the keyboard-only flow.
- 2026-11-30 (opencode, T05): HostAPI.onBeforeQuit is not emitted by Electron main yet (T06). In addition to the debounced save and the onBeforeQuit registration, T05 also saves on visibilitychange (hidden) and pagehide so layout changes are not lost on close.
- 2026-11-30 (opencode, T06): resolved — the 2026-11-30 T03 question about `onBeforeQuit`: Electron main now sends `host:before-quit` to every window on quit, the preload acknowledges with `host:before-quit-done` after all handlers settle, and main waits up to 1.5 s before the real quit.
- 2026-11-30 (opencode, T06): resolved — the 2026-11-30 T05 note about the missing quit event: quit-time saving now goes through that event; the visibilitychange/pagehide saves remain as a safety net. Extra windows restore from `layout.win-*` files and are discarded when closed on their own.

- 2026-11-30 (opencode, T08): `design-module-runtime.md` is a future design draft; v0.1.0 adds only
  its section-6 interfaces. Implementation differences to record there (no ADR is reversed):
  `EditorContext` exposes `isVisible()` (method, not the draft's `visible` property) and `timers`;
  the scheduler is per editor with exact requested intervals (the 1 s minimum, timer coalescing
  and jitter from section 5.4 stay in v0.2+); hidden editors are paused, not destroyed after a
  timeout (section 5.2's saveState-and-destroy is a later feature); section 5.8's idle CPU budget is
  checked as a 30 s **median** < 1% per T08 instead of a 60 s average. Assumption: these are
  additive interfaces, so the draft only needs small "v0.1.0" notes.
- 2026-11-30 (opencode, T08): non-active workspaces are still not mounted at all (T05 behavior), so
  the pure visibility function treats "unmounted" as hidden. State is preserved because
  `Store.switchWorkspace` calls `beforeSerialize()` (→ `Screen.syncStates()` → editor `saveState`)
  before switching, and non-active workspace trees keep their stored `state` fields. Assumption:
  no separate unmount bookkeeping is needed in v0.1.0.
- 2026-11-30 (opencode, T08): drag audit result. Resize no longer writes to the store per move and
  throttles `layout()`/`onResize` to one rAF per frame, committing once on pointerup. Split/join/swap
  still replace only a few lightweight overlay preview nodes per move (never area/editor nodes) and
  confirm on pointerdown by design. Assumption: the overlay nodes are cheap enough for 60 fps; no
  area/editor DOM is rebuilt during any drag.
- 2026-12-02 (opencode, T10): code signing is undecided. The Windows portable exe is built unsigned,
  so SmartScreen may warn on first run. A certificate/secret and CI signing step are needed before a
  public release; not added in T10.
- 2026-12-02 (opencode, T10): auto-update is not implemented. The portable target has no installer
  feed; adding auto-update later needs signing, a release feed and an update strategy (portable exe
  replacement vs. installer).
- 2026-12-02 (opencode, T10): the Linux `AppImage` block in `electron-builder.yml` is intentionally
  disabled. Enabling it needs a Linux CI packaging job, a Linux packaged smoke test and an
  AppImage-specific artifact name. The current data-dir priority already works on Linux.
- 2026-12-02 (opencode, T10): bundled `NotoSansJP` is still TTF (about 11 MB total). Converting the
  bundled fonts to WOFF2 is a known size reduction follow-up and is not done in T10.
- 2026-12-04 (opencode, T13): the settings dialog (`src/renderer/settings.ts`) and the NSIS
  installer page (`build/installer.nsh`) are implemented as part of T13 because the planned T12
  settings shell and T10b installer were not present on `main` or any remote branch. The storage
  section is a full dialog today; it can be folded into a tabbed settings shell later without
  changing the `HostAPI` storage methods.
- 2026-12-04 (opencode, T13): `sessionData` (cookies, cache, GPU cache) is intentionally **not** a
  storage category and stays in Electron's `userData`. Moving it needs an Electron restart-time
  `sessionData` setting and separate cleanup semantics; out of scope for T13. Assumption: users
  asking for “all data” mean layouts/presets/themes/keymap/settings/logs.
- 2026-12-04 (opencode, T13): category folders change the on-disk paths from the pre-T13 layout
  (`layout.main.json` → `layouts/layout.main.json`). No automatic migration is added because
  v0.1.0 has not shipped; the change is documented in `docs/packaging.md` and ADR-0006. If the owner
  wants migration for development data, it should be a one-time main-process step before the
  routed store is created.
- 2026-12-04 (opencode, T13): silent installation uses `/S /DATADIR=<path> /D=<install dir>`.
  The task wording showed `/D=` before `/DATADIR=`, but NSIS requires `/D=` to be the last argument;
  putting them in that order makes `/DATADIR=` part of the install path. CI uses the NSIS-correct
  order and `tests/e2e/installed.spec.ts` verifies the result.
- 2026-12-04 (opencode, T13): `BrowserHost` (plain browser) reports a fixed fake storage location and
  refuses `setStorage`; a browser cannot choose local folders. Assumption: this is acceptable for
  UI development and keeps the renderer free of Node imports.
- 2026-12-05 (opencode, UI-1): workspace history entries. Move/delete/duplicate now record the active
  tab as well, so undo restores both the list and the selection. Existing operations (tree edits,
  `addWorkspace`, rename) keep the previous list-only snapshot semantics; switching tabs is still
  not an undo step. Assumption: this improves only the three new operations without changing the
  meaning of existing undo.
- 2026-12-05 (opencode, UI-1): the duplicate name suffix comes from i18n (`tab.copySuffix`) and is
  passed into `Store.duplicateWorkspace`; calling the store without a name falls back to
  `<name> copy`. The store stays free of UI/i18n imports.
- 2026-12-05 (opencode, UI-1): tab keyboard bindings live in a new `tabs` keymap scope. `Screen`
  checks it only while focus is inside `[role="tablist"]`, so plain Arrow keys do not collide with
  editors or text fields. Right-clicking the empty strip offers only "New workspace" as specified;
  the `+` button shares that menu.
- 2026-12-11 (opencode, T12): settings are stored per editor **type** (`editors.<id>`), so every
  area showing the clock shares one 24-hour/seconds setting. Per-area overrides were not requested
  in the task and would need an area id in the store key plus a layout migration; kept out of T12.
- 2026-12-11 (opencode, T12): the Settings dialog shows plugin/editor settings through the same
  `EditorDef.settings` schema as built-ins, but section/field labels are provided as ja/en records
  by the definition rather than i18n keys. A plugin cannot add app dictionary keys, so records keep
  the hook self-contained. If the module runtime later requires registered keys, the schema type
  can gain a `labelKey` variant without changing the store.
- 2026-12-11 (opencode, T12): the keymap category is read-only (resolved default/user bindings,
  `keymap.json` path, open folder). An in-app keymap editor was explicitly out of scope; the
  dialog says to edit the file by hand. Assumption: a later task adds rebinding with conflict
  detection and writes through the same storage category.
- 2026-12-11 (opencode, T12): there is no settings broadcast between windows. Each window applies
  its own changes immediately; concurrent writes are last-writer-wins on `settings.json`. A sync
  protocol (main-process event + revision check) is future work; the task did not define merge
  semantics.
- 2026-12-11 (opencode, T12): font family enumeration is not implemented. Users pick Inter,
  Noto Sans JP, system-ui or type a family value; enumerating installed fonts has no portable
  renderer API and would need a main-process IPC method plus filtering. The free-text field is
  validated so a bad value cannot break the CSS.
- 2026-12-11 (opencode, T12): language remains in the layout state (`AppState.lang`) and is edited
  as an app field in General. It is not stored in `settings.json`; migrating it would change the
  existing language API and save format for no user-visible benefit. `settings.json` therefore
  deliberately excludes the `language` key.
- 2026-12-11 (opencode, T12): the legacy flat theme file (`{ "theme": "..." }`) is migrated on
  first load into `app.theme` and rewritten in the v1 shape. No other legacy keys are known; an
  unparseable or unknown-shape file is treated as corrupt (backed up as `settings.bak`, defaults
  used) per ADR-0005.
- 2026-12-11 (opencode, S1): Noto Sans JP ships as full-coverage WOFF2 (TTF->WOFF2 conversion only;
  no subsetting in this task). Further size reduction could consider glyph subsetting or on-demand
  loading of rarely used characters; which subset policy and fallback strategy to use is undecided.

