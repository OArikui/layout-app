# layout-app

A Blender-style desktop app: the screen is a freely splittable/joinable layout, and each area hosts an
**editor (window)** — later provided by plugins. First use case: task management and AI delegation.

- Stack: Electron + TypeScript (see [ADR-0001](docs/adr/0001-electron.md))
- Platforms: Windows first, Linux next
- Status: **pre-0.1.0** — design is done, implementation is being ported from a Tauri prototype
- License: not decided yet (all rights reserved until a LICENSE file is added)

## Documents
| | |
|---|---|
| [docs/requirements-v0.1.0.md](docs/requirements-v0.1.0.md) | What v0.1.0 must do (definition of done) |
| [docs/DESIGN.md](docs/DESIGN.md) | Architecture, operations, UI quality standard |
| [docs/adr/](docs/adr/) | Decision records (Electron, Blender policy, module runtime) |
| [docs/tasks/v0.1.0-tasks.md](docs/tasks/v0.1.0-tasks.md) | Ordered implementation tasks |
| [docs/design-module-runtime.md](docs/design-module-runtime.md) | Future: tray, local server, notifications, load control |
| [docs/blender-behavior.md](docs/blender-behavior.md) | Behavior spec for area operations |
| [docs/packaging.md](docs/packaging.md) | Portable/installer Windows builds, CI packaging and release steps |
| [AGENTS.md](AGENTS.md) | Rules for coding agents (opencode) |

## Development
Requires Node.js 22 LTS or newer (see `engines` in `package.json`).
```
npm install
npm run dev
npm run typecheck && npm run lint && npm run test
npm run test:e2e   # builds first, then runs Playwright against Electron
npm run pack       # unpacked build for a quick local check
npm run dist:win   # portable exe + NSIS installer (heavy; CI builds them on tags/manual runs)
```
Data (layouts, presets, themes, keymap, settings, logs) is stored under a configurable base folder.
The base is chosen from `LAYOUTAPP_DATA`, `--data-dir`, a `location.json` base, the portable exe's
`data/`, or the OS user-data folder, in that priority order. See [docs/packaging.md](docs/packaging.md)
for the category folders, installer data page and release details.

## Key bindings (defaults)
Ctrl+Space maximize · Ctrl+Alt+Space area fullscreen · F11 window fullscreen · Shift+F1..F4 switch editor ·
Ctrl+Alt+N area to new window · Ctrl+Alt+H / J header hide / flip · Ctrl+Shift+S layouts · Ctrl+Z / Ctrl+Shift+Z undo / redo.
Edge or header right-click: split / join / swap menu.

## Contributing workflow
Branch per task → PR with the template → review against the docs. See [AGENTS.md](AGENTS.md).
