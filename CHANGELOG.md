# Changelog

## [Unreleased]
- T09: complete v0.1.0 E2E coverage audit (`docs/e2e-coverage.md`); add real Electron tests for
  corner/border layout operations, boundary + header modal menus, maximize/fullscreen restoration,
  editor + keymap.json scope/overrides, duplicate-to-window + restore, workspace undo/redo,
  presets, ja/en persistence, identical save/relaunch, native-select scan, IME, dark CSS variables,
  DPR=2, and bundled fonts; shared test helpers; Playwright workers=1 + CI retry + trace-on-retry;
  docs test/debug instructions.
- S1: CI job timeouts, tag/version checks on `v*` releases (`workflow_dispatch` skips), release
  docs, stale comment cleanup; reject Windows reserved device names and trailing dots/spaces in
  data names plus trailing-dot/reserved final storage segments on every platform; Noto Sans JP
  WOFF2 fonts (full glyph coverage, TTFs removed, license kept); Vitest defaults to node with
  jsdom opt-in per DOM test and capped workers; documented repeatable font conversion.
- T12: schema-driven settings. Added `src/renderer/settings/` (pure `schema.ts` with
  `defaultsOf/coerce/isModified/matches`, a versioned `settings.json` store with legacy theme
  migration, corrupt-file backup to `settings.bak`, debounced/coalesced atomic saves,
  `get/set/reset/resetAll/subscribe`, and an editor-settings bridge with guaranteed listener
  cleanup). The T13 Storage dialog moved into a single Settings shell with a category rail
  (General, Appearance, Keymap, Storage, editors), arrow-key roving focus, IME-safe search across
  categories, per-field and per-section reset (confirmation), immediate apply/persist, Esc focus
  restore, and an 800x600-friendly layout. Appearance adds theme (same `loadTheme` path as
  `Ctrl+Alt+T`), UI font/size (10–24 px, validated font families, header/row heights follow) and
  monospace font via `--font-ui`/`--font-mono`/`--font-size-ui`. `EditorDef.settings` and
  `EditorContext.settings` let editor types expose schema settings; the clock now has 24-hour and
  seconds settings. Keymap is read-only (resolved defaults/user overrides, file path, open
  folder). Added ADR-0005, DESIGN/CHANGELOG/open-questions updates, unit and E2E tests; two windows
  editing settings are documented as last-writer-wins (no broadcast).
- UI-2: a hidden area header now remembers the side it was hidden from (`headerSide`, absent in old
  layouts means `top`). Revealing via the button, `Ctrl+Alt+H` or the context menu restores that
  side; `Ctrl+Alt+J` while hidden flips only the remembered side, so the reveal control moves to the
  matching edge with a glyph pointing where the header will expand. `setHeader` keeps the field in
  sync, `revealHeader`/`flipHeader` are pure ops, every copy site (split/join/swap/duplicate,
  single-window copy, presets, snapshot/undo) carries the field, and unknown values are dropped
  during load without rejecting the layout. Unit and E2E coverage includes persistence across a
  relaunch.
- UI-1: area headers get a hide button next to maximize (glyph points to the collapsing edge,
  `Ctrl+Alt+H` in the tooltip); the reveal control restores the header and focus moves to the
  editor select. Workspace tabs are now a keyboard-operable tablist: pointer drag reordering with a
  drop indicator and auto-scroll, Alt+Arrow reordering, arrow-key focus movement, right-click /
  Shift+F10 menu (rename, duplicate, move left/right, delete with confirmation, new workspace), an
  inline rename shared by double click and the menu (IME-safe, Escape cancels, empty names rejected),
  and one undo step per change. Added `Store.moveWorkspace/deleteWorkspace/duplicateWorkspace`
  (active tab restored on undo), persisted tab order, a reusable confirm dialog, ja/en strings,
  theme-token styling, unit and E2E tests, and DESIGN/blender-behavior docs.
- T13: configurable storage locations. Added category folders (`layouts`, `presets`, `themes`,
  `keymap`, `settings`, `logs`) under a configurable base, a fixed `location.json` bootstrap
  (`userData` or portable `data`) with `LAYOUTAPP_DATA` > `--data-dir` > `location.base` >
  portable > `userData` priority, path validation, copy/move with conflict confirmation and atomic
  writes, a Settings → Storage dialog (own widgets, ja/en, read-only env/argv sources, restart),
  `HostAPI.storageInfo/previewStorage/setStorage/pickFolder/openFolder/restart`, a routed data
  store, NSIS installer data-folder page with `/DATADIR` silent install, CI installed-app smoke
  test, unit/E2E tests and ADR-0006/docs updates. See `docs/packaging.md` for the new on-disk layout.
- T10: Windows packaging. `electron-builder.yml` produces a single unsigned portable exe
  (`layout-app-<version>-portable.exe`) with a placeholder icon, asar packaging and a disabled Linux
  AppImage block. Added `npm run pack` / `npm run dist:win`, a Windows `package` CI job on
  `workflow_dispatch` and `v*` tags, artifact upload (14 days), draft release attachment and a
  packaged Playwright smoke test. Documented data locations, release steps and unsigned-exe behavior
  in `docs/packaging.md`.
- T07b: own widgets in `src/renderer/ui/` (Button, Dropdown, Menu, TextField, Toggle) with
  theme-token styling in `ui.css`, full keyboard support and ARIA. Replaced the area editor/language
  `<select>`s with Dropdown, the ad-hoc context menu with Menu, and the dialog's input/buttons with
  TextField/Button (focus trap, Esc, Enter, focus restore). Added `screen.contextMenu` (Shift+F10 /
  ContextMenu) to the keymap, i18n keys in ja/en, widget + jsdom tests and a keyboard-only E2E spec.
  Focus restore for dialogs/menus now falls back to the owning area (tabindex -1) and then `#screen`
  when the remembered element was removed or hidden; the E2E uses one stable area/trigger locator.
- T08: visibility hooks for editors — `EditorContext.timers` (interval/timeout/rAF paused while
  hidden, catch-up option, auto-clear on dispose), `ctx.isVisible()` and
  `EditorInstance.onVisibilityChange` (transitions only, initial hidden state after mount, never
  after dispose). Pure visibility computation and a pure, injectable timer scheduler; built-in clock
  uses `ctx.timers`. Resize drags now update existing elements via one rAF per frame and commit to
  the store only on pointerup. Added unit/jsdom tests and a CI-only perf E2E (idle CPU median < 1%,
  hidden clock does not tick).
- T06: extra windows (`win-<lowercase alnum>`) with shared secure webPreferences and a 30 px
  cascade; restore from `layout.win-*` files on startup; closing an extra window discards its
  layout, closing main saves all windows then quits (1.5 s acknowledgement timeout). Added IPC
  sender-page validation, a single preload quit acknowledgement, unit tests and window E2E tests.
- T07a: theme foundation: token layers, built-in dark/dark-contrast themes, theme.<name>.json loading via HostAPI, live switching (app.cycleTheme, ctrl+alt+t), contrast warning, bundled fonts, editor theme property.
- T01: Electron + TypeScript (strict) scaffold with electron-vite, ESLint/Prettier, vitest (jsdom),
  Playwright smoke test, secure BrowserWindow defaults, and electron-builder config.
- T02: Ported the layout engine (`types.ts`, `geometry.ts`, `ops.ts`) to `src/renderer/layout/` with
  no behavior change, plus 13 vitest tests (10 from `layout.test.ts`, 3 layout-related cases from
  `m2.test.ts`). `store.ts` and the keymap/parseState tests remain for T04.
- Initial repository: design docs, ADRs, v0.1.0 requirements, task list, agent instructions, reference prototype.
- T02: Port the layout engine to `src/renderer/layout/`.
- T03: HostAPI shared type, data dir priority, atomic writes, name validation, IPC handlers,
  BrowserHost, eslint no-restricted-imports, and unit/e2e tests.
- T04: Ported store, commands, keymap, presets, editors, i18n to `src/renderer/` with no behavior change.
- T05: Ported Screen, topbar, dialog, styles and boot sequence; jsdom scenario test ported and passing.
  Store uses injectable id factory (default `genId`); preset names validated via shared `data-name.ts`.
  Keymap/presets use `HostAPI` from shared layer. i18n key parity and `setLang`/`onLangChange` tested.
- Fix: atomic writes on Windows. Serialized per-file writes, retry rename on EPERM/EACCES/EBUSY,
  coalesced Store.saveNow, listWindows returns [] in Electron host.
## [0.1.0] - planned
See `docs/requirements-v0.1.0.md`.
