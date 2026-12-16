# AGENTS.md — instructions for coding agents (opencode)

Project: **layout-app** — a Blender-style desktop app. The screen is a freely splittable/joinable
layout of "areas"; each area hosts an "editor" (window) that plugins can add. Electron + TypeScript.
Target: v0.2.0 (see `CHANGELOG.md`; v0.1.0 requirements at `docs/requirements-v0.1.0.md`). Windows first, Linux later (do not break Linux).

Roles: the human owner decides scope. **Claude** does design and review (reads your PRs against the
docs). **You** implement. If something is ambiguous, follow "When unsure" below.

## Read first (in this order)
1. `docs/requirements-v0.1.0.md` — what "done" means for v0.1.0
2. `docs/DESIGN.md` — architecture, operations, UI quality standard
3. `docs/adr/` — decisions already made (do not reverse them without a new ADR)
4. `docs/tasks/v0.1.0-tasks.md` — the ordered task list. Work on one task at a time
5. `docs/blender-behavior.md` — behavior spec for area operations
6. `docs/design-module-runtime.md` — future module runtime (v0.1.0 only needs the hooks in section 6)
7. `reference/tauri-m2/` — previous prototype to port (read-only)

## Commands (created in task T01; keep them working)
```
npm run dev          # electron-vite dev
npm run build        # production build
npm run typecheck    # tsc --noEmit (all projects)
npm run lint         # eslint
npm run test         # vitest (unit + jsdom)
npm run test:e2e     # playwright (electron)
npm run dist         # electron-builder
```
Before every commit: `typecheck`, `lint`, `test` must pass. Before finishing a task that touches
UI/operations: `test:e2e` must pass too.

## Where to run what (local vs GitHub Actions)
Light work runs locally; heavy work runs on GitHub Actions. Do not run heavy jobs on the owner's PC.

| Local (fast, run freely) | GitHub Actions (heavy — do not run locally) |
|---|---|
| `npm run dev`, `typecheck`, `lint`, `test` (unit/jsdom) | `npm run dist` (electron-builder packaging, installers/portable exe/AppImage) |
| `npm run build` (compile only) | Linux build and Linux smoke E2E (xvfb) |
| A single targeted E2E: `npx playwright test <file>` | Full E2E suite across the matrix, performance/idle-CPU tests |
| | Release artifacts on tags (`v*`) or manual `workflow_dispatch` |

Push the branch and read the Actions result instead of building packages locally. If CI fails, fix and push again.

## Architecture rules
- Three layers: `src/main` (Node, Electron main), `src/preload` (contextBridge only), `src/renderer`
  (UI, sandboxed). Shared types in `src/shared`.
- **The renderer never imports `electron` or Node modules.** All host features go through `HostAPI`
  (`src/shared/host.ts`). A `BrowserHost` (localStorage) must keep working so the UI runs in a plain browser.
- `src/renderer/layout/` is **pure functions on an immutable binary tree** (no DOM, no globals).
  Any change there needs unit tests. Ratios are 0..1 normalized; ids are strings; operations return a new tree
  or `null` when invalid.
- Everything the user can do is a **command** (`commands.ts`) invoked via the keymap or menus. Do not bind
  keys directly in components.
- Electron security (mandatory): `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, CSP set,
  navigation and `window.open` denied. Validate every IPC argument in `src/main/ipc.ts`.
- Data files: atomic write (tmp + rename); names validated (no path separators, no `..`); never write outside the data dir.
- Data dir priority: `LAYOUTAPP_DATA` > `--data-dir` > `location.json` base > `PORTABLE_EXECUTABLE_DIR/data` > `app.getPath('userData')`; categories live in `<base>/<category>` (ADR-0006).

## UI quality rules (the product's quality bar — see DESIGN.md section 5)
- No native `<select>`, `<input type=...>` look, or OS dialogs for in-app UI. Use the project's own widgets (`src/renderer/ui/`).
- All colors/sizes come from CSS variables (design tokens). No hard-coded colors in components.
- Dragging must stay at 60 fps: do not rebuild DOM per mouse move; position with absolute/`transform`.
- Do not trigger shortcuts during IME composition (`event.isComposing`).
- Bundle fonts (no reliance on OS fonts). Both Japanese and English strings go through `i18n` — no literals in UI code.

## Code conventions
- TypeScript `strict`, no `any` (use `unknown` + narrowing), no non-null `!` without a comment, no default exports.
- Small modules, explicit types on exported functions. Prefer pure functions and data over classes, except the existing
  `Store`, `Screen`, `Keymap` shapes.
- Error handling: one editor failing must not crash the app (editors are mounted in try/catch).
- Comments explain *why*. UI strings and code comments may be Japanese or English; identifiers are English.
- New source files do not need per-file license headers; the repo-level `LICENSE` (GPL-3.0-or-later) applies.

## Blender policy (ADR-0002)
- **Never copy Blender source code, icons, or assets.** Read Blender's behavior only to write down the *rule* in
  `docs/blender-behavior.md` in your own words, then implement from that file.

## Testing
- Unit (vitest): layout operations, keymap, store parsing, presets. Keep the 16 existing reference tests passing after porting.
- jsdom scenario tests for screen operations (port `reference/tauri-m2/tests/smoke-jsdom.ts.txt`).
- E2E (Playwright + Electron): split/join/swap/resize, menus, header, fullscreen, extra window, save/restore, key operations.
- A bug fix needs a test that fails before the fix.
- Run everything: `npm run test:e2e`. Run one spec: `npx playwright test tests/e2e/smoke.spec.ts`.
  Run one test by title: `npx playwright test tests/e2e/smoke.spec.ts -g "title"`. `npm test` runs only unit tests.
- Full E2E builds first. To run Playwright against an already built app: `npx playwright test`.
  Repeat once per run with `npx playwright test --repeat-each=1`; flakes are reported by Playwright and must not be
  masked inside tests. `CI=1` enables one config-level retry; traces are retained for the first retry.
- Debug a saved trace: `npx playwright show-trace test-results/<test-name>/trace.zip`
  (or the trace path printed by Playwright). Failed CI runs upload `playwright-report` + `test-results`.
- Coverage audit: `docs/e2e-coverage.md`. Shared launch/cleanup/pointer helpers: `tests/e2e/helpers/`.

## Git workflow
- One branch per task: `task/T03-host-api`. Small commits, Conventional Commits (`feat:`, `fix:`, `test:`, `docs:`, `chore:`).
- Open a PR per task with the PR template filled in. Do not push directly to `main` after the initial commit.
- Update `CHANGELOG.md` and the relevant docs in the same PR when behavior or architecture changes.
- Do not add a dependency without stating why in the PR (prefer the platform and small libraries). No telemetry, no network calls at runtime.

## Definition of done (every task)
1. Acceptance criteria in the task are met. 2. typecheck/lint/test (and e2e if relevant) pass.
3. No new warnings. 4. Docs updated. 5. PR description lists what was verified and what was NOT.

## When unsure
- Prefer the most conservative option that keeps the architecture rules intact.
- Write the question and your assumption in `docs/open-questions.md` (append, dated) and keep going.
- Never change `docs/requirements-*.md`, `docs/DESIGN.md`, or ADRs yourself to make your code fit —
  propose the change in `docs/open-questions.md` instead.
- Be honest in PRs: state what you could not run or verify.
