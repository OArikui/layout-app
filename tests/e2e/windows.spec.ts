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
