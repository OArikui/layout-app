# ADR-0004: App-wide palette with CSS-variable tokens

- Status: accepted (2026-11-30)
- Context: we want a Blender-like look with one palette for the whole app; modules should
  follow it, but may opt out.
- Decision: three token layers (palette -> semantic -> component) as CSS custom properties;
  themes are JSON files in the data directory; editors declare `theme: inherit|custom|none`.
  Defaults approximate Blender's dark theme (look only; no Blender assets or code).
- Consequences: restyling is a palette change; plugins must not hard-code colors; a
  lint/test guards this; contrast is validated on load.
- Rejected: Blender-style per-widget color tables (too many keys, easy to break);
  CSS-in-JS theming (not needed, adds a dependency).
