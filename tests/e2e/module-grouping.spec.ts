import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { AppState } from '../../src/renderer/layout/types';
import { closeApp, launchApp, readLayout, removeDataDir, waitForLayout } from './helpers';

function findEditor(root: AppState['workspaces'][number]['root'], areaId: string): string | undefined {
  if (root.kind === 'area') return root.id === areaId ? root.editor : undefined;
  return findEditor(root.a, areaId) ?? findEditor(root.b, areaId);
}

async function editorOfArea(page: Page, areaId: string): Promise<string | undefined> {
  const layout = await readLayout(page);
  const root = layout?.workspaces[0]?.root;
  return root ? findEditor(root, areaId) : undefined;
}

const FIXTURE_PACKS = { LAYOUTAPP_E2E_MODULEPACKS: '1' };

test('header picker groups modules by pack, flattens on setting, skips headers and persists qualified ids', async () => {
  const launched = await launchApp({ env: FIXTURE_PACKS });
  let app = launched.app;
  const { dataDir } = launched;
  try {
    let page = launched.page;
    const area = page.locator('#screen .area[data-area-id]').first();
    const areaId = await area.getAttribute('data-area-id');
    if (!areaId) throw new Error('area has no id');
    const trigger = page.locator(`#screen .area[data-area-id="${areaId}"] .editor-select`);

    // Two fixture packs plus the built-in pack: default `auto` groups them by pack.
    await trigger.click();
    const popup = page.locator('.ui-dropdown-popup');
    await expect(popup).toBeVisible();
    await expect(popup.locator('.ui-dropdown-group-label')).toHaveText([
      '組み込み',
      'Acme ツール',
      'サンプルノート',
    ]);
    await expect(popup.locator('[role="group"]')).toHaveCount(3);
    await expect(popup.locator('[role="option"]')).toHaveCount(7);
    await expect(popup.locator('.ui-dropdown-group-label[role="option"]')).toHaveCount(0);

    // End/Arrow keys land on options only; headers are never the active descendant.
    await page.keyboard.press('End');
    await expect(popup).toHaveAttribute('aria-activedescendant', /-opt-6$/);
    await page.keyboard.press('ArrowUp'); // calendar (skips the group header)
    await expect(popup).toHaveAttribute('aria-activedescendant', /-opt-5$/);
    await page.keyboard.press('ArrowUp'); // scratchpad
    await expect(popup).toHaveAttribute('aria-activedescendant', /-opt-4$/);
    await page.keyboard.press('Enter');

    await expect(popup).toHaveCount(0);
    await expect(trigger).toHaveText('スクラッチパッド');
    await expect(area.locator('.ed-test-module[data-module-id="acme.tools/scratchpad"]')).toBeVisible();
    await waitForLayout(page, (layout) => {
      const root = layout.workspaces[0]?.root;
      return root !== undefined && findEditor(root, areaId) === 'acme.tools/scratchpad';
    });
    expect(await editorOfArea(page, areaId)).toBe('acme.tools/scratchpad');

    // Switch the grouping setting through the real settings UI to `flat`.
    const gear = page.getByRole('button', { name: /設定|Settings/ }).first();
    await gear.focus();
    await page.keyboard.press('Control+,');
    const dialog = page.locator('[data-settings-dialog]');
    await expect(dialog).toBeVisible();
    await dialog.locator('[data-category-id="appearance"]').click();
    const groupingTrigger = dialog.locator('[data-setting-key="ui.moduleGrouping"] .ui-dropdown-trigger');
    await groupingTrigger.click();
    const settingPopup = page.locator('.ui-dropdown-popup');
    await expect(settingPopup).toBeVisible();
    await settingPopup.locator('[role="option"][data-value="flat"]').click();
    await expect(groupingTrigger).toHaveText('フラット');
    await dialog.locator('.settings-footer button').click();
    await expect(dialog).toHaveCount(0);

    await trigger.click();
    await expect(popup).toBeVisible();
    await expect(popup.locator('[role="option"]')).toHaveCount(7);
    await expect(popup.locator('[role="group"]')).toHaveCount(0);
    await expect(popup.locator('.ui-dropdown-group-label')).toHaveCount(0);
    const optionTexts = await popup.locator('[role="option"]').allTextContents();
    expect(optionTexts).not.toContain('Acme ツール');
    expect(optionTexts).not.toContain('Acme Tools');
    await page.keyboard.press('Escape');

    // Relaunch with the same data dir and fixture packs: qualified id restores.
    await closeApp(app);
    const relaunched = await launchApp({ dataDir, env: FIXTURE_PACKS });
    app = relaunched.app;
    page = relaunched.page;
    const restoredArea = page.locator(`#screen .area[data-area-id="${areaId}"]`);
    await expect(restoredArea.locator('.ed-test-module[data-module-id="acme.tools/scratchpad"]')).toBeVisible();
    await expect(restoredArea.locator('.editor-select')).toHaveText('スクラッチパッド');
    expect(await editorOfArea(page, areaId)).toBe('acme.tools/scratchpad');

    // The flat grouping setting persisted as well.
    await restoredArea.locator('.editor-select').click();
    const restoredPopup = page.locator('.ui-dropdown-popup');
    await expect(restoredPopup).toBeVisible();
    await expect(restoredPopup.locator('[role="group"]')).toHaveCount(0);
    await expect(restoredPopup.locator('[role="option"]')).toHaveCount(7);
    await page.keyboard.press('Escape');
  } finally {
    await closeApp(app);
    removeDataDir(dataDir);
  }
});
