import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { closeApp, launchApp, removeDataDir } from './helpers';

const AREA = '#screen .area[data-area-id]';

async function areaIds(page: Page): Promise<string[]> {
  const areas = await page.locator(AREA).all();
  const ids: string[] = [];
  for (const area of areas) {
    const id = await area.getAttribute('data-area-id');
    if (id) ids.push(id);
  }
  return ids;
}

async function hoverArea(page: Page, areaId: string): Promise<void> {
  await page.locator(`#screen .area[data-area-id="${areaId}"]`).hover();
}

async function refreshCount(page: Page, areaId: string): Promise<number> {
  const text = (await page.locator(`#screen .area[data-area-id="${areaId}"] .ed-info`).textContent()) ?? '';
  const match = /refresh:\s*(\d+)/.exec(text);
  return match?.[1] ? Number(match[1]) : 0;
}

test('editor switch shortcuts apply to the hovered area', async () => {
  const launched = await launchApp();
  const { page } = launched;
  try {
    const ids = await areaIds(page);
    const areaId = ids[0];
    if (!areaId) throw new Error('no area');
    await hoverArea(page, areaId);
    const area = page.locator(`#screen .area[data-area-id="${areaId}"]`);

    await page.keyboard.press('Shift+F1');
    await expect(area.locator('.ed-note')).toBeVisible();
    await page.keyboard.press('Shift+F2');
    await expect(area.locator('.ed-clock')).toBeVisible();
    await page.keyboard.press('Shift+F3');
    await expect(area.locator('.ed-info')).toBeVisible();
    await page.keyboard.press('Shift+F4');
    await expect(area.locator('.ed-placeholder')).toBeVisible();
  } finally {
    await closeApp(launched.app);
    removeDataDir(launched.dataDir);
  }
});

test('keymap.json with BOM, minified override, bad entries and unknown command shows diagnostics and applies valid overrides', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-keymap-diag-e2e-'));
  const keymapDir = join(dataDir, 'keymap');
  mkdirSync(keymapDir, { recursive: true });
  const json = JSON.stringify({
    bindings: [
      { key: 'ctrl+alt+m', command: 'screen.maximizeArea' },
      { key: 'notakey', command: 'app.settings' },
      { key: 'q', command: 'app.settings', scope: 'scope:bad' },
      { key: 'u', command: 'app.doesNotExist' },
      { key: 'v', command: null, scope: 'editor:info' },
    ],
  }).replace('{"bindings"', '{\r\n"bindings"');
  writeFileSync(join(keymapDir, 'keymap.json'), `\uFEFF${json}`, 'utf8');

  const launched = await launchApp({ dataDir });
  const { page } = launched;
  try {
    const gear = page.getByRole('button', { name: /設定|Settings/ }).first();
    await gear.focus();
    await page.keyboard.press('Control+,');
    const dialog = page.locator('[data-settings-dialog]');
    await expect(dialog).toBeVisible();
    await dialog.locator('[data-category-id="keymap"]').click();

    const status = dialog.locator('[data-keymap-status]');
    await expect(status).toHaveAttribute('data-keymap-state', 'loaded');
    await expect(status).toContainText(/2 件の上書き|2 overrides/);
    await expect(status).toContainText('keymap.json');
    await expect(dialog.locator('.settings-path-value')).toContainText('keymap.json');
    await expect(dialog.locator('.settings-path-row button')).toBeEnabled();

    const issues = dialog.locator('[data-keymap-issues] .settings-keymap-issue');
    await expect(issues).toHaveCount(3);
    expect(
      await issues.evaluateAll((els) =>
        els.map((el) => (el as HTMLElement).dataset.keymapIssueReason),
      ),
    ).toEqual(['badKey', 'badScope', 'unknownCommand']);
    await expect(dialog.locator('.settings-keymap-example')).toContainText('"bindings"');
    await expect(dialog.locator('.settings-keymap-example')).toContainText('app.cycleTheme');

    // The valid override is applied through the global command registry.
    const row = dialog.locator('[data-keymap-key="ctrl+alt+m"]');
    await expect(row.locator('.settings-keymap-command')).toHaveText('screen.maximizeArea');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    const area = page.locator('#screen .area[data-area-id]').first();
    await area.hover();
    await page.keyboard.press('Control+Alt+m');
    await expect(page.locator('#screen .area.maximized')).toHaveCount(1);
    await page.keyboard.press('Control+Alt+m');
    await expect(page.locator('#screen .area.maximized')).toHaveCount(0);
  } finally {
    await closeApp(launched.app);
    removeDataDir(dataDir);
  }
});

test('editor-specific keys work only over hovered area; keymap.json overrides defaults before launch', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-keymap-e2e-'));
  const keymapDir = join(dataDir, 'keymap');
  mkdirSync(keymapDir, { recursive: true });
  writeFileSync(
    join(keymapDir, 'keymap.json'),
    JSON.stringify({
      bindings: [
        { key: 'r', command: null, scope: 'editor:info' },
        { key: 'x', command: 'refresh', scope: 'editor:info' },
      ],
    }),
    'utf8',
  );

  const launched = await launchApp({ dataDir });
  const { page } = launched;
  try {
    const ids = await areaIds(page);
    const first = ids[0];
    if (!first) throw new Error('no first area');
    const second = ids[1];
    if (!second) throw new Error('no second area');

    await hoverArea(page, first);
    await page.keyboard.press('Shift+F3'); // first is already info; explicitly ensure it.
    await hoverArea(page, second);
    await page.keyboard.press('Shift+F3'); // second is note/clock; switch it to info too.

    await hoverArea(page, first);
    await expect(page.locator(`#screen .area[data-area-id="${first}"] .ed-info`)).toBeVisible();
    await expect(page.locator(`#screen .area[data-area-id="${second}"] .ed-info`)).toBeVisible();

    // User override unbinds default `r`, remaps it to `x`, scoped only to editor:info.
    await page.keyboard.press('r');
    expect(await refreshCount(page, first)).toBe(0);
    expect(await refreshCount(page, second)).toBe(0);

    await page.keyboard.press('x');
    await expect.poll(() => refreshCount(page, first)).toBe(1);
    expect(await refreshCount(page, second)).toBe(0);
    await page.keyboard.press('x');
    await expect.poll(() => refreshCount(page, first)).toBe(2);
    expect(await refreshCount(page, second)).toBe(0);

    await hoverArea(page, second);
    await page.keyboard.press('x');
    await expect.poll(() => refreshCount(page, second)).toBe(1);
    expect(await refreshCount(page, first)).toBe(2);
    await page.keyboard.press('r'); // remains unbound in the hovered info area too
    expect(await refreshCount(page, second)).toBe(1);
  } finally {
    await closeApp(launched.app);
    removeDataDir(dataDir);
  }
});
