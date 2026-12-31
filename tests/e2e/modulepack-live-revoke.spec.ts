import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { closeApp, launchApp, removeDataDir } from './helpers/index';

const FIXTURES = join(__dirname, '..', 'fixtures', 'modulepacks');

function installRuntimePack(dataDir: string): void {
  const packsDir = join(dataDir, 'modulepacks');
  mkdirSync(packsDir, { recursive: true });
  cpSync(join(FIXTURES, 'acme.runtime'), join(packsDir, 'acme.runtime'), { recursive: true });
  writeFileSync(
    join(packsDir, 'modulepack.grants.json'),
    JSON.stringify({
      version: 1,
      grants: {
        'acme.runtime': {
          permissions: ['commands', 'settings'],
          version: '1.0.0',
          grantedAt: '2027-01-01T00:00:00.000Z',
        },
      },
    }),
    'utf8',
  );
}

async function selectPanel(page: Page): Promise<string> {
  const area = page.locator('#screen .area[data-area-id]').first();
  const areaId = await area.getAttribute('data-area-id');
  if (!areaId) throw new Error('area has no id');
  await area.locator('.editor-select').click();
  const popup = page.locator('.ui-dropdown-popup');
  await expect(popup).toBeVisible();
  await popup.getByRole('option', { name: 'パネル', exact: true }).click();
  await expect(popup).toHaveCount(0);
  const frame = page.frameLocator(
    `#screen .area[data-area-id="${areaId}"] iframe.ed-modulepack-frame`,
  );
  await expect(frame.locator('#fixture-title')).toHaveText('runtime-fixture');
  return areaId;
}

async function openModulePacksSettings(page: Page) {
  const gear = page.getByRole('button', { name: /設定|Settings/ }).first();
  await gear.focus();
  await page.keyboard.press('Control+,');
  const dialog = page.locator('[data-settings-dialog="true"]');
  await expect(dialog).toBeVisible();
  await dialog.locator('[data-category-id="modulepacks"]').click();
  await expect(
    dialog.locator('.modulepack-item[data-modulepack-id="acme.runtime"]'),
  ).toBeVisible();
  return dialog;
}

async function shellStatus(app: ElectronApplication): Promise<number> {
  return app.evaluate(async ({ session }) => {
    const response = await session.defaultSession.fetch(
      'lmpack://acme.runtime/?module=panel',
    );
    return response.status;
  });
}

async function expectUnloaded(page: Page, areaId: string, text: RegExp): Promise<void> {
  const area = page.locator(`#screen .area[data-area-id="${areaId}"]`);
  await expect(area.locator('iframe')).toHaveCount(0);
  const overlay = area.locator('[data-modulepack-state="unloaded"]');
  await expect(overlay).toBeVisible();
  await expect(overlay).toContainText(text);
  await expect(overlay.locator('button')).toHaveCount(0);
}

test('revoking consent stops running modules in every window and stops serving', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-revoke-'));
  installRuntimePack(dataDir);
  const launched = await launchApp({ dataDir });
  const { app, page } = launched;
  try {
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '1');
    const areaId = await selectPanel(page);
    expect(await shellStatus(app)).toBe(200);

    // Same pack running in a second window.
    await page.evaluate(async () => {
      const host = (
        globalThis as unknown as {
          layoutHost: {
            save(name: string, text: string): Promise<void>;
            openWindow(label: string, title: string): Promise<void>;
          };
        }
      ).layoutHost;
      await host.save('layout.win-live', '{}');
      await host.openWindow('win-live', 'Layout App - win-live');
    });
    await expect.poll(() => app.windows().length).toBe(2);
    const other = app.windows().find((window) => window !== page);
    if (!other) throw new Error('extra window did not open');
    await expect(other.locator('#screen [data-area-id]').first()).toBeVisible();
    const otherAreaId = await selectPanel(other);

    const dialog = await openModulePacksSettings(page);
    await dialog.locator('[data-modulepack-consent-revoke="acme.runtime"]').click();

    await expectUnloaded(page, areaId, /取り消された/);
    await expectUnloaded(other, otherAreaId, /取り消された/);
    expect(await shellStatus(app)).toBe(404);
  } finally {
    await closeApp(app);
    removeDataDir(dataDir);
  }
});

test('disabling a pack stops its running module immediately', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-disable-live-'));
  installRuntimePack(dataDir);
  const launched = await launchApp({ dataDir });
  const { app, page } = launched;
  try {
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '1');
    const areaId = await selectPanel(page);
    expect(await shellStatus(app)).toBe(200);

    const dialog = await openModulePacksSettings(page);
    await dialog.locator('[data-modulepack-toggle="acme.runtime"]').click();

    await expectUnloaded(page, areaId, /無効化された/);
    expect(await shellStatus(app)).toBe(404);
  } finally {
    await closeApp(app);
    removeDataDir(dataDir);
  }
});

test('uninstalling a pack stops its running module immediately', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-uninstall-live-'));
  installRuntimePack(dataDir);
  const launched = await launchApp({ dataDir });
  const { app, page } = launched;
  try {
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '1');
    const areaId = await selectPanel(page);
    expect(await shellStatus(app)).toBe(200);

    const dialog = await openModulePacksSettings(page);
    await dialog.locator('[data-modulepack-uninstall="acme.runtime"]').click();
    const confirmDialog = page.locator('[data-ui-confirm="true"]');
    await expect(confirmDialog).toBeVisible();
    await confirmDialog.getByRole('button', { name: 'アンインストール' }).click();
    await expect(confirmDialog).toHaveCount(0);

    await expectUnloaded(page, areaId, /アンインストールされた/);
    expect(await shellStatus(app)).toBe(404);
  } finally {
    await closeApp(app);
    removeDataDir(dataDir);
  }
});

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
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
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

test('replacing a pack stops the running old version immediately', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-replace-live-'));
  const fixtureDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-replace-fixture-'));
  installRuntimePack(dataDir);
  const manifest = {
    id: 'acme.runtime',
    name: { ja: 'Acme ランタイム', en: 'Acme Runtime' },
    version: '2.0.0',
    apiVersion: 1,
    permissions: ['commands', 'settings'],
    assets: ['modules/helper.js'],
    modules: [
      {
        id: 'panel',
        title: { ja: 'パネル', en: 'Panel' },
        entry: 'modules/panel.js',
        keymap: [{ command: 'toggle', key: 'ctrl+alt+r' }],
        settings: [
          {
            id: 'panel',
            title: { ja: 'パネル設定', en: 'Panel settings' },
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
  const archivePath = join(fixtureDir, 'acme-runtime-v2.lmpack');
  writeFileSync(
    archivePath,
    buildStoredZip([
      { name: 'modulepack.json', text: JSON.stringify(manifest) },
      {
        name: 'modules/panel.js',
        text: 'export function activate(api) { api.root.textContent = "v2"; }\n',
      },
      { name: 'modules/helper.js', text: 'export const helper = true;\n' },
    ]),
  );
  const launched = await launchApp({
    dataDir,
    env: { LAYOUTAPP_E2E_MODULEPACK_IMPORT: archivePath },
  });
  const { app, page } = launched;
  try {
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '1');
    const areaId = await selectPanel(page);
    expect(await shellStatus(app)).toBe(200);

    const dialog = await openModulePacksSettings(page);
    await dialog.locator('[data-modulepack-import="archive"]').click();
    const modal = page.locator('[data-modulepack-import-confirm="true"]');
    await expect(modal).toBeVisible();
    await expect(modal).toContainText('2.0.0');
    await modal.locator('[data-import-confirm-submit="true"]').click();
    await expect(modal).toHaveCount(0);

    await expectUnloaded(page, areaId, /更新された/);
    expect(await shellStatus(app)).toBe(404);
  } finally {
    await closeApp(app);
    removeDataDir(dataDir);
    removeDataDir(fixtureDir);
  }
});

test('a re-granted pack shows a restart placeholder in a new window, not an iframe (A0)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-regrant-'));
  installRuntimePack(dataDir);
  const launched = await launchApp({ dataDir });
  const { app, page } = launched;
  try {
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '1');
    const areaId = await selectPanel(page);

    // Revoke, then re-grant in the same launch: the pack is consented again
    // but no longer served by lmpack:// until restart.
    const dialog = await openModulePacksSettings(page);
    await dialog.locator('[data-modulepack-consent-revoke="acme.runtime"]').click();
    await expectUnloaded(page, areaId, /取り消された/);
    await dialog.locator('[data-modulepack-consent-grant="acme.runtime"]').click();
    const confirm = page.locator('[data-modulepack-consent-confirm="true"]');
    await expect(confirm).toBeVisible();
    await confirm.locator('[data-consent-confirm-submit="true"]').click();
    await expect(confirm).toHaveCount(0);
    expect(await shellStatus(app)).toBe(404);
    await page.keyboard.press('Escape');

    // A new window must not try to execute it: restart placeholder only.
    await page.evaluate(async () => {
      const host = (
        globalThis as unknown as {
          layoutHost: {
            save(name: string, text: string): Promise<void>;
            openWindow(label: string, title: string): Promise<void>;
          };
        }
      ).layoutHost;
      await host.save('layout.win-regrant', '{}');
      await host.openWindow('win-regrant', 'Layout App - win-regrant');
    });
    await expect.poll(() => app.windows().length).toBe(2);
    const other = app.windows().find((window) => window !== page);
    if (!other) throw new Error('extra window did not open');
    await expect(other.locator('#screen [data-area-id]').first()).toBeVisible();
    const area = other.locator('#screen .area[data-area-id]').first();
    const otherAreaId = await area.getAttribute('data-area-id');
    if (!otherAreaId) throw new Error('area has no id');
    if ((await area.locator('iframe').count()) === 0) {
      await area.locator('.editor-select').click();
      const popup = other.locator('.ui-dropdown-popup');
      await expect(popup).toBeVisible();
      await popup.getByRole('option', { name: 'パネル', exact: true }).click();
      await expect(popup).toHaveCount(0);
    }
    await expect(area.locator('iframe')).toHaveCount(0);
    await expect(area).toContainText('再起動すると実行されます');
  } finally {
    await closeApp(app);
    removeDataDir(dataDir);
  }
});
