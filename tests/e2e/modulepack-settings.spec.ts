import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { AppState } from '../../src/renderer/layout/types';
import { closeApp, launchApp, readLayout, removeDataDir, waitForLayout } from './helpers/index';

const ENTRY = '// fixture entry; M2b never executes this file\nexport default {};\n';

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
      },
    ],
  };
}

function writePack(dataDir: string, folder: string, manifestText: string): void {
  const dir = join(dataDir, 'modulepacks', folder);
  mkdirSync(join(dir, 'modules'), { recursive: true });
  writeFileSync(join(dir, 'modulepack.json'), manifestText, 'utf8');
  writeFileSync(join(dir, 'modules', 'scratchpad.js'), ENTRY, 'utf8');
}

function findEditor(root: AppState['workspaces'][number]['root'], areaId: string): string | undefined {
  if (root.kind === 'area') return root.id === areaId ? root.editor : undefined;
  return findEditor(root.a, areaId) ?? findEditor(root.b, areaId);
}

async function editorOfArea(page: Page, areaId: string): Promise<string | undefined> {
  const layout = await readLayout(page);
  const root = layout?.workspaces[0]?.root;
  return root ? findEditor(root, areaId) : undefined;
}

function readState(dataDir: string): { version: number; disabled: string[] } | null {
  const file = join(dataDir, 'modulepacks', 'modulepack.state.json');
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8')) as { version: number; disabled: string[] };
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

test('disables a real pack via settings, keeps the saved layout through restart, and enables it again', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-settings-'));
  writePack(dataDir, 'acme.tools', JSON.stringify(manifestFor('acme.tools')));
  // One invalid pack next to the valid one; it stays listed with diagnostics but cannot be toggled.
  writePack(dataDir, 'broken.pack', JSON.stringify(manifestFor('other.id')));

  let launched = await launchApp({ dataDir });
  let app = launched.app;
  try {
    let page = launched.page;
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '1');
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ms', /\d/);

    const area = page.locator('#screen .area[data-area-id]').first();
    const areaId = await area.getAttribute('data-area-id');
    if (!areaId) throw new Error('area has no id');
    const trigger = page.locator(`#screen .area[data-area-id="${areaId}"] .editor-select`);
    await trigger.click();
    const popup = page.locator('.ui-dropdown-popup');
    await popup.locator('[role="option"]', { hasText: /スクラッチパッド|Scratchpad/ }).click();
    await expect(
      area.locator('.ed-declarative-pack[data-module-id="acme.tools/scratchpad"]'),
    ).toBeVisible();
    await waitForLayout(page, (layout) => {
      const root = layout.workspaces[0]?.root;
      return root !== undefined && findEditor(root, areaId) === 'acme.tools/scratchpad';
    });

    let dialog = await openModulePacksSettings(page);
    const items = dialog.locator('.modulepack-item');
    await expect(items.first()).toHaveAttribute('data-modulepack-id', 'builtin');
    await expect(items.first().locator('[data-modulepack-toggle]')).toHaveCount(0);
    await expect(items.first()).toContainText(/組み込み|Built-in/);

    const acme = dialog.locator('.modulepack-item[data-modulepack-id="acme.tools"]');
    await expect(acme).toContainText('Acme ツール');
    await expect(acme).toContainText('1.2.3');
    await expect(acme).toContainText('Acme');
    await expect(acme).toContainText('MIT');
    const acmeToggle = acme.locator('[data-modulepack-toggle="acme.tools"]');
    await expect(acmeToggle).toHaveAttribute('aria-checked', 'true');

    const broken = dialog.locator('.modulepack-item[data-modulepack-id="broken.pack"]');
    await expect(broken).toHaveAttribute('data-modulepack-status', 'invalid');
    await expect(broken.locator('[data-modulepack-toggle]')).toBeDisabled();
    await expect(broken).toContainText(/不正|Invalid/);
    const details = broken.locator('[data-modulepack-details="broken.pack"]');
    await expect(details).toBeHidden();
    const detailsToggle = broken.locator('[data-modulepack-details-toggle="broken.pack"]');
    await expect(detailsToggle).toHaveAttribute('aria-expanded', 'false');
    await detailsToggle.click();
    await expect(details).toBeVisible();
    await expect(detailsToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(details).toContainText('folder-mismatch');
    await expect(details).toContainText('id');
    await expect(details).toContainText('must match manifest id');

    await acmeToggle.click();
    await expect(acme).toHaveAttribute('data-modulepack-enabled', 'false');
    await expect(acmeToggle).toHaveAttribute('aria-checked', 'false');
    await expect(acme).toContainText(/無効|Disabled/);
    const restartNotice = dialog.locator('[data-modulepacks-restart]');
    await expect(restartNotice).toHaveText('');
    await expect
      .poll(() => readState(dataDir))
      .toEqual({ version: 1, disabled: ['acme.tools'] });

    await closeApp(app);

    launched = await launchApp({ dataDir });
    app = launched.app;
    page = launched.page;
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '0');
    const restoredArea = page.locator(`#screen .area[data-area-id="${areaId}"]`);
    const missing = restoredArea.locator(
      '.ed-placeholder[data-missing-module-id="acme.tools/scratchpad"]',
    );
    await expect(missing).toBeVisible();
    await expect(missing).toContainText(/モジュールパック「Acme ツール」は無効です|Module pack "Acme Tools" is disabled/);
    await expect(missing).toContainText('acme.tools/scratchpad');
    await expect(restoredArea.locator('.editor-select')).toContainText('⚠');
    // The disabled pack is absent from the picker, but the saved qualified id is untouched.
    await restoredArea.locator('.editor-select').click();
    const restoredPopup = page.locator('.ui-dropdown-popup');
    // Four built-ins plus the warning entry for the saved missing id; no disabled pack entry.
    await expect(restoredPopup.locator('[role="option"]')).toHaveCount(5);
    await expect(restoredPopup.locator('[role="option"]', { hasText: /スクラッチパッド|Scratchpad/ })).toHaveCount(0);
    await expect(restoredPopup.locator('[role="option"]', { hasText: 'acme.tools/scratchpad' })).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(restoredPopup).toHaveCount(0);
    expect(await editorOfArea(page, areaId)).toBe('acme.tools/scratchpad');

    dialog = await openModulePacksSettings(page);
    const restoredAcme = dialog.locator('.modulepack-item[data-modulepack-id="acme.tools"]');
    const restoredToggle = restoredAcme.locator('[data-modulepack-toggle="acme.tools"]');
    await expect(restoredToggle).toHaveAttribute('aria-checked', 'false');
    await expect(restoredAcme).toContainText(/無効|Disabled/);
    await restoredToggle.click();
    await expect(restoredToggle).toHaveAttribute('aria-checked', 'true');
    await expect(dialog.locator('[data-modulepacks-restart]')).toHaveText('');
    await expect.poll(() => readState(dataDir)).toEqual({ version: 1, disabled: [] });
    // Wait for the live-apply remount so it cannot steal focus afterwards.
    await expect(
      restoredArea.locator('.ed-declarative-pack[data-module-id="acme.tools/scratchpad"]'),
    ).toBeVisible();
    await restoredToggle.focus();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    await closeApp(app);

    launched = await launchApp({ dataDir });
    app = launched.app;
    page = launched.page;
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '1');
    const thirdArea = page.locator(`#screen .area[data-area-id="${areaId}"]`);
    await expect(
      thirdArea.locator('.ed-declarative-pack[data-module-id="acme.tools/scratchpad"]'),
    ).toBeVisible();
    await expect(thirdArea.locator('.editor-select')).toContainText(/スクラッチパッド|Scratchpad/);
    expect(await editorOfArea(page, areaId)).toBe('acme.tools/scratchpad');
  } finally {
    await closeApp(app);
    removeDataDir(dataDir);
  }
});

test('shows the empty state and opens the modulepacks folder without fixture packs', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-settings-empty-'));
  mkdirSync(join(dataDir, 'modulepacks'), { recursive: true });
  const launched = await launchApp({ dataDir });
  try {
    const { page } = launched;
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '0');
    const dialog = await openModulePacksSettings(page);
    await expect(dialog.locator('.modulepack-item')).toHaveCount(1);
    await expect(dialog.locator('.modulepack-item').first()).toHaveAttribute(
      'data-modulepack-id',
      'builtin',
    );
    await expect(dialog.locator('[data-modulepacks-empty]')).toContainText(
      /モジュールパックが見つかりません|No module packs found/,
    );
    await expect(dialog.locator('.modulepacks-open-folder')).toBeEnabled();
  } finally {
    await closeApp(launched.app);
    removeDataDir(dataDir);
  }
});
