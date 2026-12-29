import { BlockList, isIP } from "node:net";
import { domainToASCII } from "node:url";

const PRIVATE = new BlockList();
PRIVATE.addSubnet("0.0.0.0", 8, "ipv4");
PRIVATE.addSubnet("10.0.0.0", 8, "ipv4");
PRIVATE.addSubnet("100.64.0.0", 10, "ipv4");
PRIVATE.addSubnet("127.0.0.0", 8, "ipv4");
PRIVATE.addSubnet("169.254.0.0", 16, "ipv4");
PRIVATE.addSubnet("172.16.0.0", 12, "ipv4");
PRIVATE.addSubnet("192.0.0.0", 24, "ipv4");
PRIVATE.addSubnet("192.0.2.0", 24, "ipv4");
PRIVATE.addSubnet("192.168.0.0", 16, "ipv4");
PRIVATE.addSubnet("198.51.100.0", 24, "ipv4");
PRIVATE.addSubnet("203.0.113.0", 24, "ipv4");
PRIVATE.addSubnet("224.0.0.0", 4, "ipv4");
PRIVATE.addSubnet("240.0.0.0", 4, "ipv4");
PRIVATE.addAddress("255.255.255.255", "ipv4");
PRIVATE.addAddress("::", "ipv6");
PRIVATE.addAddress("::1", "ipv6");
PRIVATE.addSubnet("fc00::", 7, "ipv6");
PRIVATE.addSubnet("fe80::", 10, "ipv6");
PRIVATE.addSubnet("ff00::", 8, "ipv6");

export class Hosts {
  normalize(host: string): string {
    const trimmed = host.trim().toLowerCase().replace(/\.+$/, "");
    if (trimmed.length === 0) return "";
    const ascii = domainToASCII(trimmed);
    return ascii.length > 0 ? ascii.toLowerCase() : "";
  }

  matchesDomain(host: string, domain: string): boolean {
    const h = this.normalize(host);
    const d = this.normalize(domain);
    if (h.length === 0 || d.length === 0) return false;
    return h === d || h.endsWith(`.${d}`);
  }

  deniedByList(host: string, domains: string[]): boolean {
    return domains.some((domain) => this.matchesDomain(host, domain));
  }

  allowedByList(host: string, allowDomains: "any" | string[]): boolean {
    if (allowDomains === "any") return true;
    return this.deniedByList(host, allowDomains);
  }

  isPrivate(host: string): boolean {
    const h = this.normalize(host);
    if (h === "localhost" || h.endsWith(".localhost")) return true;
    const ip = this.asIp(h);
    if (ip === undefined) return false;
    if (ip.kind === 4) return PRIVATE.check(ip.address, "ipv4");
    if (PRIVATE.check(ip.address, "ipv6")) return true;
    const mapped = this.mappedIpv4(ip.address);
    return mapped !== undefined && PRIVATE.check(mapped, "ipv4");
  }

  asIp(host: string): { kind: 4 | 6; address: string } | undefined {
    const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
    const kind = isIP(bare);
    if (kind === 4 || kind === 6) return { kind, address: bare };
    if (/^\d+$/.test(bare)) {
      const n = Number(bare);
      if (Number.isInteger(n) && n >= 0 && n <= 0xffffffff) {
        return {
          kind: 4,
          address: `${String((n >>> 24) & 255)}.${String((n >>> 16) & 255)}.${String((n >>> 8) & 255)}.${String(n & 255)}`,
        };
      }
    }
    return undefined;
  }

  mappedIpv4(address: string): string | undefined {
    const lower = address.toLowerCase();
    if (!lower.startsWith("::ffff:")) return undefined;
    const tail = lower.slice("::ffff:".length);
    if (isIP(tail) === 4) return tail;
    return undefined;
  }

  portOf(url: URL): string {
    if (url.port !== "") return url.port;
    return url.protocol === "https:" ? "443" : "80";
  }

  privateAllowed(url: URL, allowPrivateHosts: string[]): boolean {
    const host = this.normalize(url.hostname);
    const port = this.portOf(url);
    const candidates = new Set([`${host}:${port}`, `[${host}]:${port}`]);
    return allowPrivateHosts.some((entry) => candidates.has(entry.toLowerCase()));
  }
}
