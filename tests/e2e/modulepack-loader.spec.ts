import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { AppState } from '../../src/renderer/layout/types';
import { closeApp, launchApp, readLayout, removeDataDir, waitForLayout } from './helpers/index';

function findEditor(root: AppState['workspaces'][number]['root'], areaId: string): string | undefined {
  if (root.kind === 'area') return root.id === areaId ? root.editor : undefined;
  return findEditor(root.a, areaId) ?? findEditor(root.b, areaId);
}

async function editorOfArea(page: Page, areaId: string): Promise<string | undefined> {
  const layout = await readLayout(page);
  const root = layout?.workspaces[0]?.root;
  return root ? findEditor(root, areaId) : undefined;
}

const ENTRY = '// fixture entry; M2a never executes this file\nexport default {};\n';

function manifestFor(id: string): Record<string, unknown> {
  return {
    id,
    name: { ja: 'Acme ツール', en: 'Acme Tools' },
    version: '1.2.3',
    apiVersion: 1,
    description: { ja: '便利なツール', en: 'Handy tools' },
    modules: [
      {
        id: 'scratchpad',
        title: { ja: 'スクラッチパッド', en: 'Scratchpad' },
        entry: 'modules/scratchpad.js',
        shortcut: 'shift+f5',
        keymap: [{ key: 'r', command: 'refresh' }],
        settings: [
          {
            id: 'scratchpad',
            title: { ja: 'スクラッチパッド設定', en: 'Scratchpad settings' },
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

function writePack(dataDir: string, folder: string, manifestText: string): void {
  const dir = join(dataDir, 'modulepacks', folder);
  mkdirSync(join(dir, 'modules'), { recursive: true });
  writeFileSync(join(dir, 'modulepack.json'), manifestText, 'utf8');
  writeFileSync(join(dir, 'modules', 'scratchpad.js'), ENTRY, 'utf8');
}

function removePack(dataDir: string, folder: string): void {
  rmSync(join(dataDir, 'modulepacks', folder), { recursive: true, force: true, maxRetries: 5 });
}

test('loads a declarative pack from disk, restores it, falls back when removed, and ignores an invalid pack', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-loader-'));
  writePack(dataDir, 'acme.tools', JSON.stringify(manifestFor('acme.tools')));
  // An invalid pack (folder name/id mismatch) must not block startup or the valid pack.
  writePack(dataDir, 'broken.pack', JSON.stringify(manifestFor('other.id')));

  let launched = await launchApp({ dataDir });
  let app = launched.app;
  try {
    let page = launched.page;
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '1');

    const area = page.locator('#screen .area[data-area-id]').first();
    const areaId = await area.getAttribute('data-area-id');
    if (!areaId) throw new Error('area has no id');
    const trigger = page.locator(`#screen .area[data-area-id="${areaId}"] .editor-select`);

    // Grouped picker: built-in group followed by the disk pack; the invalid pack is absent.
    await trigger.click();
    const popup = page.locator('.ui-dropdown-popup');
    await expect(popup).toBeVisible();
    await expect(popup.locator('.ui-dropdown-group-label')).toHaveText(['組み込み', 'Acme ツール']);
    await expect(popup.locator('[role="group"]')).toHaveCount(2);
    await expect(popup.locator('[role="option"]')).toHaveCount(5);
    await popup.locator('[role="option"]', { hasText: 'スクラッチパッド' }).click();
    await expect(popup).toHaveCount(0);

    const placeholder = area.locator('.ed-declarative-pack[data-module-id="acme.tools/scratchpad"]');
    await expect(placeholder).toBeVisible();
    await expect(placeholder).toContainText('スクラッチパッド');
    await expect(placeholder).toContainText('Acme ツール');
    await expect(placeholder).toContainText('1.2.3');
    await expect(placeholder).toContainText('acme.tools/scratchpad');
    await expect(placeholder).toContainText('便利なツール');
    await expect(placeholder).toContainText('このモジュールのコード実行は未対応です(今後対応予定)');
    await expect(trigger).toHaveText('スクラッチパッド');
    await waitForLayout(page, (layout) => {
      const root = layout.workspaces[0]?.root;
      return root !== undefined && findEditor(root, areaId) === 'acme.tools/scratchpad';
    });

    // The declaration's shortcut switches the hovered area back to the pack module.
    await trigger.click();
    await page.locator('.ui-dropdown-popup [role="option"]', { hasText: 'メモ' }).first().click();
    await expect(area.locator('textarea')).toBeVisible();
    await area.hover();
    await page.keyboard.press('Shift+F5');
    await expect(placeholder).toBeVisible();
    expect(await editorOfArea(page, areaId)).toBe('acme.tools/scratchpad');

    // Save/restart: the qualified editor id restores from layout.main.
    await closeApp(app);
    removePack(dataDir, 'acme.tools');

    launched = await launchApp({ dataDir });
    app = launched.app;
    page = launched.page;
    let restoredArea = page.locator(`#screen .area[data-area-id="${areaId}"]`);
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '0');
    await expect(restoredArea.locator('.ed-placeholder')).toContainText(
      'モジュールが見つかりません(モジュールパック未導入?)',
    );
    await expect(restoredArea.locator('.ed-placeholder')).toContainText('acme.tools/scratchpad');
    await expect(restoredArea.locator('.editor-select')).toContainText('⚠');
    // The saved layout id is left untouched.
    expect(await editorOfArea(page, areaId)).toBe('acme.tools/scratchpad');

    // Restoring the pack folder brings the declarative placeholder back.
    await closeApp(app);
    writePack(dataDir, 'acme.tools', JSON.stringify(manifestFor('acme.tools')));
    launched = await launchApp({ dataDir });
    app = launched.app;
    page = launched.page;
    restoredArea = page.locator(`#screen .area[data-area-id="${areaId}"]`);
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '1');
    await expect(
      restoredArea.locator('.ed-declarative-pack[data-module-id="acme.tools/scratchpad"]'),
    ).toBeVisible();
    await expect(restoredArea.locator('.editor-select')).toHaveText('スクラッチパッド');
    expect(await editorOfArea(page, areaId)).toBe('acme.tools/scratchpad');
  } finally {
    await closeApp(app);
    removeDataDir(dataDir);
  }
});

test('boots built-ins with zero module packs and records the scan duration', async () => {
  const launched = await launchApp();
  try {
    const { page } = launched;
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '0');
    const ms = Number(await page.locator('html').getAttribute('data-modulepacks-ms'));
    expect(Number.isFinite(ms)).toBe(true);
    expect(ms).toBeGreaterThanOrEqual(0);
    test.info().annotations.push({
      type: 'modulepack-scan-ms',
      description: ms.toFixed(2),
    });
    const area = page.locator('#screen .area[data-area-id]').first();
    await area.locator('.editor-select').click();
    const popup = page.locator('.ui-dropdown-popup');
    // Only one pack is registered, so `auto` grouping stays flat with the four built-ins.
    await expect(popup.locator('.ui-dropdown-group-label')).toHaveCount(0);
    await expect(popup.locator('[role="option"]')).toHaveCount(4);
  } finally {
    await closeApp(launched.app);
    removeDataDir(launched.dataDir);
  }
});
