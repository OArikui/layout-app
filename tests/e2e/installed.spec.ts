import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';

// Smoke test for an installed build created by the NSIS installer with /DATADIR=.
// Normal E2E runs leave the variables unset and skip this file. The package CI job
// installs silently, then runs this with the install and data folders it chose.
const installedExe = process.env.INSTALLED_EXE;
const installedDataDir = process.env.INSTALLED_DATA_DIR;

test.skip(!installedExe || !installedDataDir, 'set INSTALLED_EXE and INSTALLED_DATA_DIR');

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  // The installer must have written location.json; do not let the test environment
  // silently override the data folder.
  delete env.LAYOUTAPP_DATA;
  delete env.PORTABLE_EXECUTABLE_DIR;
  env['LAYOUTAPP_E2E'] = '1';
  return env;
}

test('installed app uses the /DATADIR folder written by the installer', async () => {
  if (!installedExe || !installedDataDir) return;
  test.setTimeout(120_000);

  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({ executablePath: installedExe, env: childEnv() });
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await expect(page.locator('#screen .area[data-area-id]').first()).toBeVisible();

    const expected = resolve(installedDataDir);
    const info = await page.evaluate(async () => {
      const host = (
        globalThis as unknown as {
          layoutHost: {
            dataPath(): Promise<string>;
            storageInfo(): Promise<{ base: string; locationPath: string }>;
            save(name: string, text: string): Promise<void>;
          };
        }
      ).layoutHost;
      return { dataPath: await host.dataPath(), info: await host.storageInfo() };
    });
    expect(info.dataPath).toBe(expected);
    expect(info.info.base).toBe(expected);

    // The installer writes UTF-16LE with a BOM; the app writes UTF-8.
    const bootstrap = info.info.locationPath;
    expect(existsSync(bootstrap)).toBe(true);
    const bytes = readFileSync(bootstrap);
    const text =
      bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe
        ? bytes.subarray(2).toString('utf16le')
        : bytes.toString('utf8');
    const parsed = JSON.parse(text) as { base?: string };
    expect(parsed.base ? resolve(parsed.base) : null).toBe(expected);

    await page.evaluate(async () => {
      const host = (
        globalThis as unknown as {
          layoutHost: { save(name: string, text: string): Promise<void> };
        }
      ).layoutHost;
      await host.save('layout.e2e-installed', '{"version":1}');
      await host.save('preset.e2e-installed', '{"version":1}');
    });
    expect(existsSync(join(expected, 'layouts', 'layout.e2e-installed.json'))).toBe(true);
    expect(existsSync(join(expected, 'presets', 'preset.e2e-installed.json'))).toBe(true);

    await app.close();
    app = undefined;
  } finally {
    await app?.close();
  }
});
