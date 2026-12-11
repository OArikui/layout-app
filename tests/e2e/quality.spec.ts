/// <reference lib="dom" />

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { closeAppWithTempData, launchApp } from './helpers';

const AREA = '#screen .area[data-area-id]';

async function expectNoNativeSelect(page: Page, context: string): Promise<void> {
  await expect(page.locator('select'), context).toHaveCount(0);
}

async function firstAreaId(page: Page): Promise<string> {
  const id = await page.locator(AREA).first().getAttribute('data-area-id');
  if (!id) throw new Error('area id missing');
  return id;
}

test('no native <select> in any dialog/menu/dropdown opened', async () => {
  const launched = await launchApp();
  const { page } = launched;
  try {
    await expectNoNativeSelect(page, 'initial screen');
    const areaId = await firstAreaId(page);
    const area = page.locator(`#screen .area[data-area-id="${areaId}"]`);
    await area.hover();

    // Own editor + language dropdowns.
    await area.locator('.editor-select').click();
    await expect(page.locator('.ui-dropdown-popup')).toBeVisible();
    await expectNoNativeSelect(page, 'editor dropdown');
    await page.keyboard.press('Escape');

    await page.locator('.lang-select').click();
    await expect(page.locator('.ui-dropdown-popup')).toBeVisible();
    await expectNoNativeSelect(page, 'language dropdown');
    await page.keyboard.press('Escape');

    // Header + boundary menus.
    await area.locator('.area-header').click({ button: 'right' });
    await expect(page.locator('.ui-menu')).toBeVisible();
    await expectNoNativeSelect(page, 'header menu');
    await page.keyboard.press('Escape');

    await page.locator('.edge').first().click({ button: 'right' });
    await expect(page.locator('.ui-menu')).toBeVisible();
    await expectNoNativeSelect(page, 'boundary menu');
    await page.keyboard.press('Escape');

    // Workspace menu + confirm dialog.
    await page.locator('.tabs [role="tab"]').first().click({ button: 'right' });
    await expect(page.locator('.ui-menu')).toBeVisible();
    await expectNoNativeSelect(page, 'workspace menu');
    await page.locator('.ui-menu [role="menuitem"]').filter({ hasText: /Delete|削除/ }).first().click();
    await expect(page.locator('.dlg')).toBeVisible();
    await expectNoNativeSelect(page, 'workspace confirm dialog');
    await page.getByRole('button', { name: /Cancel|キャンセル/ }).click();
    await expect(page.locator('.dlg')).toHaveCount(0);

    // Layout + settings dialogs.
    await page.keyboard.press('Control+Shift+s');
    await expect(page.locator('.dlg')).toBeVisible();
    await expectNoNativeSelect(page, 'layout dialog');
    await page.keyboard.press('Escape');
    await expect(page.locator('.dlg')).toHaveCount(0);

    await page.keyboard.press('Control+,');
    await expect(page.locator('[data-settings-dialog]')).toBeVisible();
    await expectNoNativeSelect(page, 'settings dialog');
    await page.keyboard.press('Escape');
  } finally {
    await closeAppWithTempData(launched);
  }
});

test('keydown with isComposing=true never triggers shortcuts', async () => {
  const launched = await launchApp();
  const { page } = launched;
  try {
    const areaId = await firstAreaId(page);
    const area = page.locator(`#screen .area[data-area-id="${areaId}"]`);
    await area.hover();
    const before = (await area.getAttribute('class')) ?? '';

    await page.evaluate(() => {
      const event = new KeyboardEvent('keydown', {
        key: 'j',
        code: 'KeyJ',
        ctrlKey: true,
        altKey: true,
        bubbles: true,
        cancelable: true,
        isComposing: true,
      });
      window.dispatchEvent(event);
    });
    expect((await area.getAttribute('class')) ?? '').toBe(before);

    // keyCode 229 style composing event also cannot trigger; app checks isComposing, which is set above.
    await page.evaluate(() => {
      const event = new KeyboardEvent('keydown', {
        key: 'j',
        code: 'KeyJ',
        ctrlKey: true,
        altKey: true,
        bubbles: true,
        cancelable: true,
        isComposing: true,
      });
      Object.defineProperty(event, 'keyCode', { value: 229 });
      window.dispatchEvent(event);
    });
    expect((await area.getAttribute('class')) ?? '').toBe(before);

    await page.keyboard.press('Control+Alt+j');
    await expect(area).toHaveClass(/hdr-bottom/);
  } finally {
    await closeAppWithTempData(launched);
  }
});

test('CSS variables are present and dark theme is the default', async () => {
  const launched = await launchApp();
  const { page } = launched;
  try {
    const requiredVariables = [
      '--p-base',
      '--p-surface',
      '--p-header',
      '--p-outline',
      '--p-text',
      '--p-textDim',
      '--p-highlight',
      '--p-active',
      '--c-bg',
      '--c-surface',
      '--c-text',
      '--c-border',
      '--c-highlight',
      '--sp-1',
      '--sp-2',
      '--sp-3',
      '--sp-4',
      '--sp-5',
      '--radius',
      '--font-ui',
      '--font-mono',
      '--font-size-ui',
      '--row-height',
    ];
    const theme = await page.evaluate((variables) => {
      const style = getComputedStyle(document.documentElement);
      const values: Record<string, string> = {};
      for (const variable of variables) values[variable] = style.getPropertyValue(variable).trim();
      return {
        colorScheme: style.colorScheme,
        pBase: values['--p-base'] ?? '',
        values,
      };
    }, requiredVariables);

    expect(theme.colorScheme).toContain('dark');
    expect(theme.pBase.toLowerCase()).toBe('#303030'); // built-in dark palette
    for (const variable of requiredVariables) {
      expect(theme.values[variable], variable).not.toBe('');
    }
  } finally {
    await closeAppWithTempData(launched);
  }
});

test('devicePixelRatio=2 preserves CSS-pixel app geometry and a 1px probe', async () => {
  const launched = await launchApp({ args: ['.', '--force-device-scale-factor=2'] });
  const { page } = launched;
  try {
    await expect.poll(() => page.evaluate(() => window.devicePixelRatio)).toBe(2);

    const metrics = await page.evaluate(() => {
      const screen = document.getElementById('screen');
      if (!screen) throw new Error('screen missing');
      const screenRect = screen.getBoundingClientRect();
      const areas = [...document.querySelectorAll('#screen .area[data-area-id]')].map((node) => {
        const el = node as HTMLElement;
        const rect = el.getBoundingClientRect();
        return {
          id: el.dataset.areaId ?? '',
          styleLeft: Number.parseFloat(el.style.left),
          styleTop: Number.parseFloat(el.style.top),
          styleWidth: Number.parseFloat(el.style.width),
          styleHeight: Number.parseFloat(el.style.height),
          actualLeft: rect.left - screenRect.left,
          actualTop: rect.top - screenRect.top,
          actualWidth: rect.width,
          actualHeight: rect.height,
        };
      });
      const probe = document.createElement('div');
      probe.style.cssText = 'position:absolute;left:0;top:0;width:1px;height:1px;padding:0;margin:0;border:0;';
      document.body.append(probe);
      const probeRect = probe.getBoundingClientRect();
      probe.remove();
      return {
        dpr: window.devicePixelRatio,
        screenClientWidth: screen.clientWidth,
        screenClientHeight: screen.clientHeight,
        screenRectWidth: screenRect.width,
        screenRectHeight: screenRect.height,
        probeWidth: probeRect.width,
        probeHeight: probeRect.height,
        areas,
      };
    });

    expect(metrics.dpr).toBe(2);
    expect(metrics.screenRectWidth).toBeCloseTo(metrics.screenClientWidth, 0);
    expect(metrics.screenRectHeight).toBeCloseTo(metrics.screenClientHeight, 0);
    expect(metrics.probeWidth).toBeCloseTo(1, 3);
    expect(metrics.probeHeight).toBeCloseTo(1, 3);
    expect(metrics.areas.length).toBeGreaterThanOrEqual(3);

    for (const area of metrics.areas) {
      expect(area.actualLeft, `${area.id} left`).toBeCloseTo(area.styleLeft, 1);
      expect(area.actualTop, `${area.id} top`).toBeCloseTo(area.styleTop, 1);
      expect(area.actualWidth, `${area.id} width`).toBeCloseTo(area.styleWidth, 1);
      expect(area.actualHeight, `${area.id} height`).toBeCloseTo(area.styleHeight, 1);
    }
  } finally {
    await closeAppWithTempData(launched);
  }
});
