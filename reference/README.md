# reference/

Read-only reference code. **Do not edit, do not import from `src/`, and it is excluded from typecheck/lint/tests.**

`tauri-m2/` is the previous prototype (Tauri 2, milestone M2, TypeScript renderer + Rust `lib.rs`).
Port it to `src/` following `docs/tasks/v0.1.0-tasks.md`. The layout engine (`src/layout/`),
keymap, commands, screen and store are reusable almost as-is; `host.ts` and `lib.rs.txt`
are replaced by the Electron main/preload implementation.

`tauri-m2/tests/smoke-jsdom.ts.txt` is a jsdom scenario test for screen operations; port it to
vitest (jsdom) and keep the scenarios. Note: it relies on `data-area-id` attributes on area elements.
