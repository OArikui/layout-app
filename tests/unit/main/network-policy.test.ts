// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  classifyAddress,
  isHostAllowed,
  isValidNetworkHost,
  normalizeNetworkHosts,
  normalizeNetworkUrl,
} from '../../../src/main/network-policy';

describe('isValidNetworkHost', () => {
  it('accepts exact lowercase ASCII host names', () => {
    for (const host of [
      'api.example.com',
      'example.com',
      'a.b',
      'xn--n3h.example.com',
      'api-v2.example.co.jp',
      'example.co.jp',
      'example.xn--p1ai',
      '123.example.com',
      `${'a'.repeat(63)}.example.com`,
    ]) {
      expect(isValidNetworkHost(host), host).toBe(true);
    }
  });

  it('rejects wildcards, ports, schemes, paths and uppercase', () => {
    for (const host of [
      '*.example.com',
      'api.example.com:443',
      'https://api.example.com',
      'api.example.com/path',
      'API.example.com',
      'api.Example.com',
      'api.example.com.',
      '.api.example.com',
      'api..example.com',
      '-api.example.com',
      'api-.example.com',
      'api_example.com',
      'api example.com',
      'example',
      '',
      `${'a'.repeat(64)}.example.com`,
      `${'a.'.repeat(130)}example.com`,
    ]) {
      expect(isValidNetworkHost(host), host).toBe(false);
    }
    expect(isValidNetworkHost(undefined)).toBe(false);
    expect(isValidNetworkHost(42)).toBe(false);
  });

  it('rejects IP literals and local/internal names', () => {
    for (const host of [
      '192.0.2.1',
      '999.1.1.1',
      '1.2.3.4.5',
      // Number-like final labels are not real TLDs.
      '0x7f.0.0.1',
      '1.2.3.4x',
      'example.123',
      'a.1a',
      '::1',
      '[::1]',
      'localhost',
      'foo.localhost',
      'printer.local',
      'db.corp.internal',
    ]) {
      expect(isValidNetworkHost(host), host).toBe(false);
    }
    // Lookalikes that merely contain the words are ordinary hosts.
    expect(isValidNetworkHost('localhost.example.com')).toBe(true);
    expect(isValidNetworkHost('internal.example.com')).toBe(true);
  });
});

describe('normalizeNetworkHosts', () => {
  it('sorts and deduplicates a valid list', () => {
    expect(normalizeNetworkHosts(['b.example.com', 'a.example.com', 'b.example.com'])).toEqual([
      'a.example.com',
      'b.example.com',
    ]);
  });

  it('rejects empty, oversized and invalid lists', () => {
    expect(normalizeNetworkHosts([])).toBeNull();
    expect(
      normalizeNetworkHosts(Array.from({ length: 9 }, (_, i) => `h${i}.example.com`)),
    ).toBeNull();
    expect(normalizeNetworkHosts(['ok.example.com', 'BAD.example.com'])).toBeNull();
    expect(normalizeNetworkHosts('api.example.com')).toBeNull();
    expect(normalizeNetworkHosts(undefined)).toBeNull();
  });
});

describe('isHostAllowed', () => {
  it('matches exactly, never subdomains', () => {
    expect(isHostAllowed('api.example.com', ['api.example.com'])).toBe(true);
    expect(isHostAllowed('sub.api.example.com', ['api.example.com'])).toBe(false);
    expect(isHostAllowed('api.example.com', ['example.com'])).toBe(false);
    expect(isHostAllowed('api.example.com', [])).toBe(false);
  });
});

describe('normalizeNetworkUrl', () => {
  it('accepts https URLs and preserves path and query', () => {
    expect(normalizeNetworkUrl('https://api.example.com/v1/items?q=1')).toEqual({
      ok: true,
      host: 'api.example.com',
      href: 'https://api.example.com/v1/items?q=1',
    });
    expect(normalizeNetworkUrl('https://api.example.com:443/v1')).toEqual({
      ok: true,
      host: 'api.example.com',
      href: 'https://api.example.com/v1',
    });
    expect(normalizeNetworkUrl('https://xn--n3h.example.com/')).toMatchObject({
      ok: true,
      host: 'xn--n3h.example.com',
    });
  });

  it('rejects non-https, userinfo, fragments and non-443 ports', () => {
    expect(normalizeNetworkUrl('http://api.example.com/')).toEqual({
      ok: false,
      reason: 'unsupported-scheme',
    });
    expect(normalizeNetworkUrl('https://user:pass@api.example.com/')).toEqual({
      ok: false,
      reason: 'userinfo',
    });
    expect(normalizeNetworkUrl('https://api.example.com/#section')).toEqual({
      ok: false,
      reason: 'fragment',
    });
    expect(normalizeNetworkUrl('https://api.example.com/#')).toEqual({
      ok: false,
      reason: 'fragment',
    });
    expect(normalizeNetworkUrl('https://api.example.com:8443/')).toEqual({
      ok: false,
      reason: 'port',
    });
    expect(normalizeNetworkUrl('not a url')).toEqual({ ok: false, reason: 'invalid-url' });
    expect(normalizeNetworkUrl(undefined)).toEqual({ ok: false, reason: 'invalid-url' });
  });

  it('rejects uppercase, IDN, IP-literal and local hosts', () => {
    for (const url of [
      'https://API.example.com/',
      'https://例え.example.com/',
      'https://192.0.2.1/',
      'https://[2001:db8::1]/',
      'https://localhost/',
      'https://printer.local/',
      'https://api.example.com./',
    ]) {
      expect(normalizeNetworkUrl(url), url).toEqual({ ok: false, reason: 'invalid-host' });
    }
  });
});

describe('classifyAddress', () => {
  it('classifies public IPv4 as public, including range boundaries', () => {
    for (const ip of [
      '1.1.1.1',
      '8.8.8.8',
      '9.255.255.255',
      '11.0.0.0',
      '100.63.255.255',
      '100.128.0.0',
      '126.255.255.255',
      '128.0.0.0',
      '169.253.0.1',
      '169.255.0.1',
      '172.15.255.255',
      '172.32.0.0',
      '192.0.1.1',
      '192.167.255.255',
      '192.169.0.0',
      '198.17.255.255',
      '198.20.0.0',
      '223.255.255.255',
    ]) {
      expect(classifyAddress(ip), ip).toBe('public');
    }
  });

  it('blocks private, loopback, link-local, CGNAT and reserved IPv4', () => {
    for (const ip of [
      '0.0.0.0',
      '0.1.2.3',
      '10.0.0.1',
      '10.255.255.255',
      '100.64.0.0',
      '100.127.255.255',
      '127.0.0.1',
      '127.255.255.255',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.255',
      '192.0.0.1',
      '192.0.0.255',
      '192.168.1.1',
      '198.18.0.1',
      '198.19.255.255',
      '224.0.0.1',
      '239.255.255.255',
      '240.0.0.1',
      '255.255.255.255',
    ]) {
      expect(classifyAddress(ip), ip).toBe('blocked');
    }
  });

  it('classifies IPv6 loopback/ULA/link-local/multicast as blocked', () => {
    for (const ip of [
      '::',
      '::1',
      'fc00::1',
      'fd00::1',
      'fdff:ffff::1',
      'fe80::1',
      'febf::1',
      'ff02::1',
      // IPv4-compatible (deprecated), local NAT64, discard, Teredo,
      // documentation and deprecated site-local ranges.
      '::7f00:1', // ::127.0.0.1
      '::808:808',
      '64:ff9b:1::1',
      '100::1',
      '2001::1',
      '2001:db8::1',
      'fec0::1',
      'febf:ffff::1',
      'feff:ffff::1',
    ]) {
      expect(classifyAddress(ip), ip).toBe('blocked');
    }
    for (const ip of ['2606:4700:4700::1111', '2001:4860:4860::8888', 'fbff::1']) {
      expect(classifyAddress(ip), ip).toBe('public');
    }
  });

  it('judges IPv4-embedding forms by the embedded address', () => {
    // IPv4-mapped
    expect(classifyAddress('::ffff:127.0.0.1')).toBe('blocked');
    expect(classifyAddress('::ffff:7f00:1')).toBe('blocked');
    expect(classifyAddress('::ffff:192.168.0.1')).toBe('blocked');
    expect(classifyAddress('::ffff:808:808')).toBe('public'); // 8.8.8.8
    expect(classifyAddress('::ffff:8.8.8.8')).toBe('public');
    // NAT64 well-known prefix
    expect(classifyAddress('64:ff9b::a9fe:a9fe')).toBe('blocked'); // 169.254.169.254
    expect(classifyAddress('64:ff9b::808:808')).toBe('public');
    // 6to4
    expect(classifyAddress('2002:7f00:1::')).toBe('blocked'); // 127.0.0.1
    expect(classifyAddress('2002:c0a8:101::')).toBe('blocked'); // 192.168.1.1
    expect(classifyAddress('2002:808:808::')).toBe('public');
  });

  it('blocks malformed input', () => {
    for (const ip of ['', 'not-an-ip', '999.1.1.1', '::ffff:999.1.1.1', 'fe80::1%eth0', '1.2.3']) {
      expect(classifyAddress(ip), ip).toBe('blocked');
    }
  });
});
