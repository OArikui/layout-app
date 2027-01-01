import { cpSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { closeApp, launchApp, removeDataDir } from './helpers/index';

const FIXTURES = join(__dirname, '..', 'fixtures', 'modulepacks');

async function selectModule(page: Page, areaId: string, title: string): Promise<void> {
  const trigger = page.locator(`#screen .area[data-area-id="${areaId}"] .editor-select`);
  await trigger.click();
  const popup = page.locator('.ui-dropdown-popup');
  await expect(popup).toBeVisible();
  await popup.getByRole('option', { name: title, exact: true }).click();
  await expect(popup).toHaveCount(0);
}

test('per-module permissions narrow one module, sibling keeps pack permissions (M4b)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-narrowed-'));
  const packsDir = join(dataDir, 'modulepacks');
  mkdirSync(packsDir, { recursive: true });
  // Hand-placed without a grant: consent is pack-wide, narrowing is per module.
  cpSync(join(FIXTURES, 'acme.narrowed'), join(packsDir, 'acme.narrowed'), { recursive: true });

  let launched = await launchApp({ dataDir });
  try {
    let { app, page } = launched;
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '1');

    // Settings detail and the consent dialog both show the module table.
    const gear = page.getByRole('button', { name: /設定|Settings/ }).first();
    await gear.focus();
    await page.keyboard.press('Control+,');
    const dialog = page.locator('[data-settings-dialog="true"]');
    await expect(dialog).toBeVisible();
    await dialog.locator('[data-category-id="modulepacks"]').click();
    const row = dialog.locator('.modulepack-item[data-modulepack-id="acme.narrowed"]');
    await expect(row).toBeVisible();
    const table = row.locator('[data-modulepack-permission-table]');
    await expect(table).toBeVisible();
    await expect(table).toContainText('モジュール別権限');
    await expect(
      table.locator('[data-module-id="quiet"][data-permission="network"]'),
    ).toHaveAttribute('data-granted', 'false');
    await expect(
      table.locator('[data-module-id="quiet"][data-permission="storage"]'),
    ).toHaveAttribute('data-granted', 'true');
    await expect(
      table.locator('[data-module-id="panel"][data-permission="secrets"]'),
    ).toHaveAttribute('data-granted', 'true');

    await row.locator('[data-modulepack-consent-grant="acme.narrowed"]').click();
    const confirm = page.locator('[data-modulepack-consent-confirm]');
    await expect(confirm).toBeVisible();
    await expect(
      confirm.locator(
        '[data-modulepack-permission-table] [data-module-id="quiet"][data-permission="secrets"]',
      ),
    ).toHaveAttribute('data-granted', 'false');
    await confirm.locator('[data-consent-confirm-submit]').click();
    await expect(confirm).toHaveCount(0);

    await closeApp(app);
    launched = await launchApp({ dataDir });
    ({ app, page } = launched);
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '1');
    const area = page.locator('#screen .area[data-area-id]').first();
    const areaId = await area.getAttribute('data-area-id');
    if (!areaId) throw new Error('area has no id');

    // Inheriting module: secrets.has reaches main (false, nothing set) and
    // the fetch is judged by main's host list, not denied by permission.
    await selectModule(page, areaId, '全面パネル');
    const frame = page.frameLocator(
      `#screen .area[data-area-id="${areaId}"] iframe.ed-modulepack-frame`,
    );
    await expect(frame.locator('body')).toContainText(
      'panel-ran has=false fetch=host-not-allowed storage=ok',
    );

    // Narrowed module: network and secrets are permission-denied, storage works.
    await selectModule(page, areaId, '制限パネル');
    await expect(frame.locator('body')).toContainText(
      'quiet-ran has=permission-denied fetch=permission-denied storage=ok',
    );
    await closeApp(app);
  } finally {
    await removeDataDir(dataDir);
  }
});
