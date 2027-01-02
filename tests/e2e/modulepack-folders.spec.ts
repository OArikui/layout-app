import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { closeApp, launchApp, removeDataDir } from './helpers/index';

const FIXTURES = join(__dirname, '..', 'fixtures', 'modulepacks');

function installFixtures(dataDir: string): void {
  const packsDir = join(dataDir, 'modulepacks');
  mkdirSync(packsDir, { recursive: true });
  for (const id of ['acme.folders', 'acme.limited']) {
    cpSync(join(FIXTURES, id), join(packsDir, id), { recursive: true });
  }
  writeFileSync(
    join(packsDir, 'modulepack.grants.json'),
    JSON.stringify(
      {
        version: 1,
        grants: {
          'acme.folders': {
            permissions: ['folders'],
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
 * Replaces the native open dialog in main with a queue of chosen paths,
 * so the fixture pack's api.folders.open resolves without a human
 * picking a folder. The real dialog itself is a manual-checklist item.
 */
async function stubOpenDialog(
  app: ElectronApplication,
  queue: Array<string | null>,
): Promise<void> {
  await app.evaluate(({ dialog }, arg) => {
    const state = globalThis as unknown as Record<string, unknown>;
    state['__foldersOpenQueue'] = [...arg];
    const target = dialog as unknown as Record<string, unknown>;
    target['showOpenDialog'] = async () => {
      const openQueue = state['__foldersOpenQueue'] as Array<string | null>;
      const chosen = openQueue.shift() ?? null;
      return chosen === null
        ? { canceled: true, filePaths: [] }
        : { canceled: false, filePaths: [chosen] };
    };
  }, queue);
}

/**
 * Replaces the native broad-folder confirmation (D10) in main with a
 * queue of answers: 0 = cancel (the default), 1 = allow.
 */
async function stubConfirmDialog(app: ElectronApplication, queue: number[]): Promise<void> {
  await app.evaluate(({ dialog }, arg) => {
    const state = globalThis as unknown as Record<string, unknown>;
    state['__foldersConfirmQueue'] = [...arg];
    const target = dialog as unknown as Record<string, unknown>;
    target['showMessageBox'] = async () => {
      const confirmQueue = state['__foldersConfirmQueue'] as number[];
      return { response: confirmQueue.shift() ?? 0, checkboxChecked: false };
    };
  }, queue);
}

async function selectModule(page: Page, areaId: string, title: string): Promise<void> {
  const trigger = page.locator(`#screen .area[data-area-id="${areaId}"] .editor-select`);
  await trigger.click();
  const popup = page.locator('.ui-dropdown-popup');
  await expect(popup).toBeVisible();
  await popup.getByRole('option', { name: title, exact: true }).click();
  await expect(popup).toHaveCount(0);
}

test('folders open/list/readText, broad-folder confirmation and missing permission (M4c/D10)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-folders-data-'));
  const workDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-folders-work-'));
  installFixtures(dataDir);
  writeFileSync(join(workDir, 'notes.txt'), 'hello from folder\n', 'utf8');
  mkdirSync(join(workDir, 'sub'));
  writeFileSync(join(workDir, 'sub', 'inner.txt'), 'inner\n', 'utf8');
  const launched = await launchApp({ dataDir });
  try {
    const { app, page } = launched;
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '2');
    const area = page.locator('#screen .area[data-area-id]').first();
    const areaId = await area.getAttribute('data-area-id');
    if (!areaId) throw new Error('area has no id');

    await selectModule(page, areaId, 'フォルダパネル');
    const frame = page.frameLocator(
      `#screen .area[data-area-id="${areaId}"] iframe.ed-modulepack-frame`,
    );
    await expect(frame.locator('#fixture-folders-result')).toHaveText('ready');

    // (a) Open a temp folder through the stubbed dialog, list and read.
    await stubOpenDialog(app, [workDir]);
    await frame.locator('#fixture-folders-open').click();
    await expect(frame.locator('#fixture-folders-result')).toHaveText(
      `open=name=${basename(workDir)} entries=notes.txt:file,sub:dir text=hello from folder`,
    );

    // (b) Choosing an ancestor of the data directory asks for broad
    // folder confirmation (D10); declining keeps it path-denied.
    await stubOpenDialog(app, [dirname(dataDir)]);
    await stubConfirmDialog(app, [0]);
    await frame.locator('#fixture-folders-open').click();
    await expect(frame.locator('#fixture-folders-result')).toHaveText(
      'open=error code=path-denied',
    );

    // (b2) Confirming allows the protected data directory itself: the
    // fixture lists it and reads notes.txt placed at its root.
    writeFileSync(join(dataDir, 'notes.txt'), 'inside data dir\n', 'utf8');
    await stubOpenDialog(app, [dataDir]);
    await stubConfirmDialog(app, [1]);
    await frame.locator('#fixture-folders-open').click();
    await expect(frame.locator('#fixture-folders-result')).toContainText(
      `open=name=${basename(dataDir)}`,
    );
    await expect(frame.locator('#fixture-folders-result')).toContainText('text=inside data dir');

    // (c) A pack without the folders permission is denied by the bridge.
    await selectModule(page, areaId, '制限パネル');
    const limitedFrame = page.frameLocator(
      `#screen .area[data-area-id="${areaId}"] iframe.ed-modulepack-frame`,
    );
    await expect(limitedFrame.locator('#fixture-folders-result')).toHaveText(
      'folders=denied code=permission-denied',
    );
  } finally {
    await closeApp(launched.app);
    removeDataDir(dataDir);
    removeDataDir(workDir);
  }
});
