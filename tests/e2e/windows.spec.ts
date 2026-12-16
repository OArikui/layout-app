import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';

// Each scenario launches the app twice (quit, then restart).
test.setTimeout(120_000);

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  env['LAYOUTAPP_E2E'] = '1';
  return env;
}

function launch(dataDir: string): Promise<ElectronApplication> {
  return electron.launch({ args: ['.'], env: { ...childEnv(), LAYOUTAPP_DATA: dataDir } });
}

async function waitForExit(app: ElectronApplication): Promise<void> {
  const proc: ChildProcess = app.process();
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    proc.once('exit', () => resolve());
  });
}

/** Window order from getAllWindows() is not guaranteed, so select by title. */
async function closeWindowByTitle(app: ElectronApplication, title: string): Promise<void> {
  await app.evaluate(({ BrowserWindow }, wanted: string) => {
    const target = BrowserWindow.getAllWindows().find((window) => window.getTitle() === wanted);
    // Defer the close so the evaluate call returns before the connection goes away.
    if (target) setTimeout(() => target.close(), 0);
  }, title);
}

async function prepareWindow(page: Page, bare = false): Promise<void> {
  await page.waitForLoadState('domcontentloaded');
  // Wait for boot: the onBeforeQuit save handler and the restore loop are registered here.
  await expect(page.locator('#screen [data-area-id]').first()).toBeVisible();
  if (bare) return;
  await page.evaluate(async () => {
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
}

async function extraWindow(app: ElectronApplication, main: Page): Promise<Page> {
  await expect.poll(() => app.windows().length).toBe(2);
  const other = app.windows().find((window) => window !== main);
  if (!other) throw new Error('extra window did not open');
  await expect(other.locator('#screen [data-area-id]').first()).toBeVisible();
  return other;
}

async function listWindowLabels(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const host = (
      globalThis as unknown as {
        layoutHost: { listWindows(): Promise<string[]> };
      }
    ).layoutHost;
    return host.listWindows();
  });
}

test('duplicate -> quit -> restart restores the extra window', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-windows-e2e-'));
  try {
    const first = await launch(dataDir);
    try {
      const main = await first.firstWindow();
      await prepareWindow(main);
      await extraWindow(first, main);

      // Closing the main window starts the save-and-quit flow for every window.
      await closeWindowByTitle(first, 'Layout App');
      await waitForExit(first);
    } finally {
      await first.close().catch(() => undefined);
    }

    const second = await launch(dataDir);
    try {
      const main = await second.firstWindow();
      await prepareWindow(main, true);
      await expect.poll(() => second.windows().length).toBe(2);
      expect(await listWindowLabels(main)).toEqual(['win-test1']);
    } finally {
      await second.close();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('closing an extra window on its own discards its layout', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-windows-e2e-'));
  try {
    const first = await launch(dataDir);
    try {
      const main = await first.firstWindow();
      await prepareWindow(main);
      await extraWindow(first, main);

      await closeWindowByTitle(first, 'Layout App - win-test1');
      await expect.poll(() => first.windows().length).toBe(1);
      await expect.poll(() => listWindowLabels(main)).toEqual([]);
    } finally {
      await first.close();
    }

    const second = await launch(dataDir);
    try {
      const main = await second.firstWindow();
      await prepareWindow(main, true);
      expect(second.windows().length).toBe(1);
      expect(await listWindowLabels(main)).toEqual([]);
    } finally {
      await second.close();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('Ctrl+Alt+N duplicates area state into a new window; original remains; extra restores after relaunch', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-duplicate-window-e2e-'));
  let app: ElectronApplication | undefined;
  try {
    app = await launch(dataDir);
    const main = await app.firstWindow();
    await prepareWindow(main, true);

    const original = main.locator('#screen .area[data-area-id]').first();
    const originalId = await original.getAttribute('data-area-id');
    if (!originalId) throw new Error('original area id missing');
    const originalCount = await main.locator('#screen .area[data-area-id]').count();
    await original.hover();
    await main.keyboard.press('Shift+F1'); // note editor
    const note = original.locator('.ed-note');
    await expect(note).toBeVisible();
    await note.fill('duplicated area state');
    await note.blur();
    await original.hover();

    await main.keyboard.press('Control+Alt+n');
    const extra = await extraWindow(app, main);
    await expect(extra.locator('#screen .area[data-area-id]')).toHaveCount(1);
    await expect(extra.locator('.ed-note')).toHaveValue('duplicated area state');
    const extraAreaId = await extra.locator('#screen .area[data-area-id]').first().getAttribute('data-area-id');
    expect(extraAreaId).toBeTruthy();
    expect(extraAreaId).not.toBe(originalId);

    // Original area + editor/state remain in place; no area was moved out of main.
    await expect(main.locator('#screen .area[data-area-id]')).toHaveCount(originalCount);
    await expect(original.locator('.ed-note')).toHaveValue('duplicated area state');

    // Normal main-window quit saves main + extra; restart restores the extra window + state.
    await closeWindowByTitle(app, 'Layout App');
    await waitForExit(app);
    await app.close().catch(() => undefined);
    app = undefined;

    app = await launch(dataDir);
    const restartedMain = await app.firstWindow();
    await prepareWindow(restartedMain, true);
    await expect.poll(() => app?.windows().length ?? 0).toBe(2);
    const restartedExtra = app.windows().find((window) => window !== restartedMain);
    if (!restartedExtra) throw new Error('extra window did not restore after relaunch');
    await expect(restartedExtra.locator('#screen .area[data-area-id]')).toHaveCount(1);
    await expect(restartedExtra.locator('.ed-note')).toHaveValue('duplicated area state');
    expect(await listWindowLabels(restartedMain)).toHaveLength(1);
  } finally {
    await app?.close().catch(() => undefined);
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('closing the main window saves a changed layout', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-windows-e2e-'));
  try {
    const first = await launch(dataDir);
    try {
      const main = await first.firstWindow();
      await prepareWindow(main, true);

      // A real layout change: hide the header of the hovered area.
      await main.locator('#screen [data-area-id]').first().hover();
      await main.keyboard.press('Control+Alt+h');

      await closeWindowByTitle(first, 'Layout App');
      await waitForExit(first);
    } finally {
      await first.close().catch(() => undefined);
    }

    const second = await launch(dataDir);
    try {
      const main = await second.firstWindow();
      await prepareWindow(main, true);
      const saved = await main.evaluate(async () => {
        const host = (
          globalThis as unknown as {
            layoutHost: { load(name: string): Promise<string | null> };
          }
        ).layoutHost;
        return host.load('layout.main');
      });
      expect(saved).toContain('"header":"hidden"');
    } finally {
      await second.close();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
});
