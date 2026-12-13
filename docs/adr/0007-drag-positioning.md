# ADR-0007: Drag positioning remains `left/top`

- Status: accepted (2026-12-12)
- Context: v0.1.0 §3 originally said dragging holds 60 fps and positions use `transform`. The renderer
  uses `Screen.setRect`, which writes absolute `left/top/width/height`. PR #24's synthetic
  50-element microbenchmark was rejected; **none of its ADR or numbers are reused.** P1 measures the
  **real app**, on the CI windows runner, and applies the rule below. No renderer code is changed.
- Decision:
  - **Keep absolute `left/top`.** Do not switch to `transform`. The measured budget passes with
    margin. Layout-based sizing remains at rest; no renderer feature is added.
  - Requirement §3 wording is changed from `transform`-only to:
    **"Drag holds 60fps (p95 frame <= 20 ms); positioning may use left/top or transform"**, while
    retaining **minimal recalculation** and `60fps`. Current implementation uses `left/top`.
  - Budgets: **p95 <= 20 ms**; **max <= 50 ms**; scenarios **(a)** border back/forth, **(b)**
    corner-drag split preview; scenario **(c)** (a) at UI font size 24. Scenario (a) duration
    ~2 s / 120 real mouse moves; (b) 60 real mouse moves. Scenario (c) uses T12 `uiFontSize = 24`.
  - Source regression tests `tests/unit/drag-perf.test.ts`, `tests/e2e/perf.spec.ts`, plus new
    `tests/e2e/drag-frames.spec.ts`; e2e coverage §3.2 **covered**.
- Consequences: no hit-testing, snapping, 90 px minimum, renderer, or E2E regression change. `left/top`
  remains accepted by the relaxed requirement; `transform` remains permitted by the requirement but
  is not required by this measurement. Future re-evaluation needs a new real-app measurement.

## Decision rule applied

**Rule (from P1):**

1. Build a real app layout of **12 areas in a 4x3 grid**; put the **clock editor** in every area;
   leave **headers visible**.
2. Scenario (a): drag a border back and forth; **120 `pointermove` steps over ~2 s**; real mouse
   events. Scenario (b): corner-drag a split preview; **60 steps**; cancel before committing so all
   repetitions start from the same grid. Scenario (c): repeat scenario (a) with **UI font size 24**.
3. In renderer, record `requestAnimationFrame` timestamps during each drag; frame intervals; count
   frames with interval **> 20 ms**. Register `PerformanceObserver` `long-animation-frame` if
   supported, otherwise `longtask`, when available; report **long tasks**. Playwright CDP:
   `Performance.getMetrics` before/after; `LayoutCount`, `LayoutDuration`, `RecalcStyleCount`,
   `RecalcStyleDuration`, `ScriptDuration`, `TaskDuration`. Raw per-run JSON incl. frames, CDP
   before/after + deltas + long tasks is attached as `drag-frames.json`; a compact JSON summary is
   also attached.
4. Per scenario + run report **mean, p50, p95, p99, max, dropped frames, long tasks**. Print compact
   tables; attach raw JSON. Run **each scenario 3 times in one test file**.
5. **Median of the 3 p95 values** per scenario is the p95 assertion. Additional test checks for
   scenario (a)/(b): **max <= 50 ms across the 3 runs**. Scenario (a)/(b) test checks `p95 <= 20`.
   Scenario (c) p95 is reported + checked in P1 output; requirement's scenario list does not add a
   separate max budget for (c). Scenario (a)/(b) + (c) p95 summary printed.
6. **Condition evaluated:** on `windows-latest` CI, require scenario (a) + (b) `medianP95 <= 20`;
   require scenario (a) + (b) `max <= 50`; check **margin `medianP95 <= 16.7 ms`.**
   - **If `medianP95 <= 16.7` for (a)/(b), budget passes with margin:** keep `left/top`; change
     requirement wording to `drag holds 60fps (p95 frame <= 20 ms); positioning may use left/top or
     transform`; mark covered. **← Taken branch.**
   - **If `16.7 < medianP95 <= 20`, budget passes narrowly:** implement `transform: translate()` for
     drag-time positioning, keep rest layout sizing; re-measure same spec before/after; report
     numbers. **Not taken.**
   - **If `medianP95 > 20` or max checks fail:** implement `transform: translate()`; re-measure same
     spec; report before/after; keep change small + reversible; hit-testing, snapping, 90 px minimum,
     all existing e2e stay green. **Not taken.**
7. Never mark requirement covered if budget was not met. **Budget met; requirement marked covered.**

## Measurement source

- **Test:** `tests/e2e/drag-frames.spec.ts`, gated by `LAYOUTAPP_PERF_E2E=1` locally; `CI` enables
  it (same `perfEnabled` pattern as `tests/e2e/perf.spec.ts`). Real Electron app via
  `launchApp`; `LAYOUTAPP_DATA` temporary; app built; renderer production output; real Playwright
  mouse events. No synthetic DOM, no source patching, no renderer instrumentation injected into app
  code beyond a temporary renderer `requestAnimationFrame` + `PerformanceObserver` recorder for the
  test; app renderer itself is unchanged.
- **Grid:** IDs `a01`…`a12`, `editor: 'clock'`, `header: top` / absent = visible, 4 columns × 3
  rows; workspace `P1 4x3`; 12 `.ed-clock` + 12 `.area`. Layout written to temp
  `layouts/layout.main.json`; app relaunched.
- **Local:** `LAYOUTAPP_PERF_E2E=1 npx playwright test tests/e2e/drag-frames.spec.ts` run **3
  times** on Windows; all 3 process runs passed instrumentation; per-process outputs retained.
  Budgets are enforced on CI windows; local tables are separately pasted in the PR. (Local results
  are real-app but noisier; conclusion uses **CI windows runner** as required.)
- **CI:** `.github/workflows/ci.yml`, `workflow_dispatch`, branch `task/P1-drag-frames`, run
  **48919688320**, `e2e` job, `windows-latest`, **image `windows-2025-vs2026`, Microsoft Windows
  Server 2025 Datacenter**, runner `2.338.2`, `CI=1`. Branch at measurement commit `59857d8`
  (test-only; no renderer change). `check` + `e2e` + `package` on that dispatch run were green.
- **Date:** 2026-12-12. CI generated timestamps in run logs. Frame rates in CI were approximately
  **63.9 fps** (p50 ~15.6 ms); the decision threshold is **16.7 ms**, not an assumed 60 Hz refresh
  on every runner; asserted budgets are p95 <= 20 / max <= 50.

## CI results — `workflow_dispatch` run `48919688320`, `windows-latest`

### (a) Border drag back and forth, 120 moves / ~2 s

| scenario | run | frames | mean | p50 | p95 | p99 | max | drop>20 | longTasks |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| a | 1 | 132 | 15.63 | 15.60 | 15.70 | 15.70 | 15.80 | 0 | 0 |
| a | 2 | 131 | 15.63 | 15.60 | 15.70 | 15.70 | 15.70 | 0 | 0 |
| a | 3 | 131 | 15.63 | 15.60 | 15.70 | 15.70 | 15.70 | 0 | 0 |

### (b) Corner-drag split preview, 60 moves

| scenario | run | frames | mean | p50 | p95 | p99 | max | drop>20 | longTasks |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| b | 1 | 67 | 15.63 | 15.60 | 15.70 | 15.70 | 15.70 | 0 | 0 |
| b | 2 | 67 | 15.62 | 15.60 | 15.70 | 15.70 | 15.70 | 0 | 0 |
| b | 3 | 67 | 15.63 | 15.60 | 15.70 | 15.70 | 15.70 | 0 | 0 |

### (c) Scenario (a), UI font size 24

| scenario | run | frames | mean | p50 | p95 | p99 | max | drop>20 | longTasks |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| c | 1 | 131 | 15.62 | 15.60 | 15.70 | 15.70 | 15.70 | 0 | 0 |
| c | 2 | 131 | 15.62 | 15.60 | 15.70 | 15.70 | 15.70 | 0 | 0 |
| c | 3 | 131 | 15.62 | 15.60 | 15.70 | 15.70 | 15.70 | 0 | 0 |

### Median-of-3 summary

| scenario | medianP95 | p95 runs | medianMax | maxOfMax | max runs | budget | checked | passed |
|---|---:|---|---:|---:|---|---|---|---|
| a | 15.70 | 15.70, 15.70, 15.70 | 15.70 | 15.80 | 15.80, 15.70, 15.70 | p95<=20 max<=50 | true | true |
| b | 15.70 | 15.70, 15.70, 15.70 | 15.70 | 15.70 | 15.70, 15.70, 15.70 | p95<=20 max<=50 | true | true |
| c | 15.70 | 15.70, 15.70, 15.70 | 15.70 | 15.70 | 15.70, 15.70, 15.70 | p95<=20 | true | true |

**Result:** scenario (a) + (b) + (c) `medianP95 = 15.7 ms`. Scenario (a) `maxOfMax = 15.8 ms`;
scenario (b) `maxOfMax = 15.7 ms`; scenario (c) `maxOfMax = 15.7 ms`. `droppedOver20ms = 0` and
`longTasks = 0` in every CI run. Scenario (a)/(b) `max <= 50`, `p95 <= 20`. `medianP95 <= 16.7`.
CDP `LayoutCount`, `LayoutDuration`, `RecalcStyleCount`, `RecalcStyleDuration`, `ScriptDuration`,
`TaskDuration` before/after + deltas are in attached `drag-frames.json`. **No conclusion is inferred
from unmeasured local noise; conclusion uses CI windows numbers above.**

## Appendix: local real-app runs (not the CI decision source)

Three separate local `LAYOUTAPP_PERF_E2E=1` process runs on Windows; each runs scenario
(a)/(b)/(c) ×3; printed tables are recorded in PR. Local runs are noisier (one-off OS spikes);
**CI windows numbers above are used for the decision.** No synthetic PR24 numbers.
