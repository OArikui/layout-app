import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';

test.setTimeout(120_000);

const require = createRequire(join(process.cwd(), 'package.json'));
const electronPath = require('electron') as string;

interface E2EHooks {
  trayAvailable(): boolean;
  hideToTray(): void;
  showAll(): void;
  firstHideCount(): number;
  closeToTray(): boolean;
}

function baseEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  delete env.LAYOUTAPP_DATA;
  delete env.LAYOUTAPP_E2E;
  delete env.LAYOUTAPP_TRAY;
  return { ...env, ...extra };
}

async function launch(
  dataDir: string,
  extra: Record<string, string> = {},
): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.'],
    env: baseEnv({ LAYOUTAPP_DATA: dataDir, ...extra }),
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await expect(page.locator('#screen [data-area-id]').first()).toBeVisible();
  return { app, page };
}

async function mainWindowState(
  app: ElectronApplication,
): Promise<{ count: number; visible: boolean }> {
  return app.evaluate(({ BrowserWindow }) => {
    const all = BrowserWindow.getAllWindows();
    const main = all.find((window) => window.getTitle() === 'Layout App') ?? all[0];
    return { count: all.length, visible: main?.isVisible() ?? false };
  });
}

function closeMainWindow(app: ElectronApplication): Promise<void> {
  return app.evaluate(({ BrowserWindow }) => {
    const target =
      BrowserWindow.getAllWindows().find((window) => window.getTitle() === 'Layout App') ??
      BrowserWindow.getAllWindows()[0];
    // Defer so the evaluate call returns before a quitting window disappears.
    if (target) setTimeout(() => target.close(), 0);
  });
}

function waitForExit(app: ElectronApplication, timeoutMs = 15_000): Promise<void> {
  const proc = app.process();
  if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('app did not exit in time')), timeoutMs);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function callHook(app: ElectronApplication, method: keyof E2EHooks): Promise<unknown> {
  return app.evaluate((_electron, name) => {
    const hooks = (
      globalThis as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>
    )['__layoutAppE2E'];
    if (!hooks) throw new Error('E2E tray hooks are not available');
    return hooks[name]?.();
  }, method);
}

function runSecondInstance(env: Record<string, string>): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(electronPath, ['.'], {
      cwd: process.cwd(),
      env,
      stdio: 'ignore',
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('second instance did not exit'));
    }, 15_000);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

test('close-to-tray defaults to true; closing hides (not visible) and Ctrl+Q quits', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-tray-default-'));
  let app: ElectronApplication | undefined;
  try {
    const launched = await launch(dataDir);
    app = launched.app;
    const { page } = launched;

    await closeMainWindow(app);
    await expect.poll(() => mainWindowState(app as ElectronApplication)).toEqual({
      count: 1,
      visible: false,
    });
    expect(app.process().exitCode).toBeNull();

    // Hidden window is still alive; Ctrl+Q quits even while hidden.
    await page.evaluate(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: 'KeyQ',
          key: 'q',
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await waitForExit(app);
  } finally {
    await app?.close().catch(() => undefined);
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('settings General exposes close-to-tray (on by default) and turning it off makes close quit', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-tray-setting-'));
  let app: ElectronApplication | undefined;
  try {
    const launched = await launch(dataDir);
    app = launched.app;
    const { page } = launched;

    const gear = page.getByRole('button', { name: /設定|Settings/ }).first();
    await gear.focus();
    await page.keyboard.press('Control+,');
    const dialog = page.locator('[data-settings-dialog]');
    await expect(dialog).toBeVisible();
    const row = dialog.locator('[data-setting-key="closeToTray"]');
    const toggle = row.locator('[role="switch"]');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    await expect
      .poll(() => {
        try {
          const saved = JSON.parse(
            readFileSync(join(dataDir, 'settings', 'settings.json'), 'utf8'),
          ) as { app?: { closeToTray?: boolean } };
          return saved.app?.closeToTray;
        } catch {
          return undefined;
        }
      })
      .toBe(false);

    await closeMainWindow(app);
    await waitForExit(app);
  } finally {
    await app?.close().catch(() => undefined);
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('stored closeToTray=false is honored on startup', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-tray-stored-'));
  let app: ElectronApplication | undefined;
  try {
    mkdirSync(join(dataDir, 'settings'), { recursive: true });
    writeFileSync(
      join(dataDir, 'settings', 'settings.json'),
      JSON.stringify({ version: 1, app: { closeToTray: false }, editors: {} }),
    );
    const launched = await launch(dataDir);
    app = launched.app;
    await closeMainWindow(app);
    await waitForExit(app);
  } finally {
    await app?.close().catch(() => undefined);
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('tray hide/show uses isVisible=false and shows the first-hide notice only once', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-tray-hooks-'));
  let app: ElectronApplication | undefined;
  try {
    const launched = await launch(dataDir, { LAYOUTAPP_E2E: '1', LAYOUTAPP_TRAY: '1' });
    app = launched.app;

    expect(await callHook(app, 'trayAvailable')).toBe(true);
    expect(await callHook(app, 'closeToTray')).toBe(true);
    expect(await callHook(app, 'firstHideCount')).toBe(0);
    await expect.poll(() => mainWindowState(app as ElectronApplication)).toEqual({
      count: 1,
      visible: true,
    });

    await callHook(app, 'hideToTray');
    await expect.poll(() => mainWindowState(app as ElectronApplication)).toEqual({
      count: 1,
      visible: false,
    });
    expect(await callHook(app, 'firstHideCount')).toBe(1);

    await callHook(app, 'hideToTray');
    expect(await callHook(app, 'firstHideCount')).toBe(1);

    await callHook(app, 'showAll');
    await expect.poll(() => mainWindowState(app as ElectronApplication)).toEqual({
      count: 1,
      visible: true,
    });

    await closeMainWindow(app);
    await expect.poll(() => mainWindowState(app as ElectronApplication)).toEqual({
      count: 1,
      visible: false,
    });
    expect(await callHook(app, 'firstHideCount')).toBe(1);

    await callHook(app, 'showAll');
    await expect.poll(() => mainWindowState(app as ElectronApplication)).toEqual({
      count: 1,
      visible: true,
    });
  } finally {
    await app?.close().catch(() => undefined);
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('LAYOUTAPP_TRAY=0 disables the tray and keeps close-to-quit', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-tray-off-'));
  let app: ElectronApplication | undefined;
  try {
    const launched = await launch(dataDir, { LAYOUTAPP_E2E: '1', LAYOUTAPP_TRAY: '0' });
    app = launched.app;
    expect(await callHook(app, 'trayAvailable')).toBe(false);
    expect(await callHook(app, 'closeToTray')).toBe(false);
    await closeMainWindow(app);
    await waitForExit(app);
  } finally {
    await app?.close().catch(() => undefined);
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('single instance: a second launch exits and restores the hidden main window', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-tray-single-'));
  let app: ElectronApplication | undefined;
  try {
    const launched = await launch(dataDir);
    app = launched.app;

    await closeMainWindow(app);
    await expect.poll(() => mainWindowState(app as ElectronApplication)).toEqual({
      count: 1,
      visible: false,
    });

    const code = await runSecondInstance(baseEnv({ LAYOUTAPP_DATA: dataDir }));
    expect(code).toBe(0);
    await expect.poll(() => mainWindowState(app as ElectronApplication)).toEqual({
      count: 1,
      visible: true,
    });
    expect(app.windows().length).toBe(1);
  } finally {
    await app?.close().catch(() => undefined);
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
});
