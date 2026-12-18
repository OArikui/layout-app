# Manual checklist (v0.2.x)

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

## Installer and uninstaller (packaged build)

- [ ] **Localized installer text.** On an English and a Japanese Windows UI language, the Data
      folder page title/subtitle/intro, the hint under the field and the uninstaller confirmation
      must be in that language (English fallback for other languages).
- [ ] **Browse button keyboard access.** On the Data folder page, Tab to **Browse...**, activate it
      with Space and with Enter, choose a folder, and confirm the field updates. The folder picker
      must also work with the mouse.
- [ ] **Uninstall keeps data.** Run the uninstaller, confirm the message says the data folder and
      `location.json` are kept, finish uninstalling, and verify the data folder still exists. A
      silent uninstall (`/S`) must not show the confirmation.
