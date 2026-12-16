import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';

// Perf sampling is a GitHub Actions job. Locally it can be debugged explicitly:
//   LAYOUTAPP_PERF_E2E=1 npx playwright test tests/e2e/perf.spec.ts
const perfEnabled = Boolean(process.env.CI) || process.env.LAYOUTAPP_PERF_E2E === '1';

test.describe('performance budgets', () => {
  test.skip(!perfEnabled, 'performance tests run on CI; set LAYOUTAPP_PERF_E2E=1 to debug locally');
  test.setTimeout(120_000);

  function childEnv(): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) env[key] = value;
    }
    env['LAYOUTAPP_E2E'] = '1';
    return env;
  }

  function launch(dataDir: string): ReturnType<typeof electron.launch> {
    return electron.launch({ args: ['.'], env: { ...childEnv(), LAYOUTAPP_DATA: dataDir } });
  }

  test('idle CPU median stays under 1% (30 one-second samples)', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-perf-'));
    const app = await launch(dataDir);
    try {
      const page = await app.firstWindow();
      await page.waitForLoadState('domcontentloaded');
      await expect(page.locator('#screen [data-area-id]').first()).toBeVisible();

      // Let startup work settle before measuring.
      await page.waitForTimeout(3000);
      const samples: number[] = [];
      for (let i = 0; i < 30; i += 1) {
        const total = await app.evaluate(
          ({ app: electronApp }) =>
            electronApp.getAppMetrics().reduce((sum, m) => sum + (m.cpu.percentCPUUsage ?? 0), 0),
        );
        samples.push(total);
        await page.waitForTimeout(1000);
      }
      samples.sort((a, b) => a - b);
      // Median, not mean: a single CI hiccup must not fail an otherwise idle app.
      const median = ((samples[14] ?? 0) + (samples[15] ?? 0)) / 2;
      const configured = Number(process.env.LAYOUTAPP_PERF_IDLE_CPU_MAX ?? '1');
      const max = Number.isFinite(configured) && configured > 0 ? configured : 1;
      console.warn(`idle CPU median: ${median.toFixed(3)}% over 30 samples (budget ${max}%)`);
      expect(median, `idle CPU median ${median.toFixed(3)}%`).toBeLessThan(max);
    } finally {
      await app.close();
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  test('a hidden clock editor does not tick', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-perf-clock-'));
    const app = await launch(dataDir);
    try {
      const page = await app.firstWindow();
      await page.waitForLoadState('domcontentloaded');
      const clock = page.locator('#screen .ed-clock').first();
      await expect(clock).toBeVisible();

      // Typed through globalThis: this file is compiled with the Node tsconfig (no DOM lib).
      interface ClockGlobals {
        clockChanges: number;
        clockObserver?: { disconnect(): void };
        document: { querySelector(selector: string): unknown };
        MutationObserver: new (callback: () => void) => {
          observe(target: unknown, options: unknown): void;
          disconnect(): void;
        };
      }
      const reset = async (): Promise<void> => {
        await page.evaluate(() => {
          (globalThis as unknown as { clockChanges: number }).clockChanges = 0;
        });
      };
      const read = async (): Promise<number> =>
        page.evaluate(() => (globalThis as unknown as { clockChanges: number }).clockChanges);

      await page.evaluate(() => {
        const g = globalThis as unknown as ClockGlobals;
        const el = g.document.querySelector('#screen .ed-clock');
        if (!el) throw new Error('clock editor not found');
        g.clockObserver?.disconnect();
        const observer = new g.MutationObserver(() => {
          g.clockChanges += 1;
        });
        observer.observe(el, { childList: true, characterData: true, subtree: true });
        g.clockObserver = observer;
        g.clockChanges = 0;
      });

      await page.waitForTimeout(3000);
      expect(await read(), 'visible clock ticks at least twice in 3 s').toBeGreaterThanOrEqual(2);

      // Maximize an area that is not the clock: the clock is hidden but stays mounted.
      const other = page.locator('#screen .area').filter({ hasNot: page.locator('.ed-clock') }).first();
      await other.locator('.header-max').click();
      await expect(page.locator('#screen .area.maximized .ed-clock')).toHaveCount(0);
      await reset();
      await page.waitForTimeout(3000);
      expect(await read(), 'hidden clock must not tick').toBe(0);

      await other.locator('.header-max').click();
      await expect(clock).toBeVisible();
      await reset();
      await page.waitForTimeout(3000);
      expect(await read(), 'restored clock ticks again').toBeGreaterThanOrEqual(2);
    } finally {
      await app.close();
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
