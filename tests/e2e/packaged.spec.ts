import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';

// Smoke test for a packaged build. Normal E2E runs leave PACKAGED_EXE unset and skip this file.
// CI sets it to release/win-unpacked/layout-app.exe (the unpacked payload of the portable build),
// because Playwright must attach to the Electron process rather than the portable launcher wrapper.
const packagedExe = process.env.PACKAGED_EXE;

test.skip(!packagedExe, 'set PACKAGED_EXE to a packaged layout-app executable');

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  return env;
}

test('packaged app opens, renders an area, logs no errors and quits', async () => {
  if (!packagedExe) return;
  test.setTimeout(60_000);

  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-packaged-'));
  const errors: string[] = [];
  const tracked = new Set<Page>();
  const track = (page: Page): void => {
    if (tracked.has(page)) return;
    tracked.add(page);
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    page.on('pageerror', (error) => errors.push(error.message));
  };

  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      executablePath: packagedExe,
      env: { ...childEnv(), LAYOUTAPP_DATA: dataDir },
    });
    app.on('window', track);
    const page = await app.firstWindow();
    track(page);
    await page.waitForLoadState('domcontentloaded');

    await expect(page).toHaveTitle('Layout App');
    await expect(page.locator('#screen .area[data-area-id]').first()).toBeVisible();
    expect(await page.locator('#screen .area[data-area-id]').count()).toBeGreaterThanOrEqual(1);

    // LAYOUTAPP_DATA must win over the portable data folder for this smoke run.
    const dataPath = await page.evaluate(async () => {
      const host = (
        globalThis as unknown as {
          layoutHost: { dataPath(): Promise<string> };
        }
      ).layoutHost;
      return host.dataPath();
    });
    expect(dataPath).toBe(dataDir);

    await page.waitForTimeout(500);
    expect(errors).toEqual([]);

    await app.close();
    app = undefined;
  } finally {
    await app?.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
