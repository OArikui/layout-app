# ADR-0010: Module packs: pack registry, manifest, distribution and naming

- Status: accepted (2026-12-20, M1); implemented through M3c-5 for v0.3.0
  (loader, import/uninstall, consent, sandboxed iframe runtime, live
  revocation, storage, network, files; see implementation notes below);
  M4a-1 (secrets storage foundation), M4a-2 (secret injection into
  `network.fetch` plus `api.secrets.has`), M4b (per-module permission
  narrowing) and M4c (read-only user-chosen folders) are implemented
  for v0.4.0 (unreleased; see notes below)
- Context: the UI called a window feature an “editor / エディタ”. Extending the
  app means adding new window features, and they need a distributable unit that
  can group several features and carry metadata, settings and later services.
  M1 establishes the public vocabulary, the in-memory pack registry, the grouped
  module picker and a validated manifest format. **M1 does not load, install or
  execute third-party code.**

## Decision

### Vocabulary and naming

- A **module** (`モジュール`) is one window feature that can be placed in an area
  (Note, Clock, Info, Empty are built-in modules).
- A **module pack** (`モジュールパック`) is an installable bundle that groups one or
  more modules. The built-in modules belong to the reserved built-in pack
  `builtin` (`組み込み` / `Built-in`).
- All user-visible ja/en text uses module / モジュール. Existing internal names
  stay in M1 to keep the change reviewable and save formats compatible:
  `EditorDef` / `editors.ts` / `EditorContext`, `.editor-select`,
  `editor:<id>` keymap scopes, the `editors.<id>` settings namespace and
  `AreaNode.editor`. A follow-up rename list is tracked in
  `docs/open-questions.md`; persisted aliases must be handled when those names
  change.

### Registry and qualified ids (implemented in M1)

`src/renderer/editors.ts` keeps the module registry keyed by
`<packId>/<moduleId>` and adds pack metadata:

```ts
interface ModulePackDef {
  id: string;
  name: Record<'ja' | 'en', string>;
  version?: string;
  builtin?: boolean;
}
```

- `registerBuiltinEditors()` registers the built-in pack and its modules
  (`note`, `clock`, `info`, `empty`). Repeated calls are idempotent and must not
  drop test packs or modules registered through the test-only hook.
- `EditorDef.packId` is optional and defaults to `builtin`; `EditorDef.id` stays
  the local module id inside the pack.
- `listPacks()` returns the built-in pack first. `listEditorsByPack()` returns
  `{ pack, editors }` groups in that order (built-in modules first; a module whose
  pack was never registered still appears with a synthesized pack using its id
  as name). `registerPack`, `getPack` and `listEditorsByPack` are exported.
- Test-only hooks `registerModulePackForTests(pack, modules)` and
  `clearModulePacksForTests()` add/remove non-built-in registrations. They are
  not a plugin loader: no file or network access happens.
- Pure id helpers live in `src/renderer/module-id.ts`:
  - canonical internal id: `<packId>/<moduleId>`; legacy plain `note` means
    `builtin/note`;
  - **stored id** (layouts, dropdown values, keymap scope args, per-module
    settings keys): built-ins stay plain (`note`, `clock`) for backward
    compatibility; non-built-in modules keep `<packId>/<moduleId>`;
  - reading a layout normalizes `builtin/<id>` back to the plain id; saving
    writes plain ids for built-ins and qualified ids for other packs.
- Per-module settings remain under `editors.<stored id>` (built-in `clock`
  keeps `editors.clock`; an external module is
  `editors.acme.tools/scratchpad`). Settings categories keep
  `editor:<stored id>` so `editor:clock` and its E2E selectors are unchanged.
- Keymap shortcuts bind the stored id. Editor scopes remain
  `editor:<stored id>` (`editor:clock` for built-ins,
  `editor:acme.tools/scratchpad` for other packs). Existing keymap behavior and
  `Shift+F1…F4` are unchanged.

### Grouped module picker (implemented in M1)

- Setting `moduleGrouping` (`auto | flat | by-pack`, default `auto`) lives in
  Settings > Appearance. Effective behavior resolves `auto` to `by-pack` when
  more than one pack is registered and `flat` otherwise; `flat` and `by-pack`
  are explicit.
- `Dropdown` accepts optional groups. Grouped popups render non-selectable
  headers as `role="group"` containers named via `aria-labelledby`, using
  `div.ui-dropdown-group-label` for the heading (not an option). Options keep
  their flat `-opt-<i>` ids and `role="option"` markup.
- Arrow keys, Home/End and type-ahead only visit selectable options and skip
  group headers and disabled options. Long lists scroll inside the overlay
  (`overscroll-behavior: contain`), and group styling uses theme tokens only.
  Flat mode output is unchanged for existing dropdowns.
- The area header module picker (`.editor-select`) uses the grouped form. Any
  future “switch module” menu should reuse the same model; the area menu has no
  module-switch entries today.

### Pack ids and manifest

Pack ids are globally unique, lowercase ASCII `author.name` with at least one
dot: `^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$`, at most 64
characters. `builtin` is reserved and rejected in manifests. Module ids match
`^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$` and are at most 48 characters. Setting keys
match `[A-Za-z][A-Za-z0-9._-]*`. Versions are semantic versions
(`major.minor.patch` with optional prerelease/build).

The manifest file is `modulepack.json`. A leading UTF-8 BOM (U+FEFF) is
stripped before JSON parsing; a BOM anywhere else is still invalid. Its JSON
Schema is `docs/schema/modulepack.schema.json`; the pure validator
(`validateModulePack` / `parseModulePack` in `src/shared/modulepack.ts`, no DOM
or Node imports) returns `{ ok, manifest, errors }` where errors carry a dotted
`path`, a stable `code` and a message. M2 can reuse it in main before loading.
The schema and validator are kept in sync by a shared valid/invalid corpus test
(`tests/unit/modulepack.test.ts`, using `ajv`); rules JSON Schema cannot express
are listed explicitly as documented schema limitations there.

| Field | Required | Rules |
|---|---|---|
| `id` | yes | Pack id rules above; never `builtin`. |
| `name` | yes | `{ ja, en }`, both non-empty, at most 80 chars each. |
| `version` | yes | Semver of this pack release. |
| `apiVersion` | yes | Manifest API contract; currently exactly `1`. |
| `minAppVersion` | no | Semver minimum app version. |
| `description` | no | Non-empty string or `{ ja, en }`, at most 500 chars. |
| `author` / `license` | no | Non-empty strings, at most 120 / 80 chars. |
| `homepage` | no | `http:` or `https:` URL, at most 300 chars. |
| `modules` | yes | Non-empty array, at most 64 modules, unique module ids. |
| `modules[].id` | yes | Module id rules above. |
| `modules[].title` | yes | `{ ja, en }`, both non-empty, at most 80 chars each. |
| `modules[].entry` | yes | Safe pack-relative `.js` path checked per segment (see archive rules). |
| `modules[].shortcut` | no | Key combo using the app keymap syntax (`shift+f5`, `ctrl+alt+t`, `Shift+F5`, `Ctrl+,`, …; case-insensitive, symbol keys allowed); at most 80 chars; duplicate shortcuts within a pack are rejected after normalization. |
| `modules[].keymap` | no | Array of at most 64 `{ key, command }`; `key` is a key combo, `command` is a local command id (`[A-Za-z][A-Za-z0-9._-]*`). |
| `modules[].settings` | no | At most 32 T12 `SettingSection[]`: unique section ids, non-empty `fields` (at most 64), unique field keys, types `boolean \| enum \| string \| number \| font`, ja/en labels and descriptions, at most 64 `options`, defaults consistent with the type/range/enum options. |
| `assets` | no | Declared explicit list of regular files (no directories or globs), at most 256 entries. Each path is a safe pack-relative path (no absolute paths, `..`, backslashes, empty segments or leading/trailing whitespace) and cannot equal `modulepack.json` or a `modules[].entry` (case-insensitive; `asset-conflict`). Duplicate paths (including case-only differences) are rejected (`duplicate`). Assets may be targets of `integrity.files`. Added in M3a. |
| `permissions` | no | Declared-only array of at most 2 unique entries from `commands`, `settings`. Reserved capabilities `files` and `network` are rejected with `reserved-permission` until M3c; other values fail with `invalid-permission`. Nothing is granted or enforced. M3a replaced the provisional M1 vocabulary (`tray`, `notifications`, …); existing manifests using it must migrate. |
| `integrity` | no | `{ algorithm: 'sha256', files: Record<safe path, 64 lowercase hex> }` with at least one file. |

- Array limits (`modules`, `keymap`, `settings` sections/fields/options,
  `assets`, `permissions`) return `too-many` in the validator and carry matching
  `maxItems` in the JSON Schema.

- **Unknown fields are rejected at every level** (root, module, binding, setting
  section/field/option, integrity) so a manifest never carries behavior an older
  app would silently ignore. Additive future fields bump `apiVersion`.
- `entry` only declares where the module's renderer code will live; M1 never
  loads it. Missing localized text is reported per language, and all issues are
  collected instead of stopping at the first error.

### Distribution folder and `.lmpack` archive

- During development a pack is a folder containing `modulepack.json`, the
  declared entry files and assets:

  ```
  acme-tools/
    modulepack.json
    modules/
      scratchpad.js
      calendar.js
  ```

- A distributed pack is one zip archive with the `.lmpack` extension containing
  the same layout rooted at `modulepack.json`. M1 defines the format and rules
  but implements no archive reader or installer.
- Archive extraction (M2/M3) must enforce:
  - **Zip-slip and path safety:** reject absolute paths, drive letters, colons
    (including NTFS streams), backslashes, empty segments, `.` / `..`
    segments, trailing dots/spaces and NUL/control characters. Names are UTF-8.
    The safe-path check already exists in `src/shared/modulepack.ts`.
  - **No links or special entries:** reject symlinks, junctions, hard links,
    devices and directories outside the pack; only regular files and folders.
  - **Limits:** cap archive/entry count, per-file and total uncompressed size,
    compression ratio and manifest size before extraction. Reject duplicate or
    case-insensitively colliding names (Windows) and any file not referenced by
    the pack; M3a makes the `assets` list the explicit way to reference extra files.
  - **Verification:** validate `modulepack.json` and optional `integrity` hashes
    before any pack code can run. Extract into a fresh temporary directory under
    the `modulepacks` category and move it into place atomically only after
    validation. Never overwrite an installed pack without explicit user
    confirmation.

### Storage category, enable/disable and uninstall

- `modulepacks` is a storage category (`STORAGE_CATEGORIES` in
  `src/shared/storage.ts`), defaulting to `<base>/modulepacks`. The storage
  settings section lists it, and data names starting with `modulepack.` map to
  this category for future per-pack records. No module pack writer exists in M1.
- Planned install layout: `<base>/modulepacks/<packId>/` holds the validated
  unpacked folder. The built-in pack is not a folder and cannot be disabled or
  uninstalled.
- Module settings for installed modules use `editors.<packId>/<moduleId>`;
  built-in modules keep their plain keys. Settings live in `settings.json`, not
  inside the pack folder, so upgrading or disabling a pack does not erase user
  values.
- **Enable/disable (M2b):** a disabled pack keeps its files, modules and settings
  but its modules are hidden from pickers and its shortcuts/keymap scopes are
  inactive. Areas whose layout references a disabled module show the existing
  missing-module placeholder, and the layout keeps the qualified id so enabling
  the pack restores the module. State lives in a dedicated per-category file
  `<modulepacks>/modulepack.state.json` (`{ "version": 1, "disabled": [...] }`)
  rather than `settings.json`, so it follows the `modulepacks` storage location
  and disabling never edits pack folders or module settings. Changes take effect
  on the next launch (the Settings pane offers a reload); M2b does not hot-load
  code.
- **Uninstall (M2):** after confirmation, remove the pack folder and that pack's
  `editors.<packId>/...` entries. Layouts keep their qualified ids and show the
  missing-module placeholder; reinstalling the same pack/module ids restores
  them. Removing a pack requires restarting or reloading the renderer before its
  modules disappear; M1/M2 never hot-unload code from a running page.

### Versioning and compatibility

- `apiVersion` is the compatibility gate for the manifest contract; this app
  implements `1`. A pack with another `apiVersion` is rejected by validation
  with `unsupported-api` before install/load and the user sees an explanatory
  error.
- `version` identifies the pack release; `minAppVersion` lets an installer refuse
  a pack that needs a newer app. Both use semantic versions. M1 keeps one
  manifest `apiVersion` per pack (no version-range negotiation); future
  multi-version support would extend the manifest without breaking v1.
- Installing a newer pack replaces the old folder only after validation and
  explicit confirmation. There is no network update or repository in M1.

### Out of scope for M1 / open for M3

- No scanning of `plugins/` or `modulepacks/`, no renderer `import()`, no
  installer/extractor, no IPC additions, no module execution and no permission
  prompts or enforcement. The `permissions` vocabulary is a declaration schema
  only.
- Execution isolation (whether untrusted packs run in a sandbox, worker or
  isolated process; see ADR-0003 and `docs/design-module-runtime.md`) and the
  permission grant UX/enforcement model remain open for M3 and are tracked in
  `docs/open-questions.md`.

### Handoff to M2

- **Shortcut collision detection:** M1 only rejects duplicate `modules[].shortcut`
  values within one manifest (after lowercasing/alias normalization). M2 must
  detect collisions across all loaded packs and against the built-in/global
  keymap and `Shift+F1…F4` bindings, and define which binding wins or whether
  the later pack is rejected/disabled. Per-module `keymap` entries are scoped to
  `editor:<stored id>`, so their collisions are per scope, but the merged keymap
  must still report them deterministically.
- **`integrity.files` must be handled as a `Map` or null-prototype object:**
  file paths come from the manifest and may be names such as `__proto__`,
  `constructor` or `toString` (they are syntactically safe pack paths). Do not
  assign them into a plain `{}` or look them up through inherited properties;
  use `new Map(...)` or `Object.create(null)` and own-property checks to avoid
  prototype pollution and lookup bugs. The validator already iterates
  `Object.entries` for this reason.
- **`modulepack.json` size limit:** `parseModulePack` parses whatever text it is
  given and does not cap bytes. The M2 loader must enforce a maximum manifest
  size (and archive limits listed above) before reading/decompressing the whole
  file into memory, and report a clear error instead of parsing an unbounded
  document. Choose and document the concrete limit with the loader.
- Keep `docs/schema/modulepack.schema.json` and `validateModulePack` in sync;
  extend the shared ajv parity corpus when adding fields or limits.

### M2a 実装メモ (2026-12-22)

M2a adds the read-only loader and declaration-only placeholder UI. It never
imports, evaluates or executes pack code; `permissions` are still validated only.

**Main-process loader (`src/main/modulepacks.ts`, `scanModulePacks`):**

- Scans `<modulepacks category>/<packId>/` using the routed storage category path
  (`categoryDirs.modulepacks`, honoring data-dir priority and category overrides). A
  missing folder yields no packs. Uses async `fs/promises` + hash streams only (no sync
  filesystem calls at startup).
- Folder names are processed in lexicographic order. At most 64 pack folders are scanned;
  extras are ignored with a scan-level warning. Per pack: `lstat` rejects symlink/junction
  pack folders; a recursive walk rejects symlinks/junctions and special files anywhere in
  the pack (defensive caps: 1024 entries, nesting depth 16); the folder name must equal
  `manifest.id`; `modulepack.json` is inspected with `lstat`, capped at **256 KiB** before
  reading/parsing (UTF-8 BOM still allowed by `parseModulePack`), and validated with
  `validateModulePack`; every declared `module.entry` must be an existing regular file
  inside the pack; optional `integrity` entries are checked with sha256 (missing files and
  mismatches invalidate the pack). `integrity.files` is copied into a `Map`, so keys such
  as `__proto__` are own data and cannot pollute prototypes or be skipped.
- One invalid pack never blocks other packs or startup. Result per folder:
  `{ dirName, status: 'ok' | 'invalid', manifest?, errors: [{ path, code, message }], warnings: string[] }`.
  A valid `manifest` is returned only for `status: 'ok'` and never contains code or entry
  file contents.
- **Collision rules:** duplicate pack ids (and case-insensitively equal folder names) are
  resolved by keeping the lexicographically first valid folder; later folders are invalid
  with code `duplicate-pack`. Shortcut collisions are checked after normalization with the
  shared `normalizeCombo` against global/tab keymap defaults, built-in module shortcuts
  (`Shift+F1…F4`) and shortcuts accepted from earlier modules/packs. On a collision only
  that module's shortcut is removed from the effective manifest and a warning is attached;
  the pack stays `ok`. The renderer repeats the check defensively.
- **`modules[].keymap[]` is not registered in M2a.** It is still schema-validated, but its
  commands are module-local and must only be bound when M3 actually runs the module, so no
  scoped keymap entries or unknown-command warnings are produced yet.

**IPC / preload / renderer:**

- `HostAPI.listModulePacks(): Promise<ModulePackLoadResult[]>` maps to
  `IPC_CHANNELS.listModulePacks` (`host:modulepacks-list`). It takes no arguments (extra
  arguments are rejected), uses the existing sender check, and `BrowserHost` returns `[]`.
  Only validated manifests and diagnostics cross IPC; no file content or code is returned.
- `registerDeclarativePack(manifest)` in `src/renderer/editors.ts` registers pack metadata
  (`id`, `name`, `version`) and each module as `EditorDef` with its (post-collision)
  shortcut and converted `SettingSection[]` under `editors.<packId>/<moduleId>`. Its
  `create()` returns a declaration-only placeholder showing pack name, version, module id,
  description and the localized notice 「このモジュールのコード実行は未対応です(今後対応予定)」/
  “Code execution for this module is not supported yet (planned for a future release)”.
  Placeholder styling uses theme tokens only.
- Boot (`src/renderer/main.ts` → `modulepack-boot.ts`) awaits `listModulePacks()` after
  `registerBuiltinEditors()` and before keymap/screen construction, registering `ok` packs.
  A load failure (reject, malformed response or one pack failing to register) logs one
  warning per problem and continues with built-in modules. Startup scan timing is exposed
  on `html[data-modulepacks-ms]` for the E2E startup-impact check.
- Layouts that reference a module from a removed, invalid or not-yet-installed pack keep
  their stored qualified id and use the existing `editor.missing` placeholder (⚠ in the
  picker). Restoring the pack folder restores the module after restart.
- Out of scope for M2a (M2b/M2c/M3): enable/disable UI, import/uninstall/zip extraction,
  module settings management UI, code loading/execution, module-local keymap registration,
  sandboxing and permission grants/enforcement.

### M2b 実装メモ (2026-12-24)

M2b adds the Settings > モジュールパック pane and persisted enable/disable state. It
still never imports, evaluates or executes pack code; disabled is UI/registration state
only.

- **State file (`src/main/modulepack-state.ts`):** `<modulepacks category>/modulepack.state.json`
  with `{ "version": 1, "disabled": [packId, ...] }`. Writes are atomic (tmp + rename) and
  serialized with list/set operations in a controller queue. Corrupt JSON, wrong shape,
  unsupported version or unreadable state falls back to "all enabled" with one warning;
  the raw file is copied to `modulepack.state.bak.json` and the primary is left untouched
  until the next write (next write replaces it). Invalid/duplicate entries are sanitized
  (valid pack id, case-insensitive dedupe, max 64). `builtin` is never stored.
- **List result:** `listModulePacks()` now returns `{ packs: ModulePackLoadResult[], warnings: string[] }`
  (scan-level warnings separated). Each pack result has `enabled: boolean`; disabled packs
  are still scanned and listed with their validation status (an invalid disabled pack stays
  `status: 'invalid'`). Collision rules (duplicate folder/id, shortcut collisions) apply
  only to enabled packs, and disabled packs neither claim shortcuts nor have colliding
  shortcuts stripped. `modules[].keymap[]` remains unregistered until M3.
- **IPC:** new `setModulePackEnabled(packId, enabled)` -> `host:modulepacks-set-enabled`
  validates string + boolean, existing sender check. Result `{ ok: true }` or
  `{ ok: false, reason }` with `invalid-pack-id | builtin | unknown-pack | too-many | write-failed | unsupported`
  (`BrowserHost` returns `unsupported`). `unknown-pack` means the pack was not present as
  a valid `ok` scan on the current data path; invalid/missing packs cannot be toggled.
  Enabling beyond 64 disabled entries fails `too-many`. State is re-read/written through
  the same controller so concurrent window toggles serialize.
- **Renderer/boot:** boot reads the scan result, builds a catalog of listed pack ids and
  skips registration for `enabled: false` packs. Missing/disabled/invalid/layout-referenced
  modules keep saved ids and use `editor.missing` with a localized reason (disabled/
  invalid/generic) while the picker shows ⚠. Reload re-fetches and re-registers without
  erasing registry entries (registry is append-only for the page).
- **Settings UI (`src/renderer/settings/modulepacks-section.ts`):** built-in pack first,
  then each scanned pack with status/errors/warnings, enabled toggle (disabled for
  built-in/invalid), restart notice + reload button after a successful change. Toggle
  failures revert the checkbox and show an inline error; the state file is the single
  source of truth. Empty state and open-folder action included; all strings ja/en and
  theme-token styles only. `html[data-modulepacks-ms]` is only set under E2E launch
  (`e2e=1`), `html[data-modulepacks-ok]` remains diagnostic.
- Out of scope for M2b: install/uninstall/zip extraction (M2c), import/rename UI, module
  settings management UI, code loading/execution, module-local keymap registration,
  sandboxing and permission enforcement (M3).

### M2c 実装メモ (2026-12-24)

M2c adds import (folder or `.lmpack` zip) and uninstall without importing, evaluating or
executing pack code. Downloads, drag-and-drop, file associations, repositories, signatures
and permission enforcement remain out of scope; `yauzl@3.4.0` (MIT) and its `pend` dependency
(MIT) are listed in `THIRD_PARTY_NOTICES.md`.

- **Installer (`src/main/modulepack-import.ts`):** main owns all file selection and
  filesystem work. A folder or archive is validated into a staging folder
  `<modulepacks>/.staging-<random>/<packId>/` (hidden from the scanner), then the renderer
  receives only metadata + a single-use opaque token (10 minute TTL, main memory, at most
  4 pending; further prepares fail with `too-many-pending` rather than evicting a token a
  confirmation dialog may still hold). Confirm revalidates the staged pack with the loader
  rules and compares the existing pack's manifest version against the version read at
  prepare time (both read the manifest directly, so an invalid existing pack such as one
  with a missing entry can still be replaced and still triggers the downgrade warning);
  a folder appearing, vanishing or changing version since prepare rejects with
  `target-changed`. Cancel/expiry deletes staging. The import IPC channels are `host:modulepacks-import-prepare`,
  `host:modulepacks-import-confirm`, `host:modulepacks-import-cancel` and
  `host:modulepacks-uninstall`; sender checks and argument validation remain in
  `src/main/ipc.ts`, and folder/archive paths never cross IPC.
- **Archive/input validation:** `.lmpack` is a zip read with `yauzl`; only stored/deflated
  regular files are accepted. Limits: 64 MiB archive, 32 MiB per file, 128 MiB total
  uncompressed, 1024 entries, depth 16, compression ratio 100, manifest 256 KiB. Rejects
  encrypted/symlink/special entries, absolute or traversal paths, backslashes/drive paths,
  duplicate or case-colliding names, file/folder conflicts, missing manifests and nested
  folders that cannot be auto-unwrapped, unreferenced files, invalid UTF-8/manifest, and
  integrity/CRC/size mismatches. A single top-level folder with `modulepack.json` directly
  inside is stripped (with or without its directory entry) before the same limits and
  path/name/duplicate checks; deeper or multi-root nesting stays `nested-root-folder`. Entry
  names are UTF-8: ASCII names are accepted with or without the zip UTF-8 flag, but a
  non-ASCII name must carry the flag (general purpose bit 11) or it is rejected as
  `invalid-encoding` instead of being decoded as CP437. Pack-relative paths also reject
  Windows reserved device names (`CON`, `AUX`, `COM1`, ...) and segments over 255 UTF-8
  bytes. Folder import applies the same validation and file limits. Staging revalidation
  catches changes before commit (`staging-changed`); a changed/removed same-id target
  rejects with `target-changed`.
- **Commit/rollback:** same-id replacement moves the existing folder to a hidden backup
  (`.backup-r-<packId>-<random>`), renames staging into place, and rolls back the backup if
  the rename fails. The existing enabled/disabled state is preserved for replacement; a
  fresh install renames staging into place first and only then removes any stale disabled
  entry, rolling the folder back if that state write fails, so a failed install never
  silently enables a pack. Uninstall only removes a validated non-builtin folder inside the
  modulepacks category (invalid packs included), rejects symlink/junction/outside paths,
  renames the folder to `.backup-u-<packId>-<random>`, removes the pack's disabled state
  (restoring the folder if that write fails), and then deletes the backup; a backup
  deletion failure still counts as uninstalled, leaving a hidden leftover for startup
  cleanup. The installer and the state controller share one queue (wired in
  `src/main/index.ts`), so import/uninstall serialize against toggles and list scans; the
  settings pane also disables toggles/reload/import/uninstall while one runs.
- **Startup cleanup:** before the first scan, `.staging-*` leftovers are deleted. A
  replacement backup (`.backup-r-*`, or a legacy `.backup-<random>` identified by the
  manifest inside it) is restored when its pack folder is missing and deleted when the
  folder is present. An uninstall backup (`.backup-u-*`) is always deleted, never
  restored: the uninstall had already committed when it was created.
- **Renderer:** Settings > モジュールパック has import archive/folder and uninstall actions.
  Import opens the existing project confirm widget (no native dialog) with name/version/
  author/ID/module count, replacement and downgrade warnings; uninstall asks for
  confirmation. Errors are localized by reason; a successful change shows the restart
  notice and reload action. On uninstall, `SettingsStore.removeModulePackEntries(packId)`
  atomically removes all `editors.<packId>/...` namespaces (case-insensitive prefix) and
  saves. BrowserHost returns `unsupported`; restart is required before imported code can
  appear. No renderer path/content access or pack code execution is added.
- **Test hook:** `LAYOUTAPP_E2E_MODULEPACK_IMPORT` is honored only when main was launched in
  E2E mode (`e2e=1`); normal production launches ignore it.

### M3a 実装メモ (2027-01-01)

M3a adds the manifest declarations `assets` and `permissions` and threads them through validation,
the schema, loader, importer and Settings UI. No pack code is imported, evaluated or executed, no
`keymap[]` entry is registered (M3b), and no file/network permission API exists (M3c).

- **Manifest validator (`src/shared/modulepack.ts`) and JSON Schema:**
  - `assets?: string[]` (max 256, additive field; **no `apiVersion` bump**). Every entry must pass
    `isSafePackPath`, have no leading/trailing whitespace and contain no glob characters
    (`* ? [ ] { }`). Directories and globs are not allowed: each file is listed explicitly. Exact
    and case-only duplicates fail with `duplicate`; conflicts (case-insensitive) with
    `modulepack.json` or any `modules[].entry` fail with `asset-conflict`. Assets may be listed in
    `integrity.files` so their hashes are verified by the existing integrity rules. `assets`
    paths are checked with `invalid-path` for unsafe paths.
  - `permissions?: string[]` (max 2, unique). Accepted values are `commands` and `settings`.
    `files` and `network` are reserved and rejected with `reserved-permission`; other values
    fail with `invalid-permission`.
  - Omitting either field is equivalent to an empty array; existing manifests without them stay
    valid (except manifests using the provisional M1 permission vocabulary, which M3a replaces).
  - JSON Schema parity is covered by the shared ajv corpus; cross-field rules JSON Schema cannot
    express (case-insensitive asset duplicates, conflicts with manifest/entries) are listed in
    `SCHEMA_LIMITATIONS` in `tests/unit/modulepack.test.ts`.
- **Loader (`src/main/modulepacks.ts`):** each asset is checked with `lstat` (symlinks rejected),
  must be an existing regular file inside the pack, respects `MAX_MODULE_PACK_FILE_BYTES` per file
  and the total uncompressed size limit, and participates in optional `integrity` hash checks.
  Missing assets fail the pack as invalid with `missing-asset`; oversized assets use
  `asset-too-large` / `assets-too-large`. `ModulePackLoadResult` adds metadata only:
  `permissions: PackPermission[]` and `assetCount: number` (paths and content are never returned;
  invalid packs return `[]` / `0`).
- **Importer (`src/main/modulepack-import.ts`):** `assets` joins the referenced-file allow-list
  for both archive extraction and folder copy, so undeclared files still fail with
  `unreferenced-file`, and existing entry/size/ratio/depth limits apply unchanged. Missing
  declared assets use the dedicated `missing-asset` import reason (`asset-too-large` maps to
  `file-too-large`, `assets-too-large` to `total-too-large`). `ModulePackImportSummary` adds
  `permissions` so the confirmation dialog can show them.
- **Settings UI / i18n:** each pack row shows declared permissions (or a none label) and only the
  asset count; the import confirmation dialog adds a permissions row. ja/en strings and error
  messages added. The existing “execution not supported yet” notice is unchanged.
- **Design decisions / open points:** permissions are currently pack-level; whether they should
  become per-module is tracked in `docs/open-questions.md`. Assets intentionally have no extension
  allow-list yet (also tracked there). The prompt's conflict list mentioned integrity-declared
  files, but since assets may be integrity targets, assets in `integrity.files` are allowed and
  verified rather than rejected as conflicts.
- **Next (M3b/M3c):** M3b runs modules in a sandboxed iframe (without `allow-same-origin`) and
  registers `keymap[]` only once commands have a receiver. M3c adds file/network APIs and activates
  the reserved `files` / `network` permissions. No execution or permission enforcement happens in
  M3a.

### M3b-1 実装メモ (2027-01-01)

M3b-1 adds execution consent, the `lmpack://` delivery protocol and the asset extension
allow-list. **No pack code is imported, evaluated or executed, and no iframe is created**;
running modules in a sandboxed iframe is M3b-2. `keymap[]` registration also stays M3b-2.

- **Asset extension allow-list:** `assets` entries must end in a lowercase extension from the
  single shared table `MODULE_PACK_ASSET_MIME_TYPES` (`src/shared/modulepack.ts`):
  png/jpg/jpeg/gif/webp/avif/svg/ico, woff/woff2/ttf/otf, json/txt/md/csv/css, js/mjs.
  Uppercase extensions, `html`/`htm`/`wasm` and extension-less files fail validation with the
  new error code `unsupported-asset-type` (ja/en messages added). The JSON Schema `assetPath`
  carries the same list and the ajv parity corpus covers it; the importer rejects through the
  validator. The protocol (below) serves exactly this table's fixed MIME types.
- **Loader fixes (M3a review):** an asset that already failed (missing, symlink, oversized,
  total-size) is skipped by the integrity hash check instead of being hashed anyway. Entry and
  asset paths are verified segment by segment against the on-disk letter case (`readdir`
  comparison); a case-only mismatch is `missing-entry` / `missing-asset` with a message naming
  the case mismatch, which matters on case-insensitive filesystems.
- **Execution consent (grants):** main owns `modulepack.grants.json` in the `modulepacks`
  category: `{version:1, grants:{<packId>:{permissions, version, grantedAt}}}` (max 64 grants).
  Parsing is strict — any malformed entry, unknown field or unsupported version makes the whole
  file corrupt: every pack is treated as unconsented, the raw text is preserved as
  `modulepack.grants.bak.json`, and one warning is reported (same pattern as
  `modulepack.state`). All grant writes go through the shared module-pack queue.
  - The pure predicate in `src/shared/modulepack-consent.ts`: a pack may run only when it is
    valid, enabled, and a grant exists covering the declared permissions
    (declared ⊆ granted; a grant is required even when no permissions are declared) **for the
    exact manifest version** (`grant.version === manifest.version`). Swapping in a different
    build of the same pack id therefore needs fresh consent; import confirmation re-records
    the grant at the new version, so the import flow is unchanged. (Binding to a manifest
    hash was rejected: it would make pack development iteration heavy and still could not
    detect entry changes.)
    `listModulePacks()` results carry metadata `consent: 'granted' | 'required'`; consent
    reflects the recorded grant, so a disabled pack can still show granted (displayed as
    “許可済み(無効)” / “Granted (disabled)”) and be revoked. Raw scan results carry a
    provisional `'required'`; only the controller fills in the real value.
  - Stale-grant cleanup: each `list()` scan (inside the shared queue) deletes grants whose
    pack folder no longer exists — hand-deleted folders and crashes mid-uninstall included —
    so a later hand-placed pack cannot inherit consent. Cleanup is skipped when the grants
    file is corrupt/unreadable or the scan was truncated (pack-cap or unreadable-folder
    warning), and invalid packs count as present by folder name, so an unscanned or broken
    pack never loses its grant.
  - IPC `setModulePackConsent(packId, granted)` accepts exactly two arguments. The renderer
    cannot pass a permission list; main derives permissions and version from its own scan of
    the manifest. `builtin`, invalid and unknown packs are rejected; sender/argument validation
    matches the existing IPC handlers.
  - Import confirmation is consent: a successful confirm records a grant for the declared
    permissions (replacement updates it to the new manifest), and uninstall removes the grant
    inside the same exclusive section. Rollback restores the exact previous grant snapshot
    (including absence), so a failed import/uninstall never invents or drops consent; a
    failed snapshot restore is logged with `console.warn` (stale-grant cleanup on the next
    scan removes any leftover).
    Hand-placed folder packs stay unconsented until allowed in Settings.
  - Settings > Module packs shows consent state per pack with “Allow execution…” (confirmation
    dialog listing the permissions and stating the pack's code will run) and “Revoke
    execution”, ja/en. The import confirmation now states that importing records permission to
    run the pack's code and highlights newly added permissions on replacement. Changes take
    effect after restart (existing restart banner).
- **`lmpack://` protocol (delivery only, nothing uses it yet):**
  `src/main/modulepack-protocol.ts` registers the scheme as privileged
  (standard, secure, supportFetchAPI) before `app.ready` and handles requests with
  `protocol.handle`. Pack ids are already lowercase dotted host-safe names, so the host is the
  packId as-is. The registry is a startup snapshot of valid + enabled + consented packs;
  consent/enable changes apply on the next launch.
  - Shell: `lmpack://<packId>/?module=<moduleId>` returns an empty HTML frame (the SDK is
    embedded in M3b-2) with a per-response nonce CSP:
    `default-src 'none'; script-src 'nonce-<N>' lmpack://<host>; style-src 'nonce-<N>' lmpack://<host>; style-src-attr 'unsafe-inline'; img-src lmpack://<host> data:; font-src lmpack://<host>; connect-src 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'`
    (no `unsafe-eval`). CSP construction is a pure, tested function.
  - Assets: only declared files (`modules[].entry` and `assets`) of registered packs are
    served, resolved by exact case-sensitive map lookup; anything else is 404. Decoded `..`,
    backslashes, `%2f`/`%5c`, NUL/control characters and double encoding are rejected; only
    GET/HEAD. Every request re-checks the file with `lstat` (symlink rejection, regular file,
    per-file size cap, exact on-disk case per segment, realpath containment).
  - Headers: fixed `Content-Type` from the allow-list table, `X-Content-Type-Options: nosniff`,
    `Cache-Control: no-store`, `Access-Control-Allow-Origin: *`.
  - The host window CSP gains only `frame-src lmpack:`. Top-level navigation and new windows
    stay denied for every scheme (existing `will-navigate` / window-open handlers), and
    subframes get no preload (`nodeIntegrationInSubFrames: false`, `contextIsolation: true`,
    `sandbox: true`).
- **Next:** M3b-2 creates the sandboxed iframe (no `allow-same-origin`), embeds the SDK in the
  shell, opens the MessageChannel v1 API (UI / commands / settings only) and registers
  `keymap[]`. M3c adds file/network APIs and activates the reserved permissions.

### M3b-2 実装メモ (2027-01-01)

M3b-2 runs consented packs in a sandboxed iframe and registers `keymap[]`.
API reference: `docs/module-api.md` / `docs/module-api.d.ts`.

- **Registration:** only valid + enabled + consented packs (consent metadata from
  M3b-1, version-bound) register real editors; unconsented packs keep the
  declarative placeholder, now stating that execution consent is required.
  Disabled/invalid packs stay unregistered as before.
- **Iframe:** one per area instance, `sandbox="allow-scripts"` only (opaque
  origin; no same-origin/forms/popups/modals/downloads/top-navigation),
  `allow=""`, `referrerpolicy="no-referrer"`, `src=lmpack://<packId>/?module=<id>`.
  Dispose on area close/module switch, `lifecycle.visible` on hide/show.
  The shell embeds nonce'd base CSS (theme-token fallbacks; live tokens arrive
  via the bridge as `--lm-*`) and the SDK source
  (`src/main/modulepack-sdk.js`, embedded with Vite `?raw`; no new dependency,
  no build-config change beyond a `*.js?raw` type declaration).
- **SDK:** accepts `lm:init` from the parent window exactly once (source
  identity check; the origin is opaque), imports the entry, calls
  `activate(api)`, optional `deactivate()`. `api` is
  `{packId, moduleId, lang, root, theme, assetUrl, commands, settings, log,
  onThemeChange, onLangChange, onVisibilityChange, onDispose}`; nothing is
  exposed globally. Relative imports of declared `.js`/`.mjs` assets work;
  bundling is optional. Unhandled, non-IME-composing keydowns are forwarded to
  the host (plain keys while typing in the module are not).
- **Bridge v1:** `{v:1, id, kind, method, params?, result?, error?}` over a
  transferred MessagePort; window messages after init are ignored. Iframe ->
  host requests: `commands.register/unregister` (permission `commands`),
  `settings.get` (own module values only, read-only, permission `settings`),
  `log.write` (no permission, level + 1024-char cap). Host -> iframe events:
  `command.invoke`, `settings.changed`, `lifecycle.visible`,
  `lifecycle.dispose`, `theme.changed`, `lang.changed`, plus module ->
  host `lifecycle.ready` / `lifecycle.error` / `input.keydown` events and the
  watchdog `lifecycle.ping` request. Error codes: `bad-request`,
  `unknown-method`, `invalid-params`, `permission-denied`, `rate-limited`,
  `timeout`, `disposed`, `internal`. Host validation is strict (shape, unknown
  fields, string/array/depth bounds); 200 msg/s rate limit, flooding beyond
  1000 msg/s disconnects with a placeholder; 10 s request timeout; watchdog
  ping every 5 s, unresponsive overlay (reload/disable) after 15 s or when
  `ready` never arrives. Pure host logic lives in
  `src/renderer/modulepack-bridge.ts` + `src/shared/modulepack-bridge.ts`.
- **Keymap:** manifest entries register as host commands
  `module:<storedId>:<command>` in scope `editor:<storedId>`. Invoking a
  command the module has not registered warns and does nothing. Keys already
  bound globally (global/tabs defaults, module-switch shortcuts, earlier pack
  shortcuts) or duplicated in the module are disabled individually and shown
  in Settings > Module packs diagnostics. User `keymap.json` global overrides
  now win over editor-scope defaults (including pack keymaps).
- **Cross-pack isolation:** measured in E2E that CSP host-source matching does
  not pin the custom scheme to one host (a dynamic import of another pack's
  entry succeeded under `script-src lmpack://<own-host>`), and opaque-origin
  subresource requests carry no Referer/Origin to check. Asset URLs therefore
  carry a per-launch per-pack capability token
  (`lmpack://<host>/<token>/<path>`, 128-bit random, embedded in the shell;
  `api.assetUrl()` builds them, relative imports inherit the token prefix).
  Requests without the pack's own token are 404; a Referer from another pack
  is 403 when present. The scheme is registered with `corsEnabled` so module
  imports from the opaque origin succeed under the shell CSP (inline scripts
  and fetch stay blocked by the nonce CSP / `connect-src 'none'`, verified in
  E2E). Windows use the default session (no partition), matching
  `protocol.handle` registration.
- **Isolation probe:** `tests/e2e/modulepack-probe.spec.ts` (`@probe`, skipped
  unless `LAYOUTAPP_PROBE=1`) runs an infinite-loop module and measures host
  responsiveness; results are recorded in `docs/open-questions.md`. If the
  host freezes on some platform, that is the justification for stronger
  isolation; it is not fixed inside M3b-2.
- **Review hardening (PR #39):** forwarded keys are untrusted input — pack
  code can forge bridge messages (e.g. by patching
  `MessagePort.prototype.postMessage`), so `input.keydown` is contained:
  accepted only after `lifecycle.ready`, only Ctrl/Alt/Meta chords or
  F1-F24, at most 20/s; the re-dispatched event is marked
  (`isForwardedModuleKeyEvent`) and the Screen handler pins it to the
  sending module's own area (never the hovered area), resolving only that
  module's keymap plus the `FORWARDED_KEY_COMMANDS` allowlist (maximize,
  area/window fullscreen, module switch, header toggle/flip, area/context
  menu, settings, layout dialog). Split/join/swap, area-to-window,
  undo/redo, workspace switching, theme/UI-size, tab commands and quit are
  excluded — those keys do nothing while a module iframe has focus, even
  for real key presses (accepted trade-off). Also: iframe `load` is
  `{once:true}` (reload/navigation cannot re-initialize the bridge); the
  SDK no longer accepts `data:` entries; the protocol additionally gates on
  `Sec-Fetch-Dest` (shell only as `iframe`, assets never as
  document/iframe/frame; measured absent on Electron custom-scheme
  requests, so missing is allowed and only a mismatching value is refused)
  as token-independent defense, with the Referer
  check kept as auxiliary; flood detection runs before message parsing;
  the unresponsive overlay shows once and clears on pong; `deactivate` is
  documented as best-effort.
- **Next:** M3c candidates are file/network APIs with the reserved
  permissions, per-module dedicated storage, and stronger isolation if the
  probe demands it.

### M3c-1 実装メモ (2027-01-01)

M3c-1 makes removal live: revoking consent, disabling, uninstalling, or
replacing a pack stops its running modules immediately, in every window,
and stops `lmpack://` serving for it. Granting consent, enabling, and
fresh imports still apply on the next launch (module registration happens
at boot). This is the prerequisite for side-effecting capabilities
(storage/files/network): they must be usable only while granted.

- **Registry:** `ModulePackRegistry` gained `has(packId)` / `revoke(packId)`.
  It still starts as the startup snapshot; there is deliberately no live
  re-add. After `revoke`, shell and asset requests for the pack are 404.
- **Trigger points:** the state controller and installer take an `onUnload`
  callback invoked inside the shared queue only after the change has been
  persisted/committed (`disabled` / `revoked` from the controller,
  `replaced` / `uninstalled` from the installer). Failed writes and
  rollbacks never unload. Main wires it to `registry.revoke` plus a
  broadcast to all windows (`host:modulepacks-unload`, validated in the
  preload; `HostAPI.onModulePackUnload`, no-op in BrowserHost).
- **Renderer:** the runtime keeps a packId -> live-instance registry.
  `unloadPack` tears down bridge/port/timers/iframe and shows a
  reason-specific restart placeholder (ja/en, no reload button — restart
  applies the new state). The window that made the change takes the same
  broadcast path as every other window, so nothing double-handles. Saved
  layout module ids are untouched.
- **Current permissions:** the controller caches the latest grants it read
  or wrote and exposes `currentGrantedPermissions(packId)` (synchronous,
  queue-free, empty after revoke) for future main-side capability checks.
  Renderer-supplied permissions are never trusted.
- **Settings UI:** the restart notice distinguishes "running modules were
  stopped; restart to enable again" (revoke/disable/uninstall/replace)
  from "restart to apply" (grant/enable/fresh import).
- **Next:** M3c-2 per-module dedicated storage (permission `storage`),
  then files (user-picked opaque handles) and network (main-proxied,
  declared-host allowlist). Per-module permission granularity stays
  deferred until a concrete need appears.

### M3c-2 実装メモ (2027-01-01)

M3c-2 adds per-module private storage behind the new `storage` permission
(declared in `permissions`, granted through the same execution consent;
existing grants without it require re-consent because declared must be a
subset of granted). `files` / `network` stay reserved.

- **Served-this-launch visibility (M3c-1 review point 2):** the main list
  result carries `servedThisLaunch` (`registry.has(packId)`). Renderer boot
  executes only executable packs that are also served; a valid + enabled +
  consented pack that is not served (re-granted / re-enabled / replaced
  after launch) gets a restart placeholder in every window instead of an
  iframe that would 404.
- **Storage file:** one routed data file per pack,
  `modulepack.data.<packId>` (`{version:1, modules:{<moduleId>:{<key>:<JSON
  value>}}}`). Pack ids (max 64 chars, `[a-z0-9.-]`) keep the data name
  valid. Writes are debounced 500 ms, atomic through the data store,
  flushed on quit, and serialized on the shared module-pack queue. A
  corrupt file is backed up to `.bak`, treated as empty, and warned once
  (same style as `modulepack.state`); the primary is overwritten only
  when the pack writes new data.
- **Limits:** key max 128 chars (command-id charset), one value max
  256 KiB serialized, 512 keys per module, 5 MiB per pack (sum of
  serialized value bytes; file formatting overhead excluded). Excess is
  rejected with `quota-exceeded` and never corrupts existing data.
  `set` resolves once applied in memory; a disk write failure warns and
  keeps the entry dirty for the next write/flush.
- **Permission check in main:** IPC carries packId/moduleId only. Main
  requires the pack to still be served this launch (registry) and
  `currentGrantedPermissions` to include `storage`, so revoke/disable/
  uninstall/replace cut storage access immediately (operations queued
  before the change linearize before it). Renderer-supplied permissions
  are never trusted. Bridge methods `storage.get/set/remove/keys` and SDK
  `api.storage.*` (Promise) validate shape/key/JSON-safety at the bridge,
  in the renderer core, at IPC, and again in main.
- **Lifecycle:** settings shows usage bytes and a confirmed "delete data"
  button for storage-declaring packs (user action, no consent needed; a
  still-running module can recreate data on its next `set`). Uninstall
  deletes the data file (confirmation text says so) with snapshot
  rollback matching the grant handling; replace/disable/revoke keep data.
- **Review fixes:** quit is gated on the storage flush
  (`createQuitFlushGate` in `window-logic.ts`): the first `before-quit`
  with debounced writes pending is held (max 2.5 s, inside the 3 s hard
  exit) until the flush settles, then the quit is re-issued — this covers
  windowless quits where no renderer flush barrier runs. The pack quota
  uses a running total with per-key byte cache, updated by delta on
  set/remove/load, so a `set` never re-serializes every value. A
  non-ENOENT read failure fails the operation (`internal`) without
  caching an empty entry, so an unreadable file is never overwritten by
  the next `set`; the next operation retries. Settings usage shows
  serialized value bytes against the 5 MiB quota (same basis).
- **Next:** files (user-picked opaque handles), then network
  (main-proxied, declared-host allowlist). Per-module permission
  granularity stays deferred.

### M3c-3 実装メモ (2027-01-01)

M3c-3 adds the `network` permission as a declaration and consent model
only: no traffic, no bridge method, no SDK API. `files` stays reserved.
The manifest gains `network?: { hosts: string[] }`, required exactly when
`network` is declared (1-8 exact lowercase ASCII host names; no wildcard,
port, scheme, path, IP literal, `localhost`, or `.local` / `.localhost` /
`.internal` suffix; uppercase is rejected, not normalized).

- **Hosts are recorded in the grant, not read from the manifest at use
  time.** `ModulePackGrant` gains `hosts?: string[]` (sorted, unique;
  grants file stays version 1, existing files without `hosts` stay valid).
  Strict parse: `hosts` is allowed exactly when `permissions` includes
  `network`; a network grant without hosts is corrupt (existing style).
  Rationale: a hand-placed pack's manifest could otherwise be edited at
  the same version to widen the allowed hosts without re-consent.
  Executability now requires declared permissions subset of granted
  permissions **and** declared hosts subset of granted hosts (version
  binding unchanged): adding a host requires re-consent, removing one
  stays executable. Main passes hosts from its own scanned manifest to
  `recordGrant`; no renderer-supplied hosts path exists. Import
  replacement/rollback/uninstall snapshot/restore carry hosts, and the
  controller exposes `currentGrantedHosts` (cache, empty after revoke)
  for the M3c-4 fetch check.
- **Pure policy, no I/O:** host rules live in `src/shared/network-host.ts`
  (shared with the manifest validator, Node-free); `src/main/network-policy.ts`
  re-exports them and adds `classifyAddress` on `node:net` `BlockList`
  (renderer never imports it). `normalizeNetworkUrl` accepts https only,
  port absent or 443, no userinfo/fragment, lowercase ASCII host (IDN
  rejected, punycode allowed), path/query preserved. `isHostAllowed` is
  exact match only. `classifyAddress` blocks loopback/private/link-local/
  CGNAT/benchmarking/multicast/reserved ranges and judges IPv4-mapped,
  NAT64 (`64:ff9b::/96`) and 6to4 (`2002::/16`) by the embedded IPv4;
  malformed input is blocked. Unit tests cover range boundaries and the
  embedding forms. Nothing calls these yet except validation/consent.
- **UI:** import confirmation, execution-consent confirmation and the
  settings pack row list the allowed hosts (bullets under the permission
  in the consent dialog; replacement import highlights newly added
  hosts). The consent dialog states that adding a host requires consent
  again — the host list is the substance of the consent.
- **Next:** M3c-4 `network.fetch` (main-proxied). Transport choice is an
  open decision (Node `https` with DNS resolution + IP pinning vs
  Electron `net.fetch`); see `docs/open-questions.md`. Then files
  (user-picked opaque handles). Per-module permission granularity stays
  deferred.

### M3c-4 実装メモ (2027-01-01)

M3c-4 implements `network.fetch`. Transport is option A, decided by the
owner on 2027-01-01: Node `https` in main, main resolves DNS itself,
every resolved address must classify public, and the connection is
pinned to a validated IP (lookup override) while SNI and certificate
verification stay bound to the host name and are never disabled.
Rationale over Electron `net.fetch` (option B): no DNS-rebinding gap
between validation and connection. Accepted limits: the system proxy
and internal CA stores are not consulted, so only public HTTPS APIs are
reachable directly.

- **Checks in main at call time:** served-this-launch registry plus the
  live `network` grant (`permission-denied` otherwise), strict params
  (shared validator: methods GET/HEAD/POST/PUT/PATCH/DELETE, header
  denylist incl. Host/Cookie/Origin/Referer/Content-Length/
  Transfer-Encoding/Upgrade/Connection/Proxy-*/Sec-*/Accept-Encoding and
  User-Agent, max 32 headers, name 64 / value 1024 chars, string body
  max 1 MiB and never on GET/HEAD, timeout 1-60 s default 30 s for the
  whole request), URL normalization, exact match against **granted**
  hosts, all-addresses-public DNS. Malformed/non-https URLs are
  `invalid-params`; ungranted hosts, non-public addresses and disallowed
  redirects are `host-not-allowed` (message distinguishes).
- **Wire behavior:** `Accept-Encoding: identity`, fixed User-Agent
  `LayoutApp-ModulePack/<version> (<packId>)`, `Connection: close`, no
  cookies sent/stored, no cache, `set-cookie` stripped from the result
  (response headers also capped at 64 entries / 8192 chars). Redirects
  are manual, max 5, revalidated per hop (https/host/port/IP, grant
  re-checked), Authorization dropped on host change, 301/302 POST and
  303 rewrite to GET without body, 307/308 preserve. Response body is
  cut off while streaming past 2 MiB (`network-error`), decoded as UTF-8
  with replacement. Errors: `host-not-allowed`, `network-error` (DNS/
  TLS/connect/oversize/too many redirects), `timeout`,
  `permission-denied`, `rate-limited`, `invalid-params`, `disposed`.
- **Limits and live stop:** 4 concurrent per pack, 16 global, 60/minute
  per-pack token bucket (`rate-limited`). In-flight requests are tracked
  per pack with AbortController and aborted from the unload hook
  (revoke/disable/uninstall/replace) before the registry revoke, so they
  settle as `disposed`. Logging is packId/method/host/status/bytes only.
- **Consent cross-check (M3c-3 review A0):** `setModulePackConsent`
  granting now carries `expected` {version, permissions, networkHosts}
  exactly as the dialog showed; main compares inside the queue with its
  fresh scan and records only on exact match, always recording scan
  values. Mismatch (or missing expected) returns `changed` and records
  nothing; the renderer shows the pack-changed message (ja/en) and
  reloads the list. Revoke takes no expected; the import path is exempt
  (staging contents are recorded as shown). IPC validates the expected
  shape strictly (exact fields, known permissions, valid hosts).
- **Bridge/SDK:** `network.fetch` bridge method (permission `network`)
  with dedicated size validation (1 MiB body, 2 MiB response) separate
  from the generic bridge bounds; SDK `api.network.fetch(url, init?)`
  resolves `{status, ok, statusText, headers, body, url, json()}` with
  `json()` parsing in the SDK, and its bridge timeout outlasts the fetch
  timeout. HostAPI/preload carry it; BrowserHost/fake-host report
  unsupported.
- **Review follow-up (same day):** the pinned lookup now answers both
  Node 20+ `autoSelectFamily` shapes (`options.all: true` gets an array
  of `{address, family}`) and the request passes
  `autoSelectFamily: false`, since fallback is handled explicitly:
  after all-addresses-public validation, a connect-stage failure
  (`ECONNREFUSED` / `ETIMEDOUT` / `EHOSTUNREACH` / `ENETUNREACH`) tries
  the next validated address, at most 4, under the one shared timeout;
  TLS errors and post-response failures never fall back, and the
  transport preserves `err.code`. The production transport is a factory
  (`createHttpsTransport`, no-arg in production) whose `ca` override
  exists only for a real-socket unit test against a local self-signed
  server (fixture under `tests/fixtures/tls/`, test-only); it is not
  exposed in the public network options. Header denylist also covers
  `Expect` / `TE` / `Trailer` / `Keep-Alive`.
- **Next:** files (user-picked opaque handles, M3c-5). API keys sit in
  plaintext `storage` for now; a `safeStorage`-backed `secrets`
  permission is a candidate decision after M3c-4. Per-module permission
  granularity stays deferred.


### M3c-5 実装メモ (2027-01-01)

M3c-5 makes `files` a live permission: user-chosen files only, read/write
text through opaque handles. `RESERVED_PACK_PERMISSIONS` is now empty;
the `reserved-permission` error code and mechanism stay for future
capabilities. No manifest field is added, so a pack that newly declares
`files` against an older grant needs re-consent by the existing
declared-subset-of-granted rule.

- **Paths never leave main; handles instead.** A pack cannot name a path
  anywhere in the API: `files.open` / `files.save` run the native dialog
  in main (parented to the IPC sender's window) and return
  `fh_` + base64url(16 random bytes) plus the base name (and size for
  open). Rationale: a path would let pack code reopen, enumerate around,
  or leak the user's filesystem layout, and would need a path-policy
  language; a handle is a capability for exactly the file the user just
  picked, in one mode (read or write, never both), for this launch only
  (never persisted). Handles are bound to pack + module; another owner
  gets `invalid-handle`, indistinguishable from nonexistent. At most 32
  per pack, least-recently-used evicted. The dialog title is built by the
  host renderer from the manifest name and locale (main strips control
  characters and caps at 120 chars); pack code has no title field.
  A hidden module or unfocused window cannot open a dialog
  (`permission-denied`, "module is not visible or focused").
- **Re-verification on every operation.** Selection records the real
  path; `readText` re-runs realpath and requires an exact match plus a
  regular non-symlink file (lstat), `writeText` requires the parent
  directory's realpath to still match and an existing target to be a
  regular non-symlink file resolving to itself. Swapping the chosen file
  (or its parent) for a symlink after selection is `path-denied`, not
  followed. Choosing a symlink in the dialog is fine as long as its real
  target passes every check; the handle then names the target.
- **Protected roots:** the data directory (base plus every category
  directory, so storage overrides are covered), `app.getAppPath()`,
  `process.resourcesPath`, `dirname(process.execPath)` and
  `app.getPath('userData')` are refused for read and write even when the
  user picks a file there (`path-denied`). Comparison uses realpaths and
  is case-insensitive on Windows/macOS. This keeps packs out of their own
  storage/grants, other packs, and the app install, where a user could
  otherwise be talked into picking a sensitive file.
- **Save-name policy:** the final extension is denylisted
  (exe/dll/bat/cmd/com/msi/msc/scr/pif/lnk/url/vbs/vbe/js/jse/wsf/wsh/
  hta/cpl/reg/ps1/jar/appx/msix/scf/inf/psm1/psd1/ps1xml/chm/jnlp/msp/
  mst/application/gadget/ws/wsc/sct/xll/sys/drv/ocx, lowercased
  comparison; a leading-dot name such as `.bat` counts as that extension),
  as are
  `:` in the base name (alternate data streams) and trailing dot/space
  (Windows trimming). This is a denylist by design: packs legitimately
  write many text formats, and an allowlist would need a per-pack
  declaration story (open question); the denylist only stops the
  drop-an-executable / startup-script shapes. `suggestedName` is stricter
  (`invalid-params`, never rewritten): no separators/`:`/control
  characters, no Windows reserved device names even with an extension,
  no trailing dot/space, at most 128 chars. `accept` filters (max 8,
  extensions lowercase alphanumeric without dot/`*`) can only narrow the
  dialog.
- **Text only, 1 MiB:** reads stat-check then read at most limit + 1
  bytes, decode UTF-8 with `fatal: true` (`invalid-encoding`), strip the
  BOM. Writes cap UTF-8 bytes at 1 MiB (`quota-exceeded`) and replace
  atomically via a sibling temp file (`.layoutapp-<16 hex>.tmp`, `wx`) plus
  rename; failures unlink the temp file and leave the original intact.
  TOCTOU limit, accepted: check-then-rename is not atomic against a
  local attacker who can already write the same folder — the temp name
  is unpredictable and `wx` prevents pre-planting it, but the target can
  still be swapped between the lstat check and the rename, in which case
  rename replaces the swapped entry. Closing that needs handle-relative
  APIs Node does not expose portably; the threat model is pack code, not
  a local process with write access to the user's chosen folder.
- **Dialog abuse limits:** one dialog globally at a time, 10 per minute
  per pack, 3 consecutive cancels impose a 30 s cooldown (all
  `rate-limited`). If the pack is unloaded or loses the permission while
  the dialog is open, the selection is discarded (`disposed`).
  `abortPack` from the unload hook revokes all of the pack's handles,
  next to `modulePackNetwork.abortPack`. Logging is packId/op/handle
  prefix (6 chars)/bytes only, never a path or file name. Errors:
  `permission-denied`, `invalid-params`, `invalid-handle`,
  `path-denied`, `file-error` (errno code only in the message),
  `invalid-encoding`, `quota-exceeded`, `rate-limited`, `disposed`.
- **Bridge/SDK:** `files.open/save/readText/writeText/release` (permission
  `files`) with dedicated size validation (1 MiB write params, 1 MiB
  readText result) separate from the generic bridge bounds; SDK
  `api.files.*` with a 10-minute bridge timeout for the dialog calls.
  Dialog and fs are injected into `createModulePackFiles` so unit tests
  use neither real dialogs nor real files; e2e stubs
  `dialog.showOpenDialog` / `showSaveDialog` via `electronApp.evaluate`.
- **Known limitations:** (1) temp-file + rename does not preserve hard
  links, ACLs, file attributes or alternate data streams of an existing
  target; the replaced file is the temp file. (2) The native dialog is
  one at a time globally, so an unresolved dialog blocks every other
  pack's dialog (`rate-limited`); this assumes closing the parent window
  resolves the dialog. (3) Windows 8.3 short names are not expanded by
  the JS `realpath`, so a protected-root comparison can miss a short-name
  alias of a protected path; switching to `realpath.native` is a
  follow-up.
- **Next:** folder picking, binary data, read/write handles, handle
  persistence and per-pack denylist exceptions are open questions, not
  silently included. Per-module permission granularity stays deferred.

### M4a-1 実装メモ (2027-01-01)

M4a-1 adds the `secrets` permission as a storage foundation only: API keys
are declared in the manifest, consented with their destination hosts, and
stored encrypted by main. The pack never receives a plaintext value, and
there is no pack-facing API yet — injection into `network.fetch` (and any
`secrets.has`-style presence check) is M4a-2. `apiVersion` stays `1`.

- **Declaration:** `secrets?: Array<{id, label:{ja,en}, hosts}>`, required
  exactly when the `secrets` permission is declared, which also requires
  `network`. At most 8 secrets; ids match `/^[a-z][a-z0-9_-]{0,31}$/` and
  are unique; each `hosts` list is 1–8 entries, validated by the same host
  rules as `network.hosts`, and must be a subset of the declared
  `network.hosts`. The JSON Schema expresses everything except the subset
  rule, id uniqueness and the label length (documented schema limits).
- **Consent/grants:** a grant records `secrets: [{id, hosts}]` (ids
  ascending, hosts sorted/unique) exactly when `secrets` is granted, under
  the same strict-parse rule as hosts (inconsistency corrupts the grants
  file). Executable requires declared secrets ⊆ granted secrets (id match
  and hosts ⊆), so adding a secret or widening its hosts needs re-consent;
  shrinking/removing does not. The consent expected snapshot includes the
  declared secrets and main records only on an exact re-scan match
  (`changed` otherwise), as with hosts.
- **Storage:** `modulepack.secrets.<packId>.json` holds
  `{version:1, entries:{id: base64(safeStorage.encryptString(value))}}`,
  strictly parsed and written immediately via the routed store's
  temp-file + rename. Availability requires app-ready plus
  `safeStorage.isEncryptionAvailable()`, and on Linux a selected backend
  other than `basic_text`/`unknown` (plaintext-equivalent storage is
  refused: operations report `unavailable` and nothing is stored).
  Deletion is the one exception — it always works, so revoke/uninstall
  can remove ciphertext even when encryption is unavailable. A corrupt
  file is treated as "nothing set" and removed without a backup copy
  (retaining ciphertext would defeat the lifecycle rules). Values are
  1–4096 chars, no control characters, no surrounding whitespace (the UI
  trims first). `resolve(packId, id)` decrypts at injection time only,
  with no cache; a decrypt failure deletes the entry and reads as unset.
  Status checks never decrypt and never return values.
- **Input:** Settings only. The pack detail shows each declared secret
  (label, destination hosts, set/unset) with a password input; the value
  is cleared from the DOM before the IPC call completes and is never kept
  in renderer state. Host-renderer-only IPC
  (`modulePackSecretStatus/Set/Clear`) is not on the pack bridge; main
  re-derives authorization from its own scan (valid, enabled, fully
  granted, declared id; deletion only requires a valid pack declaring
  the id, so it works while disabled or unconsented) and never trusts
  renderer-supplied permission
  data. The consent dialog states that secrets are stored for traffic to
  the declared hosts only and the pack itself cannot read them, listing
  each secret name and its hosts; the settings note says protection is
  per Windows user account and same-account programs may extract values.
- **Lifecycle:** consent revoke, uninstall and "delete data" delete all
  of the pack's secrets. Replacement (and re-grant) deletes ids removed
  from the declaration and ids whose hosts shrank below the previously
  granted hosts, so a value never silently follows a narrower or
  re-added destination; widening under fresh consent keeps the value.
  A fresh import deletes any pre-existing entries for the id (no consent
  continuity, orphan values must not resurrect). Installer rollback
  restores the exact ciphertext snapshot.
- **Next (M4a-2):** header injection into `network.fetch` for the bound
  hosts, with live grant/host re-checks around `resolve`. Basic
  authentication and query/body injection are not supported (see
  open-questions). Per-module permission granularity stays deferred.

### M4a-2 実装メモ (2027-01-02)

M4a-2 adds header injection into `network.fetch` and the presence check
`api.secrets.has(id)`. The pack still never receives a plaintext value:
only the declared id, a header name and an optional prefix cross the
bridge. `apiVersion` stays `1`.

- **Request shape:** `auth?: {secret, header, prefix?}` on
  `network.fetch`, validated with an exact field set at the bridge, the
  IPC boundary and main (one shared validator). `secret` must match the
  secret-id format; `header` follows the pack-header name rules including
  the denylist (`Host`, `Cookie`, `Content-Length`, `Proxy-*`, `Sec-*`,
  `User-Agent`, …); `prefix` is 0–32 printable ASCII characters. A pack
  header colliding with the injection header (case-insensitive) is
  `invalid-params`. Using `auth` needs both `network` and `secrets`.
- **Eligibility, per hop:** main checks the live grant (never renderer
  input): `secrets` granted, the id declared in the served manifest
  snapshot and present in the grant, and the hop's host in
  granted ∩ declared hosts for that secret. The intersection means a
  declaration that shrank since consent narrows injection without
  re-consent, and neither a hand-edited manifest nor a stale grant can
  widen it. The declared side is the startup registry snapshot (the same
  snapshot that serves the pack's code), so mid-launch manifest edits
  change nothing until restart. First hop outside the set fails with
  `host-not-allowed`; a redirect hop outside the set is sent without the
  header (the redirect itself is judged by the network grant rules), and
  a later hop back inside is injected again. Losing the permission or
  declaration mid-flight fails instead of sending.
- **Injection:** after DNS/address validation, just before sending, main
  decrypts via the M4a-1 `resolve` (shared queue, no cache) and re-checks
  permission, granted host and eligibility after it resolves. Unset,
  undecryptable or unavailable encryption is the new reason
  `secret-unavailable` (bridge code, SDK error, docs). Only printable
  ASCII may be sent: a stored non-ASCII value (allowed at rest) reads as
  `secret-unavailable` rather than being mangled into header bytes or
  letting Node throw with the value in its message. With `auth` present,
  transport/unknown error text is replaced by a generic message, and the
  value never appears in logs, errors or the response.
- **Timing:** the request timeout starts when the fetch is accepted and
  covers DNS, the secret-resolve queue wait, transport and redirects as
  one budget. An unload during the queue wait settles the fetch as
  `disposed` without sending; the queued decrypt itself cannot be
  cancelled, but its result is discarded.
- **`api.secrets.has(id)`:** bridge `secrets.has`, `secrets` permission
  required, declared ids only (undeclared is `invalid-params`). Returns
  true only when a value is stored and OS encryption is usable, so
  `false` also covers the unavailable case. It never decrypts, and there
  is deliberately no method that returns a value.
- **E2E seam:** with `LAYOUTAPP_E2E` set, main exposes a DNS/transport
  stub setter on the existing `__layoutAppE2E` global (main-process only,
  unreachable from renderer or pack code) so e2e can observe the headers
  main sends without real traffic. Production always uses the real
  resolver and HTTPS transport.
- **Still not supported:** Basic authentication and query/body injection
  (see open-questions). Per-module permission granularity stays deferred.

### M4b 実装メモ (2027-01-02)

M4b adds per-module permission narrowing and closes the M4a-2 review
follow-ups. Consent and grants stay pack-wide; a module can only ever use
less than the pack was granted. `apiVersion` stays `1`, and existing packs
without module declarations behave exactly as before.

- **Declaration:** `modules[].permissions?` must be a subset of the pack
  `permissions` (a violation is a manifest error, `invalid-permission` at
  `modules[i].permissions[j]`; the JSON Schema cannot express the subset
  rule, documented as a schema limitation). Omitting it inherits every pack
  permission; `[]` declares none. Network/secrets host scopes stay
  pack-wide — there is no per-module host list. Changing only the
  narrowing needs no re-consent, because it can only shrink what runs.
- **Diagnostic:** when every module declares a narrower set and a pack
  permission is used by none of them, the scan warns about the
  over-declaration (consent still covers it). An inheriting module
  suppresses the warning, since it uses the whole pack set.
- **Enforcement:** effective permissions are
  `(module declaration ?? pack declaration) ∩ granted`. The bridge receives
  the effective set per module instance, and main re-checks every
  capability call against its own served snapshot: the registry now
  snapshots each module's declared permissions next to the declared
  secrets, and `network.fetch` (including `auth`, which additionally needs
  the module to declare `secrets`), `secrets.has`, `files` and `storage`
  all carry the module id over IPC and require the permission in both the
  live grant and the module declaration. An unknown module id is
  `permission-denied`. Renderer-supplied permission data is never used;
  the module id is identity only, as it already was for storage/files
  namespacing. A hand-edited manifest changes nothing mid-launch (same
  snapshot rule as pack code and declared secrets).
- **UI:** the Settings pack detail and the consent confirmation dialog
  show a module × permission table (ja/en), with a footnote when a module
  inherits. The import confirmation does not show the table yet.
- **Secret values are printable ASCII only** (1–4096 chars, 0x20–0x7E, no
  surrounding whitespace), enforced in main and mirrored in the Settings
  input check. A value is only ever sent as a header, so anything that
  cannot be a header byte string is refused at rest instead of failing at
  injection; entries stored before this rule are deleted by `resolve`,
  like undecryptable ones. This supersedes the M4a-2 note that a stored
  non-ASCII value reads as `secret-unavailable` (the injection-time check
  remains as defense in depth).
- **`secrets.has` is rate limited** per pack: 120 authorized calls per
  trailing minute, then `rate-limited` (bridge error code; refused calls
  do not consume the budget). The handler was extracted from the
  main-process wiring into `createModulePackSecretHas` so the
  authorization order (served → pack grant → module declaration →
  declared id → granted id → rate limit) is unit-tested.
- **Threat model (injection is not absolute secrecy):** even though pack
  code never receives a plaintext value directly, a declared host that
  reflects request headers in its response can hand the value back to the
  pack, and an operator who is also the pack author can simply collect
  values injected to their own server. The trust boundary is therefore
  the host shown in the consent dialog: consenting means trusting that
  host's operator with the secret. `secrets.has` deliberately does not
  distinguish "not set" from "OS encryption unavailable" (both `false`).
- **Still deferred:** true per-module consent and a grants v2 format are
  0.5.0-or-later work (see open-questions); per-module host scopes, Basic
  authentication and query/body injection remain unsupported.

### M4c 実装メモ (2027-01-02)

M4c adds the `folders` permission: read-only listing and text reading
inside one user-chosen folder. It is a separate permission from
`files` — consent wording ja「選んだフォルダ内の一覧表示とテキスト
読み取り」/ en "List and read text inside a user-chosen folder" — so a
pack that newly declares it against an older grant needs re-consent by
the existing declared-subset-of-granted rule. No manifest field is
added; `apiVersion` stays `1`. The permission vocabulary grows to 7
(`MAX_PACK_PERMISSIONS`, JSON Schema enum and `maxItems` follow), and
Settings, the consent dialog, the import confirmation and the
module × permission table pick it up from the shared vocabulary.

- **Handle, not path.** `folders.open` runs the native directory
  dialog (`openDirectory`) in main and returns `fd_` + base64url(16
  random bytes) plus the folder base name. Handles are bound to
  pack + module, live only for this launch, at most 8 per pack with
  LRU eviction; another owner's handle is `invalid-handle`,
  indistinguishable from nonexistent. `list(handle, { path? })`
  returns one level (`{ name, kind: 'file' | 'dir', size? }`, name
  sorted, `size` for files only); `readText(handle, path)` returns
  `{ text, size }`. Relative paths are `/`-separated and strictly
  validated (no `.`/`..`/empty segments, `:`, backslash, control
  characters, Windows reserved names, trailing dot/space; depth ≤ 16,
  ≤ 512 chars total, ≤ 255 per segment; rejected, never rewritten).
  `list` path omitted/empty is the root; `readText` path is required.
- **Root choice policy.** The selected folder is realpath-resolved
  (choosing a symlink/junction to a folder is fine; the handle names
  the real target). A drive/filesystem root (`C:\`, POSIX `/`, a UNC
  share root) is `path-denied`, as is a protected root itself,
  anything inside one, and any ancestor of one — choosing the parent
  of the data directory must not expose it through relative paths.
  Protected roots are the same list as `files` (data base + category
  dirs, `app.getAppPath()`, `process.resourcesPath`,
  `dirname(process.execPath)`, `userData`).
- **Re-verification on every operation.** `list`/`readText` require
  `realpath(join(root, rel))` to equal the lexical join (case-
  insensitive on Windows/macOS, separator-boundary containment), so a
  symlink/junction in any segment — including the root itself swapped
  after selection — is `path-denied`, never followed. The target must
  also stay outside protected roots (checked fresh, so a root that
  becomes protected after selection is still refused). Path comparison
  is shared with `files` (`modulepack-paths.ts`), and both controllers
  now resolve through `fs.realpath.native` (promisified from
  `node:fs`, since `fs/promises` has no `.native`; the injected-fs
  contract requires native equivalence), closing the M3c-5 8.3
  short-name follow-up.
- **Credential denylist.** `readText` refuses any relative path with a
  segment matching (case-insensitive) `.ssh`, `.gnupg`, `.aws`,
  `.azure`, `.kube`, `.env*` (the whole prefix, so `.envrc` too),
  `id_rsa*`, `*.pem`, `*.key`, `*.pfx` or `*.kdbx` — at any depth
  (`.ssh/config`, `sub/.env`). The check runs before touching the
  filesystem, so the answer does not depend on existence. A parent
  listing still shows the entry name and kind (existence is not
  hidden), but descending into a denylisted directory with `list` is
  refused the same way. This is a denylist by design, like the
  `files` save-extension list: it stops the well-known credential
  shapes inside a folder the user chose, it is not a general
  secret-scanner (for example `id_ed25519` outside `.ssh` is not
  covered; see open-questions).
- **Listing shape.** At most 1000 raw entries; more is
  `quota-exceeded`, never a truncated listing. Symlinks/junctions and
  special files (sockets, devices, FIFOs) are excluded rather than
  reported as `file`: the kind union has no link kind, and calling one
  a file would promise a read that `readText` then refuses. Their
  existence is therefore not shown, unlike denylisted entries.
  Entries that vanish between `readdir` and `lstat` are skipped.
- **Text and volume limits.** UTF-8 only, 1 MiB per file (stat check
  plus limit + 1 read, `fatal` decode, BOM stripped — same as
  `files`). Read volume is capped at 32 MiB per pack per trailing
  minute (`rate-limited`), judged on the stat size before reading
  when possible (a refused read consumes nothing) and charged with
  the actual bytes read.
- **Dialog guard shared with `files`.** The M3c-5 dialog limits (one
  dialog globally, 10/minute per pack, 3 consecutive cancels → 30 s
  cooldown, unload/permission-loss during the dialog → `disposed`)
  were extracted to `modulepack-dialog-guard.ts`; production passes
  one instance to both controllers, so `files` and `folders` spend
  one budget. The renderer visibility/focus gate and host-built
  dialog title apply to `folders.open` the same way. `abortPack` on
  the unload hook revokes folder handles next to file handles.
  Logging is packId/op/handle prefix (6 chars)/bytes only.
- **Bridge/SDK:** `folders.open/list/readText/release` (permission
  `folders`) with dedicated validation (relative-path params, 1000-
  entry list results, 1 MiB readText results) separate from the
  generic bridge bounds; SDK `api.folders.*` with a 10-minute bridge
  timeout for `open`. Dialog and fs are injected into
  `createModulePackFolders`; e2e stubs `dialog.showOpenDialog`.
- **M4d review follow-ups:** choosing a credential directory itself
  (`.ssh`, `.gnupg`, `.aws`, `.azure`, `.kube`) or a folder inside one
  is `path-denied` too — otherwise no denylisted segment would appear
  in the relative path (only those directory names apply to root
  ancestors, not extensions or `.env*`, to avoid false positives).
  Folder handles must match the issued `fd_` + 22-char form in the
  shared validator (malformed handles are `invalid-params` before any
  lookup). A `readText` that loses the permission mid-read fails with
  `disposed` and returns no text (bytes stay charged to the budget).
  Unload also drops the per-pack read-volume window and the
  `secrets.has` rate-limit window. Two premises are explicit:
  realpath-to-open is check-then-act (the same premise as `files`),
  and the home directory itself cannot be chosen because it contains
  `userData` — ancestor refusal wins over any "home is allowed"
  reading; choose a subfolder. Real-filesystem integration tests
  (tmpdir tree, symlink/junction routes, swapped root, denylist) now
  cover agreement with the real `realpath.native` next to the FakeFs
  unit tests.
- **Still deferred:** writing into a chosen folder, recursive
  listing, mtime/other metadata, binary reads, handle persistence
  and per-pack denylist exceptions are open questions, not silently
  included.

## Example manifest (two modules)

```json
{
  "id": "acme.tools",
  "name": { "ja": "Acme ツール", "en": "Acme Tools" },
  "version": "1.2.0",
  "apiVersion": 1,
  "minAppVersion": "0.2.0",
  "description": { "ja": "メモと予定表のモジュール", "en": "Notes and calendar modules" },
  "author": "Acme",
  "license": "MIT",
  "homepage": "https://example.com/acme",
  "modules": [
    {
      "id": "scratchpad",
      "title": { "ja": "スクラッチパッド", "en": "Scratchpad" },
      "entry": "modules/scratchpad.js",
      "shortcut": "shift+f5",
      "keymap": [{ "key": "r", "command": "refresh" }],
      "settings": [
        {
          "id": "scratchpad",
          "title": { "ja": "スクラッチパッド", "en": "Scratchpad" },
          "fields": [
            {
              "key": "wrap",
              "type": "boolean",
              "label": { "ja": "折り返し", "en": "Wrap lines" },
              "default": false
            },
            {
              "key": "mode",
              "type": "enum",
              "label": { "ja": "モード", "en": "Mode" },
              "default": "plain",
              "options": [
                { "value": "plain", "label": { "ja": "標準", "en": "Plain" } },
                { "value": "rich", "label": { "ja": "リッチ", "en": "Rich" } }
              ]
            }
          ]
        }
      ]
    },
    {
      "id": "calendar",
      "title": { "ja": "カレンダー", "en": "Calendar" },
      "entry": "modules/calendar.js",
      "shortcut": "shift+f6"
    }
  ],
  "assets": ["assets/icon.png", "assets/data/info.json"],
  "permissions": ["commands", "settings"],
  "integrity": {
    "algorithm": "sha256",
    "files": {
      "modulepack.json": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "modules/scratchpad.js": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "modules/calendar.js": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
    }
  }
}
```

## Consequences

- Existing layouts, presets, keymap scopes, settings files and `editor:clock`
  E2E selectors keep working; built-in ids stay plain on disk and in values.
- Multiple packs can coexist and are grouped in the area picker once registered;
  the picker stays flat by default when only the built-in pack exists.
- The storage dialog gains the `modulepacks` category before any module pack is
  installed; `location.json` overrides and data-dir priority are unchanged.
- Internal TypeScript identifiers still say “editor”; renaming them is tracked
  separately so this task stays within scope and does not break persisted format
  or test selectors.
