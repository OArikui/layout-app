import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { closeApp, launchApp, removeDataDir } from './helpers/index';

const FIXTURES = join(__dirname, '..', 'fixtures', 'modulepacks');

/**
 * Replaces Electron safeStorage in main with a reversible fake cipher, so the
 * e2e does not depend on the host keyring (Linux CI may only have
 * basic_text). Main looks the methods up on the Electron object at call
 * time. `backend` selects the reported Linux storage backend.
 */
async function stubSafeStorage(
  app: ElectronApplication,
  backend = 'gnome_libsecret',
): Promise<void> {
  await app.evaluate(({ safeStorage }, arg) => {
    const target = safeStorage as unknown as Record<string, unknown>;
    target['isEncryptionAvailable'] = () => true;
    target['getSelectedStorageBackend'] = () => arg;
    target['encryptString'] = (value: string) =>
      Buffer.from(`cipher:${Buffer.from(value).toString('base64')}`);
    target['decryptString'] = (encrypted: Buffer) => {
      const text = Buffer.from(encrypted).toString('utf8');
      if (!text.startsWith('cipher:')) throw new Error('decrypt failed');
      return Buffer.from(text.slice('cipher:'.length), 'base64').toString('utf8');
    };
  }, backend);
}

test('secret is set, cleared, and deleted on consent revoke (M4a-1)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-secrets-'));
  const packsDir = join(dataDir, 'modulepacks');
  mkdirSync(packsDir, { recursive: true });
  cpSync(join(FIXTURES, 'acme.secrets'), join(packsDir, 'acme.secrets'), { recursive: true });
  const secretsFile = join(packsDir, 'modulepack.secrets.acme.secrets.json');

  const launched = await launchApp({ dataDir });
  const { app, page } = launched;
  try {
    await stubSafeStorage(app);
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '1');

    const gear = page.getByRole('button', { name: /設定|Settings/ }).first();
    await gear.focus();
    await page.keyboard.press('Control+,');
    const dialog = page.locator('[data-settings-dialog="true"]');
    await expect(dialog).toBeVisible();
    await dialog.locator('[data-category-id="modulepacks"]').click();
    const row = dialog.locator('.modulepack-item[data-modulepack-id="acme.secrets"]');
    await expect(row).toBeVisible();
    await expect(row).toContainText('シークレット');
    await expect(row).toContainText('APIキー');
    await expect(row).toContainText('api.example.com');
    // Before consent the input is disabled.
    const input = row.locator('[data-modulepack-secret-input="api_key"] input');
    await expect(input).toBeDisabled();

    await row.locator('[data-modulepack-consent-grant="acme.secrets"]').click();
    const confirm = page.locator('[data-modulepack-consent-confirm]');
    await expect(confirm).toBeVisible();
    await expect(confirm.locator('[data-consent-permission="secrets"]')).toContainText(
      'シークレットを保管し、宣言ホストへの通信にのみ使用（pack自身は値を読めません）',
    );
    await expect(confirm.locator('[data-consent-secret="api_key"]')).toContainText(
      'APIキー: api.example.com',
    );
    await confirm.locator('[data-consent-confirm-submit]').click();
    await expect(confirm).toHaveCount(0);

    // The grant records the declared secret next to the hosts.
    await expect
      .poll(() => {
        try {
          const grants = JSON.parse(
            readFileSync(join(packsDir, 'modulepack.grants.json'), 'utf8'),
          ) as { grants: Record<string, unknown> };
          return grants.grants['acme.secrets'];
        } catch {
          return undefined;
        }
      })
      .toEqual(
        expect.objectContaining({
          permissions: ['network', 'secrets'],
          hosts: ['api.example.com', 'other.example.com'],
          secrets: [{ id: 'api_key', hosts: ['api.example.com'] }],
        }),
      );

    const status = row.locator('[data-modulepack-secret-status="api_key"]');
    await expect(status).toContainText('未設定');
    await expect(input).toBeEnabled();
    await input.fill('sk-e2e-123');
    await row.locator('[data-modulepack-secret-save="api_key"]').click();
    await expect(status).toContainText('設定済み');
    await expect(input).toHaveValue('');
    expect(existsSync(secretsFile)).toBe(true);
    expect(readFileSync(secretsFile, 'utf8')).not.toContain('sk-e2e-123');

    await row.locator('[data-modulepack-secret-clear="api_key"]').click();
    await expect(status).toContainText('未設定');
    await expect.poll(() => existsSync(secretsFile)).toBe(false);

    // Set again, then revoke consent: the stored secret must be deleted.
    await input.fill('sk-e2e-456');
    await row.locator('[data-modulepack-secret-save="api_key"]').click();
    await expect(status).toContainText('設定済み');
    expect(existsSync(secretsFile)).toBe(true);
    await row.locator('[data-modulepack-consent-revoke="acme.secrets"]').click();
    await expect.poll(() => existsSync(secretsFile)).toBe(false);
    await expect(input).toBeDisabled();

    await closeApp(app);
  } finally {
    await closeApp(app);
    removeDataDir(dataDir);
  }
});

async function selectSecretsPanel(page: Page): Promise<string> {
  const area = page.locator('#screen .area[data-area-id]').first();
  const areaId = await area.getAttribute('data-area-id');
  if (!areaId) throw new Error('area has no id');
  if ((await area.locator('iframe.ed-modulepack-frame').count()) === 0) {
    const trigger = page.locator(`#screen .area[data-area-id="${areaId}"] .editor-select`);
    await trigger.click();
    const popup = page.locator('.ui-dropdown-popup');
    await expect(popup).toBeVisible();
    await popup.getByRole('option', { name: 'シークレットパネル', exact: true }).click();
    await expect(popup).toHaveCount(0);
  }
  return areaId;
}

async function openModulePacksSettings(page: Page) {
  const gear = page.getByRole('button', { name: /設定|Settings/ }).first();
  await gear.focus();
  await page.keyboard.press('Control+,');
  const dialog = page.locator('[data-settings-dialog="true"]');
  await expect(dialog).toBeVisible();
  await dialog.locator('[data-category-id="modulepacks"]').click();
  const row = dialog.locator('.modulepack-item[data-modulepack-id="acme.secrets"]');
  await expect(row).toBeVisible();
  return { dialog, row };
}

/**
 * Installs the e2e-only DNS/transport stub in main (see the seam in
 * src/main/index.ts): a fixture-server equivalent that records the headers
 * main actually sends, without real traffic. `/redirect` bounces to
 * other.example.com, a granted network host that is not a secret host.
 */
async function stubNetwork(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    interface StubRequest {
      host: string;
      path: string;
      headers: Record<string, string>;
    }
    const globals = globalThis as unknown as Record<string, unknown>;
    const requests: Array<{ host: string; path: string; authorization: string | null }> = [];
    globals['__secretStubRequests'] = requests;
    const e2e = globals['__layoutAppE2E'] as {
      setModulePackNetworkStub: (stub: unknown) => void;
    };
    const bodyOf = (text: string): AsyncIterable<Uint8Array> =>
      (async function* () {
        yield new TextEncoder().encode(text);
      })();
    e2e.setModulePackNetworkStub({
      resolve: async () => [{ address: '93.184.216.34', family: 4 }],
      transport: async (request: StubRequest) => {
        requests.push({
          host: request.host,
          path: request.path,
          authorization: request.headers['Authorization'] ?? null,
        });
        if (request.path === '/redirect') {
          return {
            status: 302,
            statusText: 'Found',
            headers: { location: 'https://other.example.com/final' },
            body: bodyOf(''),
          };
        }
        return {
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'text/plain' },
          body: bodyOf('stub-ok'),
        };
      },
    });
  });
}

test('secret is injected into network.fetch only for its hosts (M4a-2)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-secret-inject-'));
  const packsDir = join(dataDir, 'modulepacks');
  mkdirSync(packsDir, { recursive: true });
  cpSync(join(FIXTURES, 'acme.secrets'), join(packsDir, 'acme.secrets'), { recursive: true });
  const secretsFile = join(packsDir, 'modulepack.secrets.acme.secrets.json');

  let launched = await launchApp({ dataDir });
  try {
    let { app, page } = launched;
    await stubSafeStorage(app);
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '1');
    const { row } = await openModulePacksSettings(page);
    await row.locator('[data-modulepack-consent-grant="acme.secrets"]').click();
    const confirm = page.locator('[data-modulepack-consent-confirm]');
    await expect(confirm).toBeVisible();
    await confirm.locator('[data-consent-confirm-submit]').click();
    await expect(confirm).toHaveCount(0);
    await closeApp(app);

    // Restart so the pack is served; no secret is set yet.
    launched = await launchApp({ dataDir });
    ({ app, page } = launched);
    await stubSafeStorage(app);
    await stubNetwork(app);
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '1');
    const areaId = await selectSecretsPanel(page);
    const frame = page.frameLocator(
      `#screen .area[data-area-id="${areaId}"] iframe.ed-modulepack-frame`,
    );
    await expect(frame.locator('#secrets-status')).toHaveText(
      'secrets-ran has=false fetch=secret-unavailable other=host-not-allowed ' +
        'redirect=secret-unavailable hasNope=invalid-params',
    );
    // Nothing reached the stub transport while the secret was unset.
    await expect
      .poll(() =>
        app.evaluate(
          () => (globalThis as unknown as Record<string, unknown>)['__secretStubRequests'],
        ),
      )
      .toEqual([]);

    // Set the secret in Settings, then re-run the pack's checks.
    const settings = await openModulePacksSettings(page);
    const input = settings.row.locator('[data-modulepack-secret-input="api_key"] input');
    await expect(input).toBeEnabled();
    await input.fill('sk-e2e-inject-789');
    await settings.row.locator('[data-modulepack-secret-save="api_key"]').click();
    await expect(settings.row.locator('[data-modulepack-secret-status="api_key"]')).toContainText(
      '設定済み',
    );
    expect(readFileSync(secretsFile, 'utf8')).not.toContain('sk-e2e-inject-789');
    await settings.dialog.getByRole('button', { name: /閉じる|Close/ }).click();
    await expect(settings.dialog).toHaveCount(0);

    await frame.locator('#secrets-rerun').click();
    await expect(frame.locator('#secrets-status')).toHaveText(
      'secrets-ran has=true fetch=200 other=host-not-allowed redirect=200 ' +
        'hasNope=invalid-params',
    );
    // The stub saw the injected header on the secret host only; the
    // redirect hop to other.example.com carried no Authorization.
    await expect
      .poll(() =>
        app.evaluate(
          () => (globalThis as unknown as Record<string, unknown>)['__secretStubRequests'],
        ),
      )
      .toEqual([
        { host: 'api.example.com', path: '/echo', authorization: 'Bearer sk-e2e-inject-789' },
        {
          host: 'api.example.com',
          path: '/redirect',
          authorization: 'Bearer sk-e2e-inject-789',
        },
        { host: 'other.example.com', path: '/final', authorization: null },
      ]);
    await expect(frame.locator('body')).not.toContainText('sk-e2e-inject-789');
    await closeApp(app);
  } finally {
    await closeApp(launched.app);
    removeDataDir(dataDir);
  }
});

test('plaintext-equivalent backend warns but still stores the secret (D5)', async () => {
  // The Linux storage backend is only consulted on Linux; on Windows
  // DPAPI always counts as OS-protected.
  test.skip(process.platform !== 'linux', 'Linux backend selection only');
  const dataDir = mkdtempSync(join(tmpdir(), 'layout-app-e2e-modulepack-secrets-plain-'));
  const packsDir = join(dataDir, 'modulepacks');
  mkdirSync(packsDir, { recursive: true });
  cpSync(join(FIXTURES, 'acme.secrets'), join(packsDir, 'acme.secrets'), { recursive: true });
  const secretsFile = join(packsDir, 'modulepack.secrets.acme.secrets.json');

  const launched = await launchApp({ dataDir });
  const { app, page } = launched;
  try {
    await stubSafeStorage(app, 'basic_text');
    await expect(page.locator('html')).toHaveAttribute('data-modulepacks-ok', '1');
    const { row } = await openModulePacksSettings(page);
    await row.locator('[data-modulepack-consent-grant="acme.secrets"]').click();
    const confirm = page.locator('[data-modulepack-consent-confirm]');
    await expect(confirm).toBeVisible();
    await confirm.locator('[data-consent-confirm-submit]').click();
    await expect(confirm).toHaveCount(0);

    // The abstract risk warning is shown before saving, and saving works.
    await expect(row).toContainText('平文に近い形');
    const input = row.locator('[data-modulepack-secret-input="api_key"] input');
    await expect(input).toBeEnabled();
    await input.fill('sk-plain-e2e');
    await row.locator('[data-modulepack-secret-save="api_key"]').click();
    await expect(row.locator('[data-modulepack-secret-status="api_key"]')).toContainText(
      '設定済み',
    );
    await expect(row).toContainText('平文に近い形');
    expect(existsSync(secretsFile)).toBe(true);
    expect(readFileSync(secretsFile, 'utf8')).not.toContain('sk-plain-e2e');
    await closeApp(app);
  } finally {
    await closeApp(app);
    removeDataDir(dataDir);
  }
});
