# Theme / look-and-feel design (v0.1.0)

Goal: one app-wide palette, Blender-like industrial look. Editors follow it by default;
editors/plugins may opt out. See ADR-0004.

## 1. Token layers (all CSS custom properties on `:root`)

1. **Palette** (user-editable, ~11 roles). Everything else derives from these.
2. **Semantic tokens** (derived with `color-mix()`): surfaces, borders, text, states.
3. **Component tokens** (derived): button/field/tab/menu colors per state.

Palette roles (`--p-*`):

| Role | Meaning | Default (approx. Blender dark; tune visually) |
|---|---|---|
| base | window/area background | #303030 |
| surface | raised panels, fields | #3d3d3d |
| header | area header / topbar | #303030 |
| outline | 1px borders, separators | #1d1d1d |
| text | primary text | #e6e6e6 |
| textDim | secondary text | #9d9d9d |
| highlight | selection / accent | #4772b3 |
| active | active item / focus | #5680c2 |
| danger | destructive | #d4524a |
| warning | warning | #e0a030 |
| success | positive | #5aa469 |

Semantic tokens (`--c-*`) are derived, e.g. `--c-surface-hover = color-mix(in srgb, var(--p-surface), var(--p-text) 8%)`.
Components use only `--c-*` / component tokens, never `--p-*` and never raw colors.

Non-color tokens: `--sp-*` spacing (2/4/6/8/12px), `--radius` (3px), `--font-size` (12px),
`--row-height` (22px), `--font-ui`, `--font-mono`. Density is compact.

## 2. Theme files

- `theme.<name>.json` in the data directory (same name rules as other data files).
- Schema: `{ "version": 1, "name": string, "palette": { <role>: "#rrggbb" }, "tokens"?: {...} }`.
- Missing roles fall back to the built-in default; unknown keys are ignored; invalid colors are
  rejected with a message (never crash).
- Active theme name is stored in app settings; switching applies live (no reload).
- Load-time contrast check (WCAG ratio text/base and text/surface < 4.5 => warning in the UI).
- Built-in themes: `dark` (default), `light` (optional later). Built-ins are code, not files.

## 3. Editors and plugins

Editor definition gets `theme: 'inherit' | 'custom' | 'none'` (default `inherit`).

- `inherit`: uses tokens as is (CSS variables cascade into the editor DOM).
- `custom`: the editor may override palette variables on its own root only
  (per-editor settings through the schema-driven settings UI). Overrides never leak out.
- `none`: not palette-aware (e.g. embedded web content); the host does not style its inside.

Rules for editors: no hard-coded colors; use tokens. A lint/test enforces this in `src/renderer`
(except the theme definition files).

## 4. Look (T07a)

Flat dark grey, no blue tint, 1px dark outlines, radius <= 4px, no shadows except menus,
compact rows, small caps-free labels, header buttons packed tightly, area borders thin,
resize cursors, clear hover/active/focus states, selection color = highlight.
Fonts bundled (OFL): Inter (Latin) + Noto Sans JP, plus a monospace (JetBrains Mono or similar).
Native `<select>`/menus are replaced in T07b; until then they are styled with tokens where
possible.

## 5. Out of scope for T07a

Per-editor custom palettes UI, light theme, theme import/export UI, icon sets.
