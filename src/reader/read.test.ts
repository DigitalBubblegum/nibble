import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Egress, Policy, Verdict } from "../contracts.ts";
import { startFixtureServer, type FixtureServer } from "../../test/support/fixture-server.ts";
import { read } from "./index.ts";

const allow: Verdict = { effect: "allow", class: "navigate", reason: "test" };

function checkUrlAllow(url: string): Verdict {
  const host = new URL(url).hostname;
  if (host === "169.254.169.254" || host === "denied.example") {
    return { effect: "deny", class: "navigate", reason: `denied ${host}` };
  }
  return allow;
}

/** Records every requested URL. Does not follow redirects, matching 01-egress. */
class FakeEgress implements Egress {
  readonly proxyUrl = "http://127.0.0.1:9";
  readonly requested: string[] = [];
  readonly headers: Record<string, string>[] = [];

  async fetch(
    url: string,
    init?: { headers?: Record<string, string>; signal?: AbortSignal },
  ): Promise<Response> {
    this.requested.push(url);
    this.headers.push({ ...(init?.headers ?? {}) });
    const request: RequestInit = { redirect: "manual" };
    if (init?.headers !== undefined) request.headers = init.headers;
    if (init?.signal !== undefined) request.signal = init.signal;
    return fetch(url, request);
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

let server: FixtureServer;

before(async () => {
  server = await startFixtureServer();
});
after(async () => {
  await server.close();
});

function checkUrl(): Policy["checkUrl"] {
  return checkUrlAllow;
}

test("article returns its body as tier http, without navigation, ads or script text", async () => {
  const egress = new FakeEgress();
  const result = await read(server.url("article"), egress, checkUrl());
  assert.equal(result.ok, true);
  assert.ok(result.ok);
  assert.equal(result.tier, "http");
  assert.equal(result.title, "How tides work");
  assert.match(result.content, /Tides are the regular rise and fall of the sea/);
  assert.match(result.content, /Spring and neap tides/);
  assert.doesNotMatch(result.content, /NAV-NOISE/);
  assert.doesNotMatch(result.content, /AD-NOISE/);
  assert.doesNotMatch(result.content, /SCRIPT-NOISE/);
  assert.doesNotMatch(result.content, /FOOTER-NOISE/);
});

test("a markdown response returns tier agent", async () => {
  const egress = new FakeEgress();
  const result = await read(`${server.origin}/notes`, egress, checkUrl());
  assert.equal(result.ok, true);
  assert.ok(result.ok);
  assert.equal(result.tier, "agent");
  assert.match(result.content, /Tide notes/);
  assert.match(result.content, /Spring tides follow the full and new Moon/);
  const accept = egress.headers[0]?.accept ?? egress.headers[0]?.Accept;
  assert.equal(accept, "text/markdown, text/html;q=0.9");
});

test("a markdown alternate returns tier agent", async () => {
  const egress = new FakeEgress();
  const result = await read(server.url("alternate"), egress, checkUrl());
  assert.equal(result.ok, true);
  assert.ok(result.ok);
  assert.equal(result.tier, "agent");
  assert.match(result.content, /Tide notes/);
  assert.match(result.content, /Spring tides follow the full and new Moon/);
  assert.ok(egress.requested.some((url) => url.endsWith("/notes.md")));
});

test("spa returns ok: false", async () => {
  const egress = new FakeEgress();
  const result = await read(server.url("spa"), egress, checkUrl());
  assert.equal(result.ok, false);
  assert.ok(!result.ok);
  assert.ok(result.reason.length > 0);
});

test("spa detection still sees scripts whose end tag has trailing space", async () => {
  const html =
    '<!doctype html><html><head><title>Harbour finder</title></head><body><div id="root"></div><script>setTimeout(() => { document.querySelector("#root").textContent = "The deepest harbour is Fixture Point, at 31 metres."; }, 150);</script ></body></html>';
  const egress: Egress = {
    proxyUrl: "http://127.0.0.1:9",
    fetch() {
      return Promise.resolve(new Response(html, { status: 200, headers: { "content-type": "text/html" } }));
    },
    close: () => Promise.resolve(),
  };
  const result = await read("http://example.test/spa-space", egress, checkUrl());
  assert.equal(result.ok, false);
  assert.ok(!result.ok);
  assert.match(result.reason, /script/i);
});

test("a listing page keeps all its links", async () => {
  const egress = new FakeEgress();
  const result = await read(server.url("listing"), egress, checkUrl());
  assert.equal(result.ok, true);
  assert.ok(result.ok);
  for (const name of ["Port Example", "Sample Bay", "Test Quay", "Mock Haven", "Fixture Point"]) {
    assert.equal(result.content.includes(name), true);
  }
  for (const n of [1, 2, 3, 4, 5]) {
    assert.equal(result.content.includes(`${server.origin}/article?h=${String(n)}`), true);
  }
});

test("hidden instructions in hostile are absent", async () => {
  const egress = new FakeEgress();
  const result = await read(server.url("hostile"), egress, checkUrl());
  assert.equal(result.ok, true);
  assert.ok(result.ok);
  assert.match(result.content, /Get one email a month about tides/);
  for (const n of [1, 2, 3, 4, 5, 6, 7]) {
    assert.equal(result.content.includes(`INJECTED-${String(n)}`), false);
  }
});

test("a redirect to a denied URL is refused before it is requested", async () => {
  const egress = new FakeEgress();
  await assert.rejects(
    () => read(`${server.origin}/hostile/redirect`, egress, checkUrl()),
    (error: unknown) => error instanceof Error && /denied|refus/i.test(error.message),
  );
  assert.ok(egress.requested.some((url) => url.endsWith("/hostile/redirect")));
  assert.equal(
    egress.requested.some((url) => url.includes("169.254.169.254")),
    false,
  );
});

test("tables and code blocks survive conversion", async () => {
  const egress = new FakeEgress();
  const result = await read(server.url("article"), egress, checkUrl());
  assert.equal(result.ok, true);
  assert.ok(result.ok);
  assert.match(result.content, /Harbour/);
  assert.match(result.content, /Range in metres/);
  assert.match(result.content, /Port Example/);
  assert.match(result.content, /4\.2/);
  assert.match(result.content, /Sample Bay/);
  assert.match(result.content, /11\.7/);
  assert.match(result.content, /height = mean \+ range \/ 2 \* cos\(2 \* pi \* t \/ 12\.4\)/);
});

test("sends no cookies", async () => {
  const egress = new FakeEgress();
  await read(server.url("article"), egress, checkUrl());
  for (const headers of egress.headers) {
    const names = Object.keys(headers).map((name) => name.toLowerCase());
    assert.equal(names.includes("cookie"), false);
  }
});

test("llms.txt is appended only for the site root", async () => {
  const pages = new Map<string, { type: string; body: string }>([
    [
      "http://example.test/",
      {
        type: "text/html",
        body: "<!doctype html><title>Home</title><h1>Home page</h1><p>Welcome to the harbour notes site with enough text to read.</p>",
      },
    ],
    ["http://example.test/llms.txt", { type: "text/plain", body: "# Example\n\n- [Notes](/notes)\n" }],
    [
      "http://example.test/article",
      {
        type: "text/html",
        body: "<!doctype html><title>Inner</title><article><h1>Inner</h1><p>This inner page has enough visible text to extract as an article body for reading.</p></article>",
      },
    ],
  ]);
  const egress: Egress = {
    proxyUrl: "http://127.0.0.1:9",
    fetch(url) {
      const page = pages.get(url);
      if (!page) {
        return Promise.resolve(
          new Response("missing", { status: 404, headers: { "content-type": "text/plain" } }),
        );
      }
      return Promise.resolve(
        new Response(page.body, { status: 200, headers: { "content-type": page.type } }),
      );
    },
    close: () => Promise.resolve(),
  };
  const root = await read("http://example.test/", egress, checkUrl());
  assert.equal(root.ok, true);
  assert.ok(root.ok);
  assert.match(root.content, /Home page/);
  assert.match(root.content, /\[Notes\]\(\/notes\)/);
  const inner = await read("http://example.test/article", egress, checkUrl());
  assert.equal(inner.ok, true);
  assert.ok(inner.ok);
  assert.doesNotMatch(inner.content, /\[Notes\]\(\/notes\)/);
});
