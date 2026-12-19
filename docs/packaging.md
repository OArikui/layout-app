# Packaging

Windows is the first supported package: a **portable `.exe`** and an **NSIS installer**, both built by
GitHub Actions. Linux AppImage configuration is kept disabled in `electron-builder.yml` for a later task (T14).

## Prerequisites

- Node.js `22.22.2` (`.nvmrc`; `package.json` requires `>=22.22.2`).
- Run packaging on Windows. Installers/portable exes are built on GitHub Actions; do not run the
  full build on the owner's PC.

## npm scripts

| Script | What it does |
|---|---|
| `npm run build` | Compile main, preload and renderer into `out/` (light). |
| `npm run pack` | Build, then `electron-builder --dir` into `release/win-unpacked/` (quick unpacked check). |
| `npm run dist:win` | Build, then create the portable exe and the NSIS installer in `release/`. Heavy; use CI. |
| `npm run dist` | Alias for `dist:win`. |

For a quick local sanity check, prefer:

```
npm run pack
release\win-unpacked\layout-app.exe
```

`npm run dist:win` produces:

```
release\layout-app-0.2.0-portable.exe
release\layout-app-0.2.0-setup.exe
```

The installer is an assisted NSIS installer (`oneClick: false`), so the user can choose the install
folder and the data folder (see below).

## What goes into the package

`electron-builder.yml` includes only:

- `out/` (electron-vite output, including bundled fonts and renderer assets)
- `package.json`
- `LICENSE` (the app's GPL-3.0-or-later text, byte-identical to the repo file)
- `THIRD_PARTY_NOTICES.md` (bundled font licenses)
- the app icon from `build/icon.ico`, embedded in the executable (electron-builder `buildResources`;
  not inside `app.asar`)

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
- installs the NSIS setup silently with `/S /DATADIR=<temp data> /D=<temp install>` and runs
  `tests/e2e/installed.spec.ts` against the installed exe. That test verifies the installer's
  `location.json`, `HostAPI.dataPath()` and that saved layouts/presets land in the chosen folder;
- uploads the portable exe (`layout-app-portable`) and installer (`layout-app-installer`) as
  artifacts (14 days);
- runs `node scripts/check-packaged-licenses.mjs` before the smoke tests: `LICENSE` and
  `THIRD_PARTY_NOTICES.md` must be in `app.asar`, the packaged `LICENSE` SHA-256 must match the repo
  file, and Electron's `LICENSE.electron.txt` / `LICENSES.chromium.html` must be present;
- uploads the Playwright report if a packaged smoke test fails;
- on tag pushes, attaches both exes to a **draft** GitHub Release.

To test the package job on a branch, push the branch and run the `ci` workflow manually
(`workflow_dispatch`). The artifact appears on the workflow run page.

## Cutting a release

**Full checklist + rollback: [docs/RELEASING.md](RELEASING.md).** Release procedure summary:

1. Bump `version` in `package.json` (and `package-lock.json`); merge that change to `main`.
2. Tag the merge commit `vX.Y.Z` and push the tag. For example:

   ```
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

On a `v*` tag, `package` first checks that the tag name without the leading `v` equals
`package.json` `version`, and fails with a clear message on mismatch. On `workflow_dispatch` this
check is skipped. CI runs `check` + `e2e`, then `package`. Download the portable exe/installer
from the artifacts or publish the draft release manually.

Re-running the package job on a branch with `workflow_dispatch` does not create a release; it only
uploads the artifacts.

## Where data lives

`location.json` is the fixed bootstrap file (ADR-0006). It is read synchronously before any data
access and is never moved by the storage settings:

- installed app: `%APPDATA%\layout-app\location.json`
  (`app.getPath('userData')/location.json`);
- portable app: `<folder containing the exe>\data\location.json`, when that folder is writable;
  otherwise `userData`.

Shape:

```json
{
  "version": 1,
  "base": "D:/layout-app-data",
  "overrides": { "logs": "E:/layout-app-logs" }
}
```

Base directory priority:

1. `LAYOUTAPP_DATA` (explicit override)
2. `--data-dir=<absolute path>` (explicit override)
3. `location.json` → `base`
4. `PORTABLE_EXECUTABLE_DIR/data` (portable exe only)
5. Electron `app.getPath('userData')`

`LAYOUTAPP_DATA` and `--data-dir` apply to the whole process, so `overrides` are ignored when either
is set. A corrupt or invalid `location.json` is ignored with one warning; the app starts with the
next priority. Paths must be absolute, writable and outside the installed application folder.
Network/removable drives are allowed with a warning. Missing folders are created.

Each category defaults to `<base>/<category>`:

| Category | Files |
|---|---|
| `layouts` | `layouts/layout.main.json`, `layouts/layout.win-*.json` |
| `presets` | `presets/preset.<name>.json` |
| `themes` | `themes/theme.<name>.json` |
| `keymap` | `keymap/keymap.json` |
| `settings` | `settings/settings.json` |
| `logs` | `logs/log.*.json` (reserved) |

Settings → Storage can change the base and each category, copy or move the existing files, open the
folder and restart. Moving copies first and writes `location.json` atomically; old files are deleted
only after the copy succeeds. Changes take effect after a restart.

> T13 note: data written by builds before T13 lives directly in the data folder (for example
> `layout.main.json`). v0.1.0 shipped after T13 with category folders; there is no automatic
> migration; the new layout is `layouts/layout.main.json`. Only pre-T13 *development checkouts*
> need to move old files manually.

For the portable exe, `PORTABLE_EXECUTABLE_DIR` is the folder containing the `.exe`. If the exe is in
a read-only location (for example `Program Files`), use the installer or set `LAYOUTAPP_DATA` to a
writable folder.

The packaged smoke test sets `LAYOUTAPP_DATA` to a temporary directory so CI never writes next to
the downloaded artifact.

## Installer data page and `/DATADIR`

The NSIS installer shows a **Data folder** page after the install-directory page
(`build/installer.nsh`). It writes `location.json` only when the chosen folder differs from the
default. Uninstall keeps the data folder and `location.json`.

The page, its Browse button/folder picker, the hint under the field and the uninstall confirmation
are localized in **English and Japanese** (`installerLanguages: [en_US, ja_JP]` in
`electron-builder.yml`; numeric `LangString` LCIDs in `build/installer.nsh`). NSIS selects the table
from the OS UI language and falls back to English; no language-selection dialog is shown. The hint
under the field and the uninstall confirmation both say that the data folder is kept on uninstall.
The Browse button is a real button: it works with the mouse and with keyboard activation (Tab to
focus, Space/Enter) because it is wired through `NSD_OnClick`, not a mouse-only click handler.

Silent install:

```
Setup.exe /S /DATADIR="D:\layout-app-data" /D=C:\path\to\layout-app
```

NSIS requires `/D=` to be the last argument, so `/DATADIR=` must come before it. The CI package job
uses exactly this form and then checks that the installed app reads and writes the chosen folder.
Silent install and silent uninstall (`/S`) are unchanged: no pages or message boxes are shown, and
the uninstaller still keeps the data folder.

## Unsigned executable

The portable exe and the installer are **not code signed**. Windows SmartScreen may show a warning on first run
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

## Bundled font sizes

The bundled Japanese font (`NotoSansJP`) is WOFF2 (full glyph coverage, no subsetting): the two
weights total about 4.4 MB, down from about 10.9 MB as TTF. See `docs/design-theme.md` section 6
for the repeatable conversion command. Further reduction would need glyph subsetting or on-demand
download of rarely used characters; that is tracked in `docs/open-questions.md`.
