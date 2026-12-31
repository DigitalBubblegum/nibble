import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import type { PageState } from "../contracts.ts";
import { startFixtureServer, type FixtureServer } from "../../test/support/fixture-server.ts";
import { createSnapshotter, render } from "./index.ts";

const TOKEN = "nibble-test-token-not-real";
const USERINFO = "nibble-user:nibble-pass-not-real";
const browserOptions = { tier: "browser" as const, budget: 2_000 };
const httpOptions = { tier: "http" as const, budget: 2_000 };

let server: FixtureServer;
let browser: Browser;
let page: Page;

before(async () => {
  [server, browser] = await Promise.all([startFixtureServer(), chromium.launch()]);
});
after(async () => {
  await Promise.all([server.close(), browser.close()]);
});
beforeEach(async () => {
  page = await browser.newPage();
  page.setDefaultTimeout(5_000);
});

function pageState(overrides: Partial<PageState> = {}): PageState {
  return {
    documentId: "links",
    url: "https://jobs.example.test/apply",
    title: "Apply",
    content: "",
    elements: [],
    messages: [],
    ...overrides,
  };
}

function renderedOutputs(
  state: PageState,
  options: { tier: "browser" | "http"; budget: number },
): {
  markdown: string;
  json: string;
} {
  const markdown = render(state, options);
  return { markdown, json: JSON.stringify({ text: markdown }) };
}

test("a link with ?token=... renders without it in markdown and JSON", () => {
  const href = `https://jobs.example.test/reset?token=${TOKEN}`;
  const state = pageState({
    content: `Reset your session with [this link](${href}).`,
  });
  const { markdown, json } = renderedOutputs(state, httpOptions);
  assert.equal(markdown.includes(TOKEN), false, markdown);
  assert.equal(json.includes(TOKEN), false, json);
  assert.equal(markdown.includes("token="), false, markdown);
  assert.match(markdown, /https:\/\/jobs\.example\.test\/reset/);
  assert.match(markdown, /this link/);
});

test("a fragment is dropped from rendered link targets", () => {
  const href = "https://jobs.example.test/reset#access-section";
  const state = pageState({
    content: `Jump to [the form](${href}).`,
  });
  const { markdown, json } = renderedOutputs(state, httpOptions);
  assert.equal(markdown.includes("#access-section"), false, markdown);
  assert.equal(json.includes("#access-section"), false, json);
  assert.match(markdown, /https:\/\/jobs\.example\.test\/reset/);
});

test("userinfo is stripped from rendered URLs", () => {
  const href = `https://${USERINFO}@jobs.example.test/private`;
  const state = pageState({
    url: href,
    content: `Open [the private page](${href}).`,
  });
  const { markdown, json } = renderedOutputs(state, httpOptions);
  assert.equal(markdown.includes("nibble-user"), false, markdown);
  assert.equal(markdown.includes("nibble-pass-not-real"), false, markdown);
  assert.equal(json.includes(USERINFO), false, json);
  assert.match(markdown, /https:\/\/jobs\.example\.test\/private/);
});

test("a plain link is unchanged", () => {
  const href = "https://jobs.example.test/plain";
  const state = pageState({
    url: href,
    content: `Read [the plain page](${href}).`,
  });
  const markdown = render(state, httpOptions);
  assert.match(markdown, /https:\/\/jobs\.example\.test\/plain · http/);
  assert.match(markdown, /\[the plain page\]\(https:\/\/jobs\.example\.test\/plain\)/);
});

test("relative links drop query and fragment", () => {
  const state = pageState({
    content: `See [local](/guide?token=${TOKEN}#section) and [also](notes?token=${TOKEN}).`,
  });
  const { markdown, json } = renderedOutputs(state, httpOptions);
  assert.equal(markdown.includes(TOKEN), false, markdown);
  assert.equal(json.includes(TOKEN), false, json);
  assert.equal(markdown.includes("#section"), false, markdown);
  assert.match(markdown, /\[local\]\(\/guide/);
  assert.match(markdown, /\[also\]\(notes/);
});

test("the page URL, image sources and form actions drop query strings when rendered", () => {
  const state = pageState({
    url: `https://jobs.example.test/apply?token=${TOKEN}#top`,
    content: [
      `![Logo](https://cdn.example.test/logo.png?sig=${TOKEN})`,
      `<form action="https://jobs.example.test/submit?token=${TOKEN}">`,
    ].join("\n"),
  });
  const { markdown, json } = renderedOutputs(state, httpOptions);
  assert.equal(markdown.includes(TOKEN), false, markdown);
  assert.equal(json.includes(TOKEN), false, json);
  assert.equal(markdown.includes("#top"), false, markdown);
  assert.match(markdown, /https:\/\/jobs\.example\.test\/apply/);
  assert.match(markdown, /https:\/\/cdn\.example\.test\/logo\.png/);
  assert.match(markdown, /https:\/\/jobs\.example\.test\/submit/);
});

test("clicking a captured link still works after render shortens its target", async () => {
  await page.setContent(`<!doctype html>
    <html lang="en">
      <head><title>Harbours</title></head>
      <body>
        <h1>Harbours</h1>
        <p><a href="${server.origin}/article?h=1#details">Port Example</a></p>
      </body>
    </html>`);
  const snapshotter = createSnapshotter();
  const captured = await snapshotter.capture(page);
  const link = captured.state.elements.find((element) => element.key.label === "Port Example");
  assert.ok(link);
  assert.equal(link.key.role, "link");
  const markdown = render(captured.state, browserOptions);
  const json = JSON.stringify({ text: markdown });
  assert.match(markdown, /Port Example/);
  assert.equal(markdown.includes("h=1"), false, markdown);
  assert.equal(json.includes("h=1"), false, json);

  const handle = captured.handles.get(link.ref);
  assert.ok(handle);
  await handle.click();
  await page.waitForURL(/\/article\?h=1/);
  assert.equal(new URL(page.url()).searchParams.get("h"), "1");
});

test("a listing capture keeps element keys while rendered output hides query strings", async () => {
  await page.goto(`${server.url("listing")}?token=${TOKEN}#list`);
  const snapshotter = createSnapshotter();
  const { state, handles } = await snapshotter.capture(page);
  assert.equal(state.url.includes(TOKEN), true);
  const rendered = render(state, browserOptions);
  assert.equal(rendered.includes(TOKEN), false, rendered);
  assert.equal(rendered.includes("#list"), false, rendered);
  const port = state.elements.find((element) => element.key.label === "Port Example");
  assert.ok(port);
  assert.equal(port.key.role, "link");
  assert.equal(handles.get(port.ref) !== undefined, true);
});
