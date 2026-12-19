import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { readLayout } from './helpers';

// Every scenario hides/recreates windows or relaunches the app.
test.setTimeout(120_000);

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  env['LAYOUTAPP_E2E'] = '1';
  return env;
}

function launch(dataDir: string, env: Record<string, string> = {}): Promise<ElectronApplication> {
  return electron.launch({
    args: ['.'],
    env: { ...childEnv(), LAYOUTAPP_DATA: dataDir, ...env },
  });
}

async function quit(app: ElectronApplication): Promise<void> {
  const proc = app.process();
  await app.evaluate(({ app: electronApp }) => {
    electronApp.quit();
  }).catch(() => undefined);
  if (proc.exitCode === null && proc.signalCode === null) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 5000);
      proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  await app.close().catch(() => undefined);
}

async function hideWindowByTitle(app: ElectronApplication, title: string): Promise<void> {
  await app.evaluate(({ BrowserWindow }, wanted: string) => {
    const target = BrowserWindow.getAllWindows().find((window) => window.getTitle() === wanted);
    // `close()` is turned into a tray hide by the closeToTray policy; defer it so
    // the evaluate call returns before the window goes away.
    if (target) setTimeout(() => target.close(), 0);
  }, title);
}

async function hideEveryWindow(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) window.hide();
  });
}

/**
 * Playwright's Electron harness maximizes the first shown window on some Windows
 * displays. `getNormalBounds()` still reports the restored rectangle, so geometry
 * assertions use it (and allow the frame's 2 px height adjustment).
 */
async function windowBounds(
  app: ElectronApplication,
  title: string,
): Promise<{ x: number; y: number; width: number; height: number } | null> {
  return app.evaluate(({ BrowserWindow }, wanted: string) => {
    const target = BrowserWindow.getAllWindows().find((window) => window.getTitle() === wanted);
    return target ? target.getNormalBounds() : null;
  }, title);
}

function expectBoundsClose(
  actual: { x: number; y: number; width: number; height: number } | null,
  wanted: { x: number; y: number; width: number; height: number },
): void {
  expect(actual).not.toBeNull();
  if (!actual) return;
  expect(actual.x).toBe(wanted.x);
  expect(actual.y).toBe(wanted.y);
  expect(Math.abs(actual.width - wanted.width)).toBeLessThanOrEqual(4);
  expect(Math.abs(actual.height - wanted.height)).toBeLessThanOrEqual(4);
}

async function windowState(
  app: ElectronApplication,
  title: string,
): Promise<{
  bounds: { x: number; y: number; width: number; height: number };
  maximized: boolean;
} | null> {
  return app.evaluate(({ BrowserWindow }, wanted: string) => {
    const target = BrowserWindow.getAllWindows().find((window) => window.getTitle() === wanted);
    return target
      ? { bounds: target.getNormalBounds(), maximized: target.isMaximized() }
      : null;
  }, title);
}

async function listWindowLabels(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const host = (
      globalThis as unknown as { layoutHost: { listWindows(): Promise<string[]> } }
    ).layoutHost;
    return host.listWindows();
  });
}

function readSettings(dataDir: string): { app?: Record<string, unknown> } {
  return JSON.parse(readFileSync(join(dataDir, 'settings', 'settings.json'), 'utf8')) as {
    app?: Record<string, unknown>;
  };
}

test('release when hidden destroys the windows; Show restores layout, bounds and extras', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-resources-e2e-'));
  let app: ElectronApplication | undefined;
  try {
    app = await launch(dataDir, {
      // Hide instead of quit (T15 env), and release quickly (E2E-only override).
      LAYOUTAPP_TRAY: '1',
      LAYOUTAPP_RELEASE_MS: '1500',
    });
    const main = await app.firstWindow();
    await main.waitForLoadState('domcontentloaded');
    await expect(main.locator('#screen [data-area-id]').first()).toBeVisible();

    // One extra window whose layout must survive the release.
    await main.evaluate(async () => {
      const host = (
        globalThis as unknown as {
          layoutHost: {
            save(name: string, text: string): Promise<void>;
            openWindow(label: string, title: string): Promise<void>;
          };
        }
      ).layoutHost;
      await host.save('layout.win-test1', '{}');
      await host.openWindow('win-test1', 'Layout App - win-test1');
    });
    await expect.poll(() => app?.windows().length ?? 0).toBe(2);

    // A real layout change, so the restored window proves the flush reached disk.
    await main.locator('#screen [data-area-id]').first().hover();
    await main.keyboard.press('Control+Alt+h');

    // Close-to-tray hides the main window; hide the extra one as well: release only
    // happens when every window is hidden.
    await hideWindowByTitle(app, 'Layout App');
    await hideEveryWindow(app);
    // Record the rectangle that release has to persist. (Playwright's harness
    // maximizes the first window on this display, so the value is not fixed.)
    const beforeRelease = await windowState(app, 'Layout App');
    expect(beforeRelease).not.toBeNull();
    await expect.poll(() => app?.windows().length ?? 0, { timeout: 20_000 }).toBe(0);
    expect(
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
    ).toBe(0);

    // The flush ran before destruction: layout and geometry are on disk.
    const savedLayout = readFileSync(join(dataDir, 'layouts', 'layout.main.json'), 'utf8');
    expect(savedLayout).toContain('"header":"hidden"');
    const savedGeometry = JSON.parse(
      readFileSync(join(dataDir, 'layouts', 'window.main.json'), 'utf8'),
    ) as { bounds: NonNullable<typeof beforeRelease>['bounds']; maximized: boolean };
    expect(savedGeometry.bounds).toEqual(beforeRelease?.bounds);
    expect(savedGeometry.maximized).toBe(beforeRelease?.maximized);

    // Show (tray click / second instance / activate) recreates the windows.
    await app.evaluate(({ app: electronApp }) => {
      electronApp.emit('activate');
    });
    await expect.poll(() => app?.windows().length ?? 0, { timeout: 20_000 }).toBe(2);

    const shownMain = app.windows()[0];
    if (!shownMain) throw new Error('Show did not recreate the main window');
    await expect(shownMain.locator('#screen [data-area-id]').first()).toBeVisible();
    if (beforeRelease) expectBoundsClose(await windowBounds(app, 'Layout App'), beforeRelease.bounds);
    expect(await listWindowLabels(shownMain)).toEqual(['win-test1']);
    const restored = await readLayout(shownMain);
    expect(JSON.stringify(restored)).toContain('"header":"hidden"');
  } finally {
    if (app) await quit(app);
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('hidden windows are never released when no tray can restore them', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-resources-notray-e2e-'));
  let app: ElectronApplication | undefined;
  try {
    app = await launch(dataDir, { LAYOUTAPP_TRAY: '0', LAYOUTAPP_RELEASE_MS: '100' });
    const main = await app.firstWindow();
    await main.waitForLoadState('domcontentloaded');
    await expect(main.locator('#screen [data-area-id]').first()).toBeVisible();

    await hideEveryWindow(app);
    await main.waitForTimeout(1500);
    expect(app.windows().length).toBe(1);
    expect(
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
    ).toBe(1);
  } finally {
    if (app) await quit(app);
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('window geometry persists across a relaunch', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-geometry-e2e-'));
  let app: ElectronApplication | undefined;
  const wanted = { x: 140, y: 110, width: 900, height: 620 };
  try {
    app = await launch(dataDir);
    const running = app;
    const main = await app.firstWindow();
    await main.waitForLoadState('domcontentloaded');
    await expect(main.locator('#screen [data-area-id]').first()).toBeVisible();

    await app.evaluate(({ BrowserWindow }, bounds) => {
      const target = BrowserWindow.getAllWindows().find(
        (window) => window.getTitle() === 'Layout App',
      );
      // A default-sized window is maximized on a display narrower than 1280 px.
      target?.unmaximize();
      target?.setBounds(bounds);
    }, wanted);
    await expect.poll(() => windowBounds(running, 'Layout App')).toEqual(wanted);
    // Move/resize saves are debounced.
    await main.waitForTimeout(800);
    await quit(app);
    app = undefined;

    const saved = JSON.parse(
      readFileSync(join(dataDir, 'layouts', 'window.main.json'), 'utf8'),
    ) as { version: number; bounds: typeof wanted };
    expect(saved.version).toBe(1);
    expect(saved.bounds).toEqual(wanted);

    app = await launch(dataDir);
    const restarted = await app.firstWindow();
    await restarted.waitForLoadState('domcontentloaded');
    await expect(restarted.locator('#screen [data-area-id]').first()).toBeVisible();
    expectBoundsClose(await windowBounds(app, 'Layout App'), wanted);
  } finally {
    if (app) await quit(app);
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('Resources: monitor rows and preset expansion to individual settings', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-resources-settings-e2e-'));
  let app: ElectronApplication | undefined;
  try {
    app = await launch(dataDir);
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await expect(page.locator('#screen [data-area-id]').first()).toBeVisible();

    const gear = page.getByRole('button', { name: /設定|Settings/ }).first();
    await gear.focus();
    await page.keyboard.press('Control+,');
    const dialog = page.locator('[data-settings-dialog]');
    await expect(dialog).toBeVisible();
    await dialog.locator('[data-category-id="resources"]').click();

    // Monitor: at least the browser process row and a total row, polled from main.
    const monitor = dialog.locator('.resources-monitor');
    await expect(monitor).toBeVisible();
    await expect(monitor.locator('.resources-row--total')).toBeVisible();
    await expect(monitor.locator('.resources-row--total .resources-value').first()).toHaveText(
      /\d+\.\d MB/,
    );
    await expect(monitor.locator('.resources-row[data-process-type]').first()).toBeVisible();
    await expect(monitor.locator('.resources-released')).toBeHidden();

    // Choosing the Saver preset expands to every individual option.
    const modeRow = dialog.locator('[data-setting-key="resources.mode"]');
    await expect(modeRow.locator('.ui-dropdown-trigger')).toHaveText('バランス');
    await modeRow.locator('.ui-dropdown-trigger').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.ui-dropdown-popup')).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(modeRow.locator('.ui-dropdown-trigger')).toHaveText('節約');

    await expect(
      dialog
        .locator('[data-setting-key="resources.releaseWhenHidden"] .ui-dropdown-trigger'),
    ).toHaveText('1 分');
    await expect(
      dialog.locator('[data-setting-key="resources.hardwareAcceleration"] [role="switch"]'),
    ).toHaveAttribute('aria-checked', 'false');
    await expect(
      dialog
        .locator('[data-setting-key="resources.hardwareAcceleration"]')
        .locator('.settings-badge--restart'),
    ).toBeVisible();

    // Editing one option switches the mode to Custom; rows update live.
    await dialog
      .locator('[data-setting-key="resources.hardwareAcceleration"] [role="switch"]')
      .click();
    await expect(modeRow.locator('.ui-dropdown-trigger')).toHaveText('カスタム');
    await expect(
      dialog.locator('[data-setting-key="resources.hardwareAcceleration"] [role="switch"]'),
    ).toHaveAttribute('aria-checked', 'true');

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    // App settings are saved with a 300 ms debounce; wait for the write to land
    // (quit can otherwise terminate a save that is still scheduled).
    await expect
      .poll(
        () => {
          try {
            return readSettings(dataDir).app?.['resources.mode'];
          } catch {
            return undefined;
          }
        },
        { timeout: 10_000 },
      )
      .toBe('custom');
    await quit(app);
    app = undefined;

    const saved = readSettings(dataDir);
    expect(saved.app?.['resources.mode']).toBe('custom');
    expect(saved.app?.['resources.releaseWhenHidden']).toBe('1min');
    // The free-standing edit wins over the preset value.
    expect(saved.app?.['resources.hardwareAcceleration']).toBe(true);
    expect(saved.app?.['resources.lowerPriorityWhenHidden']).toBe(true);
    expect(saved.app?.['resources.backgroundEditors']).toBe('pause');
    expect(saved.app?.['resources.trimMemoryWhenHidden']).toBe(true);
  } finally {
    if (app) await quit(app);
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
});
