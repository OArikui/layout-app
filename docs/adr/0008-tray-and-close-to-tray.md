# ADR-0008: System tray, close-to-tray and single instance

- Status: accepted (2026-12-19, T15)
- Context: v0.2.0 closed the app whenever the main window closed, had no way to keep
  it running in the background, and allowed a second launch to start a second app.
  A report also asked us to investigate lingering processes after closing the app and
  add a hard-exit fallback if needed. T16 (resource saving) needs a tray to bring back
  windows that were hidden or released, so T15 establishes the tray and window
  lifetime rules first.

## Part A: lingering processes — finding and evidence

**Finding: the leftover process could not be reproduced on v0.2.0, and no root cause
was identified.** The GUI verification on the released v0.2.0 build closed the main
window normally and found **0 leftover processes**. That is the evidence used for
this decision; no failing reproduction, dump or log from a lasting leftover process
was available.

What the v0.2.0 code review showed:

- Closing the main window did not close it immediately: the `close` handler called
  `preventDefault()` and started the save-and-quit flow.
- Main sent `host:before-quit` to every renderer, waited for acknowledgements or a
  1.5 s timeout, then called `app.quit()` again; the second `before-quit` passed
  through because the quit flag was already set. On Windows `window-all-closed`
  called `app.quit()`.
- The remaining theoretical failure modes are a stuck renderer/`beforeunload` that
  ignores the timeout and blocks the second `app.quit()`, or an unresponsive main
  process. None of these was observed in the v0.2.0 verification.

Decision for Part A:

- Add a **last-resort hard-exit fallback**: 3 s after the graceful `app.quit()` is
  requested (after the normal 1.5 s save timeout), call `app.exit(0)` if the process
  is still running (`src/main/quit-fallback.ts`, unit tested).
- Be explicit about what this fixes: it does **not** fix a reproduced leak, because
  no leak was reproduced. It guarantees the process exits if a graceful quit ever
  becomes stuck, and it is cancelled when `will-quit` runs normally.
- Add the single-instance lock (`app.requestSingleInstanceLock()`): a second launch
  now exits after asking the first instance to show its windows, so a second app
  process cannot remain as an accidental duplicate.

## Part B: tray, close-to-tray, Ctrl+Q and single instance

Decision:

- **Close-to-tray defaults to `true`.** Closing the main window hides it to the
  tray instead of quitting. The setting is stored in `settings.json` as
  `app.closeToTray` and appears under Settings > General (ja/en text, schema default
  `true`). The main process also reads it synchronously at startup
  (`src/main/startup-settings.ts`) so a window closed before the renderer loaded still
  hides correctly; the renderer remains the single writer and pushes changes through
  `HostAPI.setTrayOptions`.
- **Tray icon and menu.** The main process creates a tray with a bundled data-URL
  icon (best effort; a platform without tray support logs a warning and the app still
  starts). The context menu has localized **Show / Hide to tray / Quit** entries; a
  left click or double click shows all windows. Extra windows keep their T06 rule:
  closing an extra window discards its layout; close-to-tray applies to the main
  window. Hide-to-tray hides the main window; extra windows stay visible.
- **Hidden means not visible.** A window is hidden when `BrowserWindow.isVisible()`
  is false. `allHidden()` reports true only when every registered window is not
  visible; nothing is inferred from a separate boolean.
- **First-hide notice.** The first time the main window is hidden to the tray in a
  process, main shows one localized `Notification` explaining that the app is still
  running in the tray; clicking it shows the windows. Later hides do not notify again.
  Failures are caught and never block hiding. E2E mode skips the OS toast and exposes
  a first-hide counter instead.
- **Quitting.** `Ctrl+Q` is a global keymap command (`app.quit` -> `HostAPI.quit`)
  that quits even when close-to-tray is on or the window is hidden. The tray's Quit
  entry uses the same graceful flow (save all windows, 1.5 s timeout, hard-exit
  fallback). During a real quit, close-to-tray is bypassed.
- **Single instance.** `app.requestSingleInstanceLock()` makes a second launch exit;
  the primary instance receives `second-instance` and shows all windows (including a
  hidden main window), restoring focus.
- **Tray availability safety.** If tray creation fails (or the tray is disabled),
  closing the main window quits normally instead of hiding into an unreachable state.
- **Environment switches** (for E2E and diagnostics, documented in code and tested):
  - `LAYOUTAPP_TRAY=0|1` (also accepts false/true/off/on/no/yes): `0` disables the tray
    icon and close-to-tray; `1` forces both on, overriding the stored setting.
  - `LAYOUTAPP_E2E=1`: E2E test mode. Existing close-to-quit tests keep quitting
    (close-to-tray defaults off unless `LAYOUTAPP_TRAY=1` overrides it), and main
    exposes a small `__layoutAppE2E` hook object (tray availability, hide/show,
    first-hide counter, effective close-to-tray) for tray assertions without clicking
    OS tray chrome.
- **Quit flow.** The existing 1.5 s save-and-quit state machine stays; `Ctrl+Q`, the
  tray Quit entry and window closes all funnel into it. The 3 s hard-exit fallback is
  armed when the graceful `app.quit()` is requested and cancelled on `will-quit`.

## Consequences

- Closing the main window no longer exits by default; users can quit with `Ctrl+Q`,
  the tray menu, or by turning off Settings > General > Close to tray. Existing E2E
  tests opt out through `LAYOUTAPP_E2E=1`.
- T16 can rely on the tray as the recovery path for released windows and on
  `allHidden()` / visibility events for hidden-state decisions.
- The notification is shown once per process and is never persisted; a user who
  missed it still has the tray icon and the setting.
- Rejected: hiding without a tray icon (unreachable window); treating minimized as a
  separate hidden state (hidden is simply not visible); a native menu bar entry for
  Quit (not part of the app chrome); auto-start and "minimize to tray" on minimize
  (not requested); killing the process on normal close (would lose unsaved data and
  was not justified by any reproduced leftover process).
