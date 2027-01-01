/**
 * Pure network policy for module packs (M3c-3): no I/O. Host declaration
 * rules are shared with the manifest validator; resolved-address
 * classification lives here because it needs `node:net` and must never be
 * imported by the renderer. M3c-4 will resolve DNS in main and require every
 * resolved address to classify as 'public' before connecting.
 */
import { BlockList, isIP } from 'node:net';

export {
  MAX_NETWORK_HOSTS,
  MAX_NETWORK_HOST_LENGTH,
  isHostAllowed,
  isValidNetworkHost,
  normalizeNetworkHosts,
  normalizeNetworkUrl,
} from '../shared/network-host';
export type { NormalizeNetworkUrlResult } from '../shared/network-host';

export type NetworkAddressClass = 'public' | 'blocked';

const blockedV4 = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], // "this host" / software
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // CGNAT shared address space
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local (cloud metadata lives here)
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved (includes 255.255.255.255)
] as const) {
  blockedV4.addSubnet(network, prefix, 'ipv4');
}

const blockedV6 = new BlockList();
for (const [network, prefix] of [
  ['::', 96], // unspecified, loopback, IPv4-compatible (deprecated)
  ['64:ff9b:1::', 48], // local-use NAT64
  ['100::', 64], // discard-only
  ['2001::', 32], // Teredo (embeds IPv4; block whole range)
  ['2001:db8::', 32], // documentation
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local (deprecated)
  ['ff00::', 8], // multicast
] as const) {
  blockedV6.addSubnet(network, prefix, 'ipv6');
}

/** Parses an IPv6 literal into 16 bytes, or null when malformed. */
function ipv6Bytes(ip: string): number[] | null {
  let rest = ip;
  // Embedded dotted IPv4 tail (::ffff:192.0.2.1) counts as two groups.
  const lastColon = rest.lastIndexOf(':');
  const tail = lastColon === -1 ? '' : rest.slice(lastColon + 1);
  let embedded: number[] = [];
  if (tail.includes('.')) {
    if (isIP(tail) !== 4) return null;
    embedded = tail.split('.').map((part) => Number(part));
    rest = rest.slice(0, lastColon);
  }
  const halves = rest.split('::');
  if (halves.length > 2) return null;
  const parseGroups = (text: string): number[] | null => {
    if (text === '') return [];
    const groups: number[] = [];
    for (const part of text.split(':')) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return null;
      groups.push(Number.parseInt(part, 16));
    }
    return groups;
  };
  const head = parseGroups(halves[0] ?? '');
  const tailGroups = halves.length === 2 ? parseGroups(halves[1] ?? '') : [];
  if (head === null || tailGroups === null) return null;
  const embeddedGroups = embedded.length === 4 ? 2 : 0;
  const total = head.length + tailGroups.length + embeddedGroups;
  let groups: number[];
  if (halves.length === 2) {
    if (total > 8) return null;
    groups = [...head, ...Array.from({ length: 8 - total }, () => 0), ...tailGroups];
  } else {
    if (total !== 8) return null;
    groups = [...head, ...tailGroups];
  }
  const bytes: number[] = [];
  for (const group of groups) {
    bytes.push((group >> 8) & 0xff, group & 0xff);
  }
  bytes.push(...embedded);
  return bytes.length === 16 ? bytes : null;
}

function classifyV4(ip: string): NetworkAddressClass {
  return blockedV4.check(ip, 'ipv4') ? 'blocked' : 'public';
}

/**
 * Classifies a resolved IP literal. Anything that is not a public unicast
 * address is 'blocked', including malformed input. IPv4-embedding forms
 * (IPv4-mapped ::ffff:0:0/96, NAT64 64:ff9b::/96, 6to4 2002::/16) are judged
 * by the embedded IPv4 address so they cannot smuggle a private target.
 */
export function classifyAddress(ip: string): NetworkAddressClass {
  const kind = isIP(ip);
  if (kind === 4) return classifyV4(ip);
  if (kind !== 6) return 'blocked';
  const bytes = ipv6Bytes(ip);
  if (bytes === null) return 'blocked';
  const embeddedV4 = (offset: number): string => bytes.slice(offset, offset + 4).join('.');
  const isZero = (from: number, to: number): boolean =>
    bytes.slice(from, to).every((byte) => byte === 0);
  // ::ffff:a.b.c.d (IPv4-mapped) and 64:ff9b::a.b.c.d (NAT64 well-known prefix)
  if (isZero(0, 10) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return classifyV4(embeddedV4(12));
  }
  if (
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    isZero(4, 12)
  ) {
    return classifyV4(embeddedV4(12));
  }
  // 2002:xxxx:xxxx:: (6to4 embeds the relay IPv4 in bytes 2..5)
  if (bytes[0] === 0x20 && bytes[1] === 0x02) {
    return classifyV4(embeddedV4(2));
  }
  return blockedV6.check(ip, 'ipv6') ? 'blocked' : 'public';
}
