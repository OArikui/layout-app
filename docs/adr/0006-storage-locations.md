# ADR-0006: Configurable storage locations

- Status: accepted (2026-12-03)
- Context: layouts, presets, themes, the keymap and settings all live in one data folder. Some
  users keep each kind on a different drive (projects on `D:`, logs on a scratch disk) and portable
  users want everything beside the exe. The folder must be chosen before the first read, yet a bad
  choice must never stop the app from starting.
- Decision:
  - **Categories.** Data names map to one of `layouts`, `presets`, `themes`, `keymap`, `settings`,
    `logs` (`src/shared/storage.ts`). A category defaults to `<base>/<category>`.
  - **Fixed bootstrap.** `location.json` is read synchronously before any data access. It lives at
    `app.getPath('userData')/location.json`, or at `<portableDir>/data/location.json` when the
    portable `data` folder exists and is writable. It never moves with the data it configures.
  - **Shape.** `{ "version": 1, "base"?: "<absolute path>", "overrides"?: { "<category>": "<absolute path>" } }`.
  - **Priority.** `LAYOUTAPP_DATA` > `--data-dir=<path>` > `location.base` >
    `PORTABLE_EXECUTABLE_DIR/data` > `userData`. Env/argv are explicit process-wide choices and
    disable per-category overrides.
  - **Failure handling.** A missing file is normal. Corrupt JSON, unknown versions and invalid
    values are ignored as a whole with one warning; the app falls back to the next priority and
    never crashes.
  - **Validation.** Paths must be absolute, free of NUL/illegal characters, writable (probe file)
    and outside the installed application folder. Network and removable paths are allowed with a
    warning. Renderer-supplied paths are only accepted through IPC after main validates them again.
  - **Change flow.** The storage controller copies (or moves) existing files first, then writes
    `location.json` atomically. Copy mode keeps the old files; move mode deletes them only after the
    new copy is verified. Existing destination files require an explicit overwrite confirmation.
    The new paths take effect on the next launch; the dialog offers “Restart now”.
  - **UI.** Settings → Storage edits the base and each category with own widgets, shows where each
    path came from (env/argv/location/portable/default), Browse/Open/Reset buttons and read-only
    fields when env/argv control the location. `BrowserHost` reports that storage is not
    configurable.
  - **Installer.** The NSIS assisted installer shows a “Data folder” page. Silent installs accept
    `/DATADIR=<absolute path>` before the final `/D=<install dir>`. `location.json` is written only
    when the chosen folder differs from the default. Uninstall keeps user data.
- Consequences:
  - File paths change for existing development data (for example `layout.main.json` becomes
    `layouts/layout.main.json`). v0.1.0 has no released users, so no automatic migration is added;
    the mapping is documented in `docs/packaging.md`.
  - `dataPath()` keeps returning the base folder so existing UI and tests still show one location.
  - Electron's own `sessionData` (cookies, cache, GPU cache) is not one of the categories and stays
    in `userData`. Moving it would need a separate setting and is out of scope for T13.
  - The storage dialog is implemented in T13 because the planned T12 dialog was not present in the
    repository; the storage section is ready to be merged into a future settings shell.
- Rejected: a single JSON settings file for paths (cannot be read before the data folder is known);
  putting `location.json` inside the configurable base (a bad base would hide the fix); silently
  overwriting destination files (data loss); deleting sources before copying (a failed copy would
  lose data).
