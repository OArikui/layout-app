# Open questions

Append entries as `- YYYY-MM-DD (who): question / assumption taken`. The owner or Claude resolves them.

- 2026-12-19 (opencode, T15): the task named `LAYOUTAPP_E2E`/`LAYOUTAPP_TRAY` env
  switches without spelling out their values. Assumption: `LAYOUTAPP_TRAY=0|1`
  disables or forces the tray and close-to-tray; `LAYOUTAPP_E2E=1` is test mode and
  makes close-to-tray default off (preserving close-to-quit E2E) unless
  `LAYOUTAPP_TRAY=1` overrides it, and exposes read-only test hooks in main. Existing
  E2E launches set `LAYOUTAPP_E2E=1`. Also assumed: the lingering-process report could
  not be reproduced on v0.2.0 (GUI verification: 0 leftover processes); the hard-exit
  fallback is a safety net only. See ADR-0008.

- 2026-11-29 (Claude): UI framework for editors (Svelte/Solid/React/plain DOM) — v0.1.0 uses plain DOM + own widgets.
  - Resolved 2026-12-11 (T11): v0.1.0 + v0.2.0 ship **plain DOM + own widgets**; no framework added.
    Re-evaluation is an **owner decision** if a future editor needs it; DESIGN §2 records "not adopted".
- 2026-11-29 (Claude): task data format (JSON files vs SQLite) — not needed before v0.2.
  - Re-dated 2026-12-11 (T11): **still open; owner decision** before any task-management editor.
    v0.2.0 ships no task data; current layouts/presets/settings are JSON. No choice is inferred.
- 2026-11-29 (Claude): whether Blender icons/assets may be used — until decided, do not use them.
  - Re-dated 2026-12-11 (T11): **still open; owner must confirm license before any use.** Nothing
    Blender-related is bundled; bundled fonts are Inter / Noto Sans JP / JetBrains Mono with their
    own OFL notices (`THIRD_PARTY_NOTICES.md`); app icon is a project-generated placeholder
    (`docs/packaging.md`, not a Blender asset). Owner decision note.
- 2026-11-29 (Claude): app license — undecided (public repo without a LICENSE file = all rights reserved).
  - Re-dated 2026-12-11 (T11): **still open; owner decision.** v0.1.0 / v0.2.0 can ship **third-party
    notices only** (`THIRD_PARTY_NOTICES.md`, bundled font OFL); `package.json` `license` remains
    `UNLICENSED`; no app `LICENSE` file added. This task confirms bundled-font licenses in the
    packaged app, not the app's own license. (No Blender code copied; app license choice doesn't
    affect OFL font obligations.)
  - Resolved 2026-12-13 (L1): **owner decided GPL-3.0-or-later, copyright "OArikui", year 2026.**
    Root `LICENSE` holds the verbatim GNU GPL v3 text; `package.json` + `package-lock.json`
    `license` is `GPL-3.0-or-later`; README / `THIRD_PARTY_NOTICES.md` state the same; the packaged
    app ships `LICENSE` and CI compares its SHA-256; `electron-builder.yml` sets the copyright.
    Applies from v0.2.0 (v0.1.0 shipped without a license file).
- 2026-11-29 (Claude): version label — the requirement doc and tasks use `0.1.0` (valid semver).
  - Resolved 2026-12-11 (T11): v0.1.0 released; **v0.2.0 preparation bumps `package.json` +
    `package-lock.json` to `0.2.0`**; release tags are `vX.Y.Z` matching `package.json` `version`
    (CI check on `v*`); artifacts `layout-app-X.Y.Z-portable.exe` / `layout-app-X.Y.Z-setup.exe`.
- 2026-11-30 (opencode): T03 passes the window label to the preload via
  `webPreferences.additionalArguments` (`--layoutapp-window=<label>`) so `HostAPI.windowLabel` is
  correct before T06 creates extra windows. Assumption: this argument is only set by main.
  - Resolved 2026-12-11 (T11): **T06 created extra windows.** `src/main/windows.ts` sets
    `additionalArguments: ['--layoutapp-window=<label>']` for main + extra windows; only main sets
    it; preload reads it via `windowLabelFromArgs`; `HostAPI.windowLabel`. Unit tests cover window
    label; E2E covers extra windows. (DESIGN §3.2/§10 corrected.)
- 2026-11-30 (opencode): `BrowserHost` applies the same data-name validation as the Electron host
  (stricter than the reference prototype, which did not validate in the browser). Assumption:
  identical behavior in browser dev and Electron is worth rejecting invalid names in both.
  - Resolved 2026-12-11 (T11): `BrowserHost` imports `assertValidDataName` from
    `src/shared/data-name.ts`; Electron main re-validates IPC; unit tests cover reserved names /
    trailing dots+spaces / separators; S1 hardening applied on every platform.
- 2026-11-30 (opencode): `HostAPI.onBeforeQuit` is not emitted by the Electron main
  process in T03. The preload registers a `host:before-quit` listener, but main never sends
  it, so quit-time saving must not depend on it yet. T06 must wire `app.on('before-quit')`
  to send the event to every window and wait up to 1.5 s before quitting. Documented here
  instead of leaving a silent no-op.
  - Resolved 2026-11-30 (opencode, T06) + re-confirmed 2026-12-11 (T11): Electron main sends
    `host:before-quit`, preload acknowledges `host:before-quit-done` after all handlers settle,
    main waits up to 1.5 s; quit-time saving uses it + visibilitychange / pagehide safety nets;
    `main.ts` `onBeforeQuit` saves layouts + settings. See also resolved entries below.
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
  - Resolved 2026-12-11 (T11 re-dated; v0.2.0 check): `design-module-runtime.md` contains the
    v0.1.0 notes; **no ADR reversed; v0.2.0 adds no module runtime**; plugin section in DESIGN §8
    marked future. Remaining scheduler limits (1 s minimum, coalescing/jitter, saveState-and-destroy,
    idle budget details) remain **future; owner decision** if pursued.
- 2026-11-30 (opencode, T08): non-active workspaces are still not mounted at all (T05 behavior), so
  the pure visibility function treats "unmounted" as hidden. State is preserved because
  `Store.switchWorkspace` calls `beforeSerialize()` (→ `Screen.syncStates()` → editor `saveState`)
  before switching, and non-active workspace trees keep their stored `state` fields. Assumption:
  no separate unmount bookkeeping is needed in v0.1.0.
  - Re-dated 2026-12-11 (T11): **still current in v0.2.0.** UI-1 workspace reorder / delete /
    duplicate serialize + restore stored states; non-active workspaces remain unmounted. **Future /
    owner decision** only if lazy-unmount memory saving (section 5.2 of design-module-runtime) is
    pursued.
- 2026-11-30 (opencode, T08): drag audit result. Resize no longer writes to the store per move and
  throttles `layout()`/`onResize` to one rAF per frame, committing once on pointerup. Split/join/swap
  still replace only a few lightweight overlay preview nodes per move (never area/editor nodes) and
  confirm on pointerdown by design. Assumption: the overlay nodes are cheap enough for 60 fps; no
  area/editor DOM is rebuilt during any drag.
  - Re-dated 2026-12-12 (P1): renderer facts still current. **Doc conflict resolved:** v0.1.0 §3
    originally said `transform`; P1 real-app measurement keeps `left/top`, and requirement wording is
    relaxed to `left/top or transform` + p95 <= 20. See [ADR-0007](adr/0007-drag-positioning.md) +
    matching P1 entry. T09 regression facts remain. Hard-screenshot FPS not claimed; DPR=2 +
    pixel-for-pixel checks are partially manual. DESIGN §5 corrected.
- 2026-12-02 (opencode, T10): code signing is undecided. The Windows portable exe is built unsigned,
  so SmartScreen may warn on first run. A certificate/secret and CI signing step are needed before a
  public release; not added in T10.
  - Re-dated 2026-12-11 (T11; v0.2.0 release prep): **still open; owner decision.** v0.1.0 published
    unsigned; v0.2.0 preparation does not add a certificate or signing secret. SmartScreen note in
    README + packaging. Requirement: owner chooses cert type / CA / secrets / timestamping before
    signed release. Both portable + NSIS are unsigned today.
- 2026-12-02 (opencode, T10): auto-update is not implemented. The portable target has no installer
  feed; adding auto-update later needs signing, a release feed and an update strategy (portable exe
  replacement vs. installer).
  - Re-dated 2026-12-11 (T11; v0.2.0): **still open; owner decision.** v0.2.0 ships manual download /
    draft-release publish only; no updater, feed, signing. No new auto-update requirement inferred.
- 2026-12-02 (opencode, T10): the Linux `AppImage` block in `electron-builder.yml` is intentionally
  disabled. Enabling it needs a Linux CI packaging job, a Linux packaged smoke test and an
  AppImage-specific artifact name. The current data-dir priority already works on Linux.
  - Re-dated 2026-12-11 (T11; v0.2.0): **still open; owner decision.** README + DESIGN + requirements
    state **Linux not supported in v0.2.0 unless T14 lands**; no Linux artifact; no CI Linux package;
    AppImage block remains commented. `check` CI still runs Ubuntu unit/typecheck/lint. Owner must
    schedule T14. (AGENTS says don't break Linux, not ship it.)
- 2026-12-02 (opencode, T10): at the time of entry, bundled `NotoSansJP` was still TTF (about 11 MB
  total). Converting the bundled fonts to WOFF2 is a known size reduction follow-up and is not done
  in T10.
  - Resolved 2026-12-11 (S1 + T11 re-dated check): Noto Sans JP ships as **full-coverage WOFF2**
    (TTFs removed; `docs/packaging.md` ~4.4 MB for Japanese weights; repo also bundles Inter +
    JetBrains Mono WOFF2 + OFL `*-LICENSE.txt`; `tests/unit/fonts.test.ts`; S1). Further size
    reduction (subsetting / on-demand loading) is a separate **owner decision**, see S1 entry.
- 2026-12-04 (opencode, T13): the settings dialog (`src/renderer/settings.ts`) and the NSIS
  installer page (`build/installer.nsh`) are implemented as part of T13 because the planned T12
  settings shell and T10b installer were not present on `main` or any remote branch. The storage
  section is a full dialog today; it can be folded into a tabbed settings shell later without
  changing the `HostAPI` storage methods.
  - Resolved 2026-12-11 (T12 + T11): **T12 schema-driven Settings shell landed.** T13 Storage is
    folded into it (`src/renderer/settings/dialog.ts`, `storage-section.ts`, not
    `src/renderer/settings.ts`). `HostAPI` storage methods unchanged. NSIS `build/installer.nsh`
    data-folder page + `/DATADIR`. DESIGN §8.2 updated.
- 2026-12-04 (opencode, T13): `sessionData` (cookies, cache, GPU cache) is intentionally **not** a
  storage category and stays in Electron's `userData`. Moving it needs an Electron restart-time
  `sessionData` setting and separate cleanup semantics; out of scope for T13. Assumption: users
  asking for “all data” mean layouts/presets/themes/keymap/settings/logs.
  - Re-dated 2026-12-11 (T11; v0.2.0): **still open; owner decision.** v0.2.0 storage categories
    remain `layouts / presets / themes / keymap / settings / logs`; `sessionData` not included;
    uninstall keeps app data + location.json. Future needs Electron `sessionData` + cleanup. README
    documents scope.
- 2026-12-04 (opencode, T13): category folders change the on-disk paths from the pre-T13 layout
  (`layout.main.json` → `layouts/layout.main.json`). No automatic migration is added because, at T13
  time, v0.1.0 has not shipped; the change is documented in `docs/packaging.md` and ADR-0006. If the
  owner wants migration for development data, it should be a one-time main-process step before the
  routed store is created.
  - Resolved 2026-12-11 (T11): **v0.1.0 has shipped after T13; v0.2.0 does not add automatic
    migration.** Published v0.1.0 data uses category folders. Only pre-T13 *development checkouts*
    may have old `layout.main.json` at base; move manually. Stale wording “v0.1.0 has no released
    users” corrected in `docs/packaging.md`, CHANGELOG v0.1.0 note. Original assumption "v0.1.0 has
    not shipped" was true at T13 time, no longer current. Owner can still request a one-time
    migration separately.
- 2026-12-04 (opencode, T13): silent installation uses `/S /DATADIR=<path> /D=<install dir>`.
  The task wording showed `/D=` before `/DATADIR=`, but NSIS requires `/D=` to be the last argument;
  putting them in that order makes `/DATADIR=` part of the install path. CI uses the NSIS-correct
  order and `tests/e2e/installed.spec.ts` verifies the result.
  - Re-dated 2026-12-11 (T11): confirmed docs (README + packaging + RELEASING) use
    `Setup.exe /S /DATADIR="…" /D="…"`, `/D=` **last**. CI `package` job uses `/S /DATADIR /D`.
    No change.
- 2026-12-04 (opencode, T13): `BrowserHost` (plain browser) reports a fixed fake storage location and
  refuses `setStorage`; a browser cannot choose local folders. Assumption: this is acceptable for
  UI development and keeps the renderer free of Node imports.
  - Re-dated 2026-12-11 (T11; v0.2.0): **still current.** `BrowserHost.storageInfo()` returns a fake
    placeholder + warning; `setStorage` refuses; `pickFolder` returns `null`; `restart` / `quit`
    no-ops; `openFolder` attempts nothing harmful / unsupported in browser. Browser dev remains
    non-persistent storage UI; Electron is the supported app.
- 2026-12-05 (opencode, UI-1): workspace history entries. Move/delete/duplicate now record the active
  tab as well, so undo restores both the list and the selection. Existing operations (tree edits,
  `addWorkspace`, rename) keep the previous list-only snapshot semantics; switching tabs is still
  not an undo step. Assumption: this improves only the three new operations without changing the
  meaning of existing undo.
  - Re-dated 2026-12-11 (T11; v0.2.0 shipped): **confirmed;** UI-1 E2E + unit; no change. Future:
    whether rename / addWorkspace / tab switching should record active tab remains **owner decision**.
- 2026-12-05 (opencode, UI-1): the duplicate name suffix comes from i18n (`tab.copySuffix`) and is
  passed into `Store.duplicateWorkspace`; calling the store without a name falls back to
  `<name> copy`. The store stays free of UI/i18n imports.
  - Re-dated 2026-12-11 (T11): confirmed shipped; no change.
- 2026-12-05 (opencode, UI-1): tab keyboard bindings live in a new `tabs` keymap scope. `Screen`
  checks it only while focus is inside `[role="tablist"]`, so plain Arrow keys do not collide with
  editors or text fields. Right-clicking the empty strip offers only "New workspace" as specified;
  the `+` button shares that menu.
  - Re-dated 2026-12-11 (T11): confirmed; **README generated table includes `tabs` scope**; DESIGN
    §3.3 / §4 updated. No change.
- 2026-12-11 (opencode, T12): settings are stored per editor **type** (`editors.<id>`), so every
  area showing the clock shares one 24-hour/seconds setting. Per-area overrides were not requested
  in the task and would need an area id in the store key plus a layout migration; kept out of T12.
  - Re-dated 2026-12-11 (T11): **still open; owner decision** for v0.3+ if per-area overrides are
    wanted. v0.2.0 documents per-type. No migration.
- 2026-12-11 (opencode, T12): the Settings dialog shows plugin/editor settings through the same
  `EditorDef.settings` schema as built-ins, but section/field labels are provided as ja/en records
  by the definition rather than i18n keys. A plugin cannot add app dictionary keys, so records keep
  the hook self-contained. If the module runtime later requires registered keys, the schema type
  can gain a `labelKey` variant without changing the store.
  - Re-dated 2026-12-11 (T11): **still open; owner decision** for module runtime; v0.2.0 plugin
    runtime not implemented; current scope is plugin/editor **settings hook** + ja/en records.
    Requirements/PR say no Blender etc. No schema change.
- 2026-12-11 (opencode, T12): the keymap category is read-only (resolved default/user bindings,
  `keymap.json` path, open folder). An in-app keymap editor was explicitly out of scope; the
  dialog says to edit the file by hand. Assumption: a later task adds rebinding with conflict
  detection and writes through the same storage category.
  - Re-dated 2026-12-11 (T11): **still open; owner decision.** v0.2.0 does not add rebind; README
    documents generated defaults + `keymap.json` shape (`bindings`, `command: null`, scope); DESIGN
    updated. Requirements §6 still lists keymap editing UI as future. Conflict detection etc. future.
- 2026-12-11 (opencode, T12): there is no settings broadcast between windows. Each window applies
  its own changes immediately; concurrent writes are last-writer-wins on `settings.json`. A sync
  protocol (main-process event + revision check) is future work; the task did not define merge
  semantics.
  - Re-dated 2026-12-11 (T11): **still open; owner decision.** v0.2.0 documents no broadcast;
    README + DESIGN + CHANGELOG; other windows update after reload/restart or overwrite. Future sync
    needs protocol + merge semantics + conflict policy.
- 2026-12-11 (opencode, T12): font family enumeration is not implemented. Users pick Inter,
  Noto Sans JP, system-ui or type a family value; enumerating installed fonts has no portable
  renderer API and would need a main-process IPC method plus filtering. The free-text field is
  validated so a bad value cannot break the CSS.
  - Re-dated 2026-12-11 (T11): **still open; owner decision.** Bundled Inter / Noto Sans JP /
    JetBrains Mono + system options + validated free text; no OS enumeration. Requirements §6 "font
    settings UI" implemented but enumeration future. No new requirement.
- 2026-12-11 (opencode, T12): language remains in the layout state (`AppState.lang`) and is edited
  as an app field in General. It is not stored in `settings.json`; migrating it would change the
  existing language API and save format for no user-visible benefit. `settings.json` therefore
  deliberately excludes the `language` key.
  - Re-dated 2026-12-11 (T11): **confirmed current in v0.2.0.** README documents Settings → General
    language ja / en; `storedAppSections()` strips `language`; `Store.setLang`. No migration.
- 2026-12-11 (opencode, T12): the legacy flat theme file (`{ "theme": "..." }`) is migrated on
  first load into `app.theme` and rewritten in the v1 shape. No other legacy keys are known; an
  unparseable or unknown-shape file is treated as corrupt (backed up as `settings.bak`, defaults
  used) per ADR-0005.
  - Re-dated 2026-12-11 (T11): confirmed; **no other legacy keys**; corrupt / unknown-shape →
    `settings.bak`. No change.
- 2026-12-11 (opencode, S1): Noto Sans JP ships as full-coverage WOFF2 (TTF->WOFF2 conversion only;
  no subsetting in this task). Further size reduction could consider glyph subsetting or on-demand
  loading of rarely used characters; which subset policy and fallback strategy to use is undecided.
  - Re-dated 2026-12-11 (T11; v0.2.0 release prep): **still open; owner decision.** Current v0.2.0
    keeps full-coverage WOFF2 + licenses incl. in packaged app (`THIRD_PARTY_NOTICES.md`); no
    subsetting. Also Inter + JetBrains Mono WOFF2 + OFL notices added/confirmed. If size reduction
    is pursued, owner must choose subset policy + fallback + testing (glyph coverage, Japanese,
    icons) + which fonts.
- 2026-12-12 (opencode, P1): requirements §3 says positions use `transform`; renderer uses `left/top`.
  **Resolved by [ADR-0007](adr/0007-drag-positioning.md).** Real-app P1 measurement on CI
  `windows-latest`, run `48919688320`, 12 clocks in a 4x3 grid, headers visible; scenarios
  (a) border 120 moves / ~2 s, (b) corner split preview 60 moves, (c) (a) at UI font size 24; 3 runs
  each. `tests/e2e/drag-frames.spec.ts`. Median p95 (a/b/c) **15.7 ms**; max across runs (a/b/c)
  **15.8 / 15.7 / 15.7 ms**; scenario (a)/(b) `medianP95 <= 16.7`, `p95 <= 20`, `max <= 50`; all
  `longTasks` + `droppedOver20ms` = 0. **Rule taken: margin branch; keep `left/top`.** Requirement
  wording changed to `drag holds 60fps (p95 frame <= 20 ms); positioning may use left/top or
  transform`; no renderer change. PR24 synthetic numbers closed + not reused.
- 2026-12-11 (opencode, T11): **AGENTS.md vs AGENT.md.** `AGENTS.md` remains canonical;
  `AGENT.md` is retained as a one-line pointer (not removed because docs reference it); DESIGN §9
  updated. No conflicting instructions. **Owner** can remove `AGENT.md` + references if preferred.
- 2026-12-11 (opencode, T11): **app license vs third-party.** `THIRD_PARTY_NOTICES.md` added for
  bundled fonts (Inter / Noto Sans JP / JetBrains Mono; SIL OFL 1.1 full text + copyright); included
  in electron-builder `files`. App `LICENSE` remains **owner decision** (`UNLICENSED` today).
  **Third-party assets inventory:** bundled fonts only; no Blender; app icon generated placeholder;
  Electron / npm dependencies are build-time, their own notices apply to Electron distributions
  (Electron ships its own `LICENSE.electron.txt` + `LICENSES.chromium.html` in packaged output;
  electron-builder renames Electron's `LICENSE` to `LICENSE.electron.txt`; on Windows
  `LICENSES.chromium.html` is retained in packaged output). **Owner** should confirm final legal
  packaging requirements; CI check `scripts/check-packaged-licenses.mjs` verifies presence. Font
  notices are separately listed in `THIRD_PARTY_NOTICES.md`; not duplicated.
  - Resolved 2026-12-13 (L1): app `LICENSE` added as **GPL-3.0-or-later** (owner decision);
    `scripts/check-packaged-licenses.mjs` now also requires `LICENSE` in `app.asar` and a matching
    SHA-256. Third-party inventory unchanged (bundled fonts + Electron/Chromium runtime licenses).
- 2026-12-18 (opencode, FX1 F-5): UI font-size number field now treats typing as a draft and
  commits/clamps only on Enter or blur; ↑/↓ step by 1 and invalid/empty text reverts to the stored
  value. `app.resetUiSize` (global `Ctrl+0`) resets to `DEFAULT_UI_FONT_SIZE` (12). This is the
  conservative interpretation of "cannot be changed back": reset is available both per field and
  globally; no new requirement/design text changed (owner can adjust the default shortcut).
- 2026-12-18 (opencode, FX1 E-3): keymap validation checks `global`/`tabs` commands against
  `getCommand` after app commands register, and drops unknown ones with a `keymap.json` warning.
  `editor:<id>` commands are resolved by the editor at runtime, so only the scope shape, an
  existing editor id, and a non-empty command (or `null`) are validated; an unknown editor id is
  reported as a bad scope. A future plugin editor's scope entry written before the plugin
  registers is therefore rejected at launch with a visible notice; no keymap schema change.
- 2026-12-18 (opencode, FX1 A-3): installer/uninstaller strings use NSIS `LangString` numeric
  LCIDs 1033/1041 (`installerLanguages: [en_US, ja_JP]`); NSIS selects by OS UI language with
  English fallback, and `displayLanguageSelector` is deliberately not enabled. The uninstaller
  confirmation is inserted via `customUnInit` and skipped when `${Silent}` (`/S`), leaving silent
  install/uninstall and `/DATADIR` behavior unchanged. Local verification was compile-only with
  the cached NSIS (and tiny NSIS harnesses); the generated installer/uninstaller UI, Browse
  keyboard path and installed-app behavior remain for the CI `package` job and owner manual
  checklist.
- 2026-12-18 (opencode, FX1 B-4): in join mode, clicking a target area still performs the join
  (behavior unchanged) and now also shows a short localized hint toast telling the user to drag
  toward the area to join; a plain corner click without a drag also shows the same hint.
  **Assumption:** the prompt asks for a hint on click while keeping join behavior, so the toast
  accompanies the action; owner can request hint-only-on-click later via a follow-up task.
- 2026-12-18 (opencode, FX1 F-7): built-in editor titles come from the i18n dict
  (`editor.title.*`) and the memo placeholder re-applies on `onLangChange`; the subscription is
  disposed with the editor. The ja/en parity test covers built-in editors and their settings.
- 2026-12-18 (opencode, FX1): remaining human checks from the v0.2.0 GUI verification report live
  in `docs/manual-checklist.md` (IME, drag smoothness, high-DPI sharpness, tab drag/Escape,
  Alt+Arrow during rename, tab-strip scrolling, dropdown Home/End/typeahead, extra-window restore,
  move conflicts, Settings focus return, `Ctrl+Alt+T` in dialogs, installer/uninstaller UI). Keep
  them unchecked in the release PR until the owner verifies; no automated claim is made for them.
- 2026-12-19 (opencode, T16): the summary's experimental `lowMemoryMode` was not defined in the
  repository or the WIP code. Assumption: it is a `resources.lowMemoryMode` boolean setting,
  default and all presets `false`, startup-only (Restart badge), enabled by the explicit
  `LAYOUTAPP_LOW_MEMORY=1` override, and maps to Chromium `enable-low-end-device-mode` plus V8
  `--optimize-for-size`. Local measurement showed no measurable memory benefit (243.8 vs 241.0 MB
  on GPU, 201.5 vs 201.7 MB without GPU), so it stays experimental and off by default; the owner
  can ask to remove it or change the preset mapping later.
- 2026-12-19 (opencode, T16): `releaseWhenHidden` is treated as applying only when a tray is
  available, because the tray is the documented recovery route after windows are destroyed.
  Minimized windows without a tray are therefore never released; other hidden-state actions
  (lower priority, trim caches) still apply. The owner can request macOS Dock/other restore routes
  in a later task.
- 2026-12-20 (opencode, M1): internal `editor` naming is kept in M1 to keep the module-pack
  change reviewable and preserve persisted formats/selectors (`EditorDef`,
  `src/renderer/editors.ts`, `EditorContext`, `EditorMenu`/editor menu helpers, `.editor-select`,
  `.editor-area`, `editor:<id>` keymap scopes, `editors.<id>` settings namespace,
  `AreaNode.editor`, `layout-editor`, `insertDate`/`refresh`/`toggle24h` command ids where they
  remain stable). Follow-up rename TODO (not part of M1; do in one dedicated PR with
  round-trip/migration tests and E2E selector updates): rename identifiers and files to
  `ModuleDef` / `modules.ts` / `ModuleContext` / `.module-select` while keeping reading old
  layouts/settings/keymap scopes aliases permanently (old `editor:` scopes remain valid or
  are migrated with a warning; old `editors.<id>` keys are read and migrated). Public docs and
  UI already use module / モジュール.
- 2026-12-20 (opencode, M1): execution isolation and permission enforcement for third-party
  module packs are still unresolved (M3). See ADR-0003/ADR-0010 and
  `docs/design-module-runtime.md`. M1 validates declared `permissions` only (`tray`,
  `notifications`, `server:loopback`, `server:public`, `network`, `schedule`, `fs:data`) and
  does not grant or enforce them. Open owner decisions: trusted-only vs sandboxed packs,
  whether services stay `utilityProcess` per ADR-0003, and whether permissions are prompted at
  enable/install time or granted per capability; `modulepack.json` additions must bump
  `apiVersion`.
- 2026-12-20 (opencode, M1): `modulepack.` data-name prefix maps to the new `modulepacks`
  storage category (in addition to `STORAGE_CATEGORIES` including it); the exact per-pack
  data file layout is left to M2. Storage dialog shows `modulepacks` now so its location can
  be overridden before installing packs. No installer or writer exists in M1.
- 2026-12-22 (opencode, M2a): read-only loader assumptions recorded while implementing M2a:
  scans the routed `modulepacks` category dir (`<base>/modulepacks/<packId>/`) and returns
  `{ dirName, status, manifest?, errors, warnings }[]`; duplicate pack ids keep the
  lexicographically first valid folder and mark later ones `duplicate-pack`; shortcut
  collisions (normalized via shared `normalizeCombo` against global/tab defaults, built-in
  `Shift+F1…F4`, and earlier accepted modules) disable only the colliding shortcut with a
  warning while the pack stays `ok`; `modulepack.json` is capped at 256 KiB, at most 64 pack
  folders are scanned, and pack contents are walked with defensive caps (1024 entries, depth
  16) only to reject symlinks/special files and verify declared entries/integrity. Declared
  `modules[].keymap[]` is intentionally not registered until M3 (would warn as unknown
  commands or bind code that does not run). Code execution isolation and permission
  enforcement are still **unresolved for M3** (see the 2026-12-20 entry); M2a adds no IPC
  returning code and never imports/evals/executes pack files. M2a was developed on a branch
  stacked on the still-open M1 PRs; rebase before merge if `main` has not merged them yet.
- 2026-12-24 (opencode, M2b): implemented enable/disable assumptions in ADR-0010/DESIGN §8.
  State is `<modulepacks>/modulepack.state.json` (`{ version: 1, disabled: [...] }`) instead
  of `settings.json` `app['modulepacks.disabled']`, so it follows the `modulepacks` data
  location and is never written into pack folders. Atomic writes use the storage helper;
  corrupt/invalid/unknown-version state backs up the raw file to `modulepack.state.bak.json`,
  leaves the primary untouched, and loads all packs enabled with one warning. `builtin` is
  never stored; entries are valid pack ids only, case-insensitively deduped, capped at 64.
  `listModulePacks()` now returns `{ packs, warnings }`; each result has `enabled`. Disabled
  packs are still scanned/listed/validated (invalid stays invalid) and do not claim or strip
  shortcuts or participate in collision resolution. `setModulePackEnabled(packId, enabled)`
  returns `{ ok: true } | { ok: false, reason: invalid-pack-id | builtin | unknown-pack |
  too-many | write-failed | unsupported }`; `unknown-pack` requires a currently valid `ok`
  scanned pack, so invalid/missing packs cannot be toggled. Changes are persisted immediately
  but take effect on restart or the Settings reload action (reload appends registration without
  clearing existing registry entries; no hot-unload). `html[data-modulepacks-ms]` is emitted
  only when the E2E launch query `e2e=1` is present, while `html[data-modulepacks-ok]` stays
  always set. Code execution, module-local keymap registration, sandboxes and permissions
  remain M3 and unresolved; M2c (install/uninstall/zip extraction) is still out of scope.

- 2026-12-24 (opencode, M2c): implemented import/uninstall assumptions in ADR-0010/DESIGN §8.
  `.lmpack` is read in main with `yauzl`; zip members must be stored/deflated regular files,
  and folder import goes through the same manifest/integrity/size validation. Limits are
  64 MiB archive, 32 MiB per file, 128 MiB total, 1024 entries, depth 16, ratio 100 and the
  existing 256 KiB manifest cap. Staging lives under hidden `.staging-<id>` folders and is
  never scanned; prepare returns metadata plus an in-memory single-use token (10 min TTL),
  with no paths/file contents over IPC. Confirm revalidates staging and target; same-id
  replacement uses a hidden backup/rename with rollback, preserves disabled state, and a
  fresh install removes stale disabled state. Uninstall removes disabled state and the
  validated folder inside the modulepacks category, rejecting builtin/unsafe paths/symlinks.
  `SettingsStore.removeModulePackEntries` atomically deletes `editors.<packId>/...` entries
  after uninstall. The E2E import override is ignored unless main runs in `e2e=1` mode.
  Downloads, drag-and-drop, file associations, repositories, signatures, permission
  prompts/enforcement and code execution remain unresolved/out of scope (M3 or later).
  New runtime dependency `yauzl@3.4.0` (and transitive `pend`) are MIT and listed in
  `THIRD_PARTY_NOTICES.md`; packaged-license check includes them.

- 2027-01-01 (opencode, M3a): implemented `assets` / `permissions` declarations in ADR-0010/DESIGN §8.
  `permissions` is currently pack-level; whether permissions should be per-module is unresolved.
  `assets` currently has no extension allow-list (any regular file with a safe path and no glob
  characters is accepted; explicit files, max 256, total/per-file size limits apply); whether an
  extension restriction (images/fonts/data only, no `.js`) is needed is unresolved.
  The M3a prompt listed `integrity`-declared files as asset conflicts, but also allowed assets to be
  integrity targets; assets in `integrity.files` are therefore allowed and their sha256 is verified
  instead of rejected. Permission vocabulary changed from the provisional M1 list to
  `commands` / `settings`; `files` / `network` are reserved until M3c. `apiVersion` stays `1`
  because both fields are additive and older manifests remain valid (except ones using the old
  provisional permissions, which are rejected as unknown). Validator error codes added:
  `reserved-permission`, `asset-conflict`; asset missing imports use `missing-asset`.

- 2027-01-01 (M3b-1): implemented execution consent (grants), the `lmpack://` protocol and the
  asset extension allow-list (ADR-0010 M3b-1 notes); no pack code runs yet and no iframe is
  created. Open: per-module dedicated storage (a pack-private data area) is an M3c candidate
  alongside the reserved `files` permission; whether consent revocation must take effect
  immediately instead of on next launch is unresolved (currently restart-only, like
  enable/disable); isolation measurements (Node/host-DOM/network reachability from the
  sandboxed iframe, resource exhaustion) are M3b-2 work and must pass before the v1 API
  widens. Grant parsing is strict: one malformed entry corrupts the whole grants file
  (all packs unconsented, raw backup kept).

- 2027-01-01 (M3b-2): sandboxed iframe runtime, bridge API v1 and `keymap[]` registration
  implemented (ADR-0010 M3b-2 notes, `docs/module-api.md`). Isolation measurements:
  E2E confirms `window.layoutHost` is undefined inside the iframe, `parent.document` and
  `localStorage` throw, inline scripts and fetch are blocked by the shell CSP, and
  cross-pack fetch/import are blocked (per-launch per-pack token in asset URLs, after
  measuring that CSP host-source matching does not pin the custom scheme to one host and
  opaque-origin requests carry no Referer). Infinite-loop probe
  (`LAYOUTAPP_PROBE=1 npx playwright test tests/e2e/modulepack-probe.spec.ts --grep @probe`):
  on the Linux VM (xvfb) the host stayed responsive (`hostResponsive=true`, evaluate 5 ms),
  i.e. the iframe got its own process there. The ASTRO-PC (Windows) probe
  is re-run for v0.3.0; record the result in the v0.3.0 entry at the end
  of this file. If the host freezes there, stronger isolation (separate
  process) is the follow-up. Open: per-module dedicated storage and file/network APIs
  (M3c), immediate consent revocation, per-module permission granularity.

- 2027-01-01 (M3b-2 review): forged `input.keydown` containment implemented
  (forwarded keys pin to the sending module's area, allowlisted host commands
  only, ready-gated, chord/F-key only, 20/s; see ADR-0010 M3b-2 notes).
  Open: bridge message size — structured clone happens on the receiving
  side, so the host cannot bound the receive cost of a huge message before
  it is cloned; `parseBridgeMessage` bounds only after receipt. A transport
  level cap (or chunking) is unresolved.

- 2027-01-01 (M3c-1): immediate revocation implemented (ADR-0010 M3c-1
  notes): revoke/disable/uninstall/replace stop running modules in every
  window and stop `lmpack://` serving at once; the registry is revocable
  but never re-added live. Grant/enable/fresh-import immediate effect is
  **not** implemented (module registration is boot-time) and remains open
  if a concrete need appears. Open: per-module dedicated storage (M3c-2),
  file/network APIs, per-module permission granularity, bridge message
  size bound. Known gap (recorded at M3c-1 review): during a replace, between
  swapping the files and firing `onUnload` the registry still holds the old
  listing, so a dynamic import from the old iframe in that brief window is
  served the new version's files; from M3c-2 on, old code could likewise run
  with the newly recorded grant in that window. No side-effecting capability
  exists yet, so there is no practical harm today.
- 2027-01-01 (M3c-2): per-module private storage implemented (ADR-0010
  M3c-2 notes). Quota rationale: key 128 / value 256 KiB / 512 keys /
  5 MiB per pack are conservative local-data bounds sized for settings-like
  state and small caches, not blobs; raising them or adding blob/large-value
  storage, transactions, change events, export/import, or per-module
  permission granularity waits for a concrete consuming pack. `set`
  resolves on in-memory apply (500 ms debounce); a disk failure warns and
  retries on next write/flush, so a crash inside the debounce window can
  lose the last write — accepted for v1, revisit if a pack needs durability
  acknowledgements. The replace-window gap above now also covers storage:
  old code in the brief swap window could write with the newly recorded
  grant if it declares `storage`; closing it needs registry swap ordering
  work. Open: file/network APIs, bridge message size bound.
  Orphaned data: if a pack folder is deleted outside the app, its
  `modulepack.data.<packId>.json` remains (no cleanup sweep yet). If a new
  version drops the `storage` declaration, the settings delete button
  disappears with it, so old data can only be removed by uninstalling the
  pack; both wait for a concrete need.
- 2027-01-01 (M3c-3): `network` permission declaration + consent model
  implemented (ADR-0010 M3c-3 notes); no traffic yet. **M3c-4 transport
  decision needed before implementation:** (A) Node `https` in main with
  self-resolved DNS and the connection pinned to the inspected IP
  (SNI/certificate by hostname; prevents DNS-rebinding between check and
  connect, but no system proxy or system certificate store/internal CA)
  vs (B) Electron `net.fetch` on a dedicated in-memory partition with
  `credentials: 'omit'` (proxy/certificate store work, but the resolved IP
  cannot be pinned before connecting; HTTPS certificate requirement
  mitigates). API keys for a future network pack would initially sit in
  plaintext `storage`; a `secrets` permission backed by `safeStorage` is
  a candidate after M3c-4. Open: file API (M3c-5), bridge message size
  bound, per-module permission granularity.
- 2027-01-01 (M3c-4): transport decided by the owner as option A (Node
  `https`, main-resolved DNS, pinned validated IP, SNI/certificate by host
  name) and `network.fetch` implemented (ADR-0010 M3c-4 notes). Accepted
  limits: no system proxy, no internal CA store, response headers capped at 64
  entries / 8192 chars each. API keys sit in plaintext `storage` for now;
  whether to add a `safeStorage`-backed `secrets` permission is a decision
  for after M3c-4, when a real consuming pack exists. Open: file API
  (M3c-5), bridge message size bound, per-module permission granularity,
  real-host manual check (manual-checklist M3c-4). Review follow-up
  (same day): pinned lookup answers Node 20+ `autoSelectFamily`
  (`all: true`) correctly with a real-socket transport test, and
  connect-stage failures fall back across up to 4 validated addresses.
  Still open: custom auth headers other than `Authorization` are kept
  across redirects between granted hosts (only `Authorization` is
  dropped on host change) — decide whether that is acceptable or needs
  a wider strip list; and how IPv6-only reachability should be handled
  (address-family preference / fallback ordering when DNS returns both
  families) is unexamined.
- 2027-01-01 (M3c-5): `files` permission implemented as user-chosen files
  only (ADR-0010 M3c-5 notes): native dialog in main, opaque single-mode
  launch-only handles, paths never exposed, protected roots refused,
  save-extension denylist, UTF-8 text max 1 MiB, temp-file + rename.
  Accepted limits: check-then-rename TOCTOU against a local process that
  can already write the chosen folder; denylist (not allowlist) for save
  extensions. Open: folder picking, binary data, read/write handles,
  handle persistence across launches, per-pack denylist exceptions,
  bridge message size bound, per-module permission granularity,
  real-machine dialog check (manual-checklist M3c-5).

- 2027-01-01 (v0.3.0 release prep): module-pack execution is implemented
  end to end (M1-M3c-5, ADR-0010): loader, import/uninstall, version-bound
  execution consent with content cross-check, sandboxed iframe runtime +
  bridge API v1 (`apiVersion: 1`), live revocation, and the `storage` /
  `network` (declared hosts only, transport A) / `files` (user-chosen
  only) permissions. Earlier entries above that call these unresolved or
  reserved are superseded by the M3a-M3c-5 entries. Still open: folder
  picking, binary data, read/write handles, handle persistence across
  launches, per-pack save-extension denylist exceptions, API-key storage
  (`safeStorage`-backed `secrets` permission candidate; keys sit in
  plaintext `storage` for now), per-module permission granularity,
  bridge message receive-size bound, system proxy / internal CA support
  for `network.fetch` (transport A limit), custom auth headers kept
  across granted-host redirects, IPv6-only reachability handling,
  grant/enable/fresh-import immediate effect, orphaned storage data and
  storage-declaration-removal cleanup, and the replace-window gap
  (old code briefly served new files / new grant between swap and
  `onUnload`).
  - Isolation probe record (v0.3.0, ASTRO-PC / Windows): date: 2027-01-01,
    Electron: ^45.5.0 (package.json), Node: v24.18.1,
    `PROBE-RESULT hostResponsive=true evaluateMs=3`, host responsive: yes.

- 2027-01-01 (M4a-1): `secrets` permission storage foundation implemented
  (ADR-0010 M4a-1 notes): manifest declaration bound to declared network
  hosts, consent/grants with re-consent on add/widen, Settings-only input,
  `safeStorage`-encrypted storage (plaintext-equivalent backends refused),
  lifecycle deletion on revoke/uninstall/data deletion/replacement shrink.
  The pack cannot read values. Still open / next stage (M4a-2): injection
  into `network.fetch` (header-oriented; **Basic authentication and
  query/body injection are not supported**), any `secrets.has`-style
  presence API, per-module permission granularity, real-machine DPAPI
  check (manual-checklist M4a-1), and whether status should attempt a
  decrypt to surface corrupt entries before injection (M4a-1 deliberately
  never decrypts for status, so a corrupt-but-parseable entry shows as
  set until injection or deletion).

- 2027-01-02 (M4a-1 review follow-up): two accepted limits recorded.
  (1) When OS-backed encryption is `unavailable`, status cannot tell
  whether a secret is already set, so Settings shows neither set nor
  unset (deletion still works). (2) If the data directory is synced to
  another machine or OS user account, the copied ciphertext will not
  decrypt there, and `resolve` deletes an entry whose decryption fails —
  so syncing the directory back can lose values that were valid on the
  original machine. Whether to keep undecryptable entries (and how to
  surface them) is undecided; data-directory sync is not a supported
  way to move secrets.

- 2027-01-02 (M4a-2): secret injection into `network.fetch` plus
  `api.secrets.has` implemented (ADR-0010 M4a-2 notes). Assumptions made
  where the design was open: the declared side of the granted ∩ declared
  host check is the served registry snapshot, so a manifest hand-edit
  mid-launch changes injection only after restart (same snapshot rule as
  pack code); a stored non-ASCII value reads as `secret-unavailable` at
  injection (printable ASCII only may be sent); the request timeout
  covers the secret-resolve queue wait; `secrets.has` is `false` while
  OS encryption is unavailable; an undeclared `auth` secret is
  `invalid-params` and a declared-but-ungranted one is
  `permission-denied`. Still open: Basic authentication and query/body
  injection (not supported), per-module permission granularity, the
  real-machine DPAPI + real-API injection check (manual-checklist
  M4a-1/M4a-2), and whether `has`/status should attempt a decrypt to
  surface corrupt entries (they never decrypt, so a corrupt-but-parseable
  entry shows as set until injection deletes it).

- 2027-01-02 (M4b): per-module permission narrowing implemented, closing
  the M4a-2 per-module granularity item in its narrowing-only form
  (ADR-0010 M4b notes), plus the M4a-2 review follow-ups (printable-ASCII
  secret values, `secrets.has` 120/minute rate limit, injection threat
  model in ADR-0010/module-api). Assumptions made where the design was
  open: main derives each module's declared permissions from the served
  registry snapshot (same snapshot rule as declared secrets), not a fresh
  scan per call; the module id arrives over IPC as identity only (as it
  already did for storage/files) and no renderer-supplied permission data
  is trusted; the rate limit counts authorized calls in a trailing
  minute and refused calls do not consume it; the module × permission
  table is in Settings and the consent dialog but not yet in the import
  confirmation; declarative manifest sections (keymap/settings) are not
  additionally gated by a module's `commands`/`settings` declaration.
  Still open: true per-module consent and a grants v2 format (0.5.0 or
  later), per-module network/secrets host scopes, Basic authentication
  and query/body injection, the real-machine DPAPI + real-API injection
  check (manual-checklist M4a-1/M4a-2) and the M4b manual check, and
  whether `has`/status should attempt a decrypt to surface corrupt
  entries.

- 2027-01-02 (M4c): `folders` permission implemented as read-only
  listing/text inside one user-chosen folder (ADR-0010 M4c notes):
  native directory dialog in main, opaque launch-only handles
  (8/pack LRU), relative paths only, drive-root / protected-root /
  ancestor refusal, per-operation realpath-equality checks, credential
  denylist, 1000-entry / 1 MiB / 32 MiB-per-minute limits, dialog
  budget shared with `files`. Assumptions made where the design was
  open: symlink/junction and special-file entries are excluded from
  listings (not reported as `file`); descending into a denylisted
  directory with `list` is refused even though the parent listing
  shows its kind; `.env*` is the whole prefix (`.envrc` included);
  a UNC share root counts as a drive root. Still open: writing into a
  chosen folder, recursive listing, mtime/other metadata, binary
  reads, handle persistence across launches, per-pack denylist
  exceptions, denylist coverage beyond the listed shapes (for example
  `id_ed25519` outside `.ssh`, `.netrc`, cloud credential files with
  other names), and the real-machine dialog/junction check
  (manual-checklist M4c; e2e stubs the native dialog).

- 2027-01-02 (M4d, v0.4.0 release prep): M4c review follow-ups landed
  (credential-directory root refusal, issued-form folder-handle
  validation, mid-read revocation `disposed`, unload cleanup of the
  folders read window and the `secrets.has` rate window, real-filesystem
  integration tests; ADR-0010 M4c notes). Version is 0.4.0 in
  package.json/lockfile; CHANGELOG `## [0.4.0] - 2027-01-02` (confirm
  the date against the actual tag date before tagging; v0.3.0 is still
  untagged and stays Unreleased as recorded there).
  Candidates consolidated for 0.5.0 or later, none silently included in
  0.4.0: writing into a chosen folder; recursive folder listing;
  mtime/other folder metadata; binary reads; folder/file handle
  persistence across launches; per-pack denylist exceptions; denylist
  coverage beyond the listed shapes (`id_ed25519` outside `.ssh`,
  `.netrc`, other cloud credential files); true per-module consent and
  a grants v2 format; per-module network/secrets host scopes; Basic
  authentication and query/body secret injection; system proxy /
  internal CA support for `network.fetch`; gating the declarative
  keymap/settings manifest sections by a module's `commands`/`settings`
  declaration; import-confirmation module × permission table; bridge
  message receive-size bound; grant/enable/fresh-import immediate
  effect; orphaned storage data and storage-declaration-removal
  cleanup; the replace-window gap; custom auth headers kept across
  granted-host redirects; IPv6-only reachability handling; whether
  secret status/`has` should decrypt to surface corrupt entries, and
  keeping undecryptable entries when the data directory is synced.
  - Isolation probe record (v0.4.0, ASTRO-PC / Windows): 2027-01-02,
    Electron ^45.5.0, Node v24.18.1,
    `PROBE-RESULT hostResponsive=true evaluateMs=4`. If the host stops
    responding, stronger isolation is required before widening the API.

- 2027-01-02 (v0.5.0 stage 1, Issue #51 + reserved save names): data
  placement overlapping the application folder now warns with a
  resolve/keep choice at startup, in Settings, and on the installer's
  Data folder page; keeping it records `riskAcknowledgedFor` in
  `location.json` for exactly that path set, and any placement change
  re-judges. Assumptions: an env/argv base never warns (operator decision
  outside the app, nothing to record against); startup "resolve" moves
  base and overrides to the default location and relaunches, and a failed
  move (for example conflicts) leaves the warning for the next launch;
  Settings "resolve" cancels the edit instead of applying it. Still open:
  a silent install with a risky `/DATADIR=` gets no installer prompt (the
  app's startup warning covers it) — should scripted installs instead
  fail, or record the acknowledgement? The free-space preflight compares
  the install drive against electron-builder's `ESTIMATED_SIZE` only;
  temp-extraction space on another drive and the portable build's silent
  extraction failure are not covered. A base inside an *old* install
  folder unrelated to the current one still cannot be detected.
  `files` save refuses reserved device names in main (`path-denied`);
  opening an existing `CON.txt` chosen in the dialog is still allowed.

- 2027-01-02 (v0.5.0 stage 2, live apply + area names + drag shield):
  grant/enable/import/replace/uninstall reconcile live serving state and
  broadcast an apply event; renderers re-register editors, rebuild keymap
  defaults and editor setting lookups, and remount areas of the pack.
  Replacement/uninstall/fresh import stop serving before folders move;
  rollback reconciles the restored version. Assumptions: area unique
  names are position-derived (tree order + module title in the current
  language), not persisted and not attached to area identity across
  swap/split; the picker options keep plain module names. Still open:
  hand-placed pack folders are only picked up by the Settings reload
  list, not live-registered; a pack whose apply fails mid-reconcile keeps
  the restart placeholder until the next change or launch.

- 2027-01-02 (v0.5.0 stage 3, D6 change + D7): Tsugumi decided D6 is
  changed — consent/permissions are per-module, settable from the host
  config — and D7 is settled: a module that omits `permissions` inherits
  every pack permission, with the existing module × permission table
  footnote as the warning. Implemented as the core only (Settings GUI /
  IPC integration follows separately): grants file v2 with optional
  per-module caps `modules: { [moduleId]: PackPermission[] }` (no entry
  = inherit the pack grant, `[]` = runs with no permissions), v1 files
  migrate on read and are written back as v2, strict validation kept
  (any malformed `modules` corrupts the whole file). Effective
  permissions are declared ∩ pack grant ∩ cap in the registry snapshot
  and in `effectiveModulePermissions` (new optional cap argument).
  `modulepack.grants.json` is documented in `docs/module-api.md` as a
  hand-editable host config; hand edits apply on the next list/restart.
  Assumptions where the design was open: a cap beyond the pack grant is
  rejected (`permission-not-granted`), never truncated, so the stored
  cap always matches the request and stale UI/hand-edit mistakes surface
  instead of silently changing meaning — the same rule makes such a
  hand-edited file corrupt; caps live inside the pack grant, so setting
  one before consent is `not-granted` (clearing is idempotent); caps
  survive re-grant/replacement pruned to the new pack grant, keeping
  entries that prune to `[]` so a restriction never silently becomes
  inheritance; unknown module ids in the file are kept but inert, while
  the controller API rejects them (`unknown-module`, verified by scan);
  pack consent display (`modulePackConsentFor`) is unchanged. Still
  open: the Settings GUI/IPC for caps (including live reconcile of
  running instances after a cap change and the renderer boot passing
  `moduleGrants` into `effectiveModulePermissions`), per-module
  network/secrets host scopes, and whether caps should be settable
  before pack consent (e.g. inside the consent dialog flow).
- 2027-01-02 (v0.5.0 stage 3, D5/D10/storage/secret status): owner
  decisions applied — D5 plaintext-equivalent secret storage is allowed
  with an abstract risk warning in Settings (was refused), D10 broad
  folder choices (drive root, home itself, protected root / inside /
  ancestor) are allowed after a main-side native warning + explicit
  confirmation (was refused; declining keeps `path-denied`), D9
  denylist and D8 read-only folders unchanged. Secret status and
  `secrets.has` now decrypt in main to detect broken entries, delete
  them, and report unset (`broken: true` in status, shown in Settings);
  private storage is write-through (`set`/`remove` resolve after the
  atomic write, `write-failed` + in-memory rollback on failure; quit
  flush gate kept). Assumptions: `unknown` Linux backend counts as
  plaintext-equivalent like `basic_text`, but a backend that cannot be
  identified at all (no `getSelectedStorageBackend`) and
  `isEncryptionAvailable() === false` stay `unavailable`; a wholly
  corrupt secrets file marks every declared secret `broken` (which
  entries existed is unknowable); the broad-folder allowance is per
  handle/per launch and also lifts the protected-root check for targets
  through that handle (denylist/symlink rules still apply), while
  `files` still refuses protected paths outright; home is judged by
  equality with `app.getPath('home')` (ancestors of home are covered
  only via protected-root overlap); the confirmation dialog language
  follows startup settings like the tray/placement warning, so a
  language change applies after restart. Still open: write-through
  makes every `set` rewrite the whole pack file (up to 5 MiB) — a
  journal or size-based coalescing may be needed if packs write
  frequently; the atomic write has no fsync, so power loss (not just
  process crash/kill) can still lose the last write; whether a
  confirmed broad folder should be remembered across launches;
  `docs/DESIGN.md` and ADR-0010 still describe the v0.4.0 refusals and
  500 ms debounce and need a follow-up revision (not edited here per
  AGENTS.md).
- 2027-01-02 (v0.5.0 stage 3, proxy/corporate CA): owner confirmed
  D1-D4 and D7-D9 stay as currently decided, and that a proxy
  environment is assumed; `network.fetch` now follows
  `network.proxy` (default `system` via Electron
  `session.resolveProxy` per hop, `off`, or explicit http(s) CONNECT
  proxy URL) and `network.ca` (default `system`: OS store via Node
  `tls.getCACertificates('system')` unioned with bundled roots, or
  `bundled`), with a Settings > Network section. Defense change,
  recorded deliberately: through a proxy the final DNS resolution and
  IP choice are the proxy's, so the pinned-validated-IP guarantee does
  not hold for the last hop; main still requires every locally resolved
  address to be public (partial check only), TLS stays end-to-end with
  SNI/certificate by host name, and grant/redirect/secret revalidation
  is unchanged per hop. Assumptions: SOCKS system proxies, proxy
  authentication (Basic/Negotiate; credentials in the setting URL are
  refused because settings.json is plaintext), and invalid proxy
  settings fail closed with `network-error` rather than silently going
  direct; only Chromium's first `resolveProxy` entry is used (no
  fallback walk); a host only resolvable through the proxy (split DNS)
  still fails main's local DNS check; the system CA union is cached per
  process (OS-store additions need a restart); https proxies verify
  against the same CA setting. Still open: SOCKS/proxy-auth support,
  split-DNS hosts, real-machine system-proxy + corporate-CA check
  (manual-checklist v0.5.0 proxy/CA), and updating the now-stale
  "no system proxy / internal CA" lines in `docs/DESIGN.md` and
  ADR-0010 (owner/Claude edit per AGENTS.md, proposed here).
- 2027-01-02 (v0.5.0 fix A, proxied-route DNS): owner approved relaxing
  the proxied route for fake-IP proxies. This supersedes the two
  statements in the stage-3 entry above: main no longer requires
  locally resolved addresses to be public on the proxied route, and a
  split-DNS host no longer fails main's local DNS check — for a named
  host main does not consult local DNS at all when the hop goes through
  a proxy (local failure, empty answer, and non-public/fake-IP answers
  such as 198.18.0.0/15 therefore cannot block it), and the transport
  is called once with no pinned IP. Accepted tradeoff, recorded
  deliberately: the proxy may resolve a granted name to a non-public
  address and main cannot detect it; the granted-host exact match,
  end-to-end TLS by host name, and secret host checks still bind per
  hop. IP-literal hosts stay strict on both routes (non-public literal
  = `host-not-allowed`; literals remain non-declarable/non-grantable
  and URL normalization still rejects public literals as before), and
  the direct route is unchanged (local DNS, all-public, pinned IP).
  Still open: the DESIGN.md/ADR-0010 stale-line revision proposed
  above, and a real-machine fake-IP/split-DNS proxy check
  (manual-checklist v0.5.0 proxy/CA).
- 2027-01-02 (v0.5.0 release prep): v0.5.0 is the cut line for the
  half-finished items found in the 2027-01-02 GUI verification:
  Issue #51 data-folder warning, live pack apply + replacement
  ordering, unique area names, boundary-drag pointer shield, D5/D6/D10
  decision changes, proxy/CA support, storage write-through, and the
  Claude-review fixes M1-M4/R1/R3/R7. D1-D4 and D7-D9 stand as
  implemented. Downgrading past grants v2 is unsupported (v0.4.0 resets
  all consent). Proxy authentication and SOCKS remain unsupported;
  real corporate proxy/CA verification is a manual-checklist item and
  was not done before tagging. Remaining candidates stay for 0.6.0+:
  folder writes/recursion, handle persistence, Basic/query/body secret
  injection, grants hand-edit error isolation per pack, DESIGN.md /
  ADR-0010 stale-line revision.
