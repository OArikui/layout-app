// @vitest-environment node
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readStartupSettings, startupBoolean } from '../../../src/main/startup-settings';

describe('startup settings', () => {
  it('reads the stored closeToTray boolean and falls back strictly otherwise', () => {
    const root = mkdtempSync(join(tmpdir(), 'layout-app-startup-settings-'));
    try {
      const settingsDir = join(root, 'settings');
      mkdirSync(settingsDir, { recursive: true });
      writeFileSync(
        join(settingsDir, 'settings.json'),
        JSON.stringify({ version: 1, app: { closeToTray: false }, editors: {} }),
      );
      const parsed = readStartupSettings({
        env: { LAYOUTAPP_DATA: root },
        argv: [],
        userData: join(root, 'user-data'),
      });
      expect(startupBoolean(parsed, 'closeToTray', true)).toBe(false);
      expect(startupBoolean(parsed, 'missing', true)).toBe(true);

      writeFileSync(
        join(settingsDir, 'settings.json'),
        JSON.stringify({ version: 1, app: { closeToTray: 'false' }, editors: {} }),
      );
      const wrongType = readStartupSettings({
        env: { LAYOUTAPP_DATA: root },
        argv: [],
        userData: join(root, 'user-data'),
      });
      expect(startupBoolean(wrongType, 'closeToTray', true)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
