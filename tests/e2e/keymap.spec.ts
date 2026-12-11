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
