import { cpSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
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

test('network pack needs consent showing hosts, then runs after restart (M3c-3)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-network-'));
  const packsDir = join(dataDir, 'modulepacks');
  mkdirSync(packsDir, { recursive: true });
  // Hand-placed without a grant: must not execute.
  cpSync(join(FIXTURES, 'acme.network'), join(packsDir, 'acme.network'), { recursive: true });

  let launched = await launchApp({ dataDir });
  try {
    let { app, page } = launched;
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '1');
    const area = page.locator('#screen .area[data-area-id]').first();
    const areaId = await area.getAttribute('data-area-id');
    if (!areaId) throw new Error('area has no id');

    await selectModule(page, areaId, 'ネットワークパネル');
    const areaEl = page.locator(`#screen .area[data-area-id="${areaId}"]`);
    await expect(areaEl.locator('iframe.ed-modulepack-frame')).toHaveCount(0);
    await expect(areaEl).not.toContainText('network-ran');

    // Settings row lists the declared hosts; the consent dialog bullets them.
    const gear = page.getByRole('button', { name: /設定|Settings/ }).first();
    await gear.focus();
    await page.keyboard.press('Control+,');
    const dialog = page.locator('[data-settings-dialog="true"]');
    await expect(dialog).toBeVisible();
    await dialog.locator('[data-category-id="modulepacks"]').click();
    const row = dialog.locator('.modulepack-item[data-modulepack-id="acme.network"]');
    await expect(row).toBeVisible();
    await expect(row).toContainText('許可ホスト');
    await expect(row).toContainText('api.example.com');
    await row.locator('[data-modulepack-consent-grant="acme.network"]').click();
    const confirm = page.locator('[data-modulepack-consent-confirm]');
    await expect(confirm).toBeVisible();
    await expect(confirm.locator('[data-consent-network-host="api.example.com"]')).toBeVisible();
    await expect(confirm.locator('[data-consent-network-note]')).toContainText(
      'ホストが追加された場合は、再度同意が必要です',
    );
    await confirm.locator('[data-consent-confirm-submit]').click();
    await expect(confirm).toHaveCount(0);

    // The grant records the hosts next to the permission.
    await expect
      .poll(() => {
        try {
          const grants = JSON.parse(
            readFileSync(join(packsDir, 'modulepack.grants.json'), 'utf8'),
          ) as { grants: Record<string, { permissions: string[]; hosts?: string[] }> };
          return grants.grants['acme.network'];
        } catch {
          return undefined;
        }
      })
      .toEqual(
        expect.objectContaining({ permissions: ['network'], hosts: ['api.example.com'] }),
      );

    await closeApp(app);
    launched = await launchApp({ dataDir });
    ({ app, page } = launched);
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '1');
    const area2 = page.locator('#screen .area[data-area-id]').first();
    const areaId2 = await area2.getAttribute('data-area-id');
    if (!areaId2) throw new Error('area has no id after restart');
    if ((await area2.locator('iframe.ed-modulepack-frame').count()) === 0) {
      await selectModule(page, areaId2, 'ネットワークパネル');
    }
    const frame = page.frameLocator(
      `#screen .area[data-area-id="${areaId2}"] iframe.ed-modulepack-frame`,
    );
    await expect(frame.locator('body')).toContainText('network-ran fetch=host-not-allowed');
    await closeApp(app);
  } finally {
    await removeDataDir(dataDir);
  }
});
