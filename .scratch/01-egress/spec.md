# 01 Egress guard

**Needs:** 00
**Owns:** `src/egress/`
**Implements:** `StartEgress`, `Egress`

## Goal

One place that every request passes through, so an agent or a hostile page cannot use Nibble to reach the owner's private network.

## Behaviour

- A proxy bound to loopback on a random port, handling plain HTTP and `CONNECT`. It must require a random per-run credential, supplied in `proxyUrl`, so other local programs cannot use it.
- For each connection: resolve the host, reject it if **any** resolved address is not public, then connect to the checked address. Never resolve twice.
- Not public covers loopback, private, link-local (including cloud metadata), carrier-grade NAT, multicast, unspecified and reserved ranges, for IPv4, IPv6 and IPv4-mapped IPv6. Use `net.BlockList`.
- `allowPrivateHosts` exempts exact `host:port` pairs. `denyDomains` blocks a domain and its subdomains.
- `fetch` applies the same checks, allows only `http:` and `https:`, does not follow redirects itself, and limits the body to 5 MB and the time to 15 seconds.
- Errors name the host and the rule, so the agent can understand the refusal.

## Must not

Decrypt HTTPS, or enforce `allowDomains`. The proxy cannot tell a document from an image, so document checks belong to 03 and 05.

## Acceptance

- Requests to `127.0.0.1`, `[::1]`, `169.254.169.254`, `10.0.0.1`, `[::ffff:127.0.0.1]` and decimal forms of these are refused.
- A name resolving to one public and one private address is refused.
- A resolver that changes its answer on the second lookup cannot get through.
- An exempted fixture host works, and the same host on another port does not.
- A proxy request without the credential is refused.
- Oversized and slow responses are cut off.
- A denied domain and its subdomain are refused, and a lookalike such as `notexample.com` is not.
