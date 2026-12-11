# E2E coverage matrix — v0.1.0

Scope: every checkbox in `docs/requirements-v0.1.0.md` §1 (features), §3 (quality), and the E2E line
of §4. "Covered" means an executable test would fail if the required behavior broke. Pure logic is
cited separately where it supports an E2E requirement. `packaged.spec.ts` and `installed.spec.ts`
are CI-only package checks; `perf.spec.ts` runs on CI (and can be enabled locally with
`LAYOUTAPP_PERF_E2E=1`).

Initial inventory for T09 (committed before adding tests); final statuses are updated at the end.

## Required features (§1)

| Req | Requirement | Test `file::test` | Kind | Notes / status |
|---|---|---|---|---|
| §1.1 | Split / join by corner drag; swap with Ctrl+corner drag; border resize with snap and 90px minimum | `tests/unit/layout/layout.test.ts::split keeps editor/state and total area tiles the screen`, `::join siblings: B removed, C expands to cover both`, `::swap exchanges positions but keeps identities`, `::clampRatio respects minimum sizes`; `tests/unit/drag-perf.test.ts::resize drag (jsdom)::does not rebuild area/editor DOM, throttles onResize to one per frame and writes the store only on pointerup`; `tests/unit/screen.test.ts::screen smoke (jsdom)::runs all prototype scenarios` | unit + **gap E2E** | Unit logic exists; real pointer corner + border E2E to add. |
| §1.2 | Boundary + header right-click menus: vertical/horizontal split, join, swap through modal flows | `tests/unit/ui/menu.test.ts`; `tests/unit/screen.test.ts::runs all prototype scenarios`; `tests/e2e/widgets.spec.ts::own widgets work without a mouse::...` | unit + **gap E2E** | Existing tests open menus, but not all four operations from both sources through modal confirmation. |
| §1.3 | Area maximize; area fullscreen; window fullscreen; exit restores layout | `tests/e2e/widgets.spec.ts::own widgets work without a mouse` (maximize only); `tests/e2e/workspace-ui.spec.ts::area header remembers the side it was hidden from`; `tests/unit/layout/m2.test.ts`; `tests/unit/visibility.test.ts::maximize hides siblings and restore shows them again`; `tests/e2e/perf.spec.ts::a hidden clock editor does not tick` (maximize visibility only); `src/renderer/host.ts` (`setFullscreen`) | unit + **gap E2E** | Window fullscreen + restore + area fullscreen + full layout restoration not yet asserted E2E. |
| §1.4 | Header hide / flip | `tests/e2e/workspace-ui.spec.ts::area header remembers the side it was hidden from`; `tests/e2e/workspace-ui.spec.ts::workspace tabs reorder by drag, Alt+Arrow and menus, and the order survives relaunch`; `tests/unit/layout/header-side.test.ts`; `tests/unit/layout/m2.test.ts::setHeader...` | e2e + unit | Covered; no duplicate test needed. Also menu hide/flip + keyboard + persistence in workspace-ui. |
| §1.5 | Editor switch shortcut; editor-specific keymap only over hovered area; `keymap.json` overrides | `tests/unit/layout/m2.test.ts::keymap: defaults, editor scope, user override and unbind`; `tests/unit/layout/m2.test.ts::normalizeCombo / comboFromEvent`; `tests/unit/ui/text-field.test.ts::stops shortcuts...`; `tests/e2e/widgets.spec.ts::own widgets work without a mouse` (dropdown, not shortcuts) | unit + **gap E2E** | Add real Electron test incl. `LAYOUTAPP_DATA/keymap/keymap.json` written before launch (`keymap`, not `keymap.json`, inside `keymap/` category; file name is `keymap.json`). |
| §1.6 | Duplicate area into new window; restore extra windows after relaunch; original area remains | `tests/unit/layout/m2.test.ts::singleAreaRoot copies editor/state with a new id (deep copy)`; `tests/unit/layout/header-side.test.ts::headerSide copy sites::...single-window copy...`; `tests/unit/screen.test.ts::runs all prototype scenarios` (area-to-window in prototype); `tests/e2e/windows.spec.ts::duplicate -> quit -> restart restores the extra window` (not actual area duplication); `tests/e2e/windows.spec.ts::closing an extra window on its own discards its layout`; `tests/e2e/windows.spec.ts::closing the main window saves a changed layout` | unit + partial E2E + **gap** | Add actual `Ctrl+Alt+N` E2E + relaunch; verify original + duplicated editor/state and saved extra window. |
| §1.7 | Workspaces; Undo/Redo; preset save/load; Japanese/English switch; layout change survives normal quit + relaunch identical | `tests/e2e/workspace-ui.spec.ts::workspace tabs reorder by drag, Alt+Arrow and menus, and the order survives relaunch`; `tests/unit/workspace-operations.test.ts`; `tests/unit/store-persistence.test.ts::undo/redo history up to 100`, `::setLang changes language`, `::renameWorkspace works`; `tests/unit/presets.test.ts`; `tests/unit/screen.test.ts::runs all prototype scenarios`; `tests/e2e/host.spec.ts::window.layoutHost saves data that survives an app restart`; `tests/e2e/windows.spec.ts::closing the main window saves a changed layout`; `tests/unit/ui/dialog.test.ts::layout dialog keyboard-only flow`; `tests/unit/ui/text-field.test.ts::ignores Enter/Escape during IME composition` | partial e2e + unit + **gap** | Workspace + pieces exist. Add explicit app-level Undo/Redo, preset round-trip, ja↔en + persistence, and identical save/restore; preset IME test already exists at widget level. |

## Quality (§3)

| Req | Requirement | Test `file::test` | Kind | Notes / status |
|---|---|---|---|---|
| §3.1 | No OS-native `<select>` or other native components; own dropdown etc. | `tests/e2e/widgets.spec.ts::own widgets work without a mouse` (`select` count 0); `tests/e2e/settings.spec.ts::settings...` (`select` count 0 in Settings); `tests/unit/ui/dropdown.test.ts`; `tests/unit/ui/menu.test.ts`; `tests/unit/ui/text-field.test.ts`; `tests/unit/ui/toggle.test.ts`; `tests/unit/ui/button.test.ts`; `tests/unit/settings-dialog.test.ts::opens with...no native select` | e2e + unit | E2E checks currently smoke + Settings; expand across Layout, boundary/header/workspace menus, editor + language dropdowns. No native `<input type=...>` assertion was requested for T09 beyond `<select>`; existing own TextField/Toggle used. |
| §3.2 | Dragging stays 60fps; transforms / minimal rebuild; no DOM rebuild per mousemove | `tests/unit/drag-perf.test.ts::resize drag (jsdom)::does not rebuild area/editor DOM, throttles onResize to one per frame and writes the store only on pointerup`; `tests/e2e/perf.spec.ts` (no flaky perf test added); CSS `.area` uses `left/top/width/height`, not transform—see note | unit + CI perf | Requirement says keep existing perf; verify against matrix rather than invent. Source uses inline CSS rectangles; unit verifies no DOM rebuild + per-frame updates. Actual 60fps remains measured on CI perf job, not a hard local FPS assertion. **Conflict noted:** requirement §3 says `transform`, but implementation uses `left/top/width/height`; T09 must not add features. |
| §3.3 | Fonts bundled (Noto Sans JP + Inter + JetBrains Mono); no OS differences; Noto Sans JP WOFF2 both weights | `tests/unit/fonts.test.ts`; `tests/e2e/smoke.spec.ts::launches...::document.fonts...` (`Noto Sans JP`; Inter/JetBrains separate `@font-face` unit); licenses in `src/renderer/assets/fonts/` | e2e + unit | S1 added NotoSansJP WOFF2. Smoke checks Japanese 400 + 700. |
| §3.4 | Theme CSS variables; dark default | `tests/unit/no-hardcoded-colors.test.ts::scans src/renderer for color literals`; `tests/unit/theme.test.ts::loads a valid theme file...`; `tests/unit/theme-scope.test.ts`; `tests/unit/contrast.test.ts`; `src/renderer/theme/theme.css:::root` `color-scheme: dark`, `--p-base`, `--c-*`, `--sp-*`, `--font-*`; `tests/e2e/settings.spec.ts` (theme changes) | unit + partial E2E + **gap** | Add explicit `:root` variables + dark default E2E. |
| §3.5 | IME conversion: shortcuts do not fire while composing | `tests/unit/layout/m2.test.ts::normalizeCombo...` (not IME); `tests/unit/ui/dialog.test.ts::trap...ignores IME Enter...closes on Esc...`; `tests/unit/ui/dialog.test.ts::ignores IME Enter`; `tests/unit/ui/text-field.test.ts::ignores Enter/Escape during IME composition`; `tests/unit/ui/text-field.test.ts::stops shortcuts...`; `src/renderer/screen.ts::onKey` `if (e.isComposing) return`; `tests/unit/screen.test.ts` | unit + **gap E2E** | Unit dialog/text-field IME exists; Screen-level E2E `isComposing=true` (or keyCode 229) to add. |
| §3.6 | High DPI: no blur; CSS-pixel layout correct at devicePixelRatio=2 | `src/renderer/screen.ts::setRect` writes CSS `px`; CSS has no bitmap canvas; fonts are vector WOFF2; `tests/e2e/smoke.spec.ts`; no existing `force-device-scale-factor` test | **gap / possibly manual** | Add E2E launched with `--force-device-scale-factor=2`, assert `devicePixelRatio===2`, CSS-pixel rects, 1 CSS px probe, stable inline geometry. Raster screenshot pixel-for-pixel blur check not currently possible meaningfully; mark screenshot/manual if automated check is not reliable. |

## Required testing (§4)

| Req | Requirement | Coverage | Kind | Notes / status |
|---|---|---|---|---|
| §4.1 | Logic tests: original 16 + additions | `npm test`; `tests/unit/layout/*`; `tests/unit/layout/m2.test.ts`; original scenario `tests/unit/screen.test.ts`; current suite inventory (356 tests at inventory time) | unit | Green baseline. |
| §4.2 | Playwright + Electron: split/join/swap/resize/menus/header/fullscreen/extra window/save-restore/key operations | Existing `tests/e2e/*` + T09 additions in progress; `widgets`, `workspace-ui`, `windows`, `host`, `smoke`, `settings`, `storage`, `perf` | e2e | Final matrix + suite results follow. |
| §4.3 | `tsc --noEmit` + lint | `npm run typecheck`; `npm run lint`; CI `check` | check | Must run final. |

## Beyond v0.1.0 (§6) — already implemented / tested

These were listed out of scope in v0.1.0 but are later implemented. They are **not counted as gaps**
for this task; attribution is to the later UI-1/T12 work where tests exist.

| Requirement line | Covered by |
|---|---|
| Workspace deletion | `tests/e2e/workspace-ui.spec.ts::workspace tabs...::Delete asks for confirmation...`; `tests/unit/workspace-operations.test.ts::deleteWorkspace...`; UI-1. |
| Workspace reordering | `tests/e2e/workspace-ui.spec.ts::workspace tabs reorder by drag, Alt+Arrow and menus...`; `tests/unit/workspace-operations.test.ts::moveWorkspace...`; UI-1. |
| Settings dialog | `tests/e2e/settings.spec.ts::settings...`; `tests/e2e/storage.spec.ts`; `tests/unit/settings-*.test.ts`; T12. |
| Font settings UI | `tests/e2e/settings.spec.ts::settings...::UI size...`; `tests/unit/settings-apply.test.ts::font-family validation...`; `tests/unit/settings-apply.test.ts::writes fonts, size...`; T12. (Requirement wording says font settings; current T12 has UI font/size + monospace + family fields where implemented.) |
| Plugin loading | Not counted: no plugin runtime test in v0.1.0; hooks only per `docs/design-module-runtime.md`. |
| Keymap editing UI | Not counted: v0.1.0 keymap settings is read-only; user overrides are tested via `keymap.json`. |
| Light theme | Not counted. |
| Markdown/LaTeX editor, task editor, AI delegation, toolbar/sidebar areas | Not counted. |
