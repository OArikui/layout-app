import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { AppState } from '../../src/renderer/layout/types';
import { closeApp, launchApp, readLayout, removeDataDir, waitForLayout } from './helpers/index';

const ENTRY =
  '// fixture entry; runs after import consent + restart (M3b-2)\n' +
  'export function activate(api) { api.root.textContent = "imported-fixture"; }\n';

function manifestFor(id: string): Record<string, unknown> {
  return {
    id,
    name: { ja: 'Acme ツール', en: 'Acme Tools' },
    version: '1.2.3',
    apiVersion: 1,
    author: 'Acme',
    license: 'MIT',
    description: { ja: '便利なツール', en: 'Handy tools' },
    modules: [
      {
        id: 'scratchpad',
        title: { ja: 'スクラッチパッド', en: 'Scratchpad' },
        entry: 'modules/scratchpad.js',
        settings: [
          {
            id: 'scratchpad',
            title: { ja: 'スクラッチパッド', en: 'Scratchpad' },
            fields: [
              {
                key: 'wrap',
                type: 'boolean',
                label: { ja: '折り返し', en: 'Wrap lines' },
                default: false,
              },
            ],
          },
        ],
      },
    ],
  };
}

function buildStoredZip(files: ReadonlyArray<{ name: string; text: string }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const data = Buffer.from(file.text, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const centralDir = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralDir, eocd]);
}

function findEditor(
  root: AppState['workspaces'][number]['root'],
  areaId: string,
): string | undefined {
  if (root.kind === 'area') return root.id === areaId ? root.editor : undefined;
  return findEditor(root.a, areaId) ?? findEditor(root.b, areaId);
}

async function editorOfArea(page: Page, areaId: string): Promise<string | undefined> {
  const layout = await readLayout(page);
  const root = layout?.workspaces[0]?.root;
  return root ? findEditor(root, areaId) : undefined;
}

async function openModulePacksSettings(page: Page) {
  const gear = page.getByRole('button', { name: /設定|Settings/ }).first();
  await gear.focus();
  await page.keyboard.press('Control+,');
  const dialog = page.locator('[data-settings-dialog="true"]');
  await expect(dialog).toBeVisible();
  await dialog.locator('[data-category-id="modulepacks"]').click();
  await expect(dialog.locator('.modulepack-item').first()).toBeVisible();
  return dialog;
}

test('imports an archive with cancel/reconfirm, loads it after restart, uninstalls it and keeps a missing placeholder', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-import-'));
  const fixtureDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-import-fixture-'));
  const archivePath = join(fixtureDir, 'acme.lmpack');
  writeFileSync(
    archivePath,
    buildStoredZip([
      { name: 'modulepack.json', text: JSON.stringify(manifestFor('acme.tools')) },
      { name: 'modules/scratchpad.js', text: ENTRY },
    ]),
  );
  mkdirSync(join(dataDir, 'modulepacks'), { recursive: true });
  let launched = await launchApp({
    dataDir,
    env: { LAYOUTAPP_E2E_MODULEPACK_IMPORT: archivePath },
  });
  let app = launched.app;
  try {
    let page = launched.page;
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '0');

    let dialog = await openModulePacksSettings(page);
    await expect(dialog.locator('.modulepack-item[data-modulepack-id="acme.tools"]')).toHaveCount(
      0,
    );

    // Cancel the first attempt: the staged folder is cleaned and no pack is installed.
    await dialog.locator('[data-modulepack-import="archive"]').click();
    let modal = page.locator('[data-modulepack-import-confirm="true"]');
    await expect(modal).toBeVisible();
    await expect(modal).toContainText('Acme ツール');
    await expect(modal).toContainText('1.2.3');
    await expect(modal).toContainText('Acme');
    await expect(modal).toContainText('acme.tools');
    await modal.locator('[data-import-confirm-cancel="true"]').click();
    await expect(modal).toHaveCount(0);
    await expect.poll(() => readdirSync(join(dataDir, 'modulepacks'))).toEqual([]);
    await expect(dialog.locator('.modulepack-item[data-modulepack-id="acme.tools"]')).toHaveCount(
      0,
    );

    // Confirm the second attempt: the pack is committed and appears in the list without waiting for restart.
    await dialog.locator('[data-modulepack-import="archive"]').click();
    modal = page.locator('[data-modulepack-import-confirm="true"]');
    await expect(modal).toBeVisible();
    await modal.locator('[data-import-confirm-submit="true"]').click();
    await expect(modal).toHaveCount(0);
    const acme = dialog.locator('.modulepack-item[data-modulepack-id="acme.tools"]');
    await expect(acme).toBeVisible();
    await expect(acme).toContainText('Acme ツール');
    await expect(dialog.locator('[data-modulepacks-message]')).toContainText(
      /インポートしました|Imported/,
    );
    await expect(dialog.locator('[data-modulepacks-restart]')).toContainText(
      /再起動が必要|Restart to enable/,
    );
    await expect
      .poll(() => existsSync(join(dataDir, 'modulepacks', 'acme.tools', 'modulepack.json')))
      .toBe(true);
    expect(readdirSync(join(dataDir, 'modulepacks')).sort()).toEqual([
      'acme.tools',
      'modulepack.grants.json',
    ]);

    await closeApp(app);
    // Seed per-module settings now that the pack is installed, so uninstall
    // must delete the acme.tools namespace and keep unrelated entries.
    mkdirSync(join(dataDir, 'settings'), { recursive: true });
    writeFileSync(
      join(dataDir, 'settings', 'settings.json'),
      JSON.stringify({
        version: 1,
        app: {},
        editors: {
          'acme.tools/scratchpad': { wrap: true },
          clock: {},
        },
      }),
      'utf8',
    );
    launched = await launchApp({ dataDir });
    app = launched.app;
    page = launched.page;
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '1');

    const area = page.locator('#screen .area[data-area-id]').first();
    const areaId = await area.getAttribute('data-area-id');
    if (!areaId) throw new Error('area has no id');
    await area.locator('.editor-select').click();
    await page
      .locator('.ui-dropdown-popup [role="option"]', { hasText: /スクラッチパッド|Scratchpad/ })
      .first()
      .click();
    // Import recorded consent, so after restart the pack runs in its iframe.
    await expect(area.locator('iframe.ed-modulepack-frame')).toHaveCount(1);
    await expect(
      page.frameLocator(`#screen .area[data-area-id="${areaId}"] iframe.ed-modulepack-frame`)
        .locator('#lm-root'),
    ).toHaveText('imported-fixture');
    await waitForLayout(page, (layout) => {
      const root = layout.workspaces[0]?.root;
      return root !== undefined && findEditor(root, areaId) === 'acme.tools/scratchpad';
    });

    // Uninstall through confirmation; the pack leaves the list and the folder is gone.
    dialog = await openModulePacksSettings(page);
    const installed = dialog.locator('.modulepack-item[data-modulepack-id="acme.tools"]');
    await expect(installed).toBeVisible();
    await installed.locator('[data-modulepack-uninstall]').click();
    const confirmDialog = page.locator('[data-ui-confirm="true"]');
    await expect(confirmDialog).toContainText('「Acme ツール」をアンインストールします');
    await confirmDialog.getByRole('button', { name: 'アンインストール' }).click();
    await expect(confirmDialog).toHaveCount(0);
    await expect(dialog.locator('.modulepack-item[data-modulepack-id="acme.tools"]')).toHaveCount(
      0,
    );
    await expect(dialog.locator('[data-modulepacks-message]')).toContainText(
      /アンインストールしました|Uninstalled/,
    );
    await expect(dialog.locator('[data-modulepacks-restart]')).toContainText(
      /再起動が必要|Restart to enable/,
    );
    await expect.poll(() => existsSync(join(dataDir, 'modulepacks', 'acme.tools'))).toBe(false);
    expect(readdirSync(join(dataDir, 'modulepacks'))).toEqual(['modulepack.grants.json']);
    const grantsAfter = JSON.parse(
      readFileSync(join(dataDir, 'modulepacks', 'modulepack.grants.json'), 'utf8'),
    ) as { grants: Record<string, unknown> };
    expect(grantsAfter.grants).not.toHaveProperty('acme.tools');
    const settingsAfter = JSON.parse(
      readFileSync(join(dataDir, 'settings', 'settings.json'), 'utf8'),
    ) as { editors: Record<string, unknown> };
    expect(Object.keys(settingsAfter.editors)).not.toContain('acme.tools/scratchpad');
    expect(Object.keys(settingsAfter.editors)).toContain('clock');

    await closeApp(app);
    launched = await launchApp({ dataDir });
    app = launched.app;
    page = launched.page;
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '0');
    const restoredArea = page.locator(`#screen .area[data-area-id="${areaId}"]`);
    await expect(restoredArea.locator('.ed-placeholder')).toBeVisible();
    await expect(restoredArea.locator('.ed-placeholder')).toContainText('acme.tools/scratchpad');
    await expect(restoredArea.locator('.ed-placeholder')).toContainText(
      /モジュールが見つかりません|Module not found/,
    );
    expect(await editorOfArea(page, areaId)).toBe('acme.tools/scratchpad');
  } finally {
    await closeApp(app);
    removeDataDir(dataDir);
    rmSync(fixtureDir, { recursive: true, force: true, maxRetries: 5 });
  }
});
