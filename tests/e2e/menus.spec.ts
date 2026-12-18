import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { closeAppWithTempData, launchApp } from './helpers';

const AREA = '#screen .area[data-area-id]';

async function areaIdContaining(page: Page, selector: string): Promise<string> {
  const area = page.locator(AREA).filter({ has: page.locator(selector) }).first();
  const id = await area.getAttribute('data-area-id');
  if (!id) throw new Error(`area containing ${selector} not found`);
  return id;
}

async function areaCount(page: Page): Promise<number> {
  return page.locator(AREA).count();
}

async function rectOf(page: Page, areaId: string): Promise<{ left: number; top: number }> {
  const area = page.locator(`#screen .area[data-area-id="${areaId}"]`);
  return area.evaluate((el) => ({
    left: Number.parseFloat((el as unknown as { style: { left: string } }).style.left),
    top: Number.parseFloat((el as unknown as { style: { top: string } }).style.top),
  }));
}

async function clickCenter(page: Page, areaId: string): Promise<void> {
  const box = await page.locator(`#screen .area[data-area-id="${areaId}"]`).boundingBox();
  if (!box) throw new Error(`area ${areaId} has no box`);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

async function chooseMenu(page: Page, name: RegExp): Promise<void> {
  await page.locator('.ui-menu [role="menuitem"]').filter({ hasText: name }).first().click();
}

async function openSourceMenu(page: Page, source: 'header' | 'boundary', areaId: string): Promise<void> {
  if (source === 'header') {
    const area = page.locator(`#screen .area[data-area-id="${areaId}"]`);
    await area.hover();
    await area.locator('.area-header').click({ button: 'right' });
  } else {
    // `.edge.col` between the note + clock panes in the default layout.
    await page.locator('.edge.col').first().click({ button: 'right' });
  }
  await expect(page.locator('.ui-menu')).toBeVisible();
}

type Operation = 'splitRow' | 'splitCol' | 'join' | 'swap';

const operationPatterns: Record<Operation, RegExp> = {
  splitRow: /Vertical Split…|左右に分割…/,
  splitCol: /Horizontal Split…|上下に分割…/,
  join: /Join Areas…|結合…/,
  swap: /Swap Areas…|入れ替え…/,
};

test('join mode click on a target area still joins and shows the drag hint toast', async () => {
  const launched = await launchApp();
  const { page } = launched;
  try {
    const noteId = await areaIdContaining(page, '.ed-note');
    const clockId = await areaIdContaining(page, '.ed-clock');
    const beforeCount = await areaCount(page);

    await openSourceMenu(page, 'header', noteId);
    await chooseMenu(page, operationPatterns.join);
    await clickCenter(page, clockId);
    await expect.poll(() => areaCount(page)).toBe(beforeCount - 1);
    const toast = page.locator('.toast');
    await expect(toast).toHaveClass(/show/);
    await expect(toast).toHaveText(/結合するエリアへ向けてドラッグしてください|Drag toward the area to join/);
  } finally {
    await closeAppWithTempData(launched);
  }
});

for (const source of ['header', 'boundary'] as const) {
  for (const operation of ['splitRow', 'splitCol', 'join', 'swap'] as const) {
    test(`${source} context menu: ${operation} through modal flow`, async () => {
      const launched = await launchApp();
      const { page } = launched;
      try {
        const noteId = await areaIdContaining(page, '.ed-note');
        const clockId = await areaIdContaining(page, '.ed-clock');
        const beforeCount = await areaCount(page);
        const noteBefore = await rectOf(page, noteId);
        const clockBefore = await rectOf(page, clockId);

        await openSourceMenu(page, source, noteId);
        await chooseMenu(page, operationPatterns[operation]);
        await expect(page.locator('.ui-menu')).toHaveCount(0); // menu closes; app-level modal takes over.

        if (operation === 'splitRow' || operation === 'splitCol') {
          await clickCenter(page, noteId);
          await expect.poll(() => areaCount(page)).toBe(beforeCount + 1);
        } else if (operation === 'join') {
          await clickCenter(page, clockId);
          await expect.poll(() => areaCount(page)).toBe(beforeCount - 1);
        } else {
          await clickCenter(page, clockId);
          await expect.poll(() => rectOf(page, noteId)).toEqual(clockBefore);
          await expect.poll(() => rectOf(page, clockId)).toEqual(noteBefore);
          expect(await areaCount(page)).toBe(beforeCount);
        }
      } finally {
        await closeAppWithTempData(launched);
      }
    });
  }
}
