import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  return env;
}

/** Keyboard-only walkthrough: dropdown -> area menu -> layout dialog. */
test('own widgets work without a mouse', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-widgets-e2e-'));
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      args: ['.'],
      env: { ...childEnv(), LAYOUTAPP_DATA: dataDir },
    });
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await expect(page.locator('#screen [data-area-id]').first()).toBeVisible();

    // No native select anywhere after Screen + topbar mount.
    await expect(page.locator('select')).toHaveCount(0);

    // Tab to an area editor dropdown.
    let focused = false;
    for (let i = 0; i < 30 && !focused; i += 1) {
      await page.keyboard.press('Tab');
      focused = await page.evaluate(() => {
        const doc = (
          globalThis as unknown as {
            document: { activeElement: { classList: { contains: (name: string) => boolean } } | null };
          }
        ).document;
        return doc.activeElement?.classList.contains('editor-select') ?? false;
      });
    }
    expect(focused, 'Tab never reached an editor dropdown').toBe(true);
    const trigger = page.locator('.editor-select:focus');
    const before = (await trigger.textContent())?.trim();

    await page.keyboard.press('Enter');
    await expect(page.locator('[role="listbox"]')).toBeVisible();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await expect(page.locator('[role="listbox"]')).toHaveCount(0);
    expect((await trigger.textContent())?.trim()).not.toBe(before);

    // Shift+F10 opens the menu for the focused area; run "maximize" with the keyboard.
    const runMaximize = async (): Promise<void> => {
      await page.keyboard.press('Shift+F10');
      const menu = page.locator('.ui-menu');
      await expect(menu).toBeVisible();
      const idx = await menu.locator('[role="menuitem"]').evaluateAll((items) =>
        items.findIndex((el) => /最大化|Maximize/.test(el.textContent ?? '')),
      );
      expect(idx).toBeGreaterThanOrEqual(0);
      for (let i = 0; i < idx; i += 1) await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await expect(menu).toHaveCount(0);
    };
    await runMaximize();
    await expect(page.locator('#screen .area.maximized')).toHaveCount(1);
    await runMaximize(); // same item toggles back
    await expect(page.locator('#screen .area.maximized')).toHaveCount(0);

    // Layout dialog: type a preset name, Esc closes and focus returns to the trigger.
    await page.keyboard.press('Control+Shift+s');
    await expect(page.locator('.dlg')).toBeVisible();
    const input = page.locator('.dlg-input input');
    await expect(input).toBeFocused();
    await page.keyboard.type('e2e preset');
    await expect(input).toHaveValue('e2e preset');
    await page.keyboard.press('Escape');
    await expect(page.locator('.dlg')).toHaveCount(0);
    await expect(trigger).toBeFocused();
  } finally {
    await app?.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
