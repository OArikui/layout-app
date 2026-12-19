import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  env['LAYOUTAPP_E2E'] = '1';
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

    // Both bundled Japanese weights load from the WOFF2 assets.
    const fonts = await window.evaluate(async () => {
      const g = globalThis as unknown as {
        document: {
          fonts: {
            load(font: string, text?: string): Promise<unknown[]>;
            check(font: string, text?: string): boolean;
          };
        };
      };
      await g.document.fonts.load("400 16px 'Noto Sans JP'", '日本語');
      await g.document.fonts.load("700 16px 'Noto Sans JP'", '日本語');
      return {
        regular: g.document.fonts.check("400 16px 'Noto Sans JP'", '日本語'),
        bold: g.document.fonts.check("700 16px 'Noto Sans JP'", '日本語'),
      };
    });
    expect(fonts).toEqual({ regular: true, bold: true });
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
