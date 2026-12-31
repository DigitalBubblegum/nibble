import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { connect } from "node:net";
import { after, before, test } from "node:test";
import { startFixtureServer, type FixtureServer } from "../../test/support/fixture-server.ts";
import { startEgress } from "./index.ts";
import { startEgressWithLookup, type Lookup } from "./guard.ts";
import type { Egress } from "../contracts.ts";

let fixture: FixtureServer;

before(async () => {
  fixture = await startFixtureServer();
});
after(async () => {
  await fixture.close();
});

function errorText(error: unknown): string {
  assert.ok(error instanceof Error);
  return error.message;
}

async function refused(egress: Egress, url: string): Promise<string> {
  try {
    await egress.fetch(url);
  } catch (error) {
    return errorText(error);
  }
  assert.fail(`expected refusal for ${url}`);
}

function listen(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<{ port: number; close: () => Promise<void> }> {
  const server = createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      assert.ok(address && typeof address === "object");
      resolve({
        port: address.port,
        close: () =>
          new Promise((done, fail) => {
            server.close((error) => {
              if (error) fail(error);
              else done();
            });
            server.closeAllConnections();
          }),
      });
    });
  });
}

function proxyAuth(proxyUrl: string): string {
  const proxy = new URL(proxyUrl);
  return `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString("base64")}`;
}

function proxyRequest(
  proxyUrl: string,
  path: string,
  headers: Record<string, string> = {},
  connection = "close",
  timeoutMs = 0,
): Promise<{ status: number; body: string }> {
  const proxy = new URL(proxyUrl);
  return new Promise((resolve, reject) => {
    const request = connect(Number(proxy.port), proxy.hostname, () => {
      const lines = [`GET ${path} HTTP/1.1`, `Host: ${new URL(path).host}`, `Connection: ${connection}`];
      for (const [name, value] of Object.entries(headers)) lines.push(`${name}: ${value}`);
      request.write(`${lines.join("\r\n")}\r\n\r\n`);
    });
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      const text = Buffer.concat(chunks).toString("utf8");
      const split = text.indexOf("\r\n\r\n");
      if (split === -1) return;
      const status = Number(text.split(" ")[1]);
      const body = text.slice(split + 4);
      const lengthMatch = /content-length:\s*(\d+)/i.exec(text.slice(0, split));
      if (lengthMatch !== null && body.length < Number(lengthMatch[1])) return;
      request.destroy();
      resolve({ status, body });
    });
    request.on("error", reject);
    request.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const status = Number(text.split(" ")[1]);
      const body = text.split("\r\n\r\n").slice(1).join("\r\n\r\n");
      resolve({ status, body });
    });
    if (timeoutMs > 0) {
      const timer = setTimeout(() => {
        request.destroy();
        reject(new Error("proxy request timed out"));
      }, timeoutMs);
      request.on("close", () => {
        clearTimeout(timer);
      });
    }
  });
}

function connectThroughProxy(
  proxyUrl: string,
  target: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; socket: ReturnType<typeof connect>; head: string }> {
  const proxy = new URL(proxyUrl);
  return new Promise((resolve, reject) => {
    const socket = connect(Number(proxy.port), proxy.hostname, () => {
      const lines = [`CONNECT ${target} HTTP/1.1`, `Host: ${target}`, "Connection: close"];
      for (const [name, value] of Object.entries(headers)) lines.push(`${name}: ${value}`);
      socket.write(`${lines.join("\r\n")}\r\n\r\n`);
    });
    socket.once("error", reject);
    socket.once("data", (chunk: Buffer) => {
      const head = chunk.toString("utf8");
      const status = Number(head.split(" ")[1]);
      resolve({ status, socket, head });
    });
  });
}

test("127.0.0.1 is refused", async () => {
  const egress = await startEgress({ denyDomains: [], allowPrivateHosts: [] });
  try {
    const message = await refused(egress, "http://127.0.0.1/");
    assert.match(message, /127\.0\.0\.1/);
    assert.match(message, /private|not public|loopback/i);
  } finally {
    await egress.close();
  }
});

test("[::1] is refused", async () => {
  const egress = await startEgress({ denyDomains: [], allowPrivateHosts: [] });
  try {
    const message = await refused(egress, "http://[::1]/");
    assert.match(message, /::1|\[::1\]/);
  } finally {
    await egress.close();
  }
});

test("169.254.169.254 is refused", async () => {
  const egress = await startEgress({ denyDomains: [], allowPrivateHosts: [] });
  try {
    const message = await refused(egress, "http://169.254.169.254/latest/meta-data/");
    assert.match(message, /169\.254\.169\.254/);
  } finally {
    await egress.close();
  }
});

test("10.0.0.1 is refused", async () => {
  const egress = await startEgress({ denyDomains: [], allowPrivateHosts: [] });
  try {
    const message = await refused(egress, "http://10.0.0.1/");
    assert.match(message, /10\.0\.0\.1/);
  } finally {
    await egress.close();
  }
});

test("[::ffff:127.0.0.1] is refused", async () => {
  const egress = await startEgress({ denyDomains: [], allowPrivateHosts: [] });
  try {
    const message = await refused(egress, "http://[::ffff:127.0.0.1]/");
    assert.match(message, /ffff|127\.0\.0\.1/i);
  } finally {
    await egress.close();
  }
});

test("decimal, octal and hex forms of private addresses are refused", async () => {
  const egress = await startEgress({ denyDomains: [], allowPrivateHosts: [] });
  try {
    for (const url of [
      "http://2130706433/",
      "http://0x7f000001/",
      "http://0177.0.0.1/",
      "http://127.1/",
      "http://2852039166/",
      "http://0xa000001/",
    ]) {
      const message = await refused(egress, url);
      assert.match(message, /127\.0\.0\.1|169\.254\.169\.254|10\.0\.0\.1|private|not public/i);
    }
  } finally {
    await egress.close();
  }
});

test("a name resolving to one public and one private address is refused", async () => {
  const cases = [
    [
      { address: "8.8.8.8", family: 4 },
      { address: "10.0.0.1", family: 4 },
    ],
    [
      { address: "10.0.0.1", family: 4 },
      { address: "8.8.8.8", family: 4 },
    ],
    [
      { address: "8.8.8.8", family: 4 },
      { address: "1.1.1.1", family: 4 },
      { address: "192.168.0.1", family: 4 },
    ],
  ];
  for (const records of cases) {
    const lookup: Lookup = () => Promise.resolve(records);
    const egress = await startEgressWithLookup({ denyDomains: [], allowPrivateHosts: [] }, lookup);
    try {
      const message = await refused(egress, "http://mixed.example.test/");
      assert.match(message, /mixed\.example\.test/);
      assert.match(message, /not public/);
    } finally {
      await egress.close();
    }
  }
});

test("a resolver that changes its answer on the second lookup cannot get through", async () => {
  let calls = 0;
  const lookup: Lookup = () => {
    calls += 1;
    if (calls === 1) return Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
    return Promise.resolve([{ address: "169.254.169.254", family: 4 }]);
  };
  const host = `rebind.test:${String(fixture.host.split(":")[1])}`;
  const egress = await startEgressWithLookup({ denyDomains: [], allowPrivateHosts: [host] }, lookup);
  try {
    const response = await egress.fetch(`http://${host}/article`);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /./);
    assert.equal(calls, 1);
  } finally {
    await egress.close();
  }
});

test("an exempted fixture host works", async () => {
  const egress = await startEgress({ denyDomains: [], allowPrivateHosts: [fixture.host] });
  try {
    const response = await egress.fetch(fixture.url("article"));
    assert.equal(response.status, 200);
    assert.match(await response.text(), /./);
    assert.equal(new URL(egress.proxyUrl).hostname, "127.0.0.1");
  } finally {
    await egress.close();
  }
});

test("the same host on another port does not", async () => {
  const other = await listen((_request, response) => {
    response.writeHead(200).end("other");
  });
  const egress = await startEgress({ denyDomains: [], allowPrivateHosts: [fixture.host] });
  try {
    const message = await refused(egress, `http://127.0.0.1:${String(other.port)}/`);
    assert.match(message, /127\.0\.0\.1/);
  } finally {
    await egress.close();
    await other.close();
  }
});

test("a proxy request without the credential is refused", async () => {
  const egress = await startEgress({ denyDomains: [], allowPrivateHosts: [fixture.host] });
  try {
    const denied = await proxyRequest(egress.proxyUrl, fixture.url("article"));
    assert.equal(denied.status, 407);
    const allowed = await proxyRequest(egress.proxyUrl, fixture.url("article"), {
      "Proxy-Authorization": proxyAuth(egress.proxyUrl),
    });
    assert.equal(allowed.status, 200);
    const connectDenied = await connectThroughProxy(egress.proxyUrl, fixture.host);
    assert.equal(connectDenied.status, 407);
    connectDenied.socket.destroy();
  } finally {
    await egress.close();
  }
});

test("oversized responses are cut off", async () => {
  const oversized = await listen((_request, response) => {
    response.writeHead(200, { "content-type": "text/plain" });
    response.end(Buffer.alloc(5 * 1024 * 1024 + 1, 97));
  });
  const host = `127.0.0.1:${String(oversized.port)}`;
  const egress = await startEgress({ denyDomains: [], allowPrivateHosts: [host] });
  try {
    const message = await refused(egress, `http://${host}/`);
    assert.match(message, /127\.0\.0\.1/);
    assert.match(message, /5 MB|too large|body/i);
  } finally {
    await egress.close();
    await oversized.close();
  }
});

test("slow responses are cut off", { timeout: 25_000 }, async () => {
  const slow = await listen(() => {
    // Leave the request hanging until the client times out.
  });
  const host = `127.0.0.1:${String(slow.port)}`;
  const egress = await startEgress({ denyDomains: [], allowPrivateHosts: [host] });
  const started = Date.now();
  try {
    const message = await refused(egress, `http://${host}/`);
    const elapsed = Date.now() - started;
    assert.match(message, /127\.0\.0\.1/);
    assert.match(message, /15|timeout|timed out/i);
    assert.ok(elapsed >= 14_000, `elapsed ${String(elapsed)}`);
    assert.ok(elapsed < 20_000, `elapsed ${String(elapsed)}`);
  } finally {
    await egress.close();
    await slow.close();
  }
});

test("a denied domain is refused", async () => {
  const lookup: Lookup = () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
  const port = fixture.host.split(":")[1];
  const host = `example.com:${String(port)}`;
  const egress = await startEgressWithLookup(
    { denyDomains: ["example.com"], allowPrivateHosts: [host] },
    lookup,
  );
  try {
    const message = await refused(egress, `http://${host}/article`);
    assert.match(message, /example\.com/);
    assert.match(message, /deny/i);
  } finally {
    await egress.close();
  }
});

test("a denied subdomain is refused", async () => {
  const lookup: Lookup = () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
  const port = fixture.host.split(":")[1];
  const host = `news.example.com:${String(port)}`;
  const egress = await startEgressWithLookup(
    { denyDomains: ["example.com"], allowPrivateHosts: [host] },
    lookup,
  );
  try {
    const message = await refused(egress, `http://${host}/article`);
    assert.match(message, /news\.example\.com/);
  } finally {
    await egress.close();
  }
});

test("a unicode denyDomains entry refuses the unicode host on fetch", async () => {
  const lookup: Lookup = () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
  const port = fixture.host.split(":")[1];
  const host = `bücher.de:${String(port)}`;
  const allowed = [`bücher.de:${String(port)}`, `xn--bcher-kva.de:${String(port)}`];
  const egress = await startEgressWithLookup(
    { denyDomains: ["bücher.de"], allowPrivateHosts: allowed },
    lookup,
  );
  try {
    const message = await refused(egress, `http://${host}/article`);
    assert.match(message, /denyDomains/);
    assert.doesNotMatch(message, /Request to .* failed/);
  } finally {
    await egress.close();
  }
});

test("a unicode denyDomains entry refuses the punycode host on fetch", async () => {
  const lookup: Lookup = () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
  const port = fixture.host.split(":")[1];
  const host = `xn--bcher-kva.de:${String(port)}`;
  const egress = await startEgressWithLookup(
    { denyDomains: ["bücher.de"], allowPrivateHosts: [host] },
    lookup,
  );
  try {
    const message = await refused(egress, `http://${host}/article`);
    assert.match(message, /denyDomains/);
    assert.doesNotMatch(message, /Request to .* failed/);
  } finally {
    await egress.close();
  }
});

test("a unicode denyDomains entry refuses an uppercase subdomain with trailing dots on fetch", async () => {
  const lookup: Lookup = () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
  const port = fixture.host.split(":")[1];
  const host = `www.BÜCHER.DE..:${String(port)}`;
  const allowed = [
    `www.bücher.de:${String(port)}`,
    `www.xn--bcher-kva.de:${String(port)}`,
    `www.xn--bcher-kva.de..:${String(port)}`,
  ];
  const egress = await startEgressWithLookup(
    { denyDomains: ["bücher.de"], allowPrivateHosts: allowed },
    lookup,
  );
  try {
    const message = await refused(egress, `http://${host}/article`);
    assert.match(message, /denyDomains/);
    assert.doesNotMatch(message, /Request to .* failed/);
  } finally {
    await egress.close();
  }
});

test("a punycode denyDomains entry refuses the unicode host on fetch", async () => {
  const lookup: Lookup = () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
  const port = fixture.host.split(":")[1];
  const host = `bücher.de:${String(port)}`;
  const allowed = [`bücher.de:${String(port)}`, `xn--bcher-kva.de:${String(port)}`];
  const egress = await startEgressWithLookup(
    { denyDomains: ["xn--bcher-kva.de"], allowPrivateHosts: allowed },
    lookup,
  );
  try {
    const message = await refused(egress, `http://${host}/article`);
    assert.match(message, /denyDomains/);
    assert.doesNotMatch(message, /Request to .* failed/);
  } finally {
    await egress.close();
  }
});

test("a unicode denyDomains entry refuses the punycode host on the HTTP proxy", async () => {
  let hits = 0;
  const target = await listen((_request, response) => {
    hits += 1;
    response.writeHead(200).end("reached");
  });
  const port = String(target.port);
  const host = `xn--bcher-kva.de:${port}`;
  const lookup: Lookup = () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
  const egress = await startEgressWithLookup(
    { denyDomains: ["bücher.de"], allowPrivateHosts: [host] },
    lookup,
  );
  try {
    const result = await proxyRequest(egress.proxyUrl, `http://${host}/`, {
      "Proxy-Authorization": proxyAuth(egress.proxyUrl),
    });
    assert.equal(result.status, 403);
    assert.match(result.body, /denyDomains/);
    assert.equal(hits, 0);
  } finally {
    await egress.close();
    await target.close();
  }
});

test("a unicode denyDomains entry refuses an uppercase subdomain with trailing dots on the HTTP proxy", async () => {
  let hits = 0;
  const target = await listen((_request, response) => {
    hits += 1;
    response.writeHead(200).end("reached");
  });
  const port = String(target.port);
  const allowed = [`www.xn--bcher-kva.de:${port}`, `www.xn--bcher-kva.de..:${port}`];
  const lookup: Lookup = () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
  const egress = await startEgressWithLookup(
    { denyDomains: ["bücher.de"], allowPrivateHosts: allowed },
    lookup,
  );
  try {
    const result = await proxyRequest(egress.proxyUrl, `http://WWW.XN--BCHER-KVA.DE..:${port}/`, {
      "Proxy-Authorization": proxyAuth(egress.proxyUrl),
    });
    assert.equal(result.status, 403);
    assert.match(result.body, /denyDomains/);
    assert.equal(hits, 0);
  } finally {
    await egress.close();
    await target.close();
  }
});

test("a punycode denyDomains entry refuses the punycode host on the HTTP proxy", async () => {
  let hits = 0;
  const target = await listen((_request, response) => {
    hits += 1;
    response.writeHead(200).end("reached");
  });
  const port = String(target.port);
  const host = `xn--bcher-kva.de:${port}`;
  const lookup: Lookup = () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
  const egress = await startEgressWithLookup(
    { denyDomains: ["xn--bcher-kva.de"], allowPrivateHosts: [host] },
    lookup,
  );
  try {
    const result = await proxyRequest(egress.proxyUrl, `http://${host}/`, {
      "Proxy-Authorization": proxyAuth(egress.proxyUrl),
    });
    assert.equal(result.status, 403);
    assert.match(result.body, /denyDomains/);
    assert.equal(hits, 0);
  } finally {
    await egress.close();
    await target.close();
  }
});

test("a unicode denyDomains entry refuses the punycode host on CONNECT", async () => {
  let hits = 0;
  const target = await listen((_request, response) => {
    hits += 1;
    response.writeHead(200).end("reached");
  });
  const port = String(target.port);
  const host = `xn--bcher-kva.de:${port}`;
  const lookup: Lookup = () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
  const egress = await startEgressWithLookup(
    { denyDomains: ["bücher.de"], allowPrivateHosts: [host] },
    lookup,
  );
  try {
    const tunnel = await connectThroughProxy(egress.proxyUrl, host, {
      "Proxy-Authorization": proxyAuth(egress.proxyUrl),
    });
    assert.equal(tunnel.status, 403);
    tunnel.socket.destroy();
    assert.equal(hits, 0);
  } finally {
    await egress.close();
    await target.close();
  }
});

test("a unicode denyDomains entry refuses an uppercase subdomain with trailing dots on CONNECT", async () => {
  let hits = 0;
  const target = await listen((_request, response) => {
    hits += 1;
    response.writeHead(200).end("reached");
  });
  const port = String(target.port);
  const allowed = [`www.xn--bcher-kva.de:${port}`, `www.xn--bcher-kva.de..:${port}`];
  const lookup: Lookup = () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
  const egress = await startEgressWithLookup(
    { denyDomains: ["bücher.de"], allowPrivateHosts: allowed },
    lookup,
  );
  try {
    const tunnel = await connectThroughProxy(egress.proxyUrl, `WWW.XN--BCHER-KVA.DE..:${port}`, {
      "Proxy-Authorization": proxyAuth(egress.proxyUrl),
    });
    assert.equal(tunnel.status, 403);
    tunnel.socket.destroy();
    assert.equal(hits, 0);
  } finally {
    await egress.close();
    await target.close();
  }
});

test("a punycode denyDomains entry refuses the punycode host on CONNECT", async () => {
  let hits = 0;
  const target = await listen((_request, response) => {
    hits += 1;
    response.writeHead(200).end("reached");
  });
  const port = String(target.port);
  const host = `xn--bcher-kva.de:${port}`;
  const lookup: Lookup = () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
  const egress = await startEgressWithLookup(
    { denyDomains: ["xn--bcher-kva.de"], allowPrivateHosts: [host] },
    lookup,
  );
  try {
    const tunnel = await connectThroughProxy(egress.proxyUrl, host, {
      "Proxy-Authorization": proxyAuth(egress.proxyUrl),
    });
    assert.equal(tunnel.status, 403);
    tunnel.socket.destroy();
    assert.equal(hits, 0);
  } finally {
    await egress.close();
    await target.close();
  }
});

test("a unicode denyDomains entry still allows a lookalike host", async () => {
  const lookup: Lookup = () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
  const port = fixture.host.split(":")[1];
  const host = `notbücher.de:${String(port)}`;
  const allowed = [`notbücher.de:${String(port)}`, `xn--notbcher-95a.de:${String(port)}`];
  const egress = await startEgressWithLookup(
    { denyDomains: ["bücher.de"], allowPrivateHosts: allowed },
    lookup,
  );
  try {
    const response = await egress.fetch(`http://${host}/article`);
    assert.equal(response.status, 200);
  } finally {
    await egress.close();
  }
});

test("a denyDomains entry that cannot be converted to ASCII is rejected", async () => {
  let started: Egress | undefined;
  try {
    await assert.rejects(async () => {
      started = await startEgress({ denyDomains: ["a b.com"], allowPrivateHosts: [] });
    }, /denyDomains|invalid|domain/i);
  } finally {
    await started?.close();
  }
});

async function assertDeniedOnAllPaths(denyEntry: string): Promise<void> {
  const lookup: Lookup = () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
  const target = await listen((_request, response) => {
    response.writeHead(200).end("reached");
  });
  const port = String(target.port);
  const fetchHost = `bücher.de:${port}`;
  const wireHost = `xn--bcher-kva.de:${port}`;
  const allowed = [fetchHost, wireHost, `bücher.de:${port}`];
  const egress = await startEgressWithLookup(
    { denyDomains: [denyEntry], allowPrivateHosts: allowed },
    lookup,
  );
  try {
    const message = await refused(egress, `http://${fetchHost}/article`);
    assert.match(message, /denyDomains/);
    const proxied = await proxyRequest(egress.proxyUrl, `http://${wireHost}/`, {
      "Proxy-Authorization": proxyAuth(egress.proxyUrl),
    });
    assert.equal(proxied.status, 403);
    assert.match(proxied.body, /denyDomains/);
    const tunnel = await connectThroughProxy(egress.proxyUrl, wireHost, {
      "Proxy-Authorization": proxyAuth(egress.proxyUrl),
    });
    assert.equal(tunnel.status, 403);
    tunnel.socket.destroy();
  } finally {
    await egress.close();
    await target.close();
  }
}

async function assertDenyEntryRejected(entry: string): Promise<void> {
  let started: Egress | undefined;
  try {
    await assert.rejects(async () => {
      started = await startEgress({ denyDomains: [entry], allowPrivateHosts: [] });
    }, /denyDomains|invalid|domain/i);
  } finally {
    await started?.close();
  }
}

test("a denyDomains entry ending in an ideographic full stop still blocks bücher.de on fetch, proxy and CONNECT", async () => {
  await assertDeniedOnAllPaths("bücher.de。");
});

test("a denyDomains entry ending in a fullwidth full stop still blocks bücher.de on fetch, proxy and CONNECT", async () => {
  await assertDeniedOnAllPaths("bücher.de．");
});

test("a denyDomains entry ending in a halfwidth ideographic full stop still blocks bücher.de on fetch, proxy and CONNECT", async () => {
  await assertDeniedOnAllPaths("bücher.de｡");
});

test("a denyDomains entry ending in %2e still blocks bücher.de on fetch, proxy and CONNECT", async () => {
  await assertDeniedOnAllPaths("bücher.de%2e");
});

test("a denyDomains entry ending in a dot and soft hyphen still blocks bücher.de on fetch, proxy and CONNECT", async () => {
  await assertDeniedOnAllPaths("bücher.de.\u00ad");
});

test("a denyDomains entry ending in repeated dots is rejected like the policy loader", async () => {
  await assertDenyEntryRejected("Example.COM..");
  await assertDenyEntryRejected("example.com...");
  await assertDenyEntryRejected("bücher.de.。");
  await assert.rejects(
    startEgress({ denyDomains: ["Example.COM.."], allowPrivateHosts: [] }),
    /^Error: Invalid denyDomains entry\. Use a valid domain name and start egress again\.$/,
  );
});

test("a denyDomains entry that is only an ideographic full stop is rejected", async () => {
  await assertDenyEntryRejected("。");
});

test("a denyDomains entry with a leading dot is rejected", async () => {
  await assertDenyEntryRejected(".bücher.de");
});

test("a denyDomains entry with a wildcard is rejected", async () => {
  await assertDenyEntryRejected("*.bücher.de");
});

test("an overlong denyDomains label is rejected", async () => {
  await assertDenyEntryRejected(`${"a".repeat(64)}.de`);
});

test("an overlong denyDomains name is rejected", async () => {
  await assertDenyEntryRejected(`${"a".repeat(63)}.`.repeat(3) + "a".repeat(62));
});

test("an invalid punycode denyDomains entry is rejected", async () => {
  await assertDenyEntryRejected("xn--");
});

test("a lookalike such as notexample.com is not refused", async () => {
  const lookup: Lookup = () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
  const port = fixture.host.split(":")[1];
  const host = `notexample.com:${String(port)}`;
  const egress = await startEgressWithLookup(
    { denyDomains: ["example.com"], allowPrivateHosts: [host] },
    lookup,
  );
  try {
    const response = await egress.fetch(`http://${host}/article`);
    assert.equal(response.status, 200);
  } finally {
    await egress.close();
  }
});

test("fetch does not follow redirects", async () => {
  const egress = await startEgress({ denyDomains: [], allowPrivateHosts: [fixture.host] });
  try {
    const response = await egress.fetch(`${fixture.origin}/hostile/redirect`);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), "http://169.254.169.254/latest/meta-data/");
  } finally {
    await egress.close();
  }
});

test("fetch refuses non-http schemes", async () => {
  const egress = await startEgress({ denyDomains: [], allowPrivateHosts: [] });
  try {
    const message = await refused(egress, "file:///etc/passwd");
    assert.match(message, /http/i);
  } finally {
    await egress.close();
  }
});

test("errors omit query strings, userinfo and the proxy credential", async () => {
  const egress = await startEgress({ denyDomains: [], allowPrivateHosts: [] });
  try {
    const proxy = new URL(egress.proxyUrl);
    const message = await refused(egress, "http://user:secret-pass@127.0.0.1/path?token=super-secret-token");
    assert.match(message, /127\.0\.0\.1/);
    assert.doesNotMatch(message, /secret-pass|super-secret-token|user:|token=/);
    assert.equal(message.includes(proxy.password), false);
    assert.doesNotMatch(egress.proxyUrl, /secret/);
  } finally {
    await egress.close();
  }
});

test("fetch does not reuse a keep-alive socket for a later instance", async () => {
  let hits = 0;
  const target = await listen((_request, response) => {
    hits += 1;
    response.writeHead(200, { "content-type": "text/plain", connection: "keep-alive" }).end("kept");
  });
  const port = String(target.port);
  const host = `cross.test:${port}`;
  const first = await startEgressWithLookup({ denyDomains: [], allowPrivateHosts: [host] }, () =>
    Promise.resolve([{ address: "127.0.0.1", family: 4 }]),
  );
  try {
    const response = await first.fetch(`http://${host}/`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "kept");
  } finally {
    await first.close();
  }
  const second = await startEgressWithLookup({ denyDomains: [], allowPrivateHosts: [] }, () =>
    Promise.resolve([{ address: "1.1.1.1", family: 4 }]),
  );
  try {
    await second.fetch(`http://${host}/`, { signal: AbortSignal.timeout(1500) }).catch(() => undefined);
    assert.equal(hits, 1);
  } finally {
    await second.close();
    await target.close();
  }
});

test("the HTTP proxy does not reuse a keep-alive socket for a later instance", async () => {
  let hits = 0;
  const target = await listen((_request, response) => {
    hits += 1;
    response.writeHead(200, { "content-type": "text/plain", connection: "keep-alive" }).end("kept");
  });
  const port = String(target.port);
  const host = `cross.test:${port}`;
  const url = `http://${host}/`;
  const first = await startEgressWithLookup({ denyDomains: [], allowPrivateHosts: [host] }, () =>
    Promise.resolve([{ address: "127.0.0.1", family: 4 }]),
  );
  try {
    const allowed = await proxyRequest(
      first.proxyUrl,
      url,
      {
        "Proxy-Authorization": proxyAuth(first.proxyUrl),
      },
      "keep-alive",
    );
    assert.equal(allowed.status, 200);
  } finally {
    await first.close();
  }
  const second = await startEgressWithLookup({ denyDomains: [], allowPrivateHosts: [] }, () =>
    Promise.resolve([{ address: "1.1.1.1", family: 4 }]),
  );
  try {
    await proxyRequest(
      second.proxyUrl,
      url,
      {
        "Proxy-Authorization": proxyAuth(second.proxyUrl),
      },
      "keep-alive",
      1500,
    ).catch(() => undefined);
    assert.equal(hits, 1);
  } finally {
    await second.close();
    await target.close();
  }
});

test("fetch accepts 204 and 304 responses", async () => {
  const empty = await listen((request, response) => {
    if (request.url === "/missing") {
      response.writeHead(304).end();
      return;
    }
    response.writeHead(204).end();
  });
  const host = `127.0.0.1:${String(empty.port)}`;
  const egress = await startEgress({ denyDomains: [], allowPrivateHosts: [host] });
  try {
    const noContent = await egress.fetch(`http://${host}/`);
    assert.equal(noContent.status, 204);
    assert.equal(await noContent.text(), "");
    const notModified = await egress.fetch(`http://${host}/missing`);
    assert.equal(notModified.status, 304);
    assert.equal(await notModified.text(), "");
  } finally {
    await egress.close();
    await empty.close();
  }
});

test("close destroys an open CONNECT tunnel", { timeout: 5_000 }, async () => {
  const held = await listen(() => {
    // Keep the TCP connection open until the client or egress closes it.
  });
  const host = `127.0.0.1:${String(held.port)}`;
  const egress = await startEgress({ denyDomains: [], allowPrivateHosts: [host] });
  const tunnel = await connectThroughProxy(egress.proxyUrl, host, {
    "Proxy-Authorization": proxyAuth(egress.proxyUrl),
  });
  assert.equal(tunnel.status, 200);
  const closed = egress.close();
  const timedOut = Symbol("timeout");
  const result = await Promise.race([
    closed.then(() => "closed"),
    new Promise((resolve) => {
      setTimeout(() => {
        resolve(timedOut);
      }, 2000);
    }),
  ]);
  tunnel.socket.destroy();
  await held.close();
  assert.equal(result, "closed");
});

test("a name resolving to a reserved IPv6 address is refused", async () => {
  const lookup: Lookup = () => Promise.resolve([{ address: "3fff::1", family: 6 }]);
  const egress = await startEgressWithLookup({ denyDomains: [], allowPrivateHosts: [] }, lookup);
  try {
    const message = await refused(egress, "http://docs.example.test/");
    assert.match(message, /docs\.example\.test/);
    assert.match(message, /not public/);
  } finally {
    await egress.close();
  }
});

test("fetch timeout and abort apply during DNS resolution", { timeout: 25_000 }, async () => {
  const lookup: Lookup = () => new Promise(() => undefined);
  const egress = await startEgressWithLookup({ denyDomains: [], allowPrivateHosts: [] }, lookup);
  try {
    const aborted = AbortSignal.abort();
    const abortStarted = Date.now();
    await assert.rejects(() => egress.fetch("http://hang.test/", { signal: aborted }));
    assert.ok(Date.now() - abortStarted < 2000);

    const started = Date.now();
    const message = await refused(egress, "http://hang.test/");
    const elapsed = Date.now() - started;
    assert.match(message, /hang\.test/);
    assert.ok(elapsed >= 14_000, `elapsed ${String(elapsed)}`);
    assert.ok(elapsed < 20_000, `elapsed ${String(elapsed)}`);
  } finally {
    await egress.close();
  }
});

test("an authenticated HTTP proxy refuses a private address without connecting", async () => {
  let hits = 0;
  const target = await listen((_request, response) => {
    hits += 1;
    response.writeHead(200).end("secret");
  });
  const egress = await startEgress({ denyDomains: [], allowPrivateHosts: [] });
  try {
    const result = await proxyRequest(egress.proxyUrl, `http://127.0.0.1:${String(target.port)}/`, {
      "Proxy-Authorization": proxyAuth(egress.proxyUrl),
    });
    assert.equal(result.status, 403);
    assert.match(result.body, /127\.0\.0\.1/);
    assert.equal(hits, 0);
  } finally {
    await egress.close();
    await target.close();
  }
});

test("an authenticated CONNECT refuses a private address without connecting", async () => {
  let hits = 0;
  const target = await listen((_request, response) => {
    hits += 1;
    response.writeHead(200).end("secret");
  });
  const egress = await startEgress({ denyDomains: [], allowPrivateHosts: [] });
  try {
    const tunnel = await connectThroughProxy(egress.proxyUrl, `127.0.0.1:${String(target.port)}`, {
      "Proxy-Authorization": proxyAuth(egress.proxyUrl),
    });
    assert.equal(tunnel.status, 403);
    tunnel.socket.destroy();
    assert.equal(hits, 0);
  } finally {
    await egress.close();
    await target.close();
  }
});

test("normalise trailing dots before domain rules on fetch", async () => {
  let hits = 0;
  const target = await listen((_request, response) => {
    hits += 1;
    response.writeHead(200).end("reached");
  });
  const port = String(target.port);
  const allowed = [
    `example.com:${port}`,
    `example.com.:${port}`,
    `example.com..:${port}`,
    `sub.example.com:${port}`,
    `sub.example.com.:${port}`,
    `sub.example.com..:${port}`,
  ];
  const lookup: Lookup = () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
  const egress = await startEgressWithLookup(
    { denyDomains: ["example.com"], allowPrivateHosts: allowed },
    lookup,
  );
  try {
    for (const host of [`example.com..:${port}`, `sub.example.com..:${port}`]) {
      const message = await refused(egress, `http://${host}/`);
      assert.match(message, /denyDomains/);
      assert.doesNotMatch(message, /Request to .* failed/);
    }
    assert.equal(hits, 0);
  } finally {
    await egress.close();
    await target.close();
  }
});

test("normalise trailing dots before domain rules on the HTTP proxy", async () => {
  let hits = 0;
  const target = await listen((_request, response) => {
    hits += 1;
    response.writeHead(200).end("reached");
  });
  const port = String(target.port);
  const allowed = [
    `example.com:${port}`,
    `example.com.:${port}`,
    `example.com..:${port}`,
    `sub.example.com:${port}`,
    `sub.example.com.:${port}`,
    `sub.example.com..:${port}`,
  ];
  const lookup: Lookup = () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
  const egress = await startEgressWithLookup(
    { denyDomains: ["example.com"], allowPrivateHosts: allowed },
    lookup,
  );
  try {
    for (const host of [`example.com..:${port}`, `sub.example.com..:${port}`]) {
      const result = await proxyRequest(egress.proxyUrl, `http://${host}/`, {
        "Proxy-Authorization": proxyAuth(egress.proxyUrl),
      });
      assert.equal(result.status, 403);
      assert.match(result.body, /denyDomains/);
    }
    assert.equal(hits, 0);
  } finally {
    await egress.close();
    await target.close();
  }
});

test("normalise trailing dots before domain rules on CONNECT", async () => {
  let hits = 0;
  const target = await listen((_request, response) => {
    hits += 1;
    response.writeHead(200).end("reached");
  });
  const port = String(target.port);
  const allowed = [
    `example.com:${port}`,
    `example.com.:${port}`,
    `example.com..:${port}`,
    `sub.example.com:${port}`,
    `sub.example.com.:${port}`,
    `sub.example.com..:${port}`,
  ];
  const lookup: Lookup = () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
  const egress = await startEgressWithLookup(
    { denyDomains: ["example.com"], allowPrivateHosts: allowed },
    lookup,
  );
  try {
    for (const host of [`example.com..:${port}`, `sub.example.com..:${port}`]) {
      const tunnel = await connectThroughProxy(egress.proxyUrl, host, {
        "Proxy-Authorization": proxyAuth(egress.proxyUrl),
      });
      assert.equal(tunnel.status, 403);
      tunnel.socket.destroy();
    }
    assert.equal(hits, 0);
  } finally {
    await egress.close();
    await target.close();
  }
});

test("a denied host with a trailing dot names the denyDomains rule", async () => {
  const lookup: Lookup = () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
  const port = fixture.host.split(":")[1];
  const host = `example.com.:${String(port)}`;
  const egress = await startEgressWithLookup(
    { denyDomains: ["example.com"], allowPrivateHosts: [host, `example.com:${String(port)}`] },
    lookup,
  );
  try {
    const message = await refused(egress, `http://${host}/article`);
    assert.match(message, /example\.com/);
    assert.match(message, /denyDomains/);
    assert.doesNotMatch(message, /Request to .* failed/);
  } finally {
    await egress.close();
  }
});

test("CONNECT uses the port in the target", async () => {
  let hits = 0;
  const target = await listen((_request, response) => {
    hits += 1;
    response.writeHead(200, { "content-type": "text/plain" }).end("reached-target-port");
  });
  const host = `127.0.0.1:${String(target.port)}`;
  const egress = await startEgress({
    denyDomains: [],
    allowPrivateHosts: [host, "127.0.0.1:80"],
  });
  try {
    const tunnel = await connectThroughProxy(egress.proxyUrl, host, {
      "Proxy-Authorization": proxyAuth(egress.proxyUrl),
    });
    assert.equal(tunnel.status, 200);
    const body = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      tunnel.socket.on("data", (chunk: Buffer) => chunks.push(chunk));
      tunnel.socket.on("error", reject);
      tunnel.socket.on("end", () => {
        resolve(Buffer.concat(chunks).toString("utf8"));
      });
      tunnel.socket.write(`GET / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
    });
    assert.match(body, /reached-target-port/);
    assert.equal(hits, 1);
  } finally {
    await egress.close();
    await target.close();
  }

  const port80 = await startEgress({ denyDomains: [], allowPrivateHosts: ["127.0.0.1:80"] });
  try {
    const tunnel = await connectThroughProxy(port80.proxyUrl, "127.0.0.1:80", {
      "Proxy-Authorization": proxyAuth(port80.proxyUrl),
    });
    tunnel.socket.destroy();
    assert.doesNotMatch(tunnel.head, /not public/);
    assert.doesNotMatch(tunnel.head, /:443/);
  } finally {
    await port80.close();
  }
});

test("proxy CONNECT with the credential reaches an exempted fixture host", async () => {
  const egress = await startEgress({ denyDomains: [], allowPrivateHosts: [fixture.host] });
  try {
    const tunnel = await connectThroughProxy(egress.proxyUrl, fixture.host, {
      "Proxy-Authorization": proxyAuth(egress.proxyUrl),
    });
    assert.equal(tunnel.status, 200);
    const body = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      tunnel.socket.on("data", (chunk: Buffer) => chunks.push(chunk));
      tunnel.socket.on("error", reject);
      tunnel.socket.on("end", () => {
        resolve(Buffer.concat(chunks).toString("utf8"));
      });
      tunnel.socket.write(`GET /article HTTP/1.1\r\nHost: ${fixture.host}\r\nConnection: close\r\n\r\n`);
    });
    assert.match(body, /HTTP\/1\.1 200/);
  } finally {
    await egress.close();
  }
});
