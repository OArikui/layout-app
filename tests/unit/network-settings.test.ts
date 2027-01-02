import { describe, expect, it } from 'vitest';
import {
  NETWORK_DEFAULTS,
  NETWORK_KEYS,
  isNetworkSettingsValues,
  parseProxySetting,
  readNetworkSettings,
} from '../../src/shared/network-settings';
import { buildAppSections, storedAppSections } from '../../src/renderer/settings/app-sections';
import { dicts } from '../../src/renderer/i18n';

describe('parseProxySetting', () => {
  it('accepts system / off (case-insensitive, trimmed) and defaults', () => {
    expect(parseProxySetting('system')).toEqual({ kind: 'system' });
    expect(parseProxySetting(' OFF ')).toEqual({ kind: 'off' });
    expect(parseProxySetting(undefined)).toEqual({ kind: 'system' });
    expect(NETWORK_DEFAULTS).toEqual({ proxy: 'system', ca: 'system' });
    expect(NETWORK_KEYS).toEqual({ proxy: 'network.proxy', ca: 'network.ca' });
  });

  it('accepts explicit http/https proxy URLs with default ports', () => {
    expect(parseProxySetting('http://proxy.corp.example:3128')).toEqual({
      kind: 'explicit',
      protocol: 'http',
      host: 'proxy.corp.example',
      port: 3128,
    });
    expect(parseProxySetting('https://proxy.corp.example')).toEqual({
      kind: 'explicit',
      protocol: 'https',
      host: 'proxy.corp.example',
      port: 443,
    });
    expect(parseProxySetting('http://10.0.0.5:8080/')).toEqual({
      kind: 'explicit',
      protocol: 'http',
      host: '10.0.0.5',
      port: 8080,
    });
  });

  it('rejects credentials, paths, other schemes and garbage as invalid (never silently direct)', () => {
    for (const value of [
      'http://user:pass@proxy.example:3128',
      'http://proxy.example:3128/path',
      'http://proxy.example:3128/?x=1',
      'socks5://proxy.example:1080',
      'proxy.example:3128',
      '',
      '   ',
      42,
      null,
      {},
    ]) {
      expect(parseProxySetting(value)).toEqual({ kind: 'invalid' });
    }
  });
});

describe('readNetworkSettings / isNetworkSettingsValues', () => {
  it('reads through a getter and falls back for a bad ca value', () => {
    const values: Record<string, unknown> = {
      'network.proxy': 'off',
      'network.ca': 'bundled',
    };
    expect(readNetworkSettings((key) => values[key])).toEqual({ proxy: 'off', ca: 'bundled' });
    expect(readNetworkSettings(() => 'nonsense')).toEqual({ proxy: 'nonsense', ca: 'system' });
    expect(readNetworkSettings(() => undefined)).toEqual(NETWORK_DEFAULTS);
  });

  it('validates the IPC payload shape strictly', () => {
    expect(isNetworkSettingsValues({ proxy: 'system', ca: 'system' })).toBe(true);
    expect(isNetworkSettingsValues({ proxy: 'x'.repeat(513), ca: 'system' })).toBe(false);
    expect(isNetworkSettingsValues({ proxy: 'system', ca: 'other' })).toBe(false);
    expect(isNetworkSettingsValues({ proxy: 'system' })).toBe(false);
    expect(isNetworkSettingsValues({ proxy: 'system', ca: 'system', extra: 1 })).toBe(false);
    expect(isNetworkSettingsValues(null)).toBe(false);
  });
});

describe('network settings section (UI schema)', () => {
  it('exposes network.proxy (string, system) and network.ca (enum, system) as stored fields', () => {
    const sections = storedAppSections(buildAppSections(['dark']));
    const network = sections.find((section) => section.id === 'network');
    expect(network).toBeDefined();
    const proxy = network?.fields.find((field) => field.key === NETWORK_KEYS.proxy);
    const ca = network?.fields.find((field) => field.key === NETWORK_KEYS.ca);
    expect(proxy).toMatchObject({ type: 'string', default: 'system' });
    expect(ca).toMatchObject({ type: 'enum', default: 'system' });
    expect(ca?.options?.map((option) => option.value)).toEqual(['system', 'bundled']);
  });
});

describe('network CA description (R3)', () => {
  it('warns that trusting a corporate CA lets an intercepting proxy see traffic incl. injected secrets', () => {
    expect(dicts.ja['settings.network.caDesc']).toContain('傍受');
    expect(dicts.ja['settings.network.caDesc']).toContain('シークレット');
    expect(dicts.en['settings.network.caDesc'].toLowerCase()).toContain('intercept');
    expect(dicts.en['settings.network.caDesc'].toLowerCase()).toContain('secret');
  });
});
