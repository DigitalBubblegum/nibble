import assert from "node:assert/strict";
import { test } from "node:test";
import { blockedResource, contextOptions, launchOptions, loginStorage } from "./launch.ts";
import { choose, closest, describeCandidates } from "./match.ts";

test("choose: one exact match wins, ignoring surrounding whitespace", () => {
  assert.deepEqual(choose(["Sales", " Support "], "Support"), { ok: true, index: 1 });
});

test("choose: no exact match fails and lists the closest options, never a guess", () => {
  const result = choose(["Canada", "Cape Verde", "France", "Germany"], "Ca");
  assert.deepEqual(result, { ok: false, candidates: ["Canada", "Cape Verde"] });
});

test("choose: case differences are not exact matches", () => {
  const result = choose(["Canada"], "canada");
  assert.deepEqual(result, { ok: false, candidates: ["Canada"] });
});

test("choose: options that repeat the typed value are never listed", () => {
  assert.deepEqual(choose(['Add "Acme Labs"', "Acme Corp"], "Acme Labs"), { ok: false, candidates: [] });
  assert.deepEqual(choose(["Acme Corp", 'Create "Acme"'], "Acme"), { ok: false, candidates: ["Acme Corp"] });
});

test("choose: duplicate exact matches are ambiguous and listed", () => {
  const result = choose(["Paris", "Paris", "Lyon"], "Paris");
  assert.deepEqual(result, { ok: false, candidates: ["Paris", "Paris"] });
});

test("closest: falls back to the first options when nothing is similar", () => {
  const options = Array.from({ length: 15 }, (_, index) => `Option ${String(index)}`);
  assert.equal(closest(options, "zzz").length, 10);
});

test("describeCandidates quotes and limits page text", () => {
  const text = describeCandidates(["A", 'B "quoted"', "x".repeat(200)]);
  assert.match(text, /^"A", "B \\"quoted\\"", "x{80}"$/);
  assert.equal(describeCandidates([]), "none");
});

test("headless sessions block images, fonts and media; visible ones block nothing", () => {
  for (const type of ["image", "font", "media"]) {
    assert.equal(blockedResource(type, false), true, type);
    assert.equal(blockedResource(type, true), false, type);
  }
  for (const type of ["document", "script", "xhr", "fetch", "stylesheet"]) {
    assert.equal(blockedResource(type, false), false, type);
  }
});

test("launchOptions sends everything, loopback included, through the egress proxy", () => {
  const options = launchOptions("http://nibble:s3cret@127.0.0.1:4567", false);
  assert.deepEqual(options.proxy, {
    server: "http://127.0.0.1:4567",
    username: "nibble",
    password: "s3cret",
    bypass: "<-loopback>",
  });
  assert.equal(options.headless, true);
  assert.ok(options.args?.includes("--force-webrtc-ip-handling-policy=disable_non_proxied_udp"));
  assert.equal(launchOptions("http://u:p@127.0.0.1:1", true).headless, false);
  assert.throws(() => launchOptions("socks5://127.0.0.1:1", false), /proxy/i);
});

test("contextOptions block service workers and downloads", () => {
  const options = contextOptions(undefined);
  assert.equal(options.serviceWorkers, "block");
  assert.equal(options.acceptDownloads, false);
  assert.equal("storageState" in options, false);
});

test("loginStorage accepts Playwright storage state and rejects anything else", () => {
  const login = {
    cookies: [
      {
        name: "sid",
        value: "fake",
        domain: "example.test",
        path: "/",
        expires: -1,
        httpOnly: true,
        secure: false,
        sameSite: "Lax",
      },
    ],
    origins: [{ origin: "http://example.test", localStorage: [{ name: "k", value: "v" }] }],
  };
  assert.deepEqual(loginStorage(login), login);
  assert.deepEqual(contextOptions(login).storageState, login);
  assert.throws(() => loginStorage({ cookies: "nope" }), /login/i);
  assert.throws(() => loginStorage({ cookies: [{ name: 1 }], origins: [] }), /login/i);
  assert.throws(() => loginStorage({ cookies: [], origins: [{ origin: "x" }] }), /login/i);
});
