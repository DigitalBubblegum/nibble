import assert from "node:assert/strict";
import { test } from "node:test";
import { Addresses } from "./address.ts";

const blocked: [string, string][] = [
  ["0.0.0.0", "unspecified"],
  ["0.1.2.3", "this-network"],
  ["10.0.0.1", "private"],
  ["100.64.0.1", "cgnat"],
  ["127.0.0.1", "loopback"],
  ["127.255.255.255", "loopback"],
  ["169.254.169.254", "link-local metadata"],
  ["169.254.0.1", "link-local"],
  ["172.16.0.1", "private"],
  ["172.31.255.255", "private"],
  ["192.0.0.1", "ietf reserved"],
  ["192.0.2.1", "documentation"],
  ["192.88.99.1", "6to4 relay"],
  ["192.168.0.1", "private"],
  ["198.18.0.1", "benchmark"],
  ["198.51.100.1", "documentation"],
  ["203.0.113.1", "documentation"],
  ["224.0.0.1", "multicast"],
  ["239.255.255.255", "multicast"],
  ["240.0.0.1", "reserved"],
  ["255.255.255.255", "broadcast reserved"],
  ["::", "unspecified"],
  ["::1", "loopback"],
  ["64:ff9b::a00:1", "nat64 private"],
  ["64:ff9b::808:808", "nat64 well-known"],
  ["100::1", "discard"],
  ["2001::1", "teredo"],
  ["2001:db8::1", "documentation"],
  ["2002::1", "6to4"],
  ["fc00::1", "unique local"],
  ["fd12:3456:789a::1", "unique local"],
  ["fe80::1", "link-local"],
  ["ff02::1", "multicast"],
  ["::ffff:127.0.0.1", "mapped loopback"],
  ["::ffff:7f00:1", "mapped loopback hex"],
  ["::ffff:10.0.0.1", "mapped private"],
  ["::ffff:169.254.169.254", "mapped metadata"],
  ["::ffff:192.168.0.1", "mapped private"],
  ["::ffff:100.64.0.1", "mapped cgnat"],
  ["64:ff9b:1::7f00:1", "local-use nat64"],
  ["fec0::1", "deprecated site-local"],
  ["::127.0.0.1", "ipv4-compatible loopback"],
  ["3fff::1", "documentation"],
  ["4000::1", "outside global unicast"],
];

const allowed = ["1.1.1.1", "8.8.8.8", "9.9.9.9", "2001:4860:4860::8888", "2606:4700:4700::1111"];

test("not-public check refuses every blocked IPv4, IPv6 and IPv4-mapped range", () => {
  for (const [address, range] of blocked) {
    assert.equal(Addresses.isPublic(address), false, `${address} (${range})`);
  }
});

test("not-public check allows public unicast addresses", () => {
  for (const address of allowed) {
    assert.equal(Addresses.isPublic(address), true, address);
  }
});
