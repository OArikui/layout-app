# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.5.0] - 2027-01-02

### Added

- Per-module permission caps (D6): consent can now be narrowed per
  module. A grant (grants file v2; v1 migrates on read) may carry
  `modules: { <moduleId>: [...] }` caps — the most that module may use.
  No entry inherits the pack grant, `[]` runs the module with no
  permissions, and pack consent display is unchanged. Effective
  permissions are declared ∩ pack grant ∩ cap, enforced in main's
  registry snapshot. Caps survive re-grant/replacement (pruned to the
  new pack grant) and `modulepack.grants.json` is documented as a
  hand-editable host config (see `docs/module-api.md`); a cap beyond
  the pack grant is rejected, never truncated. **Downgrading is not
  supported**: once grants v2 has been written, v0.4.0 cannot read it
  and every pack's consent is reset (re-consent required).
- Module-pack network proxy/CA support: `network.fetch` now follows the
  new Settings > Network options. `network.proxy` defaults to `system`
  (OS/Chromium proxy configuration including PAC, resolved per hop via
  `session.resolveProxy`), can be `off` (always direct), or an explicit
  `http://host:port` / `https://host:port` CONNECT proxy. `network.ca`
  defaults to `system` (OS certificate store, including corporate CAs,
  unioned with the bundled roots) or `bundled`. Through a proxy, TLS is
  end-to-end to the origin with SNI/certificate verification by host
  name, but the proxy resolves the name and picks the final IP, so the
  pinned-IP guarantee does not hold for the last hop. For a named host
  main does not consult local DNS on the proxied route, so fake-IP
  proxies (local answers in e.g. 198.18.0.0/15) and split-DNS names
  that only the proxy can resolve work; the proxy may therefore resolve
  a granted name to a non-public address undetectably. IP-literal hosts
  stay strict on both routes (a non-public literal is
  `host-not-allowed`), and the direct route still requires every
  locally resolved address to be public. SOCKS proxies, proxy
  authentication (407), and invalid proxy settings fail closed instead
  of silently going direct; proxy authentication is not supported in
  this release, and real corporate proxy/CA environments have not been
  verified yet (manual check pending). Note that trusting a corporate
  CA (`network.ca: system`, the
  default) lets an intercepting proxy that can issue certificates from
  it read the traffic, including injected secrets; Settings and
  `docs/module-api.md` warn about this where the choice is made.

- Unique area names in headers: the module name, with duplicates in one
  workspace numbered `メモ`, `メモ (2)`, `メモ (3)`... Closing an area
  renumbers the rest with no gaps; names follow the display language and
  are derived at render time, not persisted.

### Fixed

- Per-module permission toggles in Settings are disabled while a cap
  change is in flight: a rapid second click computed its cap from the
  stale table and could silently lift the first restriction.
- Narrowing a per-module cap now applies to main's permission checks
  immediately (registry snapshot ∩ current grants), even if the
  re-snapshot fails or a hand-edited grants file is only picked up by a
  re-read; a module never keeps running with the old, wider permissions.
  Widening still needs the re-snapshot/restart.
- Settings closes on Escape even after focus is lost to the page body
  (the listener moved to document capture; a dialog stacked over
  Settings still owns Escape first).
- The secret-protection note in Settings is split by platform and
  state: it names the Windows account / macOS Keychain / Linux keyring
  as appropriate, and no protection is claimed while encryption is
  unavailable or the state is not yet known.
- Module pack changes apply live: granting consent, enabling, fresh
  imports and replacements now take effect immediately (registry,
  `lmpack://` serving, module picker, running areas), matching the
  already-live revoke/disable/uninstall. No restart notice in Settings.
- Replacement ordering is stop -> swap -> restart: the old version is
  unloaded and unserved before any folder moves, so its iframe can never
  fetch new files or use the new grant; a rolled-back replacement or
  uninstall restarts the restored version. Registry snapshots carry a
  fresh token per apply, and in-flight `lmpack://` requests that started
  under a replaced snapshot are refused.
- Boundary resize drags no longer freeze when the pointer crosses a
  module pack iframe (reported as leftward drags not following): pack
  iframes ignore pointer events while dragging, and `pointercancel`
  ends the drag cleanly.

- Data-folder placement warning (Issue #51): when the configured data
  location overlaps the installed application folder (inside it, equal to
  it, or containing it), startup and Settings now warn with an abstract
  risk explanation and offer "Resolve (recommended)" / "Keep using it".
  Keeping the placement records an acknowledgement in `location.json`
  (`riskAcknowledgedFor`) so the warning does not repeat until the
  placement changes. The installer warns the same way on the Data folder
  page and checks free disk space before writing (silent installs stop
  with an error level instead of leaving a partial install).
- `files` save now refuses Windows reserved device names (`CON.txt`,
  `PRN`, `COM1`, ... with or without an extension) with `path-denied` in
  main, matching the existing suggested-name validation. The native save
  dialog lets `CON.txt` through on current Windows (observed 2027-01-02).
- Module-pack private storage writes are budgeted per pack (600 writes
  and 32 MiB of rewritten pack bytes per trailing minute): each
  write-through `set`/`remove` rewrites the whole pack file on the
  shared queue, so over-budget writes now reject immediately with
  `rate-limited` instead of queueing ahead of revoke/uninstall.
  Storage save failures now reach pack code as `write-failed` instead
  of `internal`.
- `folders` always refuses the app's own `modulepack.secrets.*` files
  (`list` descending and `readText`, case-insensitive), including
  through a user-confirmed broad-folder handle that reaches the data
  directory.

### Changed

- Secrets on plaintext-equivalent storage (D5): when only
  plaintext-equivalent encryption is available (Linux `basic_text` /
  `unknown` backend), secrets can now be stored, resolved and checked
  with an abstract risk warning in Settings (shown before and after
  saving, ja/en) instead of being refused. Environments with no usable
  encryption at all still refuse. Broken stored entries (decrypt
  failure or an invalid value) are now detected by the Settings status
  check and by `api.secrets.has`, deleted, and shown as
  "was broken and has been deleted (not set)" instead of reading as set
  until injection fails.
- Broad folder choices (D10): choosing a drive root, the home directory
  itself, a protected directory (data/install/resources/userData), a
  folder inside one, or an ancestor of one in `api.folders.open` now
  asks for explicit confirmation in a main-side native warning dialog
  (abstract risk text, cancel is the default, ja/en) instead of being
  refused outright. Declining keeps the `path-denied` refusal. The
  allowance is per handle and per launch; the credential denylist
  (`.ssh`, `.env*`, `*.pem`, ...) and the symlink/junction rules are
  unchanged and cannot be confirmed away. `files` keeps refusing
  protected paths.
- Module pack private storage is write-through: `storage.set`/`remove`
  resolve only after the atomic write has landed, so an acknowledged
  write cannot be lost in a debounce window by a crash or kill. A
  failed write rejects with `write-failed` and rolls the in-memory
  change back. Quotas and the quit flush gate are unchanged.

## [0.4.0] - 2027-01-02

### Added

- Secrets storage foundation (M4a-1): packs may declare `secrets` bound to
  subsets of their declared network hosts; values are entered only in
  Settings and stored encrypted via Electron `safeStorage` (refused when
  only plaintext-equivalent storage is available). Packs cannot read the
  values. Revoke/uninstall/data deletion remove stored secrets.
- Secret injection (M4a-2): `api.network.fetch(url, { auth: { secret,
  header, prefix } })` makes main decrypt the declared secret just before
  sending and set the header, only for hosts in the secret's granted and
  declared host lists (redirect hops outside them go without the header).
  Unset/unavailable secrets fail with `secret-unavailable`.
  `api.secrets.has(id)` reports presence for declared ids; no API returns
  a value.
- Per-module permission narrowing (M4b): a module may declare
  `modules[].permissions` as a subset of the pack permissions (omission
  inherits all of them; anything outside the pack declaration makes the
  manifest invalid). Consent stays pack-wide and narrowing needs no
  re-consent. The bridge and main both enforce the module's effective
  permissions, Settings and the consent dialog show a module × permission
  table, and a scan warning flags pack permissions no module uses.
  `api.secrets.has` is now rate limited to 120 calls/minute per pack
  (`rate-limited`).
- User-chosen folders (M4c): packs may declare the `folders` permission
  to list and read text inside one folder the user picks in the native
  directory dialog (`api.folders.open/list/readText/release`, read-only).
  Packs never see an absolute path; entries are addressed by validated
  relative paths through an opaque per-launch handle (max 8 per pack).
  Drive roots, protected directories (and ancestors of them), symlink/
  junction routes and credential locations (`.ssh`, `.env*`, `id_rsa*`,
  `*.pem` and similar) are refused. Listings cap at 1000 entries, text
  at 1 MiB, read volume at 32 MiB/minute per pack, and the dialog
  budget is shared with `files`. Choosing a credential directory itself
  (`.ssh`, `.gnupg`, `.aws`, `.azure`, `.kube`) or a folder inside one is
  also refused, and a read that races revocation fails with `disposed`
  instead of returning text.

### Security

- Secret values are injection-only: pack code never receives a plaintext
  value, main sets the header only for the secret's granted and declared
  hosts, and values never appear in logs, errors or responses. The trust
  boundary is the host shown in the consent dialog.
- Module permission narrowing is enforced in both the bridge and main
  (main re-derives declarations from its own served snapshot), so a
  narrowed module cannot reach capabilities it did not declare.
- Folder access re-verifies the real path on every operation: symlink/
  junction routes, a swapped root, protected directories and credential
  locations are refused, and absolute paths never reach pack code.

### Changed

- Secret values must be printable ASCII (1-4096 characters, no surrounding
  whitespace), since a value is only ever sent as a header. Values stored
  before this rule that are not printable ASCII are treated as unset and
  deleted on first use.

## [0.3.0] - Unreleased

Module packs can now run code. A pack you import (or explicitly allow in
Settings) executes in a sandboxed iframe with no direct access to the host,
and reaches capabilities only through declared, consented permissions:
commands/settings, private storage, HTTPS to declared hosts only, and
read/write of files you pick yourself. Revoking consent, disabling,
uninstalling or replacing a pack stops its running modules immediately.
Also new: system tray with close-to-tray, and resource-saving modes for
hidden windows. Builds remain **unsigned**; SmartScreen may warn
("Windows protected your PC") — only bypass it for builds you trust.

### Added

- Module pack runtime: consented packs run one sandboxed iframe per area
  (`sandbox="allow-scripts"`, opaque origin, no preload) served over the
  privileged `lmpack://` protocol (declared files only, per-pack token,
  strict CSP). Bridge API v1 over a transferred MessagePort with SDK
  `activate(api)`: free-form UI, `commands`, read-only own `settings`,
  theme/lang/visibility/dispose events, and real manifest `keymap[]`
  registration. See `docs/module-api.md` / `docs/module-api.d.ts`
  (`apiVersion` stays `1`).
- Module pack management: read-only loader with diagnostics, Settings pane
  with enable/disable, folder/`.lmpack` zip import (confirmation,
  replacement/downgrade warnings, rollback) and uninstall, manifest
  `assets` and declared `permissions` with schema/validator parity.
- Execution consent: import confirmation counts as consent; hand-placed
  packs need explicit allowance in Settings. Grants are version-bound,
  record granted permissions and network hosts, and are cross-checked
  against what the consent dialog showed (`changed` records nothing).
- Live revocation: revoke/disable/uninstall/replace stop running modules
  in every window at once and stop `lmpack://` serving; granting,
  enabling and fresh imports still apply after restart.
- `storage` permission: per-module private storage with quotas
  (value 256 KiB, 512 keys/module, 5 MiB/pack), usage display and
  confirmed data deletion in Settings; uninstall deletes the data.
- `network` permission: declared hosts only (1-8 exact host names, adding
  a host requires re-consent). `network.fetch` is proxied by main with
  DNS validation, connection pinned to a validated public IP,
  certificate verification by host name, no cookies/cache, redirect
  revalidation, size/timeout/rate limits and abort on unload. System
  proxy and internal CAs are not supported.
- `files` permission: read/write of user-chosen files only. Main runs
  the native dialog and returns an opaque launch-only handle; paths are
  never exposed to packs. UTF-8 text up to 1 MiB, protected directories
  (data/install) and executable save extensions refused.
- System tray and close-to-tray (default on), single-instance restore,
  `Ctrl+Q` quit, hard-exit fallback for a stuck graceful quit.
- Resource saving: `ready` / `balanced` / `saver` / `custom` modes,
  hidden-window release/priority/cache/timer controls, window geometry
  persistence and an `appMetrics` monitor.

### Changed

- Closing the main window now hides it to the tray by default
  (Settings > General; quit from the tray menu or `Ctrl+Q`).
- Manifest permission vocabulary is now `commands` / `settings` /
  `storage` / `network` / `files`; the provisional M1 vocabulary is
  rejected. Unconsented packs show a consent-required placeholder
  instead of running.

### Security

- Pack code never runs without explicit, version-bound consent, and
  every side-effecting capability re-checks the current grant in main,
  so revocation cuts access immediately.
- Forwarded keydowns from a module iframe are treated as untrusted:
  pinned to the sending module's area, allowlisted host commands only,
  chord/F-key only, rate-limited. Cross-pack asset reads are refused
  (per-launch per-pack token + Referer check).
- Network requests cannot reach private/loopback/link-local addresses
  (including IPv4-mapped/NAT64/6to4 forms), cannot set
  Host/Cookie/Origin and similar headers, and never send or store
  cookies. File handles are pack+module bound and re-verified against
  symlink swaps on every operation.

### Fixed

- Single-top-level-folder `.lmpack` archives with `modulepack.json`
  directly inside are auto-unwrapped on import.
- Storage writes are flushed before quit even when quitting from the
  last window close, so the debounce window no longer loses data.

### Implementation notes

- T15: system tray and close-to-tray. Closing the main window hides it to the tray
  by default (Settings > General > close-to-tray, default true, ja/en). Added the
  localized tray icon/menu (Show / Hide to tray / Quit), first-hide notification,
  `Ctrl+Q` quit command, single-instance lock that restores hidden windows, a
  best-effort tray fallback when no tray is available, and a 3 s hard-exit fallback
  for a stuck graceful quit. `LAYOUTAPP_TRAY` and `LAYOUTAPP_E2E` control E2E tray
  behavior. Added [ADR-0008](docs/adr/0008-tray-and-close-to-tray.md) (including the
  Part A lingering-process finding: not reproducible on v0.2.0; GUI verification found
  0 leftover processes), unit tests and `tests/e2e/tray.spec.ts`.
- T16: resource saving and window geometry. Settings > Resources adds the
  `ready` / `balanced` / `saver` / `custom` modes and settings `resources.mode`,
  `releaseWhenHidden` (never / immediately / 1 / 5 / 15 / 30 min), `hardwareAcceleration`,
  `lowerPriorityWhenHidden`, `backgroundEditors`, `trimMemoryWhenHidden`, and
  experimental startup-only `lowMemoryMode` (default off; `LAYOUTAPP_DISABLE_GPU=1`
  and `LAYOUTAPP_LOW_MEMORY=1` overrides). Main reads startup switches synchronously,
  lowers priority, trims HTTP/code caches once per hidden period, pauses or runs
  hidden-window editor timers, and releases hidden windows only after every renderer
  confirms layout flush (1.5 s barrier) and geometry is persisted; failures keep the
  windows and retry after 10 s, and release is skipped without a tray. Show recreates
  the main and extra windows with a fresh-layout fallback notice; `window.<label>.json`
  persists sanitized bounds/maximized/fullscreen across a relaunch. Added the
  2 s polled `appMetrics` monitor, `onFlush`/`onNotice` HostAPI hooks, unit/jsdom tests
  and `tests/e2e/resources.spec.ts`. Local measurement (`scripts/measure-resources.mjs`)
  showed hidden release saves ~118 MB on GPU and ~121 MB without GPU; `lowMemoryMode`
  showed no measurable benefit and remains off by default. Added
  [ADR-0009](docs/adr/0009-resource-saving.md); docs updated.
- M1: module packs groundwork (no code loading, no install). Public UI vocabulary is now
  module / モジュール and module pack / モジュールパック in ja/en strings, settings section
  titles, README/docs; internal identifiers keep their names (rename list in
  `docs/open-questions.md`). Added a pack registry (`ModulePackDef`, built-in pack `builtin`,
  `listPacks` / `listEditorsByPack` / `registerPack` / `getPack`, test-only
  `registerModulePackForTests` / `clearModulePacksForTests`), qualified ids
  (`<packId>/<moduleId>`; built-ins stay stored as plain ids for layouts, per-module
  settings `editors.<id>` and keymap scopes `editor:<id>`, legacy layouts normalize
  `builtin/<id>`), and the `moduleGrouping` (`auto` / `flat` / `by-pack`, default
  `auto`) setting with a grouped module picker (non-selectable `role="group"` headers,
  keyboard and type-ahead skip headers/disabled options, theme-token styling; a
  missing module id gets its own trailing `editor.missing` group instead of being
  filed under an existing pack). Added
  `docs/schema/modulepack.schema.json` and pure validator `src/shared/modulepack.ts`
  (`validateModulePack` / `parseModulePack`), pack id rules (`author.name`, reserved
  `builtin`), manifest fields, semver / `apiVersion: 1`, T12 module settings, duplicate
  checks, declared-only permissions, optional sha256 integrity and strict unknown-field
  rejection. Added the `modulepacks` storage category and `modulepack.` data-name mapping,
  and [ADR-0010](docs/adr/0010-modulepacks.md) (manifest, `.lmpack` archive safety,
  enable/disable/uninstall and versioning rules, plus M2 handoff notes for shortcut
  collisions, prototype-safe `integrity.files` handling and a manifest size limit). Unit
  tests for the validator, ids, grouping and grouped dropdown, plus the E2E
  grouping/flat/persistence test with test-only fixture packs. `parseModulePack` strips a
  leading UTF-8 BOM; `docs/schema/modulepack.schema.json` now matches the validator for
  case-insensitive/symbol key combos, per-segment entry paths, `integrity.files` property
  paths and `maxItems` limits (`settings` 32 sections / 64 fields / 64 options, `keymap`
  64, `permissions` 7) with matching `too-many` errors. Added `ajv` (devDependency) and a
  shared valid/invalid corpus test asserting schema and `validateModulePack` agree (with
  documented exclusions for rules JSON Schema cannot express).

- M2a: read-only module pack loader and declaration-only placeholders (no code loading,
  evaluation or execution yet). Main scans the routed `modulepacks` category folder
  (`<base>/modulepacks/<packId>/`) asynchronously: rejects symlinks/junctions and special
  files, requires folder name = manifest id, caps `modulepack.json` at 256 KiB, validates
  with the shared M1 validator (leading UTF-8 BOM allowed), verifies every declared entry
  file and optional sha256 `integrity` with prototype-safe `Map` handling, caps scans at 64
  packs, and applies deterministic collisions (first lexicographic pack folder wins duplicate
  ids -> `duplicate-pack`; colliding shortcuts against global/tab/builtin/earlier pack
  bindings are disabled with a warning while the pack stays `ok`). Invalid packs never block
  startup or other packs. Added `HostAPI.listModulePacks()` / IPC
  `host:modulepacks-list` (no args, sender checked, manifests/diagnostics only; `BrowserHost`
  returns `[]`), `registerDeclarativePack(manifest)` in the renderer (pack metadata, module
  `EditorDef`s with post-collision shortcut and converted settings under
  `editors.<packId>/<moduleId>`, theme-token placeholder showing pack name/version/module
  id/description and the ja/en not-yet-supported notice), boot-time registration before
  keymap/screen with one-warning fallback to built-ins, and the existing `editor.missing`
  fallback (⚠) for layouts whose pack is absent/invalid/removed without rewriting saved ids.
  Module-local `keymap[]` entries stay unregistered until M3. Added unit/jsdom tests for the
  loader, IPC, boot fallback and declarative registry/settings/placeholder/missing fallback;
  E2E `tests/e2e/modulepack-loader.spec.ts` loads a real fixture pack from disk alongside an
  invalid pack and covers grouped picker, placeholder, shortcut, save/restart restore, pack
  removal -> ⚠ -> restore, and zero-pack startup scan timing (`html[data-modulepacks-ms]`).
  Updated ADR-0010 (M2a notes), DESIGN §8/§8.2, README, manual checklist, E2E coverage and
  open questions.
- M2b: module pack Settings pane and persisted enable/disable (still no code execution,
  install/uninstall or zip extraction). Added `<modulepacks>/modulepack.state.json`
  (`{ version: 1, disabled: [...] }`) with atomic writes, a serialized main-process controller,
  corrupt/unknown-version backup to `modulepack.state.bak.json` (primary untouched, all enabled
  with one warning), pack-id validation (never `builtin`, case-insensitive dedupe, max 64), and
  `listModulePacks()` now returning `{ packs, warnings }` with `enabled` per pack. Collision rules
  apply only to enabled packs; disabled packs are still validated/reported (invalid stays invalid)
  and skip shortcut claims/stripping. Added `HostAPI.setModulePackEnabled(packId, enabled)` / IPC
  `host:modulepacks-set-enabled` (string/boolean validation, sender check, `{ ok: true }` or
  `{ ok: false, reason: invalid-pack-id | builtin | unknown-pack | too-many | write-failed | unsupported }`);
  `unknown-pack` means not present as a valid `ok` scan; `BrowserHost` returns `unsupported`.
  Boot builds a pack catalog and skips disabled packs (restart/reload to apply; reloading does not
  clear registry entries), while disabled/invalid/missing modules keep saved qualified ids and show
  the missing-editor placeholder with localized reasons. Settings > Module packs lists the built-in
  pack first, then scanned packs with status/errors/warnings, a toggle (disabled for built-in and
  invalid packs), restart notice + reload button, empty state, open-folder action, ja/en strings and
  theme-token-only styles; toggle failures revert with an inline reason. `html[data-modulepacks-ms]`
  is now emitted only for E2E launches (`e2e=1`). Added unit tests for state sanitization/corruption/
  concurrency/write failures, disabled collision rules, boot/catalog/missing messages, IPC validation
  and the Settings pane, plus E2E `tests/e2e/modulepack-settings.spec.ts` (disable -> restart ->
  disabled placeholder/⚠ with state and settings preserved -> re-enable -> restart restore, invalid
  pack diagnostics, empty state and open folder). Updated ADR-0010 (M2b notes), DESIGN §6/§8/§8.2,
  README, manual checklist, E2E coverage and open questions.
- M2c: module pack import (folder or `.lmpack` zip) and uninstall, still without importing, evaluating
  or executing pack code. Added main-process `src/main/modulepack-import.ts` using `yauzl@3.4.0`
  (MIT; transitive `pend`) for stored/deflated regular-file zips with archive/file/total/entry/depth/
  compression limits, strict path/manifest/integrity/CRC validation and hidden `.staging-*`/`.backup-*`
  folders; renderer receives metadata + a single-use 10-minute token, never paths or file contents.
  Confirm revalidates staging and compares the existing manifest version, replaces same ids
  (including invalid existing packs) via backup/rename with rollback, preserves disabled state
  and clears stale state for fresh installs after placement; uninstall rejects
  built-in/unsafe/symlink paths, moves the folder to a hidden backup before removing disabled
  state, and deletes only inside the modulepacks category. Startup cleanup deletes staging
  leftovers and restores or deletes replacement backups; pending imports are capped at 4 and
  installer/state operations share one queue. Added prepare/
  confirm/cancel/uninstall IPC + preload/HostAPI/BrowserHost (`unsupported`) with sender and argument
  validation. Settings > Module packs adds import/uninstall buttons, a custom confirmation modal with
  replacement/downgrade warnings, localized errors, restart notice/reload, and atomic removal of
  `editors.<packId>/...` settings after uninstall. Added unit tests for archive/folder validation,
  replacement, uninstall, state cleanup, IPC and renderer flows plus E2E
  `tests/e2e/modulepack-import.spec.ts`. Single-top-level-folder archives with `modulepack.json` directly inside are auto-unwrapped before validation, while deeper or multi-root nesting stays rejected; added a real high-compression zip-bomb unit test. Updated ADR-0010 (M2c notes), DESIGN §8, README, manual
  checklist, E2E coverage, open questions and third-party notices/license check.
- M3a: manifest `assets` and `permissions` declarations (still no pack code execution or `keymap[]`
  registration). Added `assets?: string[]` (explicit regular files, max 256, safe paths without
  globs/whitespace, exact and case-insensitive duplicate rejection, conflicts with `modulepack.json`
  and `modules[].entry`, allowed as `integrity` targets) and `permissions?: string[]` (max 2:
  `commands`, `settings`; reserved `files` / `network` rejected with `reserved-permission`, other
  values `invalid-permission`; provisional M1 vocabulary replaced). JSON Schema and ajv parity
  corpus updated; `apiVersion` stays `1` (additive fields). Loader verifies each asset (`lstat`
  symlink rejection, regular file, existence, per-file/total size limits, integrity), adds
  metadata-only `permissions` and `assetCount` to `listModulePacks()` results and `missing-asset`
  failures. Importer accepts declared assets in archives and folders (undeclared files still
  `unreferenced-file`, missing asset reason `missing-asset`) and adds `permissions` to the
  confirmation summary. Settings > Module packs shows declared permissions and asset count; the
  import confirmation shows permissions (ja/en). Updated ADR-0010 (M3a notes), DESIGN §8, README,
  open questions, schema and unit tests (validator/schema parity, loader, importer, settings).
- M3b-1: execution consent, `lmpack://` protocol and asset extension allow-list (still no pack
  code execution, no iframe, no `keymap[]` registration). Assets must use a lowercase allow-listed
  extension (images/fonts/json/txt/md/csv/css/js/mjs) or fail with `unsupported-asset-type`;
  the shared extension→MIME table drives the validator, JSON Schema and protocol responses.
  Loader verifies exact on-disk letter case for entries/assets and skips integrity hashing for
  already-errored assets. Consent grants live in main-owned `modulepack.grants.json`
  (strict parsing: any malformed entry means all packs unconsented plus a raw `.bak` backup);
  import confirmation records a grant, uninstall removes it, rollback restores the exact
  previous snapshot, and Settings > Module packs shows consent state with allow/revoke
  (ja/en, restart to apply). Grants are bound to the exact pack version, and grants for
  folders that no longer exist are cleaned up on scan (skipped when the grants file is
  corrupt or the scan is truncated). IPC `setModulePackConsent(packId, granted)` never accepts a
  permission list from the renderer. The privileged `lmpack://` scheme serves only declared
  files of valid + enabled + consented packs from a startup snapshot (exact case-sensitive
  lookup, traversal/encoding/method rejection, per-request `lstat`, fixed MIME, `nosniff`,
  `no-store`); the shell is an empty frame with a per-response nonce CSP until M3b-2 embeds
  the SDK. Host CSP gains only `frame-src lmpack:`; subframes get no preload. Updated
  ADR-0010 (M3b-1 notes), DESIGN §8, design-module-runtime §9, README, manual checklist,
  E2E coverage and open questions.
- M3b-2: sandboxed iframe runtime, bridge API v1 and `keymap[]` registration. Valid + enabled +
  consented packs run one iframe per area instance (`sandbox="allow-scripts"` only, opaque origin,
  `allow=""`, `referrerpolicy="no-referrer"`, `lmpack://<packId>/?module=<id>`); unconsented packs keep
  the declarative placeholder (now stating consent is required). The shell embeds nonce'd base CSS
  (theme-token fallbacks) and the SDK (`src/main/modulepack-sdk.js` via `?raw`); the SDK accepts
  `lm:init` from the parent exactly once, imports the entry, and calls `activate(api)` with
  packId/moduleId/lang/root/theme/assetUrl/commands/settings/log plus theme/lang/visibility/dispose
  subscriptions; nothing is exposed globally. Bridge v1 over a transferred MessagePort
  (`{v:1,id,kind,method,params?,result?,error?}`): `commands.register/unregister` (`commands`),
  `settings.get` (own values, read-only, `settings`), `log.write` (no permission, length-capped);
  host events `command.invoke`, `settings.changed`, `lifecycle.visible/dispose`, `theme.changed`,
  `lang.changed`; strict shape/length validation, 200 msg/s rate limit with disconnect on flooding,
  10 s request timeout, 5 s watchdog ping with an unresponsive overlay (reload/disable) after 15 s.
  Manifest `keymap[]` registers as host commands `module:<storedId>:<command>` in scope
  `editor:<storedId>`; unregistered commands warn and do nothing, keys already bound globally are
  disabled individually with Settings diagnostics, and `keymap.json` overrides win over editor
  defaults. Unhandled non-IME keydowns inside the iframe are forwarded to the host, contained as
  untrusted input (pack code can forge bridge messages): accepted only after `lifecycle.ready`,
  only Ctrl/Alt/Meta chords or F1-F24, at most 20/s, pinned to the sending module's own area and
  to an allowlist of harmless host commands (maximize, fullscreen, module switch, header,
  menus, settings/layout dialogs); split/join/swap, area-to-window, undo/redo, workspace
  switching and quit do not fire while a module iframe has focus. The protocol also gates on
  `Sec-Fetch-Dest` when present (shell iframe-only; assets never documents/frames; Electron
  sends none for custom schemes, measured), iframe load initializes
  the bridge once, and the SDK accepts only pack-relative entry paths. Cross-pack
  asset reads are refused by a per-launch per-pack token in asset URLs
  (`lmpack://<host>/<token>/<path>`, embedded in the shell; `api.assetUrl()` builds them) plus a
  Referer host check, because CSP host-source matching does not pin custom schemes to one host and
  opaque-origin requests carry no Referer; the scheme is registered with `corsEnabled` so module
  imports from the opaque origin work under the shell CSP. New docs/module-api.md and
  docs/module-api.d.ts; fixture packs under tests/fixtures/modulepacks with runtime E2E
  (rendering, keymap command from host and iframe focus, settings get/change, permission-denied,
  `window.layoutHost` undefined, `parent.document`/`localStorage` throw, CSP inline-script/fetch
  block, cross-pack fetch/import block, unconsented pack never runs) and an opt-in `@probe`
  isolation spec (infinite-loop module; not in normal CI). Updated ADR-0010 (M3b-2 notes),
  DESIGN §8, design-module-runtime §9, README, manual checklist, E2E coverage and open questions.
- M3c-1: live revocation. Revoking execution consent, disabling, uninstalling, or replacing a
  pack now stops its running modules immediately in every window (iframe/bridge/timers destroyed,
  reason-specific restart placeholder without a reload button; saved layout ids untouched) and
  stops `lmpack://` serving for it (shell/assets 404). The protocol registry is revocable
  (`has`/`revoke`, no live re-add); unload triggers fire inside the shared queue only after the
  change persists/commits, so failed writes and rollbacks never stop a pack. Main broadcasts
  `host:modulepacks-unload` to all windows (`HostAPI.onModulePackUnload`, validated in preload,
  no-op in BrowserHost); the window that made the change takes the same path. Granting consent,
  enabling, and fresh imports still apply after restart. Main also exposes
  `currentGrantedPermissions(packId)` (latest grants, empty after revoke) for future
  side-effecting capability checks. Settings restart notice distinguishes "running modules were
  stopped" from "restart to apply". Unit tests (registry revoke, trigger/rollback rules, current
  permissions, runtime unload of multiple instances, boot subscription) and
  `tests/e2e/modulepack-live-revoke.spec.ts` (revoke across two windows, disable, uninstall,
  replacement; shell 200 -> 404). Updated ADR-0010 (M3c-1 notes), DESIGN §8, module-api,
  README, manual checklist, E2E coverage and open questions.
- M3c-2: per-module private storage (permission `storage`). Manifests may declare `storage`
  (schema/validator/ajv parity, ja/en labels; existing grants without it require re-consent).
  Bridge methods `storage.get/set/remove/keys` and SDK `api.storage.*` (Promise) with JSON-safe
  values, per-module namespaces, and quotas (key 128 chars, value 256 KiB serialized, 512 keys
  per module, 5 MiB per pack; `quota-exceeded` beyond). Main stores one routed data file per
  pack (`modulepack.data.<packId>`), debounced 500 ms, atomic, flushed on quit, on the shared
  module-pack queue; corrupt files back up to `.bak`, read as empty, warn once. Main checks the
  current grant (and that the pack is still served this launch) on every operation, so
  revoke/disable/uninstall/replace cut access immediately. Settings shows storage usage bytes
  and a confirmed delete-data button for storage-declaring packs; uninstall deletes the data
  (confirmation text updated, snapshot rollback), replace/disable/revoke keep it. Also fixes the
  M3c-1 review gap: list results carry `servedThisLaunch`, and a re-granted/re-enabled/replaced
  pack shows a restart placeholder in new windows instead of a 404 iframe. Unit tests (storage
  quotas/debounce/corrupt/rollback, bridge validation, consent re-grant, settings delete,
  installer data handling, IPC validation, SDK) and `tests/e2e/modulepack-storage.spec.ts`
  (persistence across restart, permission-denied, uninstall deletes data) plus an A0 case in
  `modulepack-live-revoke.spec.ts`. Updated ADR-0010 (M3c-2 notes), DESIGN §8, module-api
  (md + d.ts), README, manual checklist, E2E coverage and open questions.
- M3c-3: network permission declaration and consent model (no traffic yet). Manifests may
  declare `network` with a required `network: { hosts }` block (1-8 exact lowercase ASCII
  host names; no wildcard/port/scheme/path, IP literals, `localhost`, or
  `.local`/`.localhost`/`.internal`; uppercase rejected) — schema/validator/ajv parity,
  ja/en labels; `files` stays reserved. Granted hosts are recorded in the grant
  (`hosts`, sorted; grants file stays version 1) and executability requires declared
  hosts to be a subset of granted hosts, so editing a hand-placed manifest to add a host
  requires re-consent while removing one stays executable. Import/consent dialogs and the
  settings pack row list the allowed hosts (replacement import highlights newly added
  hosts). Pure policy only: host validation, URL normalization (https, 443, no
  userinfo/fragment, IDN rejected), exact-match check, and resolved-address classification
  (private/loopback/link-local/CGNAT/multicast/reserved blocked; IPv4-mapped/NAT64/6to4
  judged by the embedded IPv4) with boundary unit tests. No bridge method, SDK API, or
  network I/O is added. Unit tests (policy, schema parity, grant parse, host re-consent,
  import hosts, settings display) and `tests/e2e/modulepack-network.spec.ts` (unconsented
  pack does not run, consent dialog lists hosts, runs after consent + restart). Updated
  ADR-0010 (M3c-3 notes), DESIGN §8, module-api, README, manual checklist, E2E coverage
  and open questions (M3c-4 transport decision, API key storage).
- M3c-4: `network.fetch` implemented (transport option A, owner decision
  2027-01-01). Bridge method + SDK `api.network.fetch(url, init?)` proxied by
  main: served-registry + live grant check, URL normalization, exact match
  against granted hosts (never the manifest), main-side DNS resolution with
  every address required public, connection pinned to a validated IP via Node
  `https` lookup override with SNI/certificate verification by host name
  (never disabled; system proxy and internal CAs unsupported). Methods
  GET/HEAD/POST/PUT/PATCH/DELETE, header denylist (Host/Cookie/Origin/
  Referer/Content-Length/Transfer-Encoding/Upgrade/Connection/Proxy-*/Sec-*/
  Accept-Encoding/Expect/TE/Trailer/Keep-Alive/User-Agent), max 32 headers, string body max 1 MiB (not on
  GET/HEAD), manual redirects max 5 with per-hop revalidation and
  Authorization dropped cross-host, response max 2 MiB cut off while
  streaming, UTF-8 text, `set-cookie` stripped, no cookies sent/stored, no
  cache, fixed User-Agent, timeout default 30 s (1-60 s, whole request).
  Limits: 4 concurrent per pack, 16 global, 60/minute per pack token bucket.
  In-flight requests are aborted on revoke/disable/uninstall/replace
  (`disposed`); logging is packId/method/host/status/bytes only. Consent
  contents are now cross-checked (M3c-3 review): granting sends what the
  dialog showed as `expected`, main records only on exact match with its
  fresh scan (`changed` otherwise, nothing recorded; renderer reloads).
  `files` stays reserved. Unit tests with injected resolve/transport (no real
  network), bridge/IPC/SDK/settings tests, and e2e (granted pack requesting an
  undeclared host gets `host-not-allowed`; pack without the permission gets
  `permission-denied`). Updated ADR-0010 (M3c-4 notes), DESIGN §8, module-api
  (md + d.ts), README, manual checklist, E2E coverage and open questions.
  Review follow-up: pinned lookup answers Node 20+ `autoSelectFamily`
  (`all: true`) with `autoSelectFamily: false` on the request, connect-stage
  failures fall back across up to 4 validated addresses under the shared
  timeout, and a real-socket unit test covers the production transport
  against a local self-signed TLS server (test-only fixture).

- M3c-5: `files` permission implemented (user-chosen files only). Bridge
  methods `files.open/save/readText/writeText/release` + SDK `api.files.*`
  (10-minute dialog timeout). A pack never names a path: main runs the
  native dialog (parented to the sender window; title host-built from the
  manifest name/locale; hidden module or unfocused window refused) and
  returns an opaque single-mode handle (`fh_` + base64url random) plus the
  base name. Handles are pack+module bound, launch-only, max 32 per pack
  (LRU). Every operation re-verifies realpath/lstat, so symlink swaps of
  the file or its parent are `path-denied`. Protected roots (data
  directory and categories, app install/executable directories, resources,
  Electron `userData`) are refused for
  read and write; save destinations reject executable extensions
  (denylist), alternate-data-stream names and trailing dot/space;
  `suggestedName`/`accept` are strictly validated, never rewritten.
  UTF-8 text only, max 1 MiB both ways (`quota-exceeded`,
  `invalid-encoding`, BOM stripped); writes are temp-file + rename.
  Dialog abuse limits: one at a time globally, 10/minute per pack,
  3 consecutive cancels impose 30 s `rate-limited`; unloading during a
  dialog discards the selection (`disposed`) and revokes all handles.
  `files` is no longer reserved (reserved set empty; mechanism kept);
  newly declaring it against an older grant requires re-consent. Unit
  tests with injected dialog/fs (no real dialogs/files), bridge/IPC/SDK/
  settings tests, and e2e with stubbed native dialogs (open/read,
  save/write, protected path, missing permission). Updated ADR-0010
  (M3c-5 notes), DESIGN §8, module-api (md + d.ts), README, manual
  checklist, E2E coverage and open questions.

## [0.2.0] - 2026-12-19

Release preparation for v0.2.0: version bump, documentation refresh, keymap table test, release process,
third-party notices.

- License: the project is now GPL-3.0-or-later.

- P1: real-app drag frame measurement `tests/e2e/drag-frames.spec.ts`. Real Electron app; 12 clock
  areas in a 4x3 grid; headers visible; scenario (a) border back/forth 120 moves ~2 s; scenario (b)
  corner split preview 60 moves; scenario (c) (a) at UI font size 24; 3 runs/scenario; per-run
  frame mean / p50 / p95 / p99 / max / dropped (>20 ms) + long tasks; CDP `LayoutCount`,
  `LayoutDuration`, `RecalcStyleCount`, `RecalcStyleDuration`, `ScriptDuration`, `TaskDuration`;
  raw JSON. CI `workflow_dispatch`, `windows-latest`, run `48919688320`. CI median p95
  (a/b/c) **15.7 ms**; max across runs (a/b/c) **15.8 / 15.7 / 15.7 ms**; p95 <= 20; scenario
  (a)/(b) max <= 50; `longTasks` + `droppedOver20ms` = 0. Condition `median p95 <= 16.7 ms` met
  with margin; **keep `left/top`; no renderer change.** **[ADR-0007](docs/adr/0007-drag-positioning.md).**
  Requirements §3 wording updated to `drag holds 60fps (p95 frame <= 20 ms); positioning may use
  left/top or transform`. Local `LAYOUTAPP_PERF_E2E=1` runs: 3. Synthetic PR24 closed + not reused.
- T11: docs and release preparation for v0.2.0. Rewrote README (Japanese primary + short English;
  generated keyboard-shortcuts table tested against `src/renderer/keymap.ts`; features; Windows 10/11;
  installer vs portable; SmartScreen; data/storage locations `Settings > Storage`, `LAYOUTAPP_DATA`,
  `--data-dir`, `location.json`; settings overview; development setup from `.nvmrc`, `npm ci`, `npm run
  dev/build/test/test:e2e`, `pack` / `dist:win` on CI only; project layout; docs links); CHANGELOG
  restructure into released v0.1.0 + v0.2.0; requirements-v0.1.0 header + §6 updates; DESIGN fixes
  (migration notes, plugin manifest / settings, header modes, storage categories, roadmap); open
  questions resolved / re-dated + owner-decision notes; blender-behavior status per item + unverified
  list; version bump `package.json` / `package-lock.json` to `0.2.0`; packaging artifact names check;
  `docs/RELEASING.md`; `AGENT.md` → one-line pointer to canonical `AGENTS.md`; PR template check;
  `THIRD_PARTY_NOTICES.md` for bundled Inter / Noto Sans JP / JetBrains Mono + packaged inclusion.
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

### Added
- FX1 (v0.2.0 GUI verification fixes):
  - **F-5 UI size**: Settings' UI font-size number field edits a draft, commits/clamps on
    Enter/blur and supports ↑/↓ stepping; invalid or empty input reverts to the stored value.
    Per-setting reset works at 10/16/24 px. Added global command `app.resetUiSize` (`Ctrl+0`,
    shows in the README shortcut table) to restore the default size, and made the settings pane
    and tab strip scroll so the footer/reset and all topbar tabs stay reachable at size 24.
  - **E-3 `keymap.json`**: `Keymap` strips a UTF-8 BOM, tracks load status/override count and
    reports per-entry problems (bad JSON/shape/key/scope, unknown global/tabs command) in
    Settings > Keymap with the exact file path and an open-folder button; README documents the
    path, format and a `{ "bindings": [...] }` example. Regression E2E writes `keymap.json`
    before launch.
  - **F-7 editor i18n**: built-in editor titles and the memo placeholder follow the UI language
    (unsubscribe on dispose); ja/en parity unit test over built-in editors/settings.
  - **B-4 join hint**: clicking a target area in join mode (instead of dragging to a corner) shows
    a short localized toast telling the user to drag toward the area to join; join behavior is
    unchanged.
  - **A-3 installer**: English/Japanese NSIS `LangString`s for the Data folder page, Browse
    button/picker, hint under the field and the uninstaller confirmation (data folder and
    `location.json` are kept); Browse is keyboard-activatable via `NSD_OnClick`; the language
    follows the OS UI language with English fallback (no language selector); silent
    install/uninstall behavior is unchanged.
  - Added `docs/manual-checklist.md` for the remaining human-only checks and linked it from
    `docs/RELEASING.md`.

## [0.1.0] - 2026-12-05

First public release (tag `v0.1.0`, published with unsigned Windows **portable** + **NSIS installer**
artifacts `layout-app-0.1.0-portable.exe` / `layout-app-0.1.0-setup.exe`; contents: T01–T13 plus
hardening; Windows; no Linux). Release notes: https://github.com/OArikui/layout-app/releases/tag/v0.1.0

Note: published without a license file (all rights reserved); the license applies from 0.2.0.

- T13: configurable storage locations. Added category folders (`layouts`, `presets`, `themes`,
  `keymap`, `settings`, `logs`) under a configurable base, a fixed `location.json` bootstrap
  (`userData` or portable `data`) with `LAYOUTAPP_DATA` > `--data-dir` > `location.json` `base` >
  portable > `userData` priority, path validation, copy/move with conflict confirmation and atomic
  writes, a Settings → Storage dialog (own widgets, ja/en, read-only env/argv sources, restart),
  `HostAPI.storageInfo/previewStorage/setStorage/pickFolder/openFolder/restart`, a routed data
  store, NSIS installer data-folder page with `/DATADIR` silent install, CI installed-app smoke
  test, unit/E2E tests and ADR-0006/docs updates. See `docs/packaging.md` for the new on-disk layout.
- T10: Windows packaging. `electron-builder.yml` produces unsigned Windows artifacts
  (`layout-app-<version>-portable.exe`, `layout-app-<version>-setup.exe`; NSIS installer page added
  in T13); placeholder icon, asar packaging; Linux AppImage block disabled. Added `npm run pack` /
  `npm run dist:win`, a Windows `package` CI job on `workflow_dispatch` and `v*` tags, artifact
  upload (14 days), draft release attachment and a packaged Playwright smoke test. Documented data
  locations, release steps and unsigned-exe behavior in `docs/packaging.md`.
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
