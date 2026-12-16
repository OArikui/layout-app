// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  closeToTrayFromEnv,
  DEFAULT_TRAY_OPTIONS,
  isTrayOptions,
  parseTrayEnv,
  trayEnabledFromEnv,
  trayLabels,
} from '../../src/shared/tray';

describe('tray env switches', () => {
  it('defaults close-to-tray to true', () => {
    expect(DEFAULT_TRAY_OPTIONS.closeToTray).toBe(true);
    expect(closeToTrayFromEnv({}, true)).toBe(true);
  });

  it('uses the stored setting when LAYOUTAPP_TRAY is absent', () => {
    expect(closeToTrayFromEnv({}, true)).toBe(true);
    expect(closeToTrayFromEnv({}, false)).toBe(false);
    expect(closeToTrayFromEnv({ LAYOUTAPP_TRAY: '' }, false)).toBe(false);
    expect(closeToTrayFromEnv({ LAYOUTAPP_TRAY: 'maybe' }, false)).toBe(false);
  });

  it('LAYOUTAPP_TRAY=0|1 overrides the stored setting', () => {
    expect(closeToTrayFromEnv({ LAYOUTAPP_TRAY: '0' }, true)).toBe(false);
    expect(closeToTrayFromEnv({ LAYOUTAPP_TRAY: 'off' }, true)).toBe(false);
    expect(closeToTrayFromEnv({ LAYOUTAPP_TRAY: '1' }, false)).toBe(true);
    expect(closeToTrayFromEnv({ LAYOUTAPP_TRAY: 'on' }, false)).toBe(true);
    expect(trayEnabledFromEnv({ LAYOUTAPP_TRAY: '0' })).toBe(false);
    expect(trayEnabledFromEnv({ LAYOUTAPP_TRAY: '1' })).toBe(true);
    expect(trayEnabledFromEnv({})).toBe(true);
  });

  it('LAYOUTAPP_E2E=1 keeps close-to-quit unless LAYOUTAPP_TRAY overrides it', () => {
    expect(closeToTrayFromEnv({ LAYOUTAPP_E2E: '1' }, true)).toBe(false);
    expect(closeToTrayFromEnv({ LAYOUTAPP_E2E: '1', LAYOUTAPP_TRAY: '1' }, true)).toBe(true);
    expect(closeToTrayFromEnv({ LAYOUTAPP_E2E: '1', LAYOUTAPP_TRAY: '0' }, true)).toBe(false);
    expect(closeToTrayFromEnv({ LAYOUTAPP_E2E: '0' }, true)).toBe(true);
  });

  it('parses the env state strictly', () => {
    expect(parseTrayEnv({ LAYOUTAPP_E2E: 'true', LAYOUTAPP_TRAY: 'no' })).toEqual({
      e2e: true,
      tray: false,
    });
    expect(parseTrayEnv({ LAYOUTAPP_E2E: 'yes please' })).toEqual({ e2e: false, tray: undefined });
  });

  it('provides localized tray menu labels with Show, Hide and Quit', () => {
    expect(trayLabels('en')).toEqual({ show: 'Show', hide: 'Hide to tray', quit: 'Quit' });
    expect(trayLabels('ja')).toEqual({ show: '表示', hide: 'トレイに隠す', quit: '終了' });
  });

  it('validates tray options from IPC', () => {
    expect(isTrayOptions({ closeToTray: true })).toBe(true);
    expect(isTrayOptions({ closeToTray: false })).toBe(true);
    expect(isTrayOptions({ closeToTray: 'true' })).toBe(false);
    expect(isTrayOptions(null)).toBe(false);
    expect(isTrayOptions({})).toBe(false);
  });
});
