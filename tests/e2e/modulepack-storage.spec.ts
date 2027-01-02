import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { closeApp, launchApp, removeDataDir } from './helpers/index';

const FIXTURES = join(__dirname, '..', 'fixtures', 'modulepacks');

function installFixtures(dataDir: string): void {
  const packsDir = join(dataDir, 'modulepacks');
  mkdirSync(packsDir, { recursive: true });
  for (const id of ['acme.storage', 'acme.limited']) {
    cpSync(join(FIXTURES, id), join(packsDir, id), { recursive: true });
  }
  writeFileSync(
    join(packsDir, 'modulepack.grants.json'),
    JSON.stringify(
      {
        version: 1,
        grants: {
          'acme.storage': {
            permissions: ['storage'],
            version: '1.0.0',
            grantedAt: '2027-01-01T00:00:00.000Z',
          },
          'acme.limited': {
            permissions: ['commands'],
            version: '1.0.0',
            grantedAt: '2027-01-01T00:00:00.000Z',
          },
        },
      },
      null,
      2,
    ),
    'utf8',
  );
}

function findDataFile(dataDir: string): string | null {
  const name = 'modulepack.data.acme.storage.json';
  const stack = [dataDir];
  while (stack.length > 0) {
    const dir = stack.pop() as string;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) stack.push(join(dir, entry.name));
      else if (entry.name === name) return join(dir, entry.name);
    }
  }
  return null;
}

async function selectModule(page: Page, areaId: string, title: string): Promise<void> {
  const trigger = page.locator(`#screen .area[data-area-id="${areaId}"] .editor-select`);
  await trigger.click();
  const popup = page.locator('.ui-dropdown-popup');
  await expect(popup).toBeVisible();
  await popup.getByRole('option', { name: title, exact: true }).click();
  await expect(popup).toHaveCount(0);
}

test('storage persists across restart, is denied without permission, and uninstall deletes data', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-storage-'));
  installFixtures(dataDir);
  let launched = await launchApp({ dataDir });
  try {
    let { app, page } = launched;
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '2');
    const area = page.locator('#screen .area[data-area-id]').first();
    const areaId = await area.getAttribute('data-area-id');
    if (!areaId) throw new Error('area has no id');

    await selectModule(page, areaId, 'ストレージパネル');
    let frame = page.frameLocator(
      `#screen .area[data-area-id="${areaId}"] iframe.ed-modulepack-frame`,
    );
    await expect(frame.locator('#fixture-storage-result')).toHaveText('count=1 keys=big,count big=ok');
    await expect(frame.locator('#fixture-network-result')).toHaveText(
      'network=permission-denied',
    );

    // A pack without the storage permission is denied by the bridge.
    await selectModule(page, areaId, '制限パネル');
    frame = page.frameLocator(`#screen .area[data-area-id="${areaId}"] iframe.ed-modulepack-frame`);
    await expect(frame.locator('#fixture-storage-result')).toHaveText(
      'storage=denied code=permission-denied',
    );

    await selectModule(page, areaId, 'ストレージパネル');
    frame = page.frameLocator(`#screen .area[data-area-id="${areaId}"] iframe.ed-modulepack-frame`);
    await expect(frame.locator('#fixture-storage-result')).toHaveText('count=2 keys=big,count big=ok');

    await closeApp(app);
    expect(findDataFile(dataDir)).not.toBeNull();

    // Restart with the same data dir: the counter continues from disk.
    launched = await launchApp({ dataDir });
    ({ app, page } = launched);
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '2');
    const area2 = page.locator('#screen .area[data-area-id]').first();
    const areaId2 = await area2.getAttribute('data-area-id');
    if (!areaId2) throw new Error('area has no id after restart');
    if ((await area2.locator('iframe.ed-modulepack-frame').count()) === 0) {
      await selectModule(page, areaId2, 'ストレージパネル');
    }
    const frame2 = page.frameLocator(
      `#screen .area[data-area-id="${areaId2}"] iframe.ed-modulepack-frame`,
    );
    await expect(frame2.locator('#fixture-storage-result')).toHaveText('count=3 keys=big,count big=ok');

    // Settings shows usage; uninstall deletes the private data file.
    const gear = page.getByRole('button', { name: /設定|Settings/ }).first();
    await gear.focus();
    await page.keyboard.press('Control+,');
    const dialog = page.locator('[data-settings-dialog="true"]');
    await expect(dialog).toBeVisible();
    await dialog.locator('[data-category-id="modulepacks"]').click();
    const row = dialog.locator('.modulepack-item[data-modulepack-id="acme.storage"]');
    await expect(row).toBeVisible();
    await expect(row).toContainText('ストレージ使用量');
    await expect(row.locator('[data-modulepack-delete-data="acme.storage"]')).toBeVisible();
    await row.locator('[data-modulepack-uninstall="acme.storage"]').click();
    const confirmDialog = page.locator('[data-ui-confirm="true"]');
    await expect(confirmDialog).toBeVisible();
    await expect(confirmDialog).toContainText('専用ストレージのデータ、保存済みシークレットも削除されます');
    await confirmDialog.getByRole('button', { name: 'アンインストール' }).click();
    await expect(confirmDialog).toHaveCount(0);
    await expect
      .poll(() => findDataFile(dataDir), { timeout: 10_000 })
      .toBeNull();
    expect(existsSync(join(dataDir, 'modulepacks', 'acme.storage'))).toBe(false);
  } finally {
    await closeApp(launched.app);
    removeDataDir(dataDir);
  }
});

test('quitting immediately after a set keeps the write (write-through storage)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-storage-quit-'));
  installFixtures(dataDir);
  let launched = await launchApp({ dataDir });
  try {
    let { app, page } = launched;
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '2');
    const area = page.locator('#screen .area[data-area-id]').first();
    const areaId = await area.getAttribute('data-area-id');
    if (!areaId) throw new Error('area has no id');
    await selectModule(page, areaId, 'ストレージパネル');
    const frame = page.frameLocator(
      `#screen .area[data-area-id="${areaId}"] iframe.ed-modulepack-frame`,
    );
    await expect(frame.locator('#fixture-storage-result')).toHaveText(
      'count=1 keys=big,count big=ok',
    );
    // Close immediately after the set resolved: write-through storage
    // has already persisted it, with no debounce window to lose it in.
    await closeApp(app);
    expect(findDataFile(dataDir)).not.toBeNull();

    launched = await launchApp({ dataDir });
    ({ app, page } = launched);
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '2');
    const area2 = page.locator('#screen .area[data-area-id]').first();
    const areaId2 = await area2.getAttribute('data-area-id');
    if (!areaId2) throw new Error('area has no id after restart');
    if ((await area2.locator('iframe.ed-modulepack-frame').count()) === 0) {
      await selectModule(page, areaId2, 'ストレージパネル');
    }
    const frame2 = page.frameLocator(
      `#screen .area[data-area-id="${areaId2}"] iframe.ed-modulepack-frame`,
    );
    await expect(frame2.locator('#fixture-storage-result')).toHaveText(
      'count=2 keys=big,count big=ok',
    );
  } finally {
    await closeApp(launched.app);
    removeDataDir(dataDir);
  }
});
