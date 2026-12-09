import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import type { ElectronApplication, Locator, Page } from '@playwright/test';

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  return env;
}

interface Launched {
  app: ElectronApplication;
  page: Page;
}

async function launchApp(dataDir: string): Promise<Launched> {
  const app = await electron.launch({
    args: ['.'],
    env: { ...childEnv(), LAYOUTAPP_DATA: dataDir },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await expect(page.locator('#screen .area[data-area-id]').first()).toBeVisible();
  return { app, page };
}

async function headerIsBelowBody(area: Locator): Promise<boolean> {
  const header = await area.locator('.area-header').boundingBox();
  const body = await area.locator('.area-body').boundingBox();
  if (!header || !body) throw new Error('header/body box missing');
  return header.y > body.y;
}

test('area header remembers the side it was hidden from', async () => {
  test.setTimeout(90_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-header-e2e-'));
  let app: ElectronApplication | undefined;
  try {
    const launched = await launchApp(dataDir);
    app = launched.app;
    let page = launched.page;
    let area = page.locator('#screen .area[data-area-id]').first();
    let hide = area.locator('.header-hide');
    let reveal = area.locator('.header-reveal');
    const select = area.locator('.editor-select');
    await expect(hide).toBeVisible();
    await expect(reveal).toBeHidden();
    await hide.click();
    await expect(area).toHaveClass(/hdr-hidden/);
    await expect(reveal).toBeVisible();
    await expect(reveal).toBeFocused();

    await reveal.click();
    await expect(area).not.toHaveClass(/hdr-hidden/);
    await expect(reveal).toBeHidden();
    await expect(select).toBeFocused();

    // Keyboard-only: Tab from the editor select reaches the hide button, Space hides.
    await select.focus();
    await page.keyboard.press('Tab');
    await expect(hide).toBeFocused();
    await page.keyboard.press('Space');
    await expect(area).toHaveClass(/hdr-hidden/);
    await expect(reveal).toBeFocused();

    // Enter on the reveal control shows the header and moves focus to the editor select.
    await page.keyboard.press('Enter');
    await expect(area).not.toHaveClass(/hdr-hidden/);
    await expect(select).toBeFocused();

    // Ctrl+Z restores a hidden header (the operation goes through the store history).
    await select.focus();
    await page.keyboard.press('Tab');
    await expect(hide).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(area).toHaveClass(/hdr-hidden/);
    await page.keyboard.press('Control+z');
    await expect(area).not.toHaveClass(/hdr-hidden/);

    // Flip to a bottom header; hiding and revealing must return to the bottom.
    await area.hover();
    await page.keyboard.press('Control+Alt+j');
    await expect(area).toHaveClass(/hdr-bottom/);
    await expect.poll(() => headerIsBelowBody(area)).toBe(true);

    await hide.click();
    await expect(reveal).toHaveText('▴');
    await reveal.click();
    await expect(area).toHaveClass(/hdr-bottom/);
    await expect.poll(() => headerIsBelowBody(area)).toBe(true);

    // Flip while hidden changes where the header comes back, without revealing it.
    await hide.click();
    await area.hover();
    await page.keyboard.press('Control+Alt+j');
    await expect(area).toHaveClass(/hdr-hidden/);
    await expect(area).not.toHaveClass(/hdr-bottom/);
    await expect(reveal).toHaveText('▾');
    await reveal.click();
    await expect(area).not.toHaveClass(/hdr-bottom/);
    await expect.poll(() => headerIsBelowBody(area)).toBe(false);

    // Ctrl+Alt+H hides and reveals to the remembered side (keyboard-only path).
    await area.hover();
    await page.keyboard.press('Control+Alt+h');
    await expect(area).toHaveClass(/hdr-hidden/);
    await page.keyboard.press('Control+Alt+h');
    await expect(area).not.toHaveClass(/hdr-hidden/);
    await expect(area).not.toHaveClass(/hdr-bottom/);

    // Leave a bottom header hidden, wait for the debounced save, then relaunch.
    await page.keyboard.press('Control+Alt+j');
    await expect(area).toHaveClass(/hdr-bottom/);
    await page.keyboard.press('Control+Alt+h');
    await expect(area).toHaveClass(/hdr-hidden/);
    await expect(reveal).toHaveText('▴');
    await page.waitForTimeout(800);
    await app.close();
    app = undefined;

    const relaunched = await launchApp(dataDir);
    app = relaunched.app;
    page = relaunched.page;
    area = page.locator('#screen .area[data-area-id]').first();
    hide = area.locator('.header-hide');
    reveal = area.locator('.header-reveal');

    await expect(area).toHaveClass(/hdr-hidden/);
    await expect(area).toHaveClass(/hdr-bottom/);
    await expect(reveal).toHaveText('▴');
    const revealBox = await reveal.boundingBox();
    const areaBox = await area.boundingBox();
    if (!revealBox || !areaBox) throw new Error('reveal/area box missing');
    expect(revealBox.y).toBeGreaterThan(areaBox.y + areaBox.height / 2);

    await reveal.click();
    await expect(area).not.toHaveClass(/hdr-hidden/);
    await expect(area).toHaveClass(/hdr-bottom/);
    await expect.poll(() => headerIsBelowBody(area)).toBe(true);

    // The context menu's Show Header uses the same remembered side.
    await area.hover();
    await page.keyboard.press('Control+Alt+h');
    await expect(area).toHaveClass(/hdr-hidden/);
    await reveal.click({ button: 'right' });
    await page
      .locator('.ui-menu [role="menuitem"]')
      .filter({ hasText: /ヘッダーを表示|Show Header/ })
      .click();
    await expect(area).not.toHaveClass(/hdr-hidden/);
    await expect(area).toHaveClass(/hdr-bottom/);

    // Recovered state also works through the keyboard toggle.
    await area.hover();
    await page.keyboard.press('Control+Alt+h');
    await expect(area).toHaveClass(/hdr-hidden/);
    await page.keyboard.press('Control+Alt+h');
    await expect(area).not.toHaveClass(/hdr-hidden/);
    await expect(area).toHaveClass(/hdr-bottom/);
    await expect.poll(() => headerIsBelowBody(area)).toBe(true);
  } finally {
    await app?.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('workspace tabs reorder by drag, Alt+Arrow and menus, and the order survives relaunch', async () => {
  test.setTimeout(60_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-tabs-e2e-'));
  let app: ElectronApplication | undefined;
  try {
    const launched = await launchApp(dataDir);
    app = launched.app;
    let page = launched.page;
    const tabs = page.locator('.tabs [role="tab"]');
    const names = async (): Promise<string[]> =>
      (await tabs.allTextContents()).map((s) => s.trim());

    expect(await names()).toEqual(['Layout', 'Debug']);

    // Drag the second tab before the first one (pointer events, not HTML5 draggable).
    const firstTab = tabs.filter({ hasText: /^Layout$/ });
    const secondTab = tabs.filter({ hasText: /^Debug$/ });
    const firstBox = await firstTab.boundingBox();
    const secondBox = await secondTab.boundingBox();
    if (!firstBox || !secondBox) throw new Error('tab bounding boxes missing');
    const startX = secondBox.x + secondBox.width / 2;
    const startY = secondBox.y + secondBox.height / 2;
    const endX = firstBox.x + 2;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    for (let step = 1; step <= 6; step += 1) {
      await page.mouse.move(startX + ((endX - startX) * step) / 6, startY);
    }
    await page.mouse.up();
    await expect.poll(names).toEqual(['Debug', 'Layout']);
    // A drag must not turn into a click that switches the active workspace.
    await expect(page.locator('.tabs [role="tab"][aria-selected="true"]')).toHaveText('Layout');

    // Wait for the debounced save, then relaunch against the same data folder.
    await page.waitForTimeout(800);
    await app.close();
    app = undefined;
    const relaunched = await launchApp(dataDir);
    app = relaunched.app;
    page = relaunched.page;
    const tabs2 = page.locator('.tabs [role="tab"]');
    const names2 = async (): Promise<string[]> =>
      (await tabs2.allTextContents()).map((s) => s.trim());
    await expect.poll(names2).toEqual(['Debug', 'Layout']);

    // Alt+Arrow reorders the focused tab; Ctrl+Z puts it back.
    const debugTab = tabs2.filter({ hasText: /^Debug$/ });
    await debugTab.focus();
    await expect(debugTab).toBeFocused();
    await page.keyboard.press('Alt+ArrowRight');
    await expect.poll(names2).toEqual(['Layout', 'Debug']);
    await page.keyboard.press('Control+z');
    await expect.poll(names2).toEqual(['Debug', 'Layout']);

    // Arrow keys move focus (roving tabindex) without switching the active workspace.
    const selectedTab = page.locator('.tabs [role="tab"][aria-selected="true"]');
    const selectedName = (await selectedTab.textContent())?.trim();
    await tabs2.first().focus();
    await page.keyboard.press('ArrowRight');
    await expect(tabs2.nth(1)).toBeFocused();
    expect((await selectedTab.textContent())?.trim()).toBe(selectedName);

    // Shift+F10 opens the workspace menu for the focused tab.
    await page.keyboard.press('Shift+F10');
    await expect(page.locator('.ui-menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.ui-menu')).toHaveCount(0);

    // Duplicate from the context menu: localised name, inserted after the source, activated.
    await tabs2.first().click({ button: 'right' });
    await page
      .locator('.ui-menu [role="menuitem"]')
      .filter({ hasText: /複製|Duplicate/ })
      .click();
    await expect.poll(async () => (await tabs2.allTextContents()).length).toBe(3);
    await expect.poll(names2).toEqual(['Debug', 'Debugのコピー', 'Layout']);
    await expect(tabs2.nth(1)).toHaveAttribute('aria-selected', 'true');

    // Rename shares the inline editor with double click.
    const copyTab = tabs2.nth(1);
    await copyTab.click({ button: 'right' });
    await page
      .locator('.ui-menu [role="menuitem"]')
      .filter({ hasText: /名前を変更|Rename/ })
      .click();
    await expect(copyTab).toHaveAttribute('contenteditable', 'true');
    await page.keyboard.type('Renamed');
    // Alt+Arrow belongs to the text while renaming: it must not reorder the tab out from under the editor.
    await page.keyboard.press('Alt+ArrowRight');
    await expect.poll(names2).toEqual(['Debug', 'Renamed', 'Layout']);
    await expect(copyTab).toHaveAttribute('contenteditable', 'true');
    await page.keyboard.press('Enter');
    await expect.poll(names2).toEqual(['Debug', 'Renamed', 'Layout']);

    // Double click opens the same inline editor; Escape restores the old name.
    await tabs2.first().dblclick();
    await expect(tabs2.first()).toHaveAttribute('contenteditable', 'true');
    await page.keyboard.type('Discarded');
    await page.keyboard.press('Escape');
    await expect.poll(names2).toEqual(['Debug', 'Renamed', 'Layout']);
    await expect(tabs2.first()).toHaveAttribute('contenteditable', 'false');

    // Delete asks for confirmation and removes the workspace.
    await tabs2.filter({ hasText: /^Renamed$/ }).click({ button: 'right' });
    await page
      .locator('.ui-menu [role="menuitem"]')
      .filter({ hasText: /^削除$|^Delete$/ })
      .click();
    const dialog = page.locator('.dlg');
    await expect(dialog).toBeVisible();
    await page.getByRole('button', { name: /削除する|^Delete$/ }).click();
    await expect.poll(names2).toEqual(['Debug', 'Layout']);

    // Deleting the active workspace selects the neighbour; the last one cannot be deleted.
    await tabs2.filter({ hasText: /^Layout$/ }).click({ button: 'right' });
    await page
      .locator('.ui-menu [role="menuitem"]')
      .filter({ hasText: /^削除$|^Delete$/ })
      .click();
    await page.getByRole('button', { name: /削除する|^Delete$/ }).click();
    await expect.poll(names2).toEqual(['Debug']);

    await tabs2.first().click({ button: 'right' });
    const deleteItem = page
      .locator('.ui-menu [role="menuitem"]')
      .filter({ hasText: /^削除$|^Delete$/ });
    await expect(deleteItem).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Escape');

    // Right-click on the empty strip only offers "New workspace".
    const strip = await page.locator('.tabs').boundingBox();
    if (!strip) throw new Error('tab strip bounding box missing');
    await page.mouse.click(strip.x + strip.width - 10, strip.y + strip.height / 2, {
      button: 'right',
    });
    const stripMenuItems = page.locator('.ui-menu [role="menuitem"]');
    await expect(stripMenuItems).toHaveCount(1);
    await expect(stripMenuItems.first()).toHaveText(/新しいワークスペース|New Workspace/);
    await page.keyboard.press('Escape');
  } finally {
    await app?.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
