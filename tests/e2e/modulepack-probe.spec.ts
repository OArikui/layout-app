import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { closeApp, launchApp, removeDataDir } from './helpers/index';

/**
 * Isolation probe (M3b-2): a module stuck in an infinite loop. NOT part of
 * normal CI — run explicitly to measure whether the host UI stays responsive
 * (i.e. whether the iframe gets its own process):
 *
 *   npm run build
 *   LAYOUTAPP_PROBE=1 npx playwright test tests/e2e/modulepack-probe.spec.ts --grep @probe
 *
 * The result is printed as `PROBE-RESULT hostResponsive=<bool>` and recorded
 * in docs/open-questions.md. This test does not assert responsiveness; it
 * measures it.
 */
test('isolation probe: infinite-loop module vs host responsiveness @probe', async () => {
  test.skip(process.env['LAYOUTAPP_PROBE'] !== '1', 'probe only: set LAYOUTAPP_PROBE=1 to run');
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-probe-'));
  const packsDir = join(dataDir, 'modulepacks');
  mkdirSync(packsDir, { recursive: true });
  cpSync(
    join(__dirname, '..', 'fixtures', 'modulepacks', 'acme.loop'),
    join(packsDir, 'acme.loop'),
    {
      recursive: true,
    },
  );
  writeFileSync(
    join(packsDir, 'modulepack.grants.json'),
    JSON.stringify({
      version: 1,
      grants: {
        'acme.loop': {
          permissions: [],
          version: '1.0.0',
          grantedAt: '2027-01-01T00:00:00.000Z',
        },
      },
    }),
    'utf8',
  );
  const launched = await launchApp({ dataDir });
  const { app, page } = launched;
  try {
    const area = page.locator('#screen .area[data-area-id]').first();
    const areaId = await area.getAttribute('data-area-id');
    if (!areaId) throw new Error('area has no id');
    const trigger = page.locator(`#screen .area[data-area-id="${areaId}"] .editor-select`);
    await trigger.click();
    const popup = page.locator('.ui-dropdown-popup');
    await expect(popup).toBeVisible();
    await popup.locator('[role="option"]', { hasText: 'ループパネル' }).first().click();
    await expect(area.locator('iframe.ed-modulepack-frame')).toHaveCount(1);

    // Give the module time to enter its loop, then measure the host.
    await page.waitForTimeout(3_000);
    const started = Date.now();
    const responsive = await Promise.race([
      page
        .evaluate(() => {
          const el = document.querySelector('#statusbar');
          return el !== null;
        })
        .then((value) => value === true)
        .catch(() => false),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5_000)),
    ]);
    const elapsed = Date.now() - started;
    // eslint-disable-next-line no-console
    console.log(`PROBE-RESULT hostResponsive=${String(responsive)} evaluateMs=${elapsed}`);
    test.info().annotations.push({
      type: 'isolation-probe',
      description: `hostResponsive=${String(responsive)} evaluateMs=${elapsed}`,
    });
    expect(typeof responsive).toBe('boolean');
  } finally {
    await closeApp(app);
    removeDataDir(dataDir);
  }
});
