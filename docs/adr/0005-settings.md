# ADR-0005: Schema-driven settings

- Status: accepted (2026-12-11)
- Context: the v0.1.0 Settings dialog only edited storage locations (T13). Themes were persisted
  as a flat `settings.json` (`{ "theme": "name" }`), language lived in the layout state, and
  editors had no way to expose settings. T12 needed one dialog where the whole app and each editor
  type can be configured without hand-written forms, while keeping the renderer free of Node and
  native controls.
- Decision:
  - **Schema.** A setting is a `SettingField` with `key`, `type` (`boolean | enum | string |
    number | font`), localized `label`/`description`, a `default`, and optional `options`/`min`/
    `max`/`step`. Sections group fields. Schema helpers are pure and unit tested: `defaultsOf`,
    `coerce` (wrong type or unknown enum member -> default, numbers clamped to min/max),
    `isModified`, and `matches` (case-insensitive search over label/description in both
    languages). UI code renders these sections; it never hard-codes a form per setting.
  - **Store.** `settings.json` in the `settings` category uses
    `{ "version": 1, "app": { ... }, "editors": { "<editorId>": { ... } } }`. The store sanitizes
    every load through the schema, so unknown fields are dropped and bad values fall back to
    defaults. A corrupt or unknown-shape file is copied to `settings.bak` (routed to the same
    category), one warning is logged, and the app starts from defaults. Legacy flat
    `{ "theme": "..." }` files are migrated into `app.theme`.
  - **Saving.** Writes are debounced (~300 ms) and coalesced; the final write uses the existing
    atomic routed store. `get/set/reset/resetAll(scope)` and `subscribe({scope, editorId?, key,
    value})` are the public API. App fields live in `app`; editor fields are keyed by editor
    **type** in `editors.<id>` and shared by every area that mounts that type.
  - **Editors.** `EditorDef.settings?: SettingSection[]` is optional. `EditorContext.settings`
    exposes `get(key)` and `onChange(listener)`; the Screen creates the subscription with the
    editor and removes it on dispose even if the editor forgets to. The built-in clock uses this
    for 24-hour time and seconds. Space (the clock's own keymap) still toggles 24-hour time for
    the session; the dialog is the persistent source.
  - **Built-in app sections.** General = language. Language stays in the layout state (existing
    `Store.setLang`) and is rendered as an app field; it is not copied into `settings.json`.
    Appearance = theme, UI font, UI font size (10–24 px), monospace font. Theme names come from
    `listThemeNames()` so user themes appear. Applying a theme goes through the same `loadTheme`
    path as `Ctrl+Alt+T`; the dialog writes the store and the runtime subscription applies it, so
    both entry points stay consistent. Fonts apply immediately as `--font-ui`, `--font-mono`,
    `--font-size-ui`; row heights follow and safe-area layout is re-run when the size changes.
    Font-family input is validated (no `; { } url(`, control characters or newlines, max 200
    chars); invalid values are rejected instead of becoming arbitrary CSS.
  - **Dialog.** One non-stacked dialog: a category rail (General, Appearance, Keymap, Storage,
    then each editor type that declares settings) and a schema-rendered pane. Arrow keys move the
    roving tabindex on the rail; Tab is trapped; Escape closes and restores focus; search filters
    across all categories and is IME-safe. Fields apply and persist immediately; each has a reset
    button and each section a reset with confirmation. The last category is remembered in memory.
    UI strings go through i18n, widgets are the T07b ones, and layout works at 640 px and at
    800x600 (the pane scrolls). The keymap category is read-only and shows the resolved
    default/user bindings plus the `keymap.json` location; editing remains hand-editing for now.
    Storage is the T13 UI moved into this shell.
  - **Multiple windows.** There is no data-change broadcast between windows. Two windows that
    both edit settings use last-writer-wins on the file; a window sees its own changes
    immediately and other windows see them after they reload/restart.
- Consequences:
  - Adding an app setting means adding one schema field and (if it affects the DOM) a small
    apply step; adding an editor setting means adding `settings` to its `EditorDef`.
  - `settings.json` is no longer a free-form object. Older files with a flat theme are migrated;
    other unknown keys are dropped by design.
  - The theme functions `getActiveThemeName`/`setActiveThemeName` were removed; the store owns
    persistence. `categoryForDataName`/`categoryForListPrefix` route `settings.*` to settings so
    `settings.bak` does not land in `layouts`.
  - Editor settings are per type, not per area. Per-area overrides and plugin sections beyond the
    `EditorDef` hook are future work (see `docs/open-questions.md`).
- Rejected: a second Settings dialog; native `<select>`/`<input type=...>`; storing language in
  `settings.json` before a layout-state migration; broadcasting changes between windows before a
  sync protocol exists; enumerating OS fonts (there is no portable API, and it would need IPC);
  letting raw font strings through to CSS (injection); one save per keystroke (debounce instead).
