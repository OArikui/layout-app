# ADR-0009: Resource-saving controls, window release and geometry persistence

- Status: accepted (2026-12-19, T16)
- Context: v0.2.0 runs a full Electron renderer for every window. Users working in
  other apps keep Layout App hidden in the tray for long periods; when windows are
  released, their layouts and rectangles must survive without losing data. The task
  asks for ready / balanced / saver presets, per-option overrides, an experimental
  `lowMemoryMode`, a resource monitor, measurements, and explicit safety rules.

## Decision

### Settings and presets

`settings.json` stores seven `resources.*` app settings. The schema, localized labels
and validation live in `src/shared/resources.ts` and
`src/renderer/settings/app-sections.ts`; invalid stored values fall back to Balanced.

| Mode / key | `releaseWhenHidden` | `hardwareAcceleration` | `lowerPriorityWhenHidden` | `backgroundEditors` | `trimMemoryWhenHidden` | `lowMemoryMode` |
|---|---|---|---|---|---|---|
| `ready` | `never` | `true` | `false` | `pause` | `false` | `false` |
| `balanced` (default) | `15min` | `true` | `true` | `pause` | `true` | `false` |
| `saver` | `1min` | `false` | `true` | `pause` | `true` | `false` |
| `custom` | stored value | stored value | stored value | stored value | stored value | stored value |

- Choosing a preset writes every option (including `resources.mode`). Editing any
  individual option writes that option and switches `resources.mode` to `custom`.
- Release choices are `never`, `immediately`, `1min`, `5min`, `15min`, `30min`.
- `hardwareAcceleration` is read synchronously before `app.whenReady()` through
  `readStartupSettings()` (GPU switches cannot change after startup). It defaults to
  `true`; `LAYOUTAPP_DISABLE_GPU=1` is an explicit diagnostic override. The option
  shows a Restart button; the renderer remains the single writer of `settings.json`.
- `lowMemoryMode` is experimental, defaults to `false`, is not enabled by any preset,
  is startup-only (Restart button), and adds Chromium `enable-low-end-device-mode`
  plus the V8 `--optimize-for-size` switch. `LAYOUTAPP_LOW_MEMORY=1` is a diagnostic
  override. Measurement below did not show a measurable memory benefit, so the
  default stays off.

### Runtime behavior (main process)

`ResourceManager` (`src/main/resources.ts`) combines pure decisions from
`src/main/resource-logic.ts` with Electron effects; every effect is best effort and
caught so a failure never crashes the app.

- **Hidden timing.** A window is hidden when `BrowserWindow.isVisible()` is false.
  Every registered window must be hidden (`allHidden()`) before hidden-state actions
  run or the release timer starts. Showing any window cancels the timer, clears
  cache-trim state and restores normal priority.
- **Lower priority.** `os.setPriority(process.pid, PRIORITY_BELOW_NORMAL)` while all
  windows are hidden, restored to `PRIORITY_NORMAL` when shown or when the option is
  off. Unsupported platforms are ignored with a warning.
- **Trim caches.** Once per hidden period, clear HTTP and code caches
  (`session.defaultSession.clearCache()` and `clearCodeCaches({})`). V8 has no
  supported low-memory API in Electron, so `lowMemoryMode` is a startup switch instead.
- **Background editors.** When `backgroundEditors` is `pause`, editor timers stop for
  hidden areas and hidden windows. When `run`, timers continue only while the window
  itself is hidden but still alive; hidden areas inside a visible window stay paused.
  Once release destroys the windows, no timers exist.
- **Release.** After the configured delay with every window hidden, all renderers are
  asked to flush layouts (`host:flush` -> `onFlush` -> `host:flush-done`). A barrier
  waits for every window to confirm success, with a 1.5 s timeout. Geometry is then
  persisted for every window. Only after both succeed are the windows destroyed.
  A failed flush, failed geometry write, closed window or timeout keeps the windows
  alive and retries after 10 s. Release is skipped when no tray is available, because
  the tray is the recovery route; minimized windows without a tray are never stranded.
- **Restore.** Show (tray click/menu, second instance, `app.activate`) recreates the
  main window first; its renderer reopens the extra windows listed by `listWindows()`.
  The main window falls back to a fresh layout with a status notice if recreation
  fails. The window geometry cache is restored before the first window is created.
- **Metrics.** `HostAPI.appMetrics()` returns sanitized `app.getAppMetrics()` numbers
  (per process type: count, working-set MB, CPU %), a total and a `windowsReleased`
  flag. The Resources settings pane polls every 2 s and stops when the pane is left
  or the dialog closes. No telemetry or network access is added.

### Geometry persistence

`src/main/window-logic.ts` contains pure parse/sanitize rules and
`src/main/windows.ts` owns the Electron listeners. Each window saves
`window.<label>.json` (category `layouts`):

```json
{ "version": 1, "bounds": { "x": 140, "y": 110, "width": 900, "height": 620 },
  "maximized": false, "fullscreen": false }
```

- Move/resize/maximize/unmaximize/fullscreen/hide events are debounced (400 ms).
- Restoring sanitizes the stored file: finite integer bounds, size limits, and at
  least 80x40 px visible on a connected display; an unplugged monitor falls back to
  the default size instead of an invisible window. Unknown/corrupt files fall back
  to defaults.
- Before a real quit, `flushGeometry()` persists every live window's normal bounds
  and maximized/fullscreen state while windows are intact; teardown events cannot
  overwrite the saved rectangle. Released windows already persisted geometry before
  destruction. Closing an extra window on its own discards only its layout; its
  geometry file remains, so a window later recreated with the same label reuses its
  last rectangle. Release and quit keep layout files for restore.

### Safety rules

1. Never destroy a window whose layout flush did not succeed; keep it and retry.
2. Never release the only windows when there is no tray to bring them back.
3. Persist geometry before release destruction; failures keep the windows. Quit
   persists geometry best-effort before terminating within its timeout fallback.
4. Bypass close-to-tray during a real quit; `Ctrl+Q`, tray Quit and normal quit wait
   for ack/timeout (1.5 s), then the 3 s hard-exit fallback remains available.
5. Every main-process resource action is guarded; a failed trim, priority change or
   metrics read logs a warning and the app remains usable.
6. `lowMemoryMode` is opt-in, startup-only and documented as experimental; it is not
   automatically enabled for any preset.

## Measurement

Run locally on the owner's Windows PC on 2026-12-19 with the production build
(`npm run build`) using:

```
node scripts/measure-resources.mjs
```

The script launches the built app for each scenario with a temporary data directory,
opens one info editor (`Shift+F3`), hides every window to the tray, samples after
6000 ms, and reads `app.getAppMetrics()` from main. The E2E-only
`LAYOUTAPP_RELEASE_MS=1200` override makes the balanced/saver releases occur within
the sample window (the real default is 15 min / 1 min). `LAYOUTAPP_TRAY=1` enables
the tray; GPU off uses `LAYOUTAPP_DISABLE_GPU=1`.

| Scenario | GPU | Windows | Renderers | Working set (MB) | CPU (%) |
|---|---|---|---|---|---|
| ready | on | 1 | 1 | 358.6 | 0.0 |
| ready | off | 1 | 1 | 323.1 | 0.0 |
| balanced | on | 0 | 0 | 241.0 | 0.0 |
| balanced | off | 0 | 0 | 201.7 | 0.0 |
| balanced + lowMemoryMode | on | 0 | 0 | 243.8 | 0.0 |
| balanced + lowMemoryMode | off | 0 | 0 | 201.5 | 0.0 |
| saver | on | 0 | 0 | 242.2 | 0.0 |
| saver | off | 0 | 0 | 204.2 | 0.0 |

Interpretation:

- Releasing hidden windows drops working set by about 118 MB on GPU (~358.6 -> 241.0)
  and about 121 MB without GPU (~323.1 -> 201.7), with zero renderer processes at
  the sample point. This is the measurable benefit that justifies release.
- Turning the GPU off reduces measured working set by about 39 MB in balanced, but
  the default stays `true` for rendering responsiveness; Saver sets it `false`.
- `lowMemoryMode` showed no measurable benefit (243.8 vs 241.0 MB with GPU; 201.5 vs
  201.7 MB without GPU, within noise), so it remains experimental and off by default.

## Consequences

- Users can choose a ready/balanced/saver preset or individual options in
  Settings > Resources, see live process usage, and rely on Restart badges for
  startup-only options.
- Releasing windows is data-safe: unsaved or unflushed state blocks destruction.
- The release timer is only active when windows are hidden; there is no polling
  while visible.
- Additional storage files (`layouts/window.<label>.json`) are written atomically
  through the existing routed data store.
- CI does not run the measurement script; the numbers above are from one local
  Windows run and should be re-measured on a new machine before changing defaults.
