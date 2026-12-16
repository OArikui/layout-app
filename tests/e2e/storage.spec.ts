import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';

// Storage changes require a relaunch, so these scenarios are slower than the default timeout.
test.setTimeout(120_000);

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  env['LAYOUTAPP_E2E'] = '1';
  return env;
}

interface StorageHost {
  dataPath(): Promise<string>;
  storageInfo(): Promise<{
    base: string;
    categories: Record<string, { path: string; source: string }>;
    restartRequired: boolean;
  }>;
  load(name: string): Promise<string | null>;
  save(name: string, text: string): Promise<void>;
}

function launch(env: Record<string, string>): Promise<ElectronApplication> {
  return electron.launch({
    args: ['.'],
    env: { ...childEnv(), LAYOUTAPP_DATA: '', ...env },
  });
}

test('location.json relocates the base and a category before startup', async () => {
  const root = mkdtempSync(join(tmpdir(), 'layout-app-storage-e2e-'));
  const portable = join(root, 'portable');
  const base = join(root, 'custom-base');
  const presets = join(root, 'custom-presets');
  mkdirSync(join(portable, 'data'), { recursive: true });
  writeFileSync(
    join(portable, 'data', 'location.json'),
    JSON.stringify({ version: 1, base, overrides: { presets } }),
    'utf8',
  );

  let app: ElectronApplication | undefined;
  try {
    app = await launch({ PORTABLE_EXECUTABLE_DIR: portable });
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await expect(page.locator('#screen [data-area-id]').first()).toBeVisible();

    const info = await page.evaluate(async () => {
      const host = (globalThis as unknown as { layoutHost: StorageHost }).layoutHost;
      return {
        dataPath: await host.dataPath(),
        info: await host.storageInfo(),
      };
    });
    expect(info.dataPath).toBe(base);
    expect(info.info.base).toBe(base);
    expect(info.info.categories.presets?.path).toBe(presets);

    await page.evaluate(async () => {
      const host = (globalThis as unknown as { layoutHost: StorageHost }).layoutHost;
      await host.save('preset.e2e-storage', '{"version":1}');
      await host.save('layout.e2e-storage', '{"version":1}');
    });

    await app.close();
    app = undefined;

    expect(readFileSync(join(presets, 'preset.e2e-storage.json'), 'utf8')).toBe('{"version":1}');
    expect(readFileSync(join(base, 'layouts', 'layout.e2e-storage.json'), 'utf8')).toBe(
      '{"version":1}',
    );
  } finally {
    await app?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('change a category in Settings, move the data, relaunch and load it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'layout-app-storage-e2e-'));
  const portable = join(root, 'portable');
  const base = join(root, 'base');
  const moved = join(root, 'moved-presets');
  mkdirSync(join(portable, 'data'), { recursive: true });
  mkdirSync(join(base, 'presets'), { recursive: true });
  writeFileSync(join(portable, 'data', 'location.json'), JSON.stringify({ version: 1, base }), 'utf8');
  writeFileSync(join(base, 'presets', 'preset.keep.json'), '{"version":1}', 'utf8');

  const env = { PORTABLE_EXECUTABLE_DIR: portable };
  let app: ElectronApplication | undefined;
  try {
    app = await launch(env);
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await expect(page.locator('#screen [data-area-id]').first()).toBeVisible();

    await page.getByRole('button', { name: /設定|Settings/ }).click();
    const dialog = page.locator('[data-settings-dialog]');
    await expect(dialog).toBeVisible();
    await dialog.locator('[data-category-id="storage"]').click();

    const presetInput = page.locator('[data-storage-category="presets"] input');
    await presetInput.fill(moved);
    await page.getByRole('button', { name: /^適用$|^Apply$/ }).click();
    await page.getByRole('button', { name: /^移動$|^Move$/ }).click();
    await expect(page.locator('.dlg-msg')).toContainText(/更新しました|updated/);

    await expect
      .poll(() => {
        if (!existsSync(join(portable, 'data', 'location.json'))) return false;
        const parsed = JSON.parse(
          readFileSync(join(portable, 'data', 'location.json'), 'utf8'),
        ) as { overrides?: Record<string, string> };
        return parsed.overrides?.presets;
      })
      .toBe(moved);
    expect(existsSync(join(moved, 'preset.keep.json'))).toBe(true);
    expect(existsSync(join(base, 'presets', 'preset.keep.json'))).toBe(false);

    await app.close();
    app = undefined;

    app = await launch(env);
    const restarted = await app.firstWindow();
    await restarted.waitForLoadState('domcontentloaded');
    await expect(restarted.locator('#screen [data-area-id]').first()).toBeVisible();
    const loaded = await restarted.evaluate(async () => {
      const host = (globalThis as unknown as { layoutHost: StorageHost }).layoutHost;
      return {
        text: await host.load('preset.keep'),
        path: (await host.storageInfo()).categories.presets?.path,
      };
    });
    expect(loaded.text).toBe('{"version":1}');
    expect(loaded.path).toBe(moved);
  } finally {
    await app?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
