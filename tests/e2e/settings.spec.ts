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
  env['LAYOUTAPP_E2E'] = '1';
  return env;
}

function launch(dataDir: string): Promise<ElectronApplication> {
  return electron.launch({ args: ['.'], env: { ...childEnv(), LAYOUTAPP_DATA: dataDir } });
}

test('UI size: draft typing, commit, arrows, resets and Ctrl+0 work at 10/16/24; footer and tabs stay reachable', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-uisize-e2e-'));
  let app: ElectronApplication | undefined;
  try {
    app = await launch(dataDir);
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await expect(page.locator('#screen [data-area-id]').first()).toBeVisible();

    const readVar = (name: string): Promise<string> =>
      page.evaluate((varName) => {
        const g = globalThis as unknown as {
          document: { documentElement: unknown };
          getComputedStyle: (el: unknown) => { getPropertyValue(name: string): string };
        };
        return g.getComputedStyle(g.document.documentElement).getPropertyValue(varName);
      }, name);

    const gear = page.getByRole('button', { name: /設定|Settings/ }).first();
    await gear.focus();
    await page.keyboard.press('Control+,');
    const dialog = page.locator('[data-settings-dialog]');
    await expect(dialog).toBeVisible();
    await dialog.locator('[data-category-id="appearance"]').click();

    const row = dialog.locator('[data-setting-key="uiFontSize"]');
    const input = row.locator('input');
    const reset = row.locator('.settings-reset');
    const resetSection = dialog.locator('.settings-reset-section');

    for (const size of [10, 16, 24]) {
      // Every size can be committed, reset per field and reset per section.
      await input.fill(String(size));
      await input.press('Enter');
      await expect.poll(() => readVar('--font-size-ui')).toBe(`${size}px`);
      await expect(row).toHaveClass(/is-modified/);
      await expect(reset).toBeEnabled();

      await reset.click();
      await expect.poll(() => readVar('--font-size-ui')).toBe('12px');
      await expect(row).not.toHaveClass(/is-modified/);

      await input.fill(String(size));
      await input.press('Enter');
      await expect.poll(() => readVar('--font-size-ui')).toBe(`${size}px`);
      await resetSection.click();
      const confirm = page.locator('.dlg-backdrop').last();
      await expect(confirm).toBeVisible();
      await confirm.locator('.dlg-actions button').last().click();
      await expect.poll(() => readVar('--font-size-ui')).toBe('12px');
    }

    // Typing intermediate digits must not clamp or rewrite the draft before commit.
    await input.fill('24');
    await input.press('Enter');
    await expect.poll(() => readVar('--font-size-ui')).toBe('24px');
    await input.fill('1');
    expect(await input.inputValue()).toBe('1');
    await expect.poll(() => readVar('--font-size-ui')).toBe('24px');
    await input.fill('16');
    await expect.poll(() => readVar('--font-size-ui')).toBe('24px');
    await input.press('Enter');
    await expect.poll(() => readVar('--font-size-ui')).toBe('16px');

    // Arrow keys step by one even when the draft has focus.
    await input.focus();
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => readVar('--font-size-ui')).toBe('15px');
    await page.keyboard.press('ArrowUp');
    await expect.poll(() => readVar('--font-size-ui')).toBe('16px');

    // At 24 px the pane scrolls independently; the footer stays inside the dialog viewport
    // and both the footer and the reset button remain reachable while scrolled.
    await input.fill('24');
    await input.press('Enter');
    await expect.poll(() => readVar('--font-size-ui')).toBe('24px');
    const pane = dialog.locator('.settings-pane');
    await pane.evaluate((el) => {
      const spacer = document.createElement('div');
      spacer.dataset.testOverflow = 'true';
      spacer.style.flex = 'none';
      spacer.style.height = '600px';
      el.append(spacer);
      el.scrollTop = el.scrollHeight;
    });
    await expect
      .poll(() => pane.evaluate((el) => el.scrollHeight > el.clientHeight))
      .toBe(true);
    const footer = dialog.locator('.settings-footer');
    await expect(footer.getByRole('button')).toBeVisible();
    const footerBox = await footer.boundingBox();
    const viewportHeight = await page.evaluate(() => window.innerHeight);
    expect(footerBox).not.toBeNull();
    if (footerBox) expect(footerBox.y + footerBox.height).toBeLessThanOrEqual(viewportHeight + 1);
    // Scrolling back up to the row makes the reset button visible again.
    await row.scrollIntoViewIfNeeded();
    await expect(reset).toBeInViewport();
    const rowBox = await row.boundingBox();
    const paneBox = await pane.boundingBox();
    expect(rowBox).not.toBeNull();
    expect(paneBox).not.toBeNull();
    if (rowBox && paneBox) {
      expect(rowBox.y).toBeGreaterThanOrEqual(paneBox.y - 1);
      expect(rowBox.y + rowBox.height).toBeLessThanOrEqual(paneBox.y + paneBox.height + 1);
    }
    await footer.getByRole('button').click();
    await expect(dialog).toHaveCount(0);

    // Many tabs at 24 px scroll inside the tab strip instead of pushing the topbar out.
    const strip = page.locator('#topbar .tabs');
    const tabsBefore = await strip.locator('[role="tab"]').count();
    const add = page.locator('#topbar .tabs .tab.add');
    for (let i = 0; i < 12; i += 1) {
      await add.scrollIntoViewIfNeeded();
      await add.click();
    }
    await expect(strip.locator('[role="tab"]')).toHaveCount(tabsBefore + 12);
    const stripMetrics = await strip.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(stripMetrics.scrollWidth).toBeGreaterThan(stripMetrics.clientWidth);
    const topbarFits = await page.evaluate(() => {
      const bar = document.querySelector('#topbar');
      if (!bar) return false;
      const rect = bar.getBoundingClientRect();
      return rect.right <= window.innerWidth + 1;
    });
    expect(topbarFits).toBe(true);
    const lastTab = strip.locator('[role="tab"]').last();
    await lastTab.scrollIntoViewIfNeeded();
    await lastTab.click();
    await expect(lastTab).toHaveClass(/active/);
    const tabInStrip = await strip.evaluate((el) => {
      const tabs = el.querySelectorAll<HTMLElement>('[role="tab"]');
      const tab = tabs[tabs.length - 1];
      if (!tab) return false;
      const stripRect = el.getBoundingClientRect();
      const tabRect = tab.getBoundingClientRect();
      return tabRect.left >= stripRect.left - 1 && tabRect.right <= stripRect.right + 1;
    });
    expect(tabInStrip).toBe(true);

    // Ctrl+0 resets the UI size from anywhere.
    await page.keyboard.press('Control+0');
    await expect.poll(() => readVar('--font-size-ui')).toBe('12px');
  } finally {
    await app?.close();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
});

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
    await sizeRow.locator('input').press('Enter');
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
