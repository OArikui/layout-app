# Packaging

Windows is the first supported package: a single **portable `.exe`** built by GitHub Actions.
Linux AppImage configuration is kept disabled in `electron-builder.yml` for a later task.

## Prerequisites

- Node.js `22.22.2` (`.nvmrc`; `package.json` requires `>=22.22.2`).
- Run packaging on Windows. Installers/portable exes are built on GitHub Actions; do not run the
  full build on the owner's PC.

## npm scripts

| Script | What it does |
|---|---|
| `npm run build` | Compile main, preload and renderer into `out/` (light). |
| `npm run pack` | Build, then `electron-builder --dir` into `release/win-unpacked/` (quick unpacked check). |
| `npm run dist:win` | Build, then create `release/layout-app-<version>-portable.exe`. Heavy; use CI. |
| `npm run dist` | Alias for `dist:win`. |

For a quick local sanity check, prefer:

```
npm run pack
release\win-unpacked\layout-app.exe
```

The portable exe is produced by `npm run dist:win`:

```
release\layout-app-0.1.0-portable.exe
```

## What goes into the package

`electron-builder.yml` includes only:

- `out/` (electron-vite output, including bundled fonts and renderer assets)
- `package.json`
- the app icon under `build/`

Tests, docs, TypeScript sources and source maps are excluded. `asar` is enabled. There are no
runtime `node_modules` dependencies; all dev dependencies are excluded by electron-builder.

## CI

The `package` job in `.github/workflows/ci.yml`:

- runs on `workflow_dispatch` and on `v*` tag pushes;
- needs the `check` and `e2e` jobs to pass;
- runs `npm ci`, `npm run build`, `npm run dist:win`;
- launches the unpacked payload (`release/win-unpacked/layout-app.exe`) with Playwright
  (`tests/e2e/packaged.spec.ts`) and a temporary `LAYOUTAPP_DATA` directory. Playwright attaches to
  the Electron process, so it uses the unpacked build rather than the portable launcher wrapper;
- uploads the portable exe as the `layout-app-portable` artifact (14 days);
- uploads the Playwright report if the packaged smoke test fails;
- on tag pushes, attaches the exe to a **draft** GitHub Release.

To test the package job on a branch, push the branch and run the `ci` workflow manually
(`workflow_dispatch`). The artifact appears on the workflow run page.

## Cutting a release

1. Update `version` in `package.json` (and `package-lock.json`), commit.
2. Create and push a tag, for example:

   ```
   git tag v0.1.0
   git push origin v0.1.0
   ```

3. CI runs `check` + `e2e`, then `package`, uploads the artifact and creates a draft release.
4. Download the portable exe from the artifact or publish the draft release manually.

## Where data lives

Data directory priority (implemented in `src/main/data.ts`):

1. `LAYOUTAPP_DATA` (explicit override)
2. `PORTABLE_EXECUTABLE_DIR/data`
3. Electron `app.getPath('userData')`

For the portable exe, `PORTABLE_EXECUTABLE_DIR` is the folder containing the `.exe`, so layouts,
presets and `keymap.json` are stored in a `data` folder next to the exe. If the exe is in a
read-only location (for example `Program Files`), set `LAYOUTAPP_DATA` to a writable folder.

The packaged smoke test sets `LAYOUTAPP_DATA` to a temporary directory so CI never writes next to
the downloaded artifact.

## Unsigned executable

The portable exe is **not code signed**. Windows SmartScreen may show a warning on first run
("Windows protected your PC"); choose "More info" → "Run anyway" only if you trust the build.
No certificate or signing secret is configured in the repository. Code signing is tracked as an
open question in `docs/open-questions.md`.

## Replacing the icon

`build/icon.ico` is a simple placeholder generated from the app's own 2×2 area-layout mark.
`build/icon.png` is the same mark at 512×512 for future Linux packaging.

To replace it:

1. Provide your own icon assets. Do not use Blender icons or other third-party assets.
2. Windows: create `build/icon.ico` containing at least a 256×256 image (16/24/32/48/64/128/256
   are recommended).
3. Linux (later): replace `build/icon.png` with a 512×512 PNG.
4. Rebuild with `npm run dist:win` (CI).

## Linux (later)

`electron-builder.yml` contains a commented `linux: AppImage` block. Enabling it requires a Linux
CI job (or a matrix entry), a Linux smoke test, and an AppImage-specific artifact name. The data
directory priority already works on Linux; `PORTABLE_EXECUTABLE_DIR` is only set by the Windows
portable target.

## Known size follow-up

The bundled Japanese font (`NotoSansJP`) is currently TTF and accounts for roughly 11 MB of the
renderer assets. Converting it to WOFF2 is a known follow-up and is intentionally not part of this
packaging task.
