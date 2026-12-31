import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { closeApp, launchApp, removeDataDir } from './helpers/index';

const FIXTURES = join(__dirname, '..', 'fixtures', 'modulepacks');

function installFixtures(dataDir: string): void {
  const packsDir = join(dataDir, 'modulepacks');
  mkdirSync(packsDir, { recursive: true });
  for (const id of ['acme.runtime', 'acme.limited', 'acme.unconsented', 'acme.forged']) {
    cpSync(join(FIXTURES, id), join(packsDir, id), { recursive: true });
  }
  // Consent grants bound to version 1.0.0. acme.unconsented deliberately has
  // no grant; acme.limited is granted `commands` only.
  writeFileSync(
    join(packsDir, 'modulepack.grants.json'),
    JSON.stringify(
      {
        version: 1,
        grants: {
          'acme.runtime': {
            permissions: ['commands', 'settings'],
            version: '1.0.0',
            grantedAt: '2027-01-01T00:00:00.000Z',
          },
          'acme.limited': {
            permissions: ['commands'],
            version: '1.0.0',
            grantedAt: '2027-01-01T00:00:00.000Z',
          },
          'acme.forged': {
            permissions: [],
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

async function selectModule(page: Page, areaId: string, title: string): Promise<void> {
  const trigger = page.locator(`#screen .area[data-area-id="${areaId}"] .editor-select`);
  await trigger.click();
  const popup = page.locator('.ui-dropdown-popup');
  await expect(popup).toBeVisible();
  await popup.getByRole('option', { name: title, exact: true }).click();
  await expect(popup).toHaveCount(0);
}

test('runs a consented pack in a sandboxed iframe with bridge, keymap and settings', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-runtime-'));
  installFixtures(dataDir);
  const launched = await launchApp({ dataDir });
  const { app, page } = launched;
  try {
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '4');
    const area = page.locator('#screen .area[data-area-id]').first();
    const areaId = await area.getAttribute('data-area-id');
    if (!areaId) throw new Error('area has no id');

    await selectModule(page, areaId, 'パネル');
    const frameEl = area.locator('iframe.ed-modulepack-frame');
    await expect(frameEl).toHaveCount(1);
    await expect(frameEl).toHaveAttribute('sandbox', 'allow-scripts');
    await expect(frameEl).toHaveAttribute('allow', '');
    await expect(frameEl).toHaveAttribute('referrerpolicy', 'no-referrer');
    await expect(frameEl).toHaveAttribute('src', 'lmpack://acme.runtime/?module=panel');

    const frame = page.frameLocator(
      `#screen .area[data-area-id="${areaId}"] iframe.ed-modulepack-frame`,
    );
    await expect(frame.locator('#fixture-title')).toHaveText('runtime-fixture');
    await expect(frame.locator('#lm-root')).toHaveAttribute('data-helper', 'helper-loaded');
    await expect(frame.locator('#fixture-settings')).toHaveText('wrap=false');
    await expect(frame.locator('#lm-root')).toHaveAttribute('data-probe-done', 'true', {
      timeout: 10_000,
    });
    const probe = await frame.locator('#fixture-probe').textContent();
    expect(probe).toContain('layoutHost=undefined');
    expect(probe).toContain('parentDocument=throws');
    expect(probe).toContain('localStorage=throws');
    expect(probe).toContain('inlineScript=blocked');
    expect(probe).toContain('fetch=blocked');
    expect(probe).toContain('crossPackFetch=blocked');
    expect(probe).toContain('crossPackImport=blocked');

    // Manifest keymap[] fires the registered command (host focus).
    await area.hover();
    await page.keyboard.press('Control+Alt+r');
    await expect(frame.locator('#fixture-count')).toHaveText('1');

    // Same key while the iframe itself has focus (SDK key forwarding).
    await frame.locator('#fixture-title').click();
    await page.keyboard.press('Control+Alt+r');
    await expect(frame.locator('#fixture-count')).toHaveText('2');

    // Settings change in the dialog reaches the module live.
    const gear = page.getByRole('button', { name: /設定|Settings/ }).first();
    await gear.click();
    const dialog = page.locator('[data-settings-dialog]');
    await expect(dialog).toBeVisible();
    await dialog.locator('[data-category-id="editor:acme.runtime/panel"]').click();
    const wrapRow = dialog.locator('[data-setting-key="wrap"]');
    await expect(wrapRow.locator('[role="switch"]')).toHaveAttribute('aria-checked', 'false');
    await wrapRow.locator('[role="switch"]').click();
    await expect(wrapRow.locator('[role="switch"]')).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(frame.locator('#fixture-settings')).toHaveText('wrap=true');

    // A pack without the settings permission is denied by the bridge.
    await selectModule(page, areaId, '制限パネル');
    const limitedFrame = page.frameLocator(
      `#screen .area[data-area-id="${areaId}"] iframe.ed-modulepack-frame`,
    );
    await expect(limitedFrame.locator('#fixture-settings-result')).toHaveText(
      'settings=denied code=permission-denied',
    );

    // An unconsented pack never executes: declarative placeholder only.
    await selectModule(page, areaId, '未同意パネル');
    const placeholder = area.locator(
      '.ed-declarative-pack[data-module-id="acme.unconsented/panel"]',
    );
    await expect(placeholder).toBeVisible();
    await expect(placeholder).toContainText('未許可');
    await expect(area.locator('iframe')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('unconsented-ran');
  } finally {
    await closeApp(app);
    removeDataDir(dataDir);
  }
});

test('contains forged input.keydown from a permission-less pack', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-forged-'));
  installFixtures(dataDir);
  const launched = await launchApp({ dataDir });
  const { app, page } = launched;
  try {
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '4');
    const areas = page.locator('#screen .area[data-area-id]');
    const firstId = await areas.nth(0).getAttribute('data-area-id');
    const secondId = await areas.nth(1).getAttribute('data-area-id');
    if (!firstId || !secondId) throw new Error('areas have no ids');

    // Victim module (Ctrl+Alt+R keymap) in the first area, forger in second.
    await selectModule(page, firstId, 'パネル');
    const runtimeFrame = page.frameLocator(
      `#screen .area[data-area-id="${firstId}"] iframe.ed-modulepack-frame`,
    );
    await expect(runtimeFrame.locator('#fixture-count')).toHaveText('0');
    await selectModule(page, secondId, '偽造パネル');
    const forgedFrame = page.frameLocator(
      `#screen .area[data-area-id="${secondId}"] iframe.ed-modulepack-frame`,
    );
    // Hover the victim area so a hover-based resolution would hit it.
    await areas.nth(0).hover();
    await expect(forgedFrame.locator('#fixture-forged')).toHaveText('forged=sent', {
      timeout: 10_000,
    });
    // Give any (mis)handled forged key time to take effect.
    await page.waitForTimeout(500);
    expect(app.windows()).toHaveLength(1);
    await expect(runtimeFrame.locator('#fixture-count')).toHaveText('0');

    // The victim keymap still works from a real key press.
    await runtimeFrame.locator('#fixture-title').click();
    await page.keyboard.press('Control+Alt+r');
    await expect(runtimeFrame.locator('#fixture-count')).toHaveText('1');
  } finally {
    await closeApp(app);
    removeDataDir(dataDir);
  }
});
