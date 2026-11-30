import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  return env;
}

test('launches, shows the window, and the preload bridge works', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-'));
  const app = await electron.launch({
    args: ['.'],
    env: { ...childEnv(), LAYOUTAPP_DATA: dataDir },
  });

  try {
    const window = await app.firstWindow();
    await window.waitForLoadState('domcontentloaded');

    await expect(window).toHaveTitle('Layout App');
    await expect(window.locator('#app')).toBeVisible();
    expect(await window.locator('#screen [data-area-id]').count()).toBeGreaterThanOrEqual(3);
    const statusText = await window.locator('#statusbar').textContent();
    expect((statusText ?? '').trim().length).toBeGreaterThan(0);

    await expect
      .poll(() =>
        app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() ?? false),
      )
      .toBe(true);

    const windowCount = await app.evaluate(
      ({ BrowserWindow }) => BrowserWindow.getAllWindows().length,
    );
    expect(windowCount).toBe(1);
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
