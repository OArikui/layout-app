import { expect, test } from '@playwright/test';
import type { CDPSession, Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeApp, launchApp, removeDataDir } from './helpers';
import type { LaunchedApp } from './helpers';
import type { AppState, LNode } from '../../src/renderer/layout/types';

// Real-app P1 measurement. Gated like tests/e2e/perf.spec.ts; CI enables it with CI=1,
// local reproduction uses LAYOUTAPP_PERF_E2E=1.
const perfEnabled = Boolean(process.env.CI) || process.env.LAYOUTAPP_PERF_E2E === '1';

type ScenarioId = 'a' | 'b' | 'c';

interface ScenarioName {
  id: ScenarioId;
  name: string;
}

const scenarios: Record<ScenarioId, ScenarioName> = {
  a: { id: 'a', name: 'border drag back/forth, 120 moves / ~2 s' },
  b: { id: 'b', name: 'corner-drag split preview, 60 moves' },
  c: { id: 'c', name: 'scenario (a), UI font size 24' },
};

interface LongTaskSample {
  type: string;
  name: string;
  startTime: number;
  duration: number;
}

interface RendererSample {
  frames: number[];
  longTasks: LongTaskSample[];
  longTaskType: string | null;
}

interface FrameStats {
  mean: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  droppedOver20ms: number;
  intervals: number[];
}

interface ChromiumDelta {
  LayoutCount: number;
  LayoutDurationSeconds: number;
  RecalcStyleCount: number;
  RecalcStyleDurationSeconds: number;
  ScriptDurationSeconds: number;
  TaskDurationSeconds: number;
}

interface RunResult {
  scenario: ScenarioId;
  name: string;
  run: number;
  stats: FrameStats;
  longTasks: LongTaskSample[];
  longTaskType: string | null;
  chromium: ChromiumDelta;
  cdpBefore: Record<string, number>;
  cdpAfter: Record<string, number>;
  rendererFrames: number[];
}

interface ScenarioSummary {
  scenario: ScenarioId;
  name: string;
  runs: number;
  p95Values: number[];
  medianP95: number;
  maxValues: number[];
  medianMax: number;
  maxOfMax: number;
  budgetP95Ms: number;
  budgetMaxMs: number;
  budgetChecked: boolean;
  passedBudget: boolean;
}

interface Report {
  generatedAt: string;
  app: 'layout-app real Electron';
  layout: '4x3 grid, 12 clock areas, headers visible';
  runsPerScenario: 3;
  perfEnabled: boolean;
  platform: string;
  ci: boolean;
  results: RunResult[];
  summaries: ScenarioSummary[];
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function frameStats(frames: readonly number[]): FrameStats {
  const intervals: number[] = [];
  for (let i = 1; i < frames.length; i += 1) {
    const previous = frames[i - 1];
    const current = frames[i];
    if (previous === undefined || current === undefined) continue;
    intervals.push(current - previous);
  }
  const sorted = [...intervals].sort((a, b) => a - b);
  const sum = intervals.reduce((acc, n) => acc + n, 0);
  return {
    mean: sum / Math.max(1, intervals.length),
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted[sorted.length - 1] ?? 0,
    droppedOver20ms: intervals.filter((n) => n > 20).length,
    intervals,
  };
}

function areaCell(id: string): LNode {
  return { kind: 'area', id, editor: 'clock', state: {} };
}

function split(dir: 'row' | 'col', a: LNode, b: LNode, ratio: number, id: string): LNode {
  return { kind: 'split', id, dir, ratio, a, b };
}

function row4(ids: readonly [string, string, string, string], rowId: string): LNode {
  const [a, b, c, d] = ids;
  return split(
    'row',
    areaCell(a),
    split(
      'row',
      areaCell(b),
      split('row', areaCell(c), areaCell(d), 0.5, `${rowId}-3`),
      1 / 3,
      `${rowId}-2`,
    ),
    1 / 4,
    `${rowId}-1`,
  );
}

function grid4x3(): LNode {
  const r1 = row4(['a01', 'a02', 'a03', 'a04'], 'r1');
  const r2 = row4(['a05', 'a06', 'a07', 'a08'], 'r2');
  const r3 = row4(['a09', 'a10', 'a11', 'a12'], 'r3');
  return split('col', r1, split('col', r2, r3, 0.5, 'rows-3'), 1 / 3, 'rows-1');
}

function gridState(): AppState {
  return {
    version: 1,
    activeId: 'workspace-p1',
    workspaces: [{ id: 'workspace-p1', name: 'P1 4x3', root: grid4x3() }],
    lang: 'en',
  };
}

async function installGrid(dataDir: string): Promise<void> {
  mkdirSync(join(dataDir, 'layouts'), { recursive: true });
  writeFileSync(
    join(dataDir, 'layouts', 'layout.main.json'),
    JSON.stringify(gridState(), null, 2),
    'utf8',
  );
}

async function startRendererRecorder(page: Page): Promise<void> {
  await page.evaluate(() => {
    interface P1RendererRecorder {
      stopAndReturn?: () => RendererSample;
    }
    const g = globalThis as unknown as {
      __p1DragFrames?: P1RendererRecorder;
      requestAnimationFrame?: (callback: (timestamp: number) => void) => number;
      PerformanceObserver?: {
        new (
          callback: (list: {
            getEntries(): Array<{ name?: string; startTime: number; duration: number }>;
          }) => void,
        ): {
          observe(options: { type: string; buffered?: boolean }): void;
          disconnect(): void;
        };
        supportedEntryTypes?: string[];
      };
    };

    g.__p1DragFrames?.stopAndReturn?.();

    const frames: number[] = [];
    const longTasks: LongTaskSample[] = [];
    let recording = true;

    const supported = g.PerformanceObserver?.supportedEntryTypes ?? [];
    let longTaskType: string | null = null;
    if (supported.includes('long-animation-frame')) longTaskType = 'long-animation-frame';
    else if (supported.includes('longtask')) longTaskType = 'longtask';

    let observer: {
      observe(options: { type: string; buffered?: boolean }): void;
      disconnect(): void;
    } | null = null;
    const PO = g.PerformanceObserver;
    if (PO && longTaskType) {
      try {
        observer = new PO((list) => {
          for (const entry of list.getEntries()) {
            longTasks.push({
              type: longTaskType ?? 'longtask',
              name: entry.name ?? '',
              startTime: entry.startTime,
              duration: entry.duration,
            });
          }
        });
        observer.observe({ type: longTaskType, buffered: false });
      } catch {
        observer = null;
        longTaskType = null;
      }
    }

    const raf = g.requestAnimationFrame;
    if (raf) {
      const tick = (now: number): void => {
        if (!recording) return;
        frames.push(now);
        raf.call(g, tick);
      };
      raf.call(g, tick);
    }

    const recorder: P1RendererRecorder = {};
    recorder.stopAndReturn = () => {
      recording = false;
      observer?.disconnect();
      return { frames: [...frames], longTasks: [...longTasks], longTaskType };
    };
    g.__p1DragFrames = recorder;
  });
}

async function stopRendererRecorder(page: Page): Promise<RendererSample> {
  return await page.evaluate(() => {
    const g = globalThis as unknown as {
      __p1DragFrames?: { stopAndReturn?: () => RendererSample };
    };
    const recorder = g.__p1DragFrames;
    if (recorder?.stopAndReturn) return recorder.stopAndReturn();
    return { frames: [], longTasks: [], longTaskType: null };
  });
}

async function cdpMetrics(cdp: CDPSession): Promise<Record<string, number>> {
  const response = (await cdp.send('Performance.getMetrics')) as {
    metrics?: Array<{ name: string; value: number }>;
  };
  const metrics = response.metrics ?? [];
  const out: Record<string, number> = {};
  for (const metric of metrics) out[metric.name] = metric.value;
  return out;
}

function metric(metrics: Record<string, number>, name: string): number {
  return metrics[name] ?? 0;
}

function chromiumDelta(
  before: Record<string, number>,
  after: Record<string, number>,
): ChromiumDelta {
  return {
    LayoutCount: metric(after, 'LayoutCount') - metric(before, 'LayoutCount'),
    LayoutDurationSeconds: metric(after, 'LayoutDuration') - metric(before, 'LayoutDuration'),
    RecalcStyleCount: metric(after, 'RecalcStyleCount') - metric(before, 'RecalcStyleCount'),
    RecalcStyleDurationSeconds:
      metric(after, 'RecalcStyleDuration') - metric(before, 'RecalcStyleDuration'),
    ScriptDurationSeconds: metric(after, 'ScriptDuration') - metric(before, 'ScriptDuration'),
    TaskDurationSeconds: metric(after, 'TaskDuration') - metric(before, 'TaskDuration'),
  };
}

async function expectTwelveAreas(page: Page): Promise<void> {
  await expect(page.locator('#screen .area[data-area-id]')).toHaveCount(12);
  await expect(page.locator('#screen .ed-clock')).toHaveCount(12);
}

async function runBorderDrag(
  page: Page,
  cdp: CDPSession,
  scenario: ScenarioId,
  run: number,
): Promise<RunResult> {
  await expectTwelveAreas(page);
  const border = page.locator('#screen .edge.row').first();
  await expect(border).toBeVisible();
  const box = await border.boundingBox();
  if (!box) throw new Error('border has no bounding box');

  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  const amplitudePx = 24;
  const steps = 120;
  const durationMs = 2000;

  await page.mouse.move(startX, startY);
  const before = await cdpMetrics(cdp);
  await startRendererRecorder(page);
  await page.mouse.down();

  const started = Date.now();
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    // Four smooth back-and-forth cycles while keeping the border away from clamps.
    const x = startX + Math.sin(t * Math.PI * 8) * amplitudePx;
    await page.mouse.move(x, startY);
    const targetElapsed = i * (durationMs / steps);
    const waitMs = started + targetElapsed - Date.now();
    if (waitMs > 0) await page.waitForTimeout(waitMs);
  }

  await page.mouse.up();
  await page.waitForTimeout(40);
  const renderer = await stopRendererRecorder(page);
  const after = await cdpMetrics(cdp);

  return {
    scenario,
    name: scenarios[scenario].name,
    run,
    stats: frameStats(renderer.frames),
    longTasks: renderer.longTasks,
    longTaskType: renderer.longTaskType,
    chromium: chromiumDelta(before, after),
    cdpBefore: before,
    cdpAfter: after,
    rendererFrames: renderer.frames,
  };
}

async function runCornerSplitPreview(
  page: Page,
  cdp: CDPSession,
  scenario: ScenarioId,
  run: number,
): Promise<RunResult> {
  await expectTwelveAreas(page);
  const area = page.locator('#screen .area[data-area-id="a01"]');
  const handle = area.locator('.corner.tl');
  await expect(handle).toBeVisible();
  const cornerBox = await handle.boundingBox();
  const areaBox = await area.boundingBox();
  if (!cornerBox || !areaBox) throw new Error('corner/area has no bounding box');

  const startX = cornerBox.x + cornerBox.width / 2;
  const startY = cornerBox.y + cornerBox.height / 2;
  const targetX = areaBox.x + areaBox.width * 0.62;
  const targetY = areaBox.y + areaBox.height * 0.62;
  const steps = 60;
  const durationMs = 1000;

  await page.mouse.move(startX, startY);
  const before = await cdpMetrics(cdp);
  await startRendererRecorder(page);
  await page.mouse.down();

  const started = Date.now();
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    await page.mouse.move(startX + (targetX - startX) * t, startY + (targetY - startY) * t);
    const targetElapsed = i * (durationMs / steps);
    const waitMs = started + targetElapsed - Date.now();
    if (waitMs > 0) await page.waitForTimeout(waitMs);
  }

  // Cancel split preview so scenario repetitions all start from the same 12-area grid.
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.waitForTimeout(40);
  const renderer = await stopRendererRecorder(page);
  const after = await cdpMetrics(cdp);

  return {
    scenario,
    name: scenarios[scenario].name,
    run,
    stats: frameStats(renderer.frames),
    longTasks: renderer.longTasks,
    longTaskType: renderer.longTaskType,
    chromium: chromiumDelta(before, after),
    cdpBefore: before,
    cdpAfter: after,
    rendererFrames: renderer.frames,
  };
}

async function setUiFontSize24(page: Page): Promise<void> {
  await page.keyboard.press('Control+,');
  const dialog = page.locator('[data-settings-dialog="true"]');
  await expect(dialog).toBeVisible();
  await dialog.locator('[data-category-id="appearance"]').click();
  const sizeRow = dialog.locator('[data-setting-key="uiFontSize"]');
  await sizeRow.locator('input').fill('24');
  await sizeRow.locator('input').press('Tab');
  await expect
    .poll(async () => {
      return await page.evaluate(() => {
        const g = globalThis as unknown as {
          document: { documentElement: unknown };
          getComputedStyle: (el: unknown) => { getPropertyValue(name: string): string };
        };
        return g.getComputedStyle(g.document.documentElement).getPropertyValue('--font-size-ui');
      });
    })
    .toBe('24px');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
}

function summarize(
  scenario: ScenarioId,
  results: readonly RunResult[],
  budgetChecked: boolean,
): ScenarioSummary {
  const p95Values = results.map((r) => r.stats.p95);
  const maxValues = results.map((r) => r.stats.max);
  const medianP95 = median(p95Values);
  const medianMax = median(maxValues);
  const budgetP95Ms = 20;
  const budgetMaxMs = 50;
  return {
    scenario,
    name: scenarios[scenario].name,
    runs: results.length,
    p95Values,
    medianP95,
    maxValues,
    medianMax,
    maxOfMax: maxValues.length > 0 ? Math.max(...maxValues) : 0,
    budgetP95Ms,
    budgetMaxMs,
    budgetChecked,
    passedBudget:
      medianP95 <= budgetP95Ms &&
      (scenario === 'c' || (maxValues.length > 0 && Math.max(...maxValues) <= budgetMaxMs)),
  };
}

function fmt(n: number): string {
  return n.toFixed(2);
}

function printLine(line: string): void {
  process.stdout.write(`${line}\n`);
}

function printScenarioTable(title: string, rows: readonly RunResult[]): void {
  printLine(`\n[P1 drag-frames] ${title}`);
  printLine('scenario run frames mean p50 p95 p99 max drop>20 longTasks');
  for (const r of rows) {
    printLine(
      [
        r.scenario,
        String(r.run),
        String(r.stats.intervals.length + 1),
        fmt(r.stats.mean),
        fmt(r.stats.p50),
        fmt(r.stats.p95),
        fmt(r.stats.p99),
        fmt(r.stats.max),
        String(r.stats.droppedOver20ms),
        String(r.longTasks.length),
      ].join('\t'),
    );
  }
}

function printSummaries(summaries: readonly ScenarioSummary[]): void {
  printLine('\n[P1 drag-frames] median-of-3 summary');
  printLine('scenario medianP95 p95Runs medianMax maxOfMax maxRuns budget checked passed');
  for (const s of summaries) {
    printLine(
      [
        s.scenario,
        fmt(s.medianP95),
        s.p95Values.map(fmt).join(','),
        fmt(s.medianMax),
        fmt(s.maxOfMax),
        s.maxValues.map(fmt).join(','),
        `p95<=${s.budgetP95Ms}${s.scenario === 'c' ? '' : ` max<=${s.budgetMaxMs}`}`,
        String(s.budgetChecked),
        String(s.passedBudget),
      ].join('\t'),
    );
  }
}

test.describe('P1 real-app drag frame measurement', () => {
  test.skip(!perfEnabled, 'performance tests run on CI; set LAYOUTAPP_PERF_E2E=1 locally');
  test.setTimeout(180_000);

  test('12 clocks: border, corner split preview, border at 24 px; 3 runs/scenario; median p95 budget', async ({
    browserName,
  }, testInfo) => {
    void browserName;
    const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-p1-drag-frames-'));
    let launched: LaunchedApp | null = null;
    try {
      // Start once with a temp app, close it, install the deterministic grid, relaunch same data dir.
      const initial = await launchApp({ dataDir });
      await closeApp(initial.app);
      await installGrid(dataDir);
      launched = await launchApp({ dataDir });
      const page = launched.page;
      await expectTwelveAreas(page);
      await page.locator('#screen').hover();

      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Performance.enable');

      const results: RunResult[] = [];

      // (a) border drag back and forth, 3 runs.
      for (let run = 1; run <= 3; run += 1) results.push(await runBorderDrag(page, cdp, 'a', run));
      printScenarioTable(
        '(a) border drag',
        results.filter((r) => r.scenario === 'a'),
      );

      // (b) corner-drag split preview, 3 runs.
      for (let run = 1; run <= 3; run += 1)
        results.push(await runCornerSplitPreview(page, cdp, 'b', run));
      printScenarioTable(
        '(b) corner-drag split preview',
        results.filter((r) => r.scenario === 'b'),
      );

      // (c) scenario (a) again with UI font size 24, 3 runs.
      await setUiFontSize24(page);
      await expectTwelveAreas(page);
      for (let run = 1; run <= 3; run += 1) results.push(await runBorderDrag(page, cdp, 'c', run));
      printScenarioTable(
        '(c) border drag @ UI font size 24',
        results.filter((r) => r.scenario === 'c'),
      );

      const budgetChecked = Boolean(process.env.CI) && process.platform === 'win32';
      const summaries: ScenarioSummary[] = [
        summarize(
          'a',
          results.filter((r) => r.scenario === 'a'),
          budgetChecked,
        ),
        summarize(
          'b',
          results.filter((r) => r.scenario === 'b'),
          budgetChecked,
        ),
        summarize(
          'c',
          results.filter((r) => r.scenario === 'c'),
          budgetChecked,
        ),
      ];
      printSummaries(summaries);

      const report: Report = {
        generatedAt: new Date().toISOString(),
        app: 'layout-app real Electron',
        layout: '4x3 grid, 12 clock areas, headers visible',
        runsPerScenario: 3,
        perfEnabled,
        platform: process.platform,
        ci: Boolean(process.env.CI),
        results,
        summaries,
      };
      await testInfo.attach('drag-frames.json', {
        body: JSON.stringify(report, null, 2),
        contentType: 'application/json',
      });
      // Also write a convenient raw artifact next to test output; Playwright attachments are canonical.
      await testInfo.attach('drag-frames-compact.json', {
        body: JSON.stringify(summaries, null, 2),
        contentType: 'application/json',
      });

      // Decision-rule assertions. The owner chooses transform only after seeing CI windows numbers;
      // this test enforces the stated budget, not a pre-written conclusion.
      if (budgetChecked) {
        for (const scenario of ['a', 'b'] as const) {
          const summary = summaries.find((s) => s.scenario === scenario);
          if (!summary) throw new Error(`missing summary ${scenario}`);
          expect(summary.medianP95, `${scenario} median p95`).toBeLessThanOrEqual(20);
          expect(summary.maxOfMax, `${scenario} max across 3 runs`).toBeLessThanOrEqual(50);
        }
      }
    } finally {
      if (launched) await closeApp(launched.app);
      removeDataDir(dataDir);
    }
  });
});
