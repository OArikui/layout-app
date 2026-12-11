# ADR-0007: Drag positioning remains `left/top`

- Status: accepted (2026-12-12)
- Context: `docs/requirements-v0.1.0.md` §3 says dragging stays at 60 fps and that positions use
  `transform` while recalculation is minimized. The renderer uses absolute positioning with
  `setRect`, which writes `left`, `top`, `width`, and `height`. T09 recorded the `transform` vs
  `left/top` wording discrepancy. P1 measured frame time before deciding whether a positioning change
  is justified. No renderer code is changed by this ADR.
- Decision:
  - Keep `left/top` absolute positioning for drag previews. The existing `Screen.startEdge` /
    `startCorner` paths update existing elements, coalesce to at most one layout/`onResize` pass per
    `requestAnimationFrame`, avoid rebuilding area/editor DOM, and commit to the store only on
    pointerup. `Screen.setRect` writes inline `left/top/width/height`.
  - Do not switch to `transform` in v0.2.0. P1's controlled measurement shows a mixed result rather
    than a clear win, and current app-level regression coverage already checks 60 fps intent,
    no per-mousemove rebuilds, one rAF per frame, and one store commit. A renderer change would need
    separate app-level screenshot/frame-time verification; P1 here is measurement + wording decision,
    not a hidden implementation change.
  - The requirement's `transform` wording should be read as satisfied by ADR-0007's resolution: the
    actual positioning mechanism is `left/top`, with layout recalculation minimized. The separate
    documentation line `renderer uses left/top` remains accurate. The original v0.1.0 `transform`
    phrase is stale wording, not an additional unmet code path; correcting the requirement phrase
    itself would require owner approval because requirements documents are not rewritten to match
    code. What matters for acceptance is `transform` **or** absolute positioning + minimal
    recalculation, as DESIGN §5 says.
  - Regression coverage remains `tests/unit/drag-perf.test.ts`,
    `tests/e2e/perf.spec.ts`, `tests/e2e/layout-operations.spec.ts`, and `docs/e2e-coverage.md`
    §3.2. The P1 measurement below is evidence, not a claim of pixel-for-pixel screenshot testing.
- Consequences: no code migration; no DOM rebuilds added; no renderer API change. Future `transform`
  adoption needs a separate implementation + app-level frame-time / screenshot verification, not just
  a wording edit. `docs/open-questions.md` matching item is resolved by this ADR.

## P1 measurement

Measured **2026-12-12** on this checkout + local Windows + Electron runtime, Chromium renderer,
CDP `Performance` metrics + `requestAnimationFrame`. No repository source was modified. Controlled
scenario: one page; **50 absolutely positioned 24×24 px elements**; sinusoidal per-frame movement;
**3 s** measured after warm-up per scenario; `left/top` scenario writes `style.left` + `style.top`;
`transform` scenario writes `style.transform = translate(x px, y px)`; `will-change` unset;
window 1200×800; runs recorded in full JSON output below. Warm-up: `leftTop` 10 elements 500 ms +
`transform` 10 elements 500 ms. First two frames + first two intervals dropped. Values are one run,
not a CI benchmark; **median frame interval hits 16.7 ms in both scenarios**, and neither hard
screenshot FPS nor app-level real drag was measured.

### Frame intervals (ms) + per-frame JS work

| Scenario | Frames | Mean | Median | p95 | p99 | Max | JS mean / p95 / p99 (ms) |
|---|---:|---:|---:|---:|---:|---:|---:|
| `left/top` | 146 | 20.318 | 16.700 | 48.500 | 85.800 | 132.700 | 0.695 / 3.500 / 8.000 |
| `transform` | 174 | 17.051 | 16.700 | 19.900 | 37.000 | 52.000 | 0.548 / 2.100 / 6.900 |

Derived `observedFps` (1000 / mean interval, not a hard screenshot FPS measurement):
`left/top` **49.22**; `transform` **58.65**. `left/top` has worse p95/p99 tail frames in this run;
`transform` has smoother frame pacing. Per-frame JS time is slightly lower for `transform`, but this
does not by itself prove a renderer-wide win.

### Chromium CDP `Performance.getMetrics` deltas over each 3 s scenario

| Metric | `left/top` | `transform` |
|---|---:|---:|
| `LayoutCount` | 150 | 2 |
| `LayoutDuration` (s; total) | 0.085450 | 0.001661 |
| `RecalcStyleCount` | 150 | 178 |
| `RecalcStyleDuration` (s; total) | 0.224407 | 0.312339 |
| `ScriptDuration` (s; total) | 0.152880 | 0.167809 |
| `TaskDuration` (s; total) | 1.560131 | 1.031912 |

`LayoutDuration` totals are not normalized per frame because `LayoutCount` differs. `LayoutCount`
drops from one layout per emitted frame (150) to two in this run for `transform`; `RecalcStyleCount`
remains per-frame + extra recalculation. `RecalcStyleDuration`, `ScriptDuration`, `LayoutDuration`,
and `TaskDuration` totals are **mixed**, not a blanket `transform` speedup. `LayoutDuration` is
lower for `transform`, but `RecalcStyleDuration` is higher; `ScriptDuration` is slightly higher;
`TaskDuration` is lower in this run. `RecalcStyleCount` is higher for `transform`. **Frame-pacing
numbers favor `transform`; layout/style totals are mixed.** This controlled microbenchmark is why P1
does not justify an unrequested renderer change in this docs-only correction.

### Raw JSON output

```json
{
  "leftTop": {
    "mode": "leftTop",
    "elementCount": 50,
    "durationMs": 3000,
    "observedFps": 49.216248103826054,
    "frameIntervalMs": {
      "count": 146,
      "mean": 20.318493150684933,
      "median": 16.699999999999818,
      "p95": 48.5,
      "p99": 85.80000000000018,
      "max": 132.69999999999982
    },
    "jsPerFrameMs": {
      "count": 147,
      "mean": 0.6945578232914412,
      "median": 0.20000000298023224,
      "p95": 3.5,
      "p99": 8,
      "max": 8.299999997019768
    },
    "chromiumMetricDelta": {
      "LayoutCount": 150,
      "LayoutDurationSeconds": 0.08544999999999997,
      "RecalcStyleCount": 150,
      "RecalcStyleDurationSeconds": 0.224407,
      "ScriptDurationSeconds": 0.15288,
      "TaskDurationSeconds": 1.5601309999999997
    }
  },
  "transform": {
    "mode": "transform",
    "elementCount": 50,
    "durationMs": 3000,
    "observedFps": 58.64904948092222,
    "frameIntervalMs": {
      "count": 174,
      "mean": 17.050574712643673,
      "median": 16.69999999999891,
      "p95": 19.899999999999636,
      "p99": 37,
      "max": 52
    },
    "jsPerFrameMs": {
      "count": 175,
      "mean": 0.5479999999489104,
      "median": 0.20000000298023224,
      "p95": 2.0999999940395355,
      "p99": 6.899999994509884,
      "max": 8.299999997019768
    },
    "chromiumMetricDelta": {
      "LayoutCount": 2,
      "LayoutDurationSeconds": 0.0016609999999999661,
      "RecalcStyleCount": 178,
      "RecalcStyleDurationSeconds": 0.312339,
      "ScriptDurationSeconds": 0.16780899999999996,
      "TaskDurationSeconds": 1.0319120000000002
    }
  }
}
```
