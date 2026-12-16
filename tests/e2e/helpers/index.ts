import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import type { AppState } from '../../../src/renderer/layout/types';

export interface LaunchedApp {
  app: ElectronApplication;
  page: Page;
  dataDir: string;
}

export interface LaunchAppOptions {
  /** Reuse a data directory (for relaunch); otherwise create a temporary one. */
  dataDir?: string;
  env?: Record<string, string>;
  args?: string[];
}

export function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  // Existing E2E runs close-to-quit; tray tests override this explicitly.
  env['LAYOUTAPP_E2E'] = '1';
  return env;
}

export async function launchApp(options: LaunchAppOptions = {}): Promise<LaunchedApp> {
  const dataDir = options.dataDir ?? mkdtempSync(join(tmpdir(), 'layout-app-e2e-'));
  const app = await electron.launch({
    args: options.args ?? ['.'],
    env: { ...childEnv(), LAYOUTAPP_DATA: dataDir, ...(options.env ?? {}) },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await expect(page.locator('#screen .area[data-area-id]').first()).toBeVisible();
  return { app, page, dataDir };
}

export async function closeApp(app: ElectronApplication): Promise<void> {
  await app.close().catch(() => undefined);
}

export function removeDataDir(dataDir: string): void {
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
}

export async function closeAppWithTempData(launched: LaunchedApp): Promise<void> {
  await closeApp(launched.app);
  removeDataDir(launched.dataDir);
}

export type Corner = 'tl' | 'tr' | 'bl' | 'br';

export async function dragCorner(
  page: Page,
  areaId: string,
  corner: Corner,
  target: { x: number; y: number },
  options: { ctrl?: boolean } = {},
): Promise<void> {
  const area = page.locator(`#screen .area[data-area-id="${areaId}"]`);
  const handle = area.locator(`.corner.${corner}`);
  const box = await handle.boundingBox();
  if (!box) throw new Error(`corner ${corner} on area ${areaId} has no box`);
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  if (options.ctrl) await page.keyboard.down('Control');
  try {
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    const steps = 8;
    for (let step = 1; step <= steps; step += 1) {
      await page.mouse.move(
        startX + ((target.x - startX) * step) / steps,
        startY + ((target.y - startY) * step) / steps,
      );
    }
    await page.mouse.up();
  } finally {
    if (options.ctrl) await page.keyboard.up('Control');
  }
}

export async function dragBorder(
  page: Page,
  edge: string | number,
  dx: number,
  dy: number,
  options: { alt?: boolean } = {},
): Promise<void> {
  const border = typeof edge === 'number' ? page.locator('.edge').nth(edge) : page.locator(edge).first();
  const box = await border.boundingBox();
  if (!box) throw new Error(`border ${String(edge)} has no box`);
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  if (options.alt) await page.keyboard.down('Alt');
  try {
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    const steps = 8;
    for (let step = 1; step <= steps; step += 1) {
      await page.mouse.move(startX + (dx * step) / steps, startY + (dy * step) / steps);
    }
    await page.mouse.up();
  } finally {
    if (options.alt) await page.keyboard.up('Alt');
  }
}

export async function openAreaMenu(
  page: Page,
  areaId: string,
  source: 'header' | 'area' = 'header',
): Promise<void> {
  const area = page.locator(`#screen .area[data-area-id="${areaId}"]`);
  await area.hover();
  if (source === 'header') {
    await area.locator('.area-header').click({ button: 'right' });
  } else {
    await area.locator('.area-header').click({ button: 'right' });
  }
  await expect(page.locator('.ui-menu')).toBeVisible();
}

export async function readLayout(page: Page): Promise<AppState | null> {
  const text = await page.evaluate(async () => {
    const host = (globalThis as unknown as { layoutHost: { load(name: string): Promise<string | null> } })
      .layoutHost;
    return host.load('layout.main');
  });
  if (!text) return null;
  try {
    return JSON.parse(text) as AppState;
  } catch {
    return null;
  }
}

export async function waitForLayout(
  page: Page,
  predicate: (layout: AppState) => boolean = () => true,
): Promise<AppState> {
  await expect
    .poll(async () => {
      const layout = await readLayout(page);
      return layout !== null && predicate(layout);
    })
    .toBe(true);
  const layout = await readLayout(page);
  if (layout === null) throw new Error('layout.main was not readable after waitForLayout');
  return layout;
}
