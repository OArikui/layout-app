# Open questions

Append entries as `- YYYY-MM-DD (who): question / assumption taken`. The owner or Claude resolves them.

- 2026-11-29 (Claude): UI framework for editors (Svelte/Solid/React/plain DOM) — v0.1.0 uses plain DOM + own widgets.
- 2026-11-29 (Claude): task data format (JSON files vs SQLite) — not needed before v0.2.
- 2026-11-29 (Claude): whether Blender icons/assets may be used — until decided, do not use them.
- 2026-11-29 (Claude): app license — undecided (public repo without a LICENSE file = all rights reserved).
- 2026-11-29 (Claude): version label — the requirement doc and tasks use `0.1.0` (valid semver).
- 2026-11-30 (opencode): T03 passes the window label to the preload via
  `webPreferences.additionalArguments` (`--layoutapp-window=<label>`) so `HostAPI.windowLabel` is
  correct before T06 creates extra windows. Assumption: this argument is only set by main.
- 2026-11-30 (opencode): `BrowserHost` applies the same data-name validation as the Electron host
  (stricter than the reference prototype, which did not validate in the browser). Assumption:
  identical behavior in browser dev and Electron is worth rejecting invalid names in both.
