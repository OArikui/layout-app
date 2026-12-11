import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';

test.setTimeout(120_000);

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  return env;
}

function launch(dataDir: string): Promise<ElectronApplication> {
  return electron.launch({ args: ['.'], env: { ...childEnv(), LAYOUTAPP_DATA: dataDir } });
}

test('settings: categories, theme, UI size, clock, search, Esc focus and persistence', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-settings-e2e-'));
  let app: ElectronApplication | undefined;
  let themeBase: string;
  try {
    app = await launch(dataDir);
    let page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await expect(page.locator('#screen [data-area-id]').first()).toBeVisible();

    const gear = page.getByRole('button', { name: /設定|Settings/ }).first();
    await gear.focus();
    await page.keyboard.press('Control+,');

    const dialog = page.locator('[data-settings-dialog]');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('select')).toHaveCount(0);

    // The category rail owns the focus and moves with arrow keys.
    const activeCategory = (): Promise<string | null> =>
      page.evaluate(() => {
        const doc = (
          globalThis as unknown as {
            document: {
              activeElement: { getAttribute(name: string): string | null } | null;
            };
          }
        ).document;
        return doc.activeElement?.getAttribute('data-category-id') ?? null;
      });
    expect(await activeCategory()).toBe('general');

    await page.keyboard.press('ArrowDown');
    await expect(dialog.locator('[data-category-id="appearance"]')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(await activeCategory()).toBe('appearance');

    // UI size applies immediately.
    const sizeRow = dialog.locator('[data-setting-key="uiFontSize"]');
    await sizeRow.locator('input').fill('20');
    const readVar = (name: string): Promise<string> =>
      page.evaluate((varName) => {
        const g = globalThis as unknown as {
          document: { documentElement: unknown };
          getComputedStyle: (el: unknown) => { getPropertyValue(name: string): string };
        };
        return g.getComputedStyle(g.document.documentElement).getPropertyValue(varName);
      }, name);
    await expect.poll(() => readVar('--font-size-ui')).toBe('20px');

    // Theme applies immediately; remember the palette for the relaunch check.
    const baseBefore = await readVar('--p-base');
    const themeTrigger = dialog.locator('[data-setting-key="theme"] .ui-dropdown-trigger');
    await themeTrigger.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.ui-dropdown-popup')).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect.poll(() => readVar('--p-base')).not.toBe(baseBefore);
    themeBase = await readVar('--p-base');

    // Clock settings update the mounted editor live.
    await dialog.locator('[data-category-id="editor:clock"]').click();
    const secondsRow = dialog.locator('[data-setting-key="showSeconds"]');
    await expect(secondsRow.locator('[role="switch"]')).toHaveAttribute('aria-checked', 'false');
    await secondsRow.locator('[role="switch"]').click();
    await expect(secondsRow.locator('[role="switch"]')).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('#screen .ed-clock').first()).toHaveText(/\d{1,2}:\d{2}:\d{2}/);

    // Search spans Japanese and English labels from every category.
    const search = dialog.locator('[data-settings-search] input');
    await search.fill('seconds');
    await expect(dialog.locator('.settings-result-group[data-category-id="editor:clock"]')).toBeVisible();
    await expect(dialog.locator('[data-setting-key="showSeconds"]')).toBeVisible();
    await search.fill('フォント');
    await expect(dialog.locator('.settings-result-group[data-category-id="appearance"]')).toBeVisible();
    await search.fill('');
    await expect(dialog.locator('[data-category-id="editor:clock"]')).toHaveAttribute(
      'aria-selected',
      'true',
    );

    // Esc closes and restores focus to the button that opened the dialog.
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(gear).toBeFocused();

    // Ctrl+Alt+T stays consistent with the theme chosen in the dialog.
    await page.keyboard.press('Control+Alt+t');
    await expect.poll(() => readVar('--p-base')).not.toBe(themeBase);
    await page.keyboard.press('Control+Alt+t');
    await expect.poll(() => readVar('--p-base')).toBe(themeBase);

    await app.close();
    app = undefined;

    const saved = JSON.parse(
      readFileSync(join(dataDir, 'settings', 'settings.json'), 'utf8'),
    ) as {
      version?: number;
      app?: { theme?: string; uiFontSize?: number };
      editors?: { clock?: { showSeconds?: boolean } };
    };
    expect(saved.version).toBe(1);
    expect(saved.app?.uiFontSize).toBe(20);
    expect(saved.app?.theme).toEqual(expect.any(String));
    expect(saved.app?.theme).not.toBe('dark');
    expect(saved.editors?.clock?.showSeconds).toBe(true);

    // Relaunch: appearance settings load before the first paint of the screen.
    app = await launch(dataDir);
    page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await expect(page.locator('#screen [data-area-id]').first()).toBeVisible();
    await expect.poll(() => readVar('--font-size-ui')).toBe('20px');
    await expect.poll(() => readVar('--p-base')).toBe(themeBase);
    await expect(page.locator('#screen .ed-clock').first()).toHaveText(/\d{1,2}:\d{2}:\d{2}/);

    const gearAfter = page.getByRole('button', { name: /設定|Settings/ }).first();
    await gearAfter.focus();
    await page.keyboard.press('Control+,');
    const dialogAfter = page.locator('[data-settings-dialog]');
    await expect(dialogAfter).toBeVisible();
    await dialogAfter.locator('[data-category-id="editor:clock"]').click();
    await expect(
      dialogAfter.locator('[data-setting-key="showSeconds"] [role="switch"]'),
    ).toHaveAttribute('aria-checked', 'true');
  } finally {
    await app?.close();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
});
