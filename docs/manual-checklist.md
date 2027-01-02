# Manual checklist

These are the checks from the v0.2.0 GUI verification report that could not be made deterministic
as automated Playwright/unit tests. Run them on **Windows 10/11** with a real keyboard and IME
(Japanese input) before publishing a release. Use a temporary data folder when possible:

```
set LAYOUTAPP_DATA=C:\temp\layout-app-manual
npm run build
npx electron .
```

(or install/run the packaged build from the release artifacts). Check each item and keep the
unchecked items visible in the release PR until the owner has verified them.

## IME and text input

- [ ] **IME composition in the workspace tab rename.** Double-click a tab, type Japanese with the
      IME, convert candidates with Space/Enter, and confirm the committed name. Enter during
      composition must not submit, Escape must not close the editor mid-composition, and clicking
      elsewhere must commit/cancel exactly as before.
- [ ] **IME composition in Settings search.** Type Japanese in the search field while converting;
      the result list must update only after the composition is committed, and no shortcut
      (for example `Ctrl+0`) must fire while composing.
- [ ] **IME composition in dialogs.** Repeat in the layout/preset/confirmation dialogs: Enter during
      composition must not trigger the default button, and the caret/selection must not jump.

## Dragging and pointer behavior

- [ ] **Drag smoothness.** Drag borders and corners for several seconds in a busy layout (many
      areas, a clock running) at the default size and at UI size 24. The drag preview must follow
      the pointer without visible stutter, and the committed layout must match the preview.
- [ ] **Tab drag and Escape.** Drag a workspace tab by a few pixels and press Escape before
      releasing. The tab order and active tab must be unchanged, and the drop indicator must
      disappear. Then drag normally and confirm the reorder is applied once (single undo step).
- [ ] **Alt+Arrow is disabled during tab rename.** Start renaming a tab and press
      `Alt+Left`/`Alt+Right` (and `Alt+Shift+Arrow`). The rename editor must keep focus and the
      tab order must not change; after committing/cancelling, Alt+Arrow reorders again.

## Scrolling and keyboard widgets

- [ ] **Tab strip horizontal scroll with many tabs.** Open enough workspaces that the strip
      overflows. Mouse-wheel/trackpad scroll and drag-auto-scroll must reach every tab, the active
      tab must stay visible, and the strip must not push the window layout out of bounds.
- [ ] **Home/End and typeahead in dropdowns.** Open the editor and language dropdowns. `Home`/`End`
      must jump to the first/last item, printable characters must jump to a matching item
      (typeahead), and Enter must select the highlighted item without closing the wrong control.
- [ ] **Focus returns after Escape in Settings.** Open Settings, move focus into a field/section,
      then press Escape. Focus must return to the control that opened Settings (not to `body`), and
      the dialog must close with no pending changes left behind.

## Windows and shortcuts

- [ ] **Restart restores extra windows.** Duplicate an area into a new window (`Ctrl+Alt+N`), move
      the extra window, quit the app normally, and relaunch with the same data folder. The extra
      window and its area contents must be restored at the expected position/size.
- [ ] **Move conflict list and overwrite confirmation.** In Settings > Storage, move a category
      onto a folder that already contains files. The conflict list must name the affected files,
      the overwrite confirmation must be explicit, and cancelling must leave both folders intact.
- [ ] **`Ctrl+Alt+T` while a dialog is open.** Open a dialog (layout, settings, confirmation) and
      press `Ctrl+Alt+T`. The theme must either change safely or be ignored while the dialog keeps
      its own colors readable; it must not leave the dialog partially themed or throw.
- [ ] **High-DPI sharpness.** On a 125%/150%/200% display (or with
      `--force-device-scale-factor=2`), inspect text, 1px borders, split handles and the tab strip.
      They must be crisp (no half-pixel blur), hit targets must stay the expected CSS size, and
      dialogs must stay inside the screen.

## Module packs (M2a loader / M2b enable-disable / M2c import-uninstall)

### v0.3.0必須: import / consent / execution / live revocation, storage, network, files

The items from **Import archive or folder** through **User-chosen files
(M3c-5)** below are required for v0.3.0, together with the additional
v0.3.0 items after them and the basic smoke items at the end of this
file.

Use a temporary data folder (`LAYOUTAPP_DATA`) and create
`<data>/modulepacks/acme.tools/modulepack.json` plus the declared entry file (for example
`modules/scratchpad.js`; the code is never executed in M2a/M2b). Also place a valid `clock`
module layout and an invalid pack folder if checking diagnostics.

- [ ] **Valid pack appears grouped with a placeholder.** Restart the app. The area module picker
      lists a separate group for the pack name (default grouping) with its module. Selecting it shows
      the declaration-only placeholder with module title, pack name, version, module id, description
      and 「このモジュールのコード実行は未対応です(今後対応予定)」. Switch to English and confirm the
      English notice and metadata update. No pack code runs and the placeholder uses only theme colors.
- [ ] **Shortcut and settings category.** The module's declared shortcut (e.g. `Shift+F5`) switches the
      hovered area to the module; a shortcut colliding with a built-in/global binding is not bound while
      the pack still loads. Settings shows a category for the module with the declared fields, and edits
      persist in `settings.json` under `editors.<packId>/<moduleId>`.
- [ ] **Removal fallback and restore without rewriting layout.** Save a layout using the pack module,
      quit, remove the pack folder, and restart. The area shows the existing missing-module placeholder and
      ⚠ in the picker; `layout.main.json` still contains the qualified id. Restore the pack folder and
      restart; the module placeholder and title return.
- [ ] **Invalid pack isolation.** Place an invalid pack folder (bad `modulepack.json`, missing entry,
      folder/id mismatch, or a manifest over 256 KiB) next to a valid pack. The app still starts with
      built-in modules and the valid pack; the invalid pack is absent from the picker. If supported on the
      machine, a symlinked/junction pack folder or content is rejected as invalid.
- [ ] **Module packs Settings pane.** Open Settings > モジュールパック. Confirm the built-in pack is listed
      first and cannot be toggled, the valid pack shows its version/status, and the invalid pack shows its
      validation errors with a disabled toggle. Switch to English and confirm all labels, statuses and
      errors translate. Theme colors only; keyboard and mouse both operate the toggle, reload and
      open-folder buttons.
- [ ] **Disable and restore a pack.** Turn off `acme.tools`, confirm the restart notice appears, and check
      `<data>/modulepacks/modulepack.state.json` contains `{"version":1,"disabled":["acme.tools"]}`.
      Quit and relaunch: the pack is absent from the area picker, its module-local settings remain in
      `settings.json`, and an area saved with `acme.tools/...` shows the missing-module placeholder (⚠ in
      the picker) with the saved qualified id still in the layout file. Turn it back on, relaunch, and
      confirm the placeholder and module settings return. No pack code runs at any point.
- [ ] **State file corruption.** Quit, replace `modulepack.state.json` with invalid JSON (or an unknown
      version), and relaunch. All packs load again with one warning; the raw file is preserved as
      `modulepack.state.bak.json` and the primary is unchanged until the next toggle write.
- [ ] **Reload does not re-register.** After toggling a pack, click reload (or restart) and confirm the
      picker/placeholder state updates without duplicate modules; toggling an invalid or built-in pack is
      rejected (`unknown-pack` / `builtin`) and any write failure (`too-many` beyond 64 disabled) reverts
      the checkbox with an inline reason.
- [ ] **Empty packs state and open folder.** Remove all valid pack folders and open Settings > モジュールパック:
      the empty-state message appears, built-in remains listed, and open-folder opens the active
      `modulepacks` data folder.
- [ ] **Import archive or folder.** In Settings > モジュールパック choose a valid `.lmpack` zip and a valid
      pack folder. Confirm the custom dialog shows name, version, author, pack id and module count, and
      Cancel leaves no files behind. Confirming installs into `<data>/modulepacks/<packId>/`, shows the
      restart notice, and after reload/restart the module is available. No pack code runs (placeholder).
- [ ] **Replacement and downgrade warning.** Import a newer version of the same id, then an older one:
      both confirmations warn about replacement, the older one warns about downgrade, and settings under
      `editors.<packId>/...` and enabled/disabled state survive replacement. A failed import/confirm shows
      a localized reason and leaves the existing pack usable.
- [ ] **Uninstall and cleanup.** Uninstall a non-built-in pack from Settings > モジュールパック, confirm the
      dialog, and verify its folder and `editors.<packId>/...` settings namespaces are gone; a saved layout
      using it shows the missing-module placeholder after restart/reload. Built-in cannot be uninstalled.
- [ ] **Assets and permissions declarations.** Add `"assets": ["assets/icon.png"]` and
      `"permissions": ["commands", "settings"]` to a valid pack (with the file present), import or reload it:
      the pack detail and import confirmation show the declared permissions and only the asset count in
      ja/en. Remove the asset file to see the invalid `missing-asset` diagnostic; undeclared files are still
      rejected on import. `files` / `network` appear as reserved errors, and no code runs.
- [ ] **Execution consent.** Hand-place a valid pack folder and open Settings > モジュールパック: it shows
      許可が必要 / Consent required. Choose 実行を許可… / Allow execution…, confirm the dialog lists the
      declared permissions and states the pack's code will run (ja/en), and check
      `<data>/modulepacks/modulepack.grants.json` records the grant; the row then shows 許可済み / Granted
      and offers 実行を取り消す / Revoke execution, including while the pack is disabled (shown as
      許可済み(無効) / Granted (disabled)). Importing a pack records consent without the extra dialog,
      replacement with added permissions highlights them, and uninstall removes the grant.
      Hand-swap the folder for a different version of the same pack id: consent is required again
      (grants are version-bound). Delete the folder by hand, reload, and check the grant is gone from
      `modulepack.grants.json`. Corrupt `modulepack.grants.json` (or one malformed entry): every pack
      shows consent required with one warning and the raw file is kept as `modulepack.grants.bak.json`.
      No pack code runs yet (placeholder only).
- [ ] **Consented pack execution (M3b-2).** With a consented pack installed, place its module in an
      area: it renders inside the area, its `keymap[]` key fires the registered command both with
      host focus and after clicking into the module, host shortcuts (Ctrl+Space maximize) still work
      while the module has focus, and changing the module's settings in Settings updates it live.
      Theme and language switches update the module. An unconsented pack shows the consent-required
      placeholder and never runs. A key that collides with a global binding is listed in
      Settings > Module packs diagnostics and does not fire. A module that hangs shows the
      unresponsive overlay with reload/disable after ~15 s.
- [ ] **Live revocation (M3c-1).** With a consented pack running (ideally in two windows),
  revoke its execution consent in Settings: every instance stops immediately with the
  revoked placeholder (no reload button) and the Settings notice says running modules were
  stopped. Repeat for disable, uninstall, and same-id replacement import (old version stops;
  new version applies after restart). Granting/enabling/fresh import still need a restart.
  After restart the saved layout shows the correct state for each case.
- [ ] **Private storage (M3c-2).** With a consented `storage` pack, save a value, restart the
  app, and confirm it reads back. Settings > Module packs shows the usage bytes and a
  delete-data button (confirmation; usage drops to 0). Uninstalling the pack states its data
  is deleted too and the data file is gone. Revoking consent or disabling stops storage
  access immediately; re-granting/re-enabling in the same launch shows the restart
  placeholder (also in a new window), never a broken iframe.
- [ ] **Network declaration and consent (M3c-3).** Hand-place a pack declaring `network`
  with `network.hosts`: it shows the consent-required placeholder and does not run.
  Settings > Module packs lists the allowed hosts in the pack row; the consent dialog
  bullets them under the permission and notes that adding a host requires consent again.
  After granting and restarting, the module runs. Editing the
  manifest to add a host makes it consent-required again; removing a host keeps it
  granted. Importing a replacement that adds hosts highlights the newly added hosts.
  Check ja and en wording.
- [ ] **Network fetch (M3c-4).** With a consented `network` pack, GET a real declared
  host (public HTTPS API) and confirm status/body come back; request an undeclared
  host and confirm `host-not-allowed` with no traffic; start a slow request and
  revoke consent (or disable/uninstall) mid-flight and confirm it aborts
  (`disposed`) and the module stops. Confirm no cookies are sent/stored and the
  fixed `LayoutApp-ModulePack/<version> (<packId>)` User-Agent is seen server-side
  if observable. Editing the manifest between opening the consent dialog and
  confirming shows the pack-changed message and records nothing. On the
  real machine, GET a declared public-API host and confirm it succeeds;
  record the Electron and Node versions used for that check (the pinned
  lookup depends on Node 20+ `autoSelectFamily` behavior).
- [ ] **User-chosen files (M3c-5).** With a consented `files` pack on the real
  machine, open a text file through the native dialog (title names the pack)
  and confirm its contents read back; cancel once and confirm `null` handling;
  save to a new file and to an existing file and confirm the contents on disk
  and that no temp file remains. Pick a file inside the data directory and
  confirm `path-denied`; try saving as `evil.exe` and confirm `path-denied`.
  In the packaged build, pick a file inside the install directory (the
  folder containing the executable) and confirm `path-denied`.
  Hide the module (other workspace / maximized sibling) and confirm no dialog
  appears. Revoke consent (or disable/uninstall) with a handle held and
  confirm further reads/writes fail and the module stops; re-granting in the
  same launch shows the restart placeholder and old handles stay invalid
  after restart. Check ja and en dialog titles and permission wording.
### v0.4.0必須: secrets / module permissions / folders / isolation probe

The four items from **Secrets storage with real DPAPI** through
**User-chosen folders** below, plus the **Isolation probe** item, are
required for v0.4.0. Items not marked v0.3.0必須 or v0.4.0必須 may be
done after the release （リリース後でよい）.

- [ ] **Secrets storage with real DPAPI (M4a-1, v0.4.0必須).** On the real Windows machine,
  hand-place or import a consented `network` + `secrets` pack. Settings >
  Module packs shows the シークレット section (label, destination hosts,
  未設定, protection note). Enter a dummy API key and save: status becomes
  設定済み, the input is empty, and
  `<data>/modulepacks/modulepack.secrets.<packId>.json` contains no
  plaintext. Restart the app: status is still 設定済み. Delete the secret:
  status returns to 未設定 and the file/entry is gone. Save again, then
  revoke consent (and separately uninstall): the secrets file is deleted.
  Check ja and en wording.
- [ ] **Secret injection against a real API (M4a-2, v0.4.0必須).** On the real Windows
  machine, use a consented `network` + `secrets` pack declaring a real
  public API host. With no secret set, `api.secrets.has(id)` is `false`
  and an `auth` fetch fails with `secret-unavailable`. Enter a real API
  key in Settings: `has` becomes `true` and the `auth` fetch returns 200
  from the API. Replace the key with a wrong value: the same fetch
  returns 401 (proving the header carries the stored value, not a pack
  constant). An `auth` fetch to a granted network host outside the
  secret's hosts fails with `host-not-allowed`, and a redirect from the
  secret host to another granted host arrives there without the header
  if observable. Confirm the key appears in no pack-visible response,
  error, or log. Record the Electron and Node versions used for this
  check (header sending and `safeStorage` behavior depend on them).
- [ ] **Per-module permission narrowing (M4b, v0.4.0必須).** On the real Windows
  machine, hand-place or import a pack with two modules where one declares
  a narrower `permissions` subset (e.g. only `storage` in a
  `network` + `secrets` + `storage` pack). Settings pack detail and the
  consent dialog show the module × permission table with the narrowed
  module's cells off (check ja and en). After granting and restarting, the
  narrowed module's `network.fetch` and `api.secrets.has` fail with
  `permission-denied` while its storage works, and the sibling module
  keeps every pack permission. Entering a non-ASCII secret value in
  Settings is refused with the printable-ASCII message. Switch between
  the narrowed and the inheriting module in the same pack and confirm
  `secrets.has` and `fetch` results change accordingly, and that the
  module × permission table scrolls horizontally at a narrow window
  width instead of breaking the layout.
- [ ] **User-chosen folders (M4c, v0.4.0必須).** With a consented `folders` pack on
  the real machine, open a folder through the native directory dialog
  (title names the pack; check ja and en titles and the consent wording
  「選んだフォルダ内の一覧表示とテキスト読み取り」 / "List and read
  text inside a user-chosen folder" in Settings, the consent dialog and
  the import confirmation) and confirm listing and text reads work;
  cancel once and confirm `null` handling. Try choosing a drive root
  (`C:\`), the data directory, a folder containing the data directory,
  and — in the packaged build — the install directory (the folder
  containing the executable) and a folder containing it: each must show
  the broad-folder warning dialog (D10; cancel is the default, ja/en);
  declining is `path-denied`, allowing grants listing/reading for that
  handle and launch only. Inside a chosen folder, confirm reading `.ssh/config`
  (or a `.env` file / `*.pem`) is `path-denied` while the parent
  listing still shows the entry, and that a symlink/junction inside the
  folder neither appears in the listing nor can be read or descended
  into (create a junction with `mklink /J` on Windows). Hide the module
  and confirm no dialog appears. Revoke consent (or disable/uninstall)
  with a handle held and confirm further list/read calls fail and the
  module stops; old handles stay invalid after restart. The e2e spec
  stubs the dialog, so this real-dialog pass is the only native-dialog
  verification. Also confirm: choosing the home directory itself asks
  for the same confirmation; choosing `~/.ssh` directly is
  `path-denied` with no confirmation offered; an 8.3 short-name path
  resolves before judging, a UNC share root asks for confirmation; a
  `.env` / `*.pem` inside a confirmed broad folder is still
  `path-denied`; and a folder under OneDrive (redirected Documents)
  lists and reads normally.
- [ ] **Storage quota (v0.3.0必須).** With a consented `storage` pack, write values up to
      the per-value (256 KiB), key-count (512/module) and per-pack (5 MiB) limits:
      writes beyond each limit fail with `quota-exceeded` and existing data stays
      readable; Settings usage matches the stored total.
- [ ] **Network non-public refusal (v0.3.0必須).** With a consented `network` pack,
      request a declared host that resolves to a private/loopback address (or a
      hand-edited manifest host such as an IP literal / `localhost`): the pack is
      rejected at declaration/consent or the fetch fails with `host-not-allowed`
      and no connection is made.
- [ ] **Files ADS and reserved names (v0.3.0必須).** With a consented `files` pack,
      try saving as `note.txt:stream`, `CON.txt`, and a name ending in a dot or
      space: each is refused (`path-denied` / `invalid-params`) and no file is
      created.
- [ ] **Isolation probe after Electron updates (v0.4.0必須).** Sandboxed-iframe process isolation depends on
      Chromium; after every Electron upgrade, re-run the infinite-loop probe
      (`LAYOUTAPP_PROBE=1 npx playwright test tests/e2e/modulepack-probe.spec.ts --grep @probe`)
      on Windows and Linux and record `PROBE-RESULT` plus the Electron and
  Node versions in `docs/open-questions.md` (v0.4.0 record next to the
  v0.3.0 one). If the host
      stops responding, stronger isolation is required before widening the API.
- [ ] **Asset extension allow-list.** Declare an asset with an uppercase or disallowed extension
      (`.PNG`, `.html`, `.wasm`, no extension): import/reload rejects it as `unsupported-asset-type`
      with a localized message; allow-listed assets (png/css/json/js etc.) still import.
- [ ] **Unsafe input rejection.** Try an invalid archive/folder (path traversal, symlink/junction, encrypted
      or oversized entry, missing manifest/entry/asset, integrity mismatch): it is rejected with a localized error
      and no partial pack appears in `modulepacks`.
- [ ] **Per-module permission caps (D6, v0.5.0必須).** With a consented
      two-module pack (e.g. `commands` + `storage` + `network`), set one
      module's cap to `storage` only and the other's to none (Settings
      once integrated, or hand-edit `modulepack.grants.json` to grants
      v2 with a `modules` map and restart): the capped module's storage
      works while `network.fetch`/commands fail with `permission-denied`,
      the empty-cap module still renders but every permission API is
      denied, and the pack still shows 許可済み / Granted. Remove the cap
      (or the `modules` entry) and confirm full pack permissions return
      after reload/restart. Hand-edit a cap beyond the pack grant (or an
      unknown permission): every pack shows consent required with one
      warning and the raw file is kept as `modulepack.grants.bak.json`.
      Start from a v1 grants file: consent survives, and after the next
      grant change the file is written as `"version": 2`. Re-grant after
      a version bump that drops a permission and confirm caps are kept,
      pruned to the new grant. Check ja and en wording once the Settings
      UI lands.
## Installer and uninstaller (packaged build)

- [ ] **Localized installer text.** On an English and a Japanese Windows UI language, the Data
      folder page title/subtitle/intro, the hint under the field and the uninstaller confirmation
      must be in that language (English fallback for other languages).
- [ ] **Browse button keyboard access.** On the Data folder page, Tab to **Browse...**, activate it
      with Space and with Enter, choose a folder, and confirm the field updates. The folder picker
      must also work with the mouse.
- [ ] **Data folder overlap warning (Issue #51, v0.5.0必須).** Install with the Data
      folder inside the install folder: the installer warns and offers keep / choose
      another folder; keeping it writes `riskAcknowledgedFor` to `location.json` and
      the app does not warn at startup. Remove the acknowledgement (or point
      `location.json` base inside the install folder by hand): startup warns with
      resolve/keep; keep records the acknowledgement and the next launch is quiet;
      resolve moves the data to the default location and relaunches. Changing the
      base in Settings to a folder inside (or containing) the application folder
      warns the same way, and Settings shows the current risky placement. A
      different risky path warns again.
- [ ] **Installer free-space preflight (Issue #51, v0.5.0必須).** With less free
      space than the required size on the install drive, the GUI installer stops on
      the Data folder page with a reason and writes nothing; a silent `/S` install
      exits non-zero without a partial install.
- [ ] **Live pack apply (v0.5.0必須).** With a pack area visible: grant consent,
      enable, import a fresh pack, replace it with a new version, then disable /
      revoke / uninstall. Each change applies without restarting the app: the
      picker and running areas update, the new version runs after replacement,
      and Settings shows no restart notice. Repeat with the pack running in a
      second window.
- [ ] **Unique area names (v0.5.0必須).** Split a memo area twice: headers read
      `メモ`, `メモ (2)`, `メモ (3)`; close the middle one and confirm renumbering
      with no gap. Switch language ja/en and confirm names follow; picker
      options keep plain module names.
- [ ] **Plaintext-equivalent secrets + broken entry (D5, v0.5.0必須).** On a
  Linux environment without a keyring (`basic_text` backend), Settings
  shows the near-plaintext warning before saving, saving works, the
  warning stays after saving, and injection/`secrets.has` work. Check
  ja and en wording. Corrupt one stored entry by hand (or copy a
  secrets file from another machine/user): Settings shows it as broken
  and deleted (not set), `secrets.has` is `false`, and re-entering the
  value works.
- [ ] **Broad folder confirmation (D10, v0.5.0必須).** With a consented
  `folders` pack on the real machine, choose a drive root, the home
  directory, and the data directory: the native warning names the pack
  and the chosen path, cancel is the default, declining is
  `path-denied`, and allowing lists/reads inside for that launch only
  (restart: the old handle is invalid and choosing again asks again).
  Check ja and en. A credential directory (`~/.ssh`), a `.env`, and a
  `modulepack.secrets.<packId>.json` inside a confirmed folder stay
  `path-denied` with no way to confirm.
- [ ] **Storage write-through (v0.5.0必須).** With a consented `storage`
  pack, set a value and kill the app process immediately (no normal
  quit): on relaunch the value is present. Fill the data volume (or
  make the data folder read-only) and confirm `set` fails with
  `write-failed` and the previous value is still read back. A pack
  writing in a tight loop is refused with `rate-limited` past the
  per-pack write budget (600 writes / 32 MiB per minute) while
  revoke/disable in Settings still applies immediately.
- [ ] **Boundary drag over pack iframe (v0.5.0必須).** With a running pack area
      beside a built-in area, drag their boundary fast left/right/up/down across
      the pack iframe: the preview follows the pointer for the whole drag and
      commits on release.
- [ ] **Module-pack proxy/CA (v0.5.0必須).** On a machine with a system
      (Windows) HTTP proxy configured, with Settings > Network proxy =
      `system` (default), a consented `network` pack fetch to a declared
      public host succeeds through the proxy (confirm in the proxy log if
      observable); set proxy = `off` and confirm it goes direct (or fails
      where direct egress is blocked); set an explicit
      `http://host:port` proxy and confirm it is used; set a garbage value
      and confirm fetches fail with `network-error` and no direct traffic.
      With a corporate CA installed in the Windows certificate store and
      CA = system, a declared host served with that CA verifies; with
      CA = bundled it must fail. Behind a fake-IP proxy (local DNS
      answers in 198.18.0.0/15) or with a split-DNS declared host that
      only the proxy resolves, the proxied fetch must still succeed,
      while proxy = `off` to the same host fails; a fetch to a
      non-public IP literal must fail with `host-not-allowed` on either
      route. Record the Electron/Node versions.
- [ ] **Uninstall keeps data.** Run the uninstaller, confirm the message says the data folder and
      `location.json` are kept, finish uninstalling, and verify the data folder still exists. A
      silent uninstall (`/S`) must not show the confirmation.

## v0.3.0必須: basic smoke (0.2.0 behavior)

- [ ] **Split/join and settings.** Split and join areas by corner drag, open
      Settings (`Ctrl+,`), change language ja/en and a theme/appearance
      setting, and confirm the UI updates immediately in both languages.
- [ ] **Restart restore.** Quit normally and relaunch with the same data
      folder: layout, workspaces, settings and language are restored as
      left.
