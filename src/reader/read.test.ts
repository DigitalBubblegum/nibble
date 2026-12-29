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

function htmlEgress(html: string): Egress {
  return {
    proxyUrl: "http://127.0.0.1:9",
    fetch() {
      return Promise.resolve(new Response(html, { status: 200, headers: { "content-type": "text/html" } }));
    },
    close: () => Promise.resolve(),
  };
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

test("an app that only loads an external script returns ok: false", async () => {
  const html =
    '<!doctype html><html><head><title>App</title></head><body><div id="root">Loading...</div><script src="/bundle.js"></script></body></html>';
  const result = await read("http://example.test/app", htmlEgress(html), checkUrl());
  assert.equal(result.ok, false);
  assert.ok(!result.ok);
  assert.match(result.reason, /script/i);
});

test("an app with a tiny inline config and an external bundle returns ok: false", async () => {
  const html =
    '<!doctype html><html><head><title>App</title></head><body><div id=root>Loading...</div><div class=\'cookie\'>We use cookies to improve your experience. By continuing you agree. Manage preferences.</div><script>window.__CFG__={env:"prod",v:2}</script><script src="/bundle.js"></script></body></html>';
  const result = await read("http://example.test/app-config", htmlEgress(html), checkUrl());
  assert.equal(result.ok, false);
  assert.ok(!result.ok);
  assert.match(result.reason, /script/i);
});

test("a cookie notice does not hide a script-heavy app", async () => {
  const notice =
    "We use cookies and similar technologies to improve this site. By continuing to browse you agree to our cookie policy, privacy notice and terms of use.";
  const html = `<!doctype html><html><head><title>App</title></head><body><p>${notice}</p><script>${"x".repeat(5000)}</script></body></html>`;
  const result = await read("http://example.test/app-notice", htmlEgress(html), checkUrl());
  assert.equal(result.ok, false);
  assert.ok(!result.ok);
});

test("spa detection still sees scripts whose end tag has trailing space", async () => {
  const html =
    '<!doctype html><html><head><title>Harbour finder</title></head><body><div id="root"></div><script>setTimeout(() => { document.querySelector("#root").textContent = "The deepest harbour is Fixture Point, at 31 metres."; }, 150);</script ></body></html>';
  const result = await read("http://example.test/spa-space", htmlEgress(html), checkUrl());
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

test("links inside table cells survive conversion", async () => {
  const html =
    '<!doctype html><html><head><title>Harbours</title></head><body><table><thead><tr><th>Harbour</th></tr></thead><tbody><tr><td><a href="/h1">Port Example</a></td></tr></tbody></table><p>These harbour names are listed with enough surrounding text to extract.</p></body></html>';
  const result = await read("http://example.test/table-links", htmlEgress(html), checkUrl());
  assert.equal(result.ok, true);
  assert.ok(result.ok);
  assert.equal(result.content.includes("[Port Example](http://example.test/h1)"), true);
});

test("a denied markdown alternate is skipped and the HTML is extracted", async () => {
  const html =
    '<!doctype html><html><head><title>Notes</title><link rel="alternate" type="text/markdown" href="http://denied.example/notes.md"></head><body><article><h1>Readable notes</h1><p>This page has enough visible article text to extract without a browser at all.</p></article></body></html>';
  const requested: string[] = [];
  const egress: Egress = {
    proxyUrl: "http://127.0.0.1:9",
    fetch(url) {
      requested.push(url);
      return Promise.resolve(new Response(html, { status: 200, headers: { "content-type": "text/html" } }));
    },
    close: () => Promise.resolve(),
  };
  const result = await read("http://example.test/notes", egress, checkUrl());
  assert.equal(result.ok, true);
  assert.ok(result.ok);
  assert.equal(result.tier, "http");
  assert.match(result.content, /enough visible article text/);
  assert.equal(
    requested.some((url) => url.includes("denied.example")),
    false,
  );
});

test("a malformed markdown alternate is ignored and the HTML is extracted", async () => {
  const html =
    '<!doctype html><html><head><title>Notes</title><link rel="alternate" type="text/markdown" href="http://[bad"></head><body><article><h1>Readable notes</h1><p>This page has enough visible article text to extract without a browser at all.</p></article></body></html>';
  const result = await read("http://example.test/notes-bad", htmlEgress(html), checkUrl());
  assert.equal(result.ok, true);
  assert.ok(result.ok);
  assert.equal(result.tier, "http");
  assert.match(result.content, /enough visible article text/);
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

test("a server-rendered article with many external scripts returns tier http", async () => {
  const scripts = Array.from(
    { length: 10 },
    (_, n) => `<script src="https://cdn${String(n)}.example/a.js" async></script>`,
  ).join("");
  const paragraph = "Harbour tides rise and fall along the coast. ".repeat(160);
  const html = `<!doctype html><html><head><title>Story</title>${scripts}</head><body><article><h1>Story</h1><p>${paragraph}</p></article></body></html>`;
  const result = await read("http://example.test/story", htmlEgress(html), checkUrl());
  assert.equal(result.ok, true);
  assert.ok(result.ok);
  assert.equal(result.tier, "http");
  assert.match(result.content, /Harbour tides rise and fall along the coast/);
});

test("JSON data scripts are not treated as page scripts", async () => {
  const paragraph = "Harbour tides rise and fall along the coast. ".repeat(160);
  const payload = JSON.stringify({ page: "x".repeat(9000) });
  const html = `<!doctype html><html><head><title>Story</title><script id="__NEXT_DATA__" type="application/json">${payload}</script><script type="application/ld+json">{"@type":"Article"}</script></head><body><main><h1>Story</h1><p>${paragraph}</p></main></body></html>`;
  const result = await read("http://example.test/next-story", htmlEgress(html), checkUrl());
  assert.equal(result.ok, true);
  assert.ok(result.ok);
  assert.equal(result.tier, "http");
  assert.match(result.content, /Harbour tides rise and fall along the coast/);
});

test("a refused URL error omits query, fragment and userinfo", async () => {
  const secret = "SECRET123";
  const denied = `https://user:${secret}@denied.example/cb?access_token=${secret}#${secret}`;
  const requested: string[] = [];
  const egress: Egress = {
    proxyUrl: "http://127.0.0.1:9",
    fetch(url) {
      requested.push(url);
      return Promise.resolve(new Response(null, { status: 302, headers: { location: denied } }));
    },
    close: () => Promise.resolve(),
  };
  await assert.rejects(
    () => read("http://example.test/go", egress, checkUrl()),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message.includes(secret), false);
      assert.match(error.message, /denied\.example\/cb/);
      return true;
    },
  );
  assert.equal(
    requested.some((url) => url.includes("denied.example")),
    false,
  );
});

test("a file: URL is rejected before any fetch", async () => {
  const requested: string[] = [];
  const egress: Egress = {
    proxyUrl: "http://127.0.0.1:9",
    fetch(url) {
      requested.push(url);
      return Promise.resolve(
        new Response("<html><body>secret</body></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
      );
    },
    close: () => Promise.resolve(),
  };
  await assert.rejects(
    () => read("file:///etc/passwd", egress, checkUrl()),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /http/i);
      assert.match(error.message, /https/i);
      return true;
    },
  );
  assert.deepEqual(requested, []);
});

test("a javascript: URL is rejected before any fetch", async () => {
  const requested: string[] = [];
  const egress: Egress = {
    proxyUrl: "http://127.0.0.1:9",
    fetch(url) {
      requested.push(url);
      return Promise.resolve(
        new Response("<html><body>secret</body></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
      );
    },
    close: () => Promise.resolve(),
  };
  await assert.rejects(
    () => read("javascript:alert(1)", egress, checkUrl()),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /http/i);
      assert.match(error.message, /https/i);
      return true;
    },
  );
  assert.deepEqual(requested, []);
});

test("a Next.js App Router article with __next_f data stays on the HTML tier", async () => {
  const paragraph = "Harbour tides rise and fall along the coast. ".repeat(100);
  const payload = "n".repeat(4680);
  const html = `<!doctype html><html><head><title>Story</title></head><body><article><h1>Story</h1><p>${paragraph}</p></article><script>self.__next_f.push([1,${JSON.stringify(payload)}])</script></body></html>`;
  const result = await read("http://example.test/next-article", htmlEgress(html), checkUrl());
  assert.equal(result.ok, true);
  assert.ok(result.ok);
  assert.equal(result.tier, "http");
  assert.match(result.content, /Harbour tides rise and fall along the coast/);
});

test("a client-rendered app shell still needs the browser", async () => {
  const html =
    '<!doctype html><html><head><title>App</title></head><body><div id="root"></div><script src="/_next/static/chunks/main.js"></script><script>self.__next_f.push([1,"0:[\\"$\\",\\"$L1\\",null,{}]\\n"])</script></body></html>';
  const result = await read("http://example.test/app-shell", htmlEgress(html), checkUrl());
  assert.equal(result.ok, false);
  assert.ok(!result.ok);
  assert.match(result.reason, /script/i);
});

test("a denied llms.txt redirect still returns the site root page", async () => {
  const html =
    "<!doctype html><title>Home</title><h1>Home page</h1><p>Welcome to the harbour notes site with enough text to read.</p>";
  const requested: string[] = [];
  const egress: Egress = {
    proxyUrl: "http://127.0.0.1:9",
    fetch(url) {
      requested.push(url);
      if (url === "http://example.test/") {
        return Promise.resolve(new Response(html, { status: 200, headers: { "content-type": "text/html" } }));
      }
      if (url === "http://example.test/llms.txt") {
        return Promise.resolve(
          new Response(null, { status: 302, headers: { location: "https://denied.example/x" } }),
        );
      }
      return Promise.resolve(
        new Response("missing", { status: 404, headers: { "content-type": "text/plain" } }),
      );
    },
    close: () => Promise.resolve(),
  };
  const result = await read("http://example.test/", egress, checkUrl());
  assert.equal(result.ok, true);
  assert.ok(result.ok);
  assert.equal(result.tier, "http");
  assert.match(result.content, /Home page/);
  assert.equal(
    requested.some((url) => url.includes("denied.example")),
    false,
  );
});
