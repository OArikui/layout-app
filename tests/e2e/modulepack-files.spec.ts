import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { closeApp, launchApp, removeDataDir } from './helpers/index';

const FIXTURES = join(__dirname, '..', 'fixtures', 'modulepacks');

function installFixtures(dataDir: string): void {
  const packsDir = join(dataDir, 'modulepacks');
  mkdirSync(packsDir, { recursive: true });
  for (const id of ['acme.files', 'acme.limited']) {
    cpSync(join(FIXTURES, id), join(packsDir, id), { recursive: true });
  }
  writeFileSync(
    join(packsDir, 'modulepack.grants.json'),
    JSON.stringify(
      {
        version: 1,
        grants: {
          'acme.files': {
            permissions: ['files'],
            version: '1.0.0',
            grantedAt: '2027-01-01T00:00:00.000Z',
          },
          'acme.limited': {
            permissions: ['commands'],
            version: '1.0.0',
            grantedAt: '2027-01-01T00:00:00.000Z',
          },
        },
      },
      null,
      2,
    ),
    'utf8',
  );
}

/**
 * Replaces the native dialogs in main with a queue of chosen paths, so the
 * fixture pack's api.files calls resolve without a human picking files.
 */
async function stubDialogs(
  app: ElectronApplication,
  queues: { open: Array<string | null>; save: Array<string | null> },
): Promise<void> {
  await app.evaluate(({ dialog }, arg) => {
    const state = globalThis as unknown as Record<string, unknown>;
    state['__filesOpenQueue'] = [...arg.open];
    state['__filesSaveQueue'] = [...arg.save];
    const target = dialog as unknown as Record<string, unknown>;
    target['showOpenDialog'] = async () => {
      const queue = state['__filesOpenQueue'] as Array<string | null>;
      const chosen = queue.shift() ?? null;
      return chosen === null
        ? { canceled: true, filePaths: [] }
        : { canceled: false, filePaths: [chosen] };
    };
    target['showSaveDialog'] = async () => {
      const queue = state['__filesSaveQueue'] as Array<string | null>;
      const chosen = queue.shift() ?? null;
      return chosen === null ? { canceled: true } : { canceled: false, filePath: chosen };
    };
  }, queues);
}

async function selectModule(page: Page, areaId: string, title: string): Promise<void> {
  const trigger = page.locator(`#screen .area[data-area-id="${areaId}"] .editor-select`);
  await trigger.click();
  const popup = page.locator('.ui-dropdown-popup');
  await expect(popup).toBeVisible();
  await popup.getByRole('option', { name: title, exact: true }).click();
  await expect(popup).toHaveCount(0);
}

test('files open/read, save/write, protected path and missing permission (M3c-5)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-files-data-'));
  const workDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-files-work-'));
  installFixtures(dataDir);
  const inputPath = join(workDir, 'input.txt');
  writeFileSync(inputPath, 'hello from disk\n', 'utf8');
  const outputPath = join(workDir, 'out.txt');
  const protectedPath = join(dataDir, 'secret.txt');
  writeFileSync(protectedPath, 'secret\n', 'utf8');
  const launched = await launchApp({ dataDir });
  try {
    const { app, page } = launched;
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '2');
    const area = page.locator('#screen .area[data-area-id]').first();
    const areaId = await area.getAttribute('data-area-id');
    if (!areaId) throw new Error('area has no id');

    await selectModule(page, areaId, 'ファイルパネル');
    const frame = page.frameLocator(
      `#screen .area[data-area-id="${areaId}"] iframe.ed-modulepack-frame`,
    );
    await expect(frame.locator('#fixture-files-result')).toHaveText('ready');

    // (a) Open a temp file through the stubbed dialog and read it.
    await stubDialogs(app, { open: [inputPath], save: [] });
    await frame.locator('#fixture-files-open').click();
    await expect(frame.locator('#fixture-files-result')).toHaveText(
      'open=name=input.txt text=hello from disk',
    );

    // (b) Save through the stubbed dialog and write; check the file.
    await stubDialogs(app, { open: [], save: [outputPath] });
    await frame.locator('#fixture-files-save').click();
    await expect(frame.locator('#fixture-files-result')).toHaveText('save=name=out.txt');
    expect(readFileSync(outputPath, 'utf8')).toBe('written by fixture\n');

    // (c) Choosing a file inside the data directory is path-denied.
    await stubDialogs(app, { open: [protectedPath], save: [] });
    await frame.locator('#fixture-files-open').click();
    await expect(frame.locator('#fixture-files-result')).toHaveText(
      'open=error code=path-denied',
    );

    // (d) A pack without the files permission is denied by the bridge.
    await selectModule(page, areaId, '制限パネル');
    const limitedFrame = page.frameLocator(
      `#screen .area[data-area-id="${areaId}"] iframe.ed-modulepack-frame`,
    );
    await expect(limitedFrame.locator('#fixture-files-result')).toHaveText(
      'files=denied code=permission-denied',
    );
  } finally {
    await closeApp(launched.app);
    removeDataDir(dataDir);
    removeDataDir(workDir);
  }
});
