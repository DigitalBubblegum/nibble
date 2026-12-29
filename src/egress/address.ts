import { BlockList, isIP } from "node:net";

/** Classifies IPv4, IPv6 and IPv4-mapped addresses with `net.BlockList`. */
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- static BlockList helpers grouped without module-level functions
export class Addresses {
  static readonly #blocked = Addresses.#build();
  static readonly #globalUnicast = Addresses.#global();

  static isPublic(address: string): boolean {
    const ip = Addresses.strip(address);
    const family = isIP(ip);
    if (family === 4) return !Addresses.#blocked.check(ip, "ipv4");
    if (family !== 6) return false;
    const mapped = Addresses.#mappedIpv4(ip);
    if (mapped !== undefined) return Addresses.isPublic(mapped);
    if (!Addresses.#globalUnicast.check(ip, "ipv6")) return false;
    return !Addresses.#blocked.check(ip, "ipv6");
  }

  static strip(hostname: string): string {
    if (hostname.startsWith("[") && hostname.endsWith("]")) return hostname.slice(1, -1);
    return hostname;
  }

  static #build(): BlockList {
    const list = new BlockList();
    const v4: [string, number][] = [
      ["0.0.0.0", 8],
      ["10.0.0.0", 8],
      ["100.64.0.0", 10],
      ["127.0.0.0", 8],
      ["169.254.0.0", 16],
      ["172.16.0.0", 12],
      ["192.0.0.0", 24],
      ["192.0.2.0", 24],
      ["192.88.99.0", 24],
      ["192.168.0.0", 16],
      ["198.18.0.0", 15],
      ["198.51.100.0", 24],
      ["203.0.113.0", 24],
      ["224.0.0.0", 4],
      ["240.0.0.0", 4],
    ];
    const v6: [string, number][] = [
      ["::", 128],
      ["::1", 128],
      ["64:ff9b::", 96],
      ["100::", 64],
      ["2001::", 23],
      ["2001:db8::", 32],
      ["2002::", 16],
      ["3fff::", 20],
      ["fc00::", 7],
      ["fe80::", 10],
      ["ff00::", 8],
    ];
    for (const [net, prefix] of v4) list.addSubnet(net, prefix, "ipv4");
    for (const [net, prefix] of v6) list.addSubnet(net, prefix, "ipv6");
    return list;
  }

  static #global(): BlockList {
    const list = new BlockList();
    list.addSubnet("2000::", 3, "ipv6");
    return list;
  }

  static #mappedIpv4(ip: string): string | undefined {
    const lower = ip.toLowerCase();
    if (!lower.startsWith("::ffff:")) return undefined;
    const rest = lower.slice("::ffff:".length);
    if (isIP(rest) === 4) return rest;
    const parts = rest.split(":");
    if (parts.length !== 2) return undefined;
    const high = Number.parseInt(parts[0] ?? "", 16);
    const low = Number.parseInt(parts[1] ?? "", 16);
    if (!Number.isInteger(high) || !Number.isInteger(low)) return undefined;
    return `${String(high >> 8)}.${String(high & 255)}.${String(low >> 8)}.${String(low & 255)}`;
  }
}
