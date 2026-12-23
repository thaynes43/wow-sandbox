import { BlockList, isIPv4, isIPv6 } from "node:net";
import { lookup as resolve, type LookupAddress, type LookupOptions } from "node:dns";

// An endpoint is an address the browser hands us, and the site then sends
// requests to it. So it is treated as an attacker's: only https, only the
// browsers' own push services, never a private address (ADR-012).

/**
 * The push services of the browsers people use. A name starting with a dot
 * stands for its subdomains. A new browser needs a line here.
 *   Chrome, Edge on Android, Samsung, Opera, Brave: Google's
 *   Firefox: Mozilla's
 *   Safari and every browser on an iPhone: Apple's
 *   Edge on Windows: Microsoft's
 */
export const PUSH_SERVICES = ["fcm.googleapis.com", ".push.services.mozilla.com", ".push.apple.com", ".notify.windows.com"] as const;

/** The endpoint in its normal form, or null when it is not one we would send to. */
export function checkEndpoint(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 1000) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const host = url.hostname;
  const known = PUSH_SERVICES.some((service) => (service.startsWith(".") ? host.endsWith(service) && host.length > service.length : host === service));
  // `port` is empty for https on 443, also when the address spells it out.
  if (!known || url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "" || url.hash !== "" || url.pathname === "/") return null;
  return url.href.length <= 1000 ? url.href : null;
}

const PRIVATE = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) PRIVATE.addSubnet(net, prefix, "ipv4");

/** Global unicast only. Of IPv6 that is 2000::/3, less the ranges that carry an IPv4 address or are for documentation. */
const PUBLIC_V6 = new BlockList();
PUBLIC_V6.addSubnet("2000::", 3, "ipv6");
const SPECIAL_V6 = new BlockList();
for (const [net, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) SPECIAL_V6.addSubnet(net, prefix, "ipv6");

export function isPublicAddress(address: string): boolean {
  if (isIPv4(address)) return !PRIVATE.check(address, "ipv4");
  if (isIPv6(address)) return PUBLIC_V6.check(address, "ipv6") && !SPECIAL_V6.check(address, "ipv6");
  return false;
}

type Found = (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/**
 * A `lookup` for node:https that refuses a name pointing anywhere but the
 * public internet. It checks the very addresses the connection then uses, so a
 * name cannot change between the check and the use.
 */
export function publicLookup(hostname: string, options: LookupOptions, callback: Found, dns: typeof resolve = resolve): void {
  dns(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "");
    const usable = addresses.filter((a) => isPublicAddress(a.address));
    // One private address among them is no accident.
    if (usable.length === 0 || usable.length < addresses.length) {
      return callback(Object.assign(new Error("the push service's name points to a private address"), { code: "EPRIVATE" }), "");
    }
    if (options.all) callback(null, usable);
    else callback(null, usable[0]!.address, usable[0]!.family);
  });
}
