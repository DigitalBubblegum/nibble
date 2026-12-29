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
): Promise<{ status: number; body: string }> {
  const proxy = new URL(proxyUrl);
  return new Promise((resolve, reject) => {
    const request = connect(Number(proxy.port), proxy.hostname, () => {
      const lines = [`GET ${path} HTTP/1.1`, `Host: ${new URL(path).host}`, "Connection: close"];
      for (const [name, value] of Object.entries(headers)) lines.push(`${name}: ${value}`);
      request.write(`${lines.join("\r\n")}\r\n\r\n`);
    });
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("error", reject);
    request.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const status = Number(text.split(" ")[1]);
      const body = text.split("\r\n\r\n").slice(1).join("\r\n\r\n");
      resolve({ status, body });
    });
  });
}

function connectThroughProxy(
  proxyUrl: string,
  target: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; socket: ReturnType<typeof connect> }> {
  const proxy = new URL(proxyUrl);
  return new Promise((resolve, reject) => {
    const socket = connect(Number(proxy.port), proxy.hostname, () => {
      const lines = [`CONNECT ${target} HTTP/1.1`, `Host: ${target}`, "Connection: close"];
      for (const [name, value] of Object.entries(headers)) lines.push(`${name}: ${value}`);
      socket.write(`${lines.join("\r\n")}\r\n\r\n`);
    });
    socket.once("error", reject);
    socket.once("data", (chunk: Buffer) => {
      const status = Number(chunk.toString("utf8").split(" ")[1]);
      resolve({ status, socket });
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
  const lookup: Lookup = () =>
    Promise.resolve([
      { address: "8.8.8.8", family: 4 },
      { address: "10.0.0.1", family: 4 },
    ]);
  const egress = await startEgressWithLookup({ denyDomains: [], allowPrivateHosts: [] }, lookup);
  try {
    const message = await refused(egress, "http://mixed.example.test/");
    assert.match(message, /mixed\.example\.test/);
  } finally {
    await egress.close();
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
