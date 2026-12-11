import type { ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';
import { closeApp, launchApp, readLayout, removeDataDir, waitForLayout } from './helpers';
import type { AppState } from '../../src/renderer/layout/types';

const AREA = '#screen .area[data-area-id]';

async function firstAreaHover(page: Awaited<ReturnType<typeof launchApp>>['page']): Promise<string> {
  const area = page.locator(AREA).first();
  const id = await area.getAttribute('data-area-id');
  if (!id) throw new Error('area id missing');
  await area.hover();
  return id;
}

async function waitForExit(app: ElectronApplication): Promise<void> {
  const proc: ChildProcess = app.process();
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    proc.once('exit', () => resolve());
  });
}

test('app-level undo and redo restore layout changes', async () => {
  const launched = await launchApp();
  const { page } = launched;
  try {
    const areaId = await firstAreaHover(page);
    const area = page.locator(`#screen .area[data-area-id="${areaId}"]`);

    await page.keyboard.press('Control+Alt+j'); // flip header to bottom
    await expect(area).toHaveClass(/hdr-bottom/);
    await page.keyboard.press('Control+z');
    await expect(area).not.toHaveClass(/hdr-bottom/);
    await page.keyboard.press('Control+Shift+z');
    await expect(area).toHaveClass(/hdr-bottom/);
    await page.keyboard.press('Control+z');
    await expect(area).not.toHaveClass(/hdr-bottom/);
    await page.keyboard.press('Control+y'); // redo alternative
    await expect(area).toHaveClass(/hdr-bottom/);
  } finally {
    await closeApp(launched.app);
    removeDataDir(launched.dataDir);
  }
});

test('preset save/load round-trip restores saved layout', async () => {
  const launched = await launchApp();
  const { page } = launched;
  try {
    const areaId = await firstAreaHover(page);
    const area = page.locator(`#screen .area[data-area-id="${areaId}"]`);

    await page.keyboard.press('Control+Alt+j');
    await expect(area).toHaveClass(/hdr-bottom/);

    await page.keyboard.press('Control+Shift+s');
    const dialog = page.locator('.dlg');
    await expect(dialog).toBeVisible();
    const name = dialog.locator('.dlg-input input');
    await name.fill('e2e-core-preset');
    await name.press('Enter');
    await expect(dialog.locator('.dlg-msg')).toContainText(/Saved|保存しました/);
    await name.press('Escape');
    await expect(dialog).toHaveCount(0);
    await firstAreaHover(page);

    await page.keyboard.press('Control+Alt+j'); // back to top
    await expect(area).not.toHaveClass(/hdr-bottom/);

    await page.keyboard.press('Control+Shift+s');
    const reopened = page.locator('.dlg');
    await expect(reopened).toBeVisible();
    const item = reopened.locator('.dlg-item').filter({ hasText: 'e2e-core-preset' });
    await item.getByRole('button', { name: /Load|読込/ }).click();
    await expect(reopened.locator('.dlg-msg')).toContainText(/Loaded|読み込みました/);
    await expect(page.locator(AREA).first()).toHaveClass(/hdr-bottom/);
  } finally {
    await closeApp(launched.app);
    removeDataDir(launched.dataDir);
  }
});

test('Japanese <-> English switch changes visible text and persists', async () => {
  const launched = await launchApp();
  let app: ElectronApplication | undefined = launched.app;
  const { page, dataDir } = launched;
  try {
    const title = page.locator('.app-title');
    const japaneseTitle = ((await title.textContent()) ?? '').trim();
    expect(japaneseTitle).not.toBe('Layout App');

    const trigger = page.locator('.lang-select.ui-dropdown-trigger');
    const options = page.locator('.ui-dropdown-popup [role="option"]');

    await trigger.click();
    await expect(options.first()).toBeVisible();
    await options.nth(1).click(); // en
    await expect(title).toHaveText('Layout App');

    await trigger.click();
    await options.nth(0).click(); // ja
    await expect(title).toHaveText(japaneseTitle);

    await trigger.click();
    await options.nth(1).click(); // en again; quit in English
    await expect(title).toHaveText('Layout App');

    await app.evaluate(({ app: electronApp }) => electronApp.quit());
    await waitForExit(app);
    await app.close().catch(() => undefined);
    app = undefined;

    const restarted = await launchApp({ dataDir });
    app = restarted.app;
    await expect(restarted.page.locator('.app-title')).toHaveText('Layout App');
  } finally {
    await app?.close().catch(() => undefined);
    removeDataDir(dataDir);
  }
});

test('layout change -> normal quit -> relaunch with same LAYOUTAPP_DATA restores identical layout', async () => {
  const launched = await launchApp();
  let app: ElectronApplication | undefined = launched.app;
  const { page, dataDir } = launched;
  try {
    const areaId = await firstAreaHover(page);
    const area = page.locator(`#screen .area[data-area-id="${areaId}"]`);
    await page.keyboard.press('Control+Alt+j');
    await page.keyboard.press('Control+Alt+h');
    await expect(area).toHaveClass(/hdr-hidden/);

    await waitForLayout(page, (layout) => JSON.stringify(layout).includes('"header":"hidden"'));
    await app.evaluate(({ app: electronApp }) => electronApp.quit());
    await waitForExit(app);
    await app.close().catch(() => undefined);
    app = undefined;

    const savedPath = join(dataDir, 'layouts', 'layout.main.json');
    const savedBefore = JSON.parse(readFileSync(savedPath, 'utf8')) as AppState;

    const restarted = await launchApp({ dataDir });
    app = restarted.app;
    const loaded = await readLayout(restarted.page);
    expect(loaded).toEqual(savedBefore);
  } finally {
    await app?.close().catch(() => undefined);
    removeDataDir(dataDir);
  }
});
