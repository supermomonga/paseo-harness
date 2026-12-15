import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Whether a URL points inside the machine or its network, so that only Direct fetch may fetch it
 * (ADR 34). A host is internal by name (`localhost`, `*.localhost`, `*.local`, `*.internal`), by
 * address (loopback, private, link-local, shared, unique local, unspecified, IPv4-mapped IPv6
 * included), or when its DNS lookup returns such an address. A failed lookup is not internal, so
 * hosts reached only through a proxy keep working.
 */

const INTERNAL_SUFFIXES = [".localhost", ".local", ".internal"];

/** IPv4 ranges that never leave the machine or its network, as [network, prefix length]. */
const INTERNAL_V4: ReadonlyArray<readonly [number, number]> = [
  [ip4(0, 0, 0, 0), 8], // unspecified, "this network"
  [ip4(10, 0, 0, 0), 8], // private
  [ip4(100, 64, 0, 0), 10], // shared address space (carrier-grade NAT)
  [ip4(127, 0, 0, 0), 8], // loopback
  [ip4(169, 254, 0, 0), 16], // link-local
  [ip4(172, 16, 0, 0), 12], // private
  [ip4(192, 168, 0, 0), 16], // private
];

function ip4(a: number, b: number, c: number, d: number): number {
  return ((a << 24) >>> 0) + (b << 16) + (c << 8) + d;
}

function parseV4(address: string): number | undefined {
  const parts = address.split(".");
  if (parts.length !== 4) return undefined;
  const octets = parts.map((part) => (/^\d{1,3}$/u.test(part) ? Number(part) : NaN));
  if (octets.some((octet) => !(octet >= 0 && octet <= 255))) return undefined;
  return ip4(octets[0]!, octets[1]!, octets[2]!, octets[3]!);
}

function internalV4(address: string): boolean {
  const value = parseV4(address);
  if (value === undefined) return false;
  return INTERNAL_V4.some(([network, prefix]) => {
    const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
    return ((value & mask) >>> 0) === network;
  });
}

/** The 8 groups of an IPv6 address, with an embedded IPv4 tail expanded; undefined if malformed. */
function groupsV6(address: string): number[] | undefined {
  let text = address.toLowerCase().split("%")[0]!;
  const tail = /:(\d+\.\d+\.\d+\.\d+)$/u.exec(text);
  if (tail) {
    const v4 = parseV4(tail[1]!);
    if (v4 === undefined) return undefined;
    text = `${text.slice(0, tail.index)}:${(v4 >>> 16).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const parse = (half: string) => (half === "" ? [] : half.split(":").map((group) => (/^[0-9a-f]{1,4}$/u.test(group) ? parseInt(group, 16) : NaN)));
  const head = parse(halves[0]!);
  const rest = halves.length === 2 ? parse(halves[1]!) : [];
  const groups = halves.length === 2 ? [...head, ...Array<number>(8 - head.length - rest.length).fill(0), ...rest] : head;
  return groups.length === 8 && groups.every((group) => Number.isInteger(group)) ? groups : undefined;
}

function internalV6(address: string): boolean {
  const groups = groupsV6(address);
  if (groups === undefined) return false;
  const [first] = groups as [number, ...number[]];
  if (groups.every((group) => group === 0)) return true; // ::
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) return true; // ::1
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  // ::ffff:a.b.c.d, IPv4-mapped
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    const v4 = `${groups[6]! >> 8}.${groups[6]! & 0xff}.${groups[7]! >> 8}.${groups[7]! & 0xff}`;
    return internalV4(v4);
  }
  return false;
}

/** Whether an IP address, v4 or v6, is internal. */
export function isInternalAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return internalV4(address);
  if (version === 6) return internalV6(address);
  return false;
}

/** The URL's host without IPv6 brackets or a trailing dot, lower-cased; undefined if it does not parse. */
export function hostOf(url: string): string | undefined {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return (host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host).replace(/\.$/u, "");
  } catch {
    return undefined;
  }
}

/** Whether a host is internal by its name or literal address alone, without DNS. */
export function isInternalHostName(host: string): boolean {
  if (host === "localhost" || INTERNAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  return isInternalAddress(host);
}

export type Resolver = (host: string) => Promise<readonly string[]>;

const LOOKUP_TIMEOUT_MS = 3_000;

/** Every address the system resolver returns for a host, or none after a failure or 3 seconds. */
export const systemResolver: Resolver = async (host) => {
  const answer = lookup(host, { all: true, verbatim: true }).then((records) => records.map((record) => record.address));
  const timeout = new Promise<readonly string[]>((resolve) => setTimeout(() => resolve([]), LOOKUP_TIMEOUT_MS).unref());
  return await Promise.race([answer, timeout]).catch(() => []);
};

/** Whether a URL is internal (ADR 34). A URL that does not parse is not; Web providers reject it themselves. */
export async function isInternalUrl(url: string, resolve: Resolver = systemResolver): Promise<boolean> {
  const host = hostOf(url);
  if (host === undefined || host === "") return false;
  if (isInternalHostName(host)) return true;
  if (isIP(host) !== 0) return false;
  const addresses = await resolve(host);
  return addresses.some(isInternalAddress);
}
