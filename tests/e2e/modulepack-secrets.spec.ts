import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';
import { closeApp, launchApp, removeDataDir } from './helpers/index';

const FIXTURES = join(__dirname, '..', 'fixtures', 'modulepacks');

/**
 * Replaces Electron safeStorage in main with a reversible fake cipher, so the
 * e2e does not depend on the host keyring (Linux CI may only have
 * basic_text, which the store correctly treats as unavailable). Main looks
 * the methods up on the Electron object at call time.
 */
async function stubSafeStorage(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ safeStorage }) => {
    const target = safeStorage as unknown as Record<string, unknown>;
    target['isEncryptionAvailable'] = () => true;
    target['getSelectedStorageBackend'] = () => 'gnome_libsecret';
    target['encryptString'] = (value: string) =>
      Buffer.from(`cipher:${Buffer.from(value).toString('base64')}`);
    target['decryptString'] = (encrypted: Buffer) => {
      const text = Buffer.from(encrypted).toString('utf8');
      if (!text.startsWith('cipher:')) throw new Error('decrypt failed');
      return Buffer.from(text.slice('cipher:'.length), 'base64').toString('utf8');
    };
  });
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
          hosts: ['api.example.com'],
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
