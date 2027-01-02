import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  closeAppWithTempData,
  dragBorder,
  dragCorner,
  launchApp,
} from './helpers';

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

async function editorOf(page: Page, areaId: string): Promise<string> {
  const trigger = page.locator(`#screen .area[data-area-id="${areaId}"] .editor-select`);
  return ((await trigger.textContent()) ?? '').trim();
}

async function rectOf(page: Page, areaId: string): Promise<RectSnapshot> {
  const area = page.locator(`#screen .area[data-area-id="${areaId}"]`);
  const style = await area.evaluate((el) => ({
    left: (el as unknown as { style: { left: string } }).style.left,
    top: (el as unknown as { style: { top: string } }).style.top,
    width: (el as unknown as { style: { width: string } }).style.width,
    height: (el as unknown as { style: { height: string } }).style.height,
  }));
  return {
    id: areaId,
    left: Number.parseFloat(style.left),
    top: Number.parseFloat(style.top),
    width: Number.parseFloat(style.width),
    height: Number.parseFloat(style.height),
  };
}

async function centerOf(page: Page, areaId: string): Promise<{ x: number; y: number }> {
  const box = await page.locator(`#screen .area[data-area-id="${areaId}"]`).boundingBox();
  if (!box) throw new Error(`area ${areaId} has no box`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

interface RectSnapshot {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

async function rectSnapshot(page: Page): Promise<RectSnapshot[]> {
  const areas = await page.locator(`${AREA}:visible`).all();
  const snapshots: RectSnapshot[] = [];
  for (const area of areas) {
    const id = (await area.getAttribute('data-area-id')) ?? '';
    const style = await area.evaluate((el) => ({
      left: (el as unknown as { style: { left: string } }).style.left,
      top: (el as unknown as { style: { top: string } }).style.top,
      width: (el as unknown as { style: { width: string } }).style.width,
      height: (el as unknown as { style: { height: string } }).style.height,
    }));
    snapshots.push({
      id,
      left: Number.parseFloat(style.left),
      top: Number.parseFloat(style.top),
      width: Number.parseFloat(style.width),
      height: Number.parseFloat(style.height),
    });
  }
  return snapshots.sort((a, b) => a.id.localeCompare(b.id)).map(({ id, left, top, width, height }) => ({
    id,
    left,
    top,
    width,
    height,
  }));
}

test('corner drag splits, joins and Ctrl+corner drag swaps', async () => {
  const launched = await launchApp();
  const { page } = launched;
  try {
    // Split by corner drag inside an area.
    const initial = await areaIds(page);
    const initialCount = initial.length;
    const sourceId = initial[0];
    if (!sourceId) throw new Error('no source area');
    const sourceBox = await page.locator(`#screen .area[data-area-id="${sourceId}"]`).boundingBox();
    if (!sourceBox) throw new Error('source area has no box');
    await dragCorner(page, sourceId, 'tl', {
      x: sourceBox.x + sourceBox.width * 0.75,
      y: sourceBox.y + sourceBox.height * 0.25,
    });
    await expect.poll(async () => (await areaIds(page)).length).toBe(initialCount + 1);

    // Join the newly created sibling back into the original area.
    const afterSplit = await areaIds(page);
    const createdId = afterSplit.find((id) => !initial.includes(id));
    if (!createdId) throw new Error('split did not create an area');
    await dragCorner(page, createdId, 'tl', await centerOf(page, sourceId));
    await expect.poll(async () => (await areaIds(page)).length).toBe(initialCount);

    // Swap by Ctrl+corner drag between two different areas.
    const ids = await areaIds(page);
    const first = ids[0];
    const second = ids[1];
    if (!first || !second) throw new Error('need two areas for swap');
    const firstEditorBefore = await editorOf(page, first);
    const secondEditorBefore = await editorOf(page, second);
    const firstRectBefore = await rectOf(page, first);
    const secondRectBefore = await rectOf(page, second);
    await dragCorner(page, first, 'tl', await centerOf(page, second), { ctrl: true });
    await expect
      .poll(async () => ({ left: (await rectOf(page, first)).left, top: (await rectOf(page, first)).top }))
      .toEqual({ left: secondRectBefore.left, top: secondRectBefore.top });
    await expect
      .poll(async () => ({ left: (await rectOf(page, second)).left, top: (await rectOf(page, second)).top }))
      .toEqual({ left: firstRectBefore.left, top: firstRectBefore.top });
    expect(await editorOf(page, first)).toBe(firstEditorBefore);
    expect(await editorOf(page, second)).toBe(secondEditorBefore);
  } finally {
    await closeAppWithTempData(launched);
  }
});

test('border drag resizes, snaps, and never shrinks an area below 90px', async () => {
  const launched = await launchApp();
  const { page } = launched;
  try {
    const screen = page.locator('#screen');
    const screenBox = await screen.boundingBox();
    const border = page.locator('.edge.row').first();
    const borderBox = await border.boundingBox();
    if (!screenBox || !borderBox) throw new Error('screen/border boxes missing');

    const borderPosition = async (): Promise<number> =>
      page.locator('.edge.row').first().evaluate((el) => {
        const left = Number.parseFloat((el as unknown as { style: { left: string } }).style.left);
        return left + 4;
      });

    const total = screenBox.width;
    const borderStart = borderBox.x + borderBox.width / 2;
    const targetSnapX = screenBox.x + total * 0.25 + 3; // 3px inside snap range; snap to 1/4.
    await dragBorder(page, '.edge.row', targetSnapX - borderStart, 0);
    await expect.poll(borderPosition).toBeCloseTo(total * 0.25, 0);

    // Drag from current split to raw ratio 0; clampRatio enforces 90px, not zero.
    const currentBorder = await border.boundingBox();
    if (!currentBorder) throw new Error('border disappeared after snap');
    const currentBorderScreenX = currentBorder.x + currentBorder.width / 2;
    await dragBorder(page, '.edge.row', screenBox.x - currentBorderScreenX, 0);
    await expect.poll(borderPosition).toBeCloseTo(90, 0);
  } finally {
    await closeAppWithTempData(launched);
  }
});

test('area maximize, area fullscreen and window fullscreen restore the previous layout', async () => {
  const launched = await launchApp();
  const { app, page } = launched;
  try {
    const area = page.locator(AREA).first();
    const areaId = await area.getAttribute('data-area-id');
    if (!areaId) throw new Error('area id missing');
    await area.hover();

    // Area maximize restores the exact rectangles.
    const beforeMaximize = await rectSnapshot(page);
    await page.keyboard.press('Control+Space');
    await expect(page.locator('#screen .area.maximized')).toHaveCount(1);
    await expect(page.locator(`${AREA}:visible`)).toHaveCount(1);
    await expect.poll(async () => (await rectSnapshot(page)).length).toBe(1);
    await page.keyboard.press('Control+Space');
    await expect.poll(() => rectSnapshot(page)).toEqual(beforeMaximize);

    // Area fullscreen hides chrome + siblings; exit restores the exact rectangles.
    const beforeAreaFullscreen = await rectSnapshot(page);
    await page.keyboard.press('Control+Alt+Space');
    await expect(page.locator('#screen .area.maximized')).toHaveCount(1);
    await expect(page.locator(`${AREA}:visible`)).toHaveCount(1);
    await expect(page.locator('body')).toHaveClass(/chrome-hidden/);
    await expect.poll(async () => (await rectSnapshot(page)).length).toBe(1);
    await page.keyboard.press('Control+Alt+Space');
    await expect(page.locator('body')).not.toHaveClass(/chrome-hidden/);
    await expect.poll(() => rectSnapshot(page)).toEqual(beforeAreaFullscreen);

    // OS/window fullscreen restores the previous CSS-pixel layout.
    const beforeWindowFullscreen = await rectSnapshot(page);
    await page.keyboard.press('F11');
    await expect
      .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isFullScreen() ?? false))
      .toBe(true);
    await page.keyboard.press('F11');
    await expect
      .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isFullScreen() ?? false))
      .toBe(false);
    await expect.poll(() => rectSnapshot(page)).toEqual(beforeWindowFullscreen);
  } finally {
    await closeAppWithTempData(launched);
  }
});

test('duplicate areas get numbered unique names, renumbered on close (v0.5.0)', async () => {
  const launched = await launchApp();
  const { page } = launched;
  try {
    const names = async (): Promise<string[]> =>
      page.locator(`${AREA} .editor-select`).allTextContents();
    const initial = await areaIds(page);
    // Split the first area; the new area copies its editor, so names collide.
    const sourceId = initial[0];
    if (!sourceId) throw new Error('no source area');
    const sourceBox = await page.locator(`#screen .area[data-area-id="${sourceId}"]`).boundingBox();
    if (!sourceBox) throw new Error('source area has no box');
    await dragCorner(page, sourceId, 'tl', {
      x: sourceBox.x + sourceBox.width * 0.75,
      y: sourceBox.y + sourceBox.height * 0.25,
    });
    await expect.poll(async () => (await areaIds(page)).length).toBe(initial.length + 1);
    const afterSplit = await names();
    const numbered = afterSplit.filter((name) => /\(2\)$/.test(name.trim()));
    expect(numbered).toHaveLength(1);
    // Unique within the workspace.
    expect(new Set(afterSplit.map((name) => name.trim())).size).toBe(afterSplit.length);

    // Join the created area back: numbering collapses with no gap.
    const createdId = (await areaIds(page)).find((id) => !initial.includes(id));
    if (!createdId) throw new Error('split did not create an area');
    await dragCorner(page, createdId, 'tl', await centerOf(page, sourceId));
    await expect.poll(async () => (await areaIds(page)).length).toBe(initial.length);
    const afterJoin = await names();
    expect(afterJoin.some((name) => /\(\d+\)$/.test(name.trim()))).toBe(false);
  } finally {
    await closeAppWithTempData(launched);
  }
});
