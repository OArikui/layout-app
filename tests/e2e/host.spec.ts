import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';

// This test launches the app twice (save, then restart), which is slower than the
// default 30 s on Windows CI.
test.setTimeout(120_000);

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  return env;
}

test('window.layoutHost saves data that survives an app restart', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-host-e2e-'));
  const launch = (): ReturnType<typeof electron.launch> =>
    electron.launch({ args: ['.'], env: { ...childEnv(), LAYOUTAPP_DATA: dataDir } });

  try {
    const first = await launch();
    try {
      const page = await first.firstWindow();
      await page.waitForLoadState('domcontentloaded');

      const dataPath = await page.evaluate(async () => {
        const host = (
          globalThis as unknown as { layoutHost: { dataPath(): Promise<string> } }
        ).layoutHost;
        return host.dataPath();
      });
      expect(dataPath).toBe(dataDir);

      await page.evaluate(async () => {
        const host = (
          globalThis as unknown as {
            layoutHost: { save(name: string, text: string): Promise<void> };
          }
        ).layoutHost;
        await host.save('e2e.host', 'hello from e2e');
      });

      const names = await page.evaluate(async () => {
        const host = (
          globalThis as unknown as { layoutHost: { list(prefix: string): Promise<string[]> } }
        ).layoutHost;
        return host.list('e2e.');
      });
      expect(names).toEqual(['e2e.host']);

      // T06 owns windows; until then the main process must answer with a clear error.
      const windowError = await page.evaluate(async () => {
        const host = (
          globalThis as unknown as {
            layoutHost: { openWindow(label: string, title: string): Promise<void> };
          }
        ).layoutHost;
        try {
          await host.openWindow('win-1', 'Layout App - win-1');
          return 'resolved';
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      });
      expect(windowError).toContain('T06');
    } finally {
      await first.close();
    }

    expect(readFileSync(join(dataDir, 'e2e.host.json'), 'utf8')).toBe('hello from e2e');

    const second = await launch();
    try {
      const page = await second.firstWindow();
      await page.waitForLoadState('domcontentloaded');

      const loaded = await page.evaluate(async () => {
        const host = (
          globalThis as unknown as { layoutHost: { load(name: string): Promise<string | null> } }
        ).layoutHost;
        return host.load('e2e.host');
      });
      expect(loaded).toBe('hello from e2e');
    } finally {
      await second.close();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
});
