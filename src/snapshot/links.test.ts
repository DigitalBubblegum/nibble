import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import type { PageState } from "../contracts.ts";
import { startFixtureServer, type FixtureServer } from "../../test/support/fixture-server.ts";
import { createSnapshotter, render, renderDiff } from "./index.ts";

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

test("reader markdown links with escaped parentheses drop the query and keep the path", () => {
  const state = pageState({
    content: `[Wiki](https://jobs.example.test/wiki/Foo_\\(bar\\)?token=${TOKEN})`,
  });
  const markdown = render(state, httpOptions);
  assert.equal(markdown.includes(TOKEN), false, markdown);
  assert.equal(markdown.includes("token="), false, markdown);
  assert.match(markdown, /\[Wiki\]\(https:\/\/jobs\.example\.test\/wiki\/Foo_\\\(bar\\\)\?…\)/);
});

test("a markdown link target escapes backslashes as well as parentheses", () => {
  const state = pageState({
    content: String.raw`[Path](/wiki/Foo\\bar?token=${TOKEN})`,
  });
  const markdown = render(state, httpOptions);
  assert.equal(markdown.includes(TOKEN), false, markdown);
  assert.equal(markdown.includes(String.raw`/wiki/Foo\\bar`), true, markdown);
});

test("a query that contains an escaped parenthesis does not leak the rest of the query", () => {
  const state = pageState({
    content: `[QueryParen](https://jobs.example.test/path?q=a\\)b&token=${TOKEN})`,
  });
  const markdown = render(state, httpOptions);
  assert.equal(markdown.includes(TOKEN), false, markdown);
  assert.equal(markdown.includes("token="), false, markdown);
  assert.match(markdown, /https:\/\/jobs\.example\.test\/path/);
});

test("a link label and field value that are URLs with parentheses drop the query", async () => {
  const href = `https://jobs.example.test/wiki/Foo_(bar)?token=${TOKEN}`;
  await page.setContent(`<!doctype html>
    <html lang="en">
      <head><title>Named URL</title></head>
      <body>
        <a href="${href}">${href}</a>
        <label>Site <input value="${href}" /></label>
      </body>
    </html>`);
  const snapshotter = createSnapshotter();
  const before = await snapshotter.capture(page);
  const rendered = render(before.state, browserOptions);
  assert.equal(rendered.includes(TOKEN), false, rendered);
  const link = before.state.elements.find((element) => element.key.role === "link");
  assert.ok(link);
  assert.equal(link.key.label.includes(TOKEN), true);

  await page.locator("input").fill(`https://jobs.example.test/wiki/Foo_(bar)?token=${TOKEN}-next`);
  const after = await snapshotter.capture(page);
  const diff = renderDiff(before.state, after.state, browserOptions);
  assert.equal(diff.includes(TOKEN), false, diff);
  assert.equal(diff.includes(`${TOKEN}-next`), false, diff);
});

test("mailto links keep the address and drop the query", () => {
  const state = pageState({
    content: "[Email HR](mailto:hr@example.test?subject=Job)",
  });
  const markdown = render(state, httpOptions);
  assert.equal(markdown.includes("subject=Job"), false, markdown);
  assert.equal(markdown.includes("mailto://"), false, markdown);
  assert.match(markdown, /mailto:hr@example\.test/);
});

test("select options keep their exact labels so a choice can still be matched", () => {
  const first = `https://jobs.example.test/pick?id=1&token=${TOKEN}`;
  const second = `https://jobs.example.test/pick?id=2&token=${TOKEN}`;
  const state = pageState({
    elements: [
      {
        ref: "e1",
        key: { role: "select", label: "Pick", nth: 0, frames: [] },
        options: [first, second],
        value: first,
      },
    ],
  });
  const markdown = render(state, browserOptions);
  assert.equal(markdown.includes(first), true, markdown);
  assert.equal(markdown.includes(second), true, markdown);
});

test("an escaped Wikipedia markdown link keeps the path and drops the query", () => {
  const state = pageState({
    content: "[Mercury](https://en.wikipedia.org/wiki/Mercury_\\(planet\\)?lang=en)",
  });
  const markdown = render(state, httpOptions);
  assert.equal(markdown.includes("Mercury_\\(planet\\)"), true, markdown);
  assert.equal(markdown.includes("?…"), true, markdown);
  assert.equal(markdown.includes("lang=en"), false, markdown);
});

test("an unescaped Wikipedia markdown link with balanced parens drops query and fragment", () => {
  const state = pageState({
    content: "[Mercury](https://en.wikipedia.org/wiki/Mercury_(planet)?lang=en#x)",
  });
  const markdown = render(state, httpOptions);
  assert.equal(markdown.includes("lang=en"), false, markdown);
  assert.equal(markdown.includes("#x"), false, markdown);
  assert.equal(markdown.includes("?…"), true, markdown);
  assert.match(markdown, /Mercury_(\\\()?planet(\\\))?/);
});

test("a bare Wikipedia URL in text drops the query and fragment", () => {
  const state = pageState({
    content: "See https://en.wikipedia.org/wiki/Mercury_(planet)?lang=en#x for the orbit.",
  });
  const markdown = render(state, httpOptions);
  assert.equal(markdown.includes("lang=en"), false, markdown);
  assert.equal(markdown.includes("#x"), false, markdown);
  assert.equal(markdown.includes("https://en.wikipedia.org/wiki/Mercury_(planet)"), true, markdown);
  assert.equal(markdown.includes("?…"), true, markdown);
});

test("a bare URL with escaped parentheses drops the query and keeps the path", () => {
  const state = pageState({
    content: "See https://en.wikipedia.org/wiki/Mercury_\\(planet\\)?lang=en#x now",
  });
  const markdown = render(state, httpOptions);
  assert.equal(markdown.includes("lang=en"), false, markdown);
  assert.equal(markdown.includes("#x"), false, markdown);
  assert.equal(markdown.includes("Mercury_/(planet/)"), false, markdown);
  assert.equal(markdown.includes("Mercury_\\(planet\\)"), true, markdown);
  assert.equal(markdown.includes("?…"), true, markdown);
});

test("a bare URL inside prose parentheses keeps the closing paren as prose", () => {
  const state = pageState({
    content: "(see https://ex.test/a?b=1)",
  });
  const markdown = render(state, httpOptions);
  assert.equal(markdown.includes("b=1"), false, markdown);
  assert.equal(markdown.includes("(see https://ex.test/a?…)"), true, markdown);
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
