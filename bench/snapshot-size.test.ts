import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, type Browser } from "playwright";
import { createSnapshotter, render, renderDiff } from "../src/snapshot/index.ts";
import { startFixtureServer, type FixtureServer } from "../test/support/fixture-server.ts";

const options = { tier: "browser" as const, budget: 2_000 };

function tokens(text: string): number {
  return Math.ceil(text.length / 4);
}

test("CI checks fixture snapshot size against the spec 04 limits: job-form at most 800, the country diff at most 100", async () => {
  let server: FixtureServer | undefined;
  let browser: Browser | undefined;
  try {
    server = await startFixtureServer();
    browser = await chromium.launch();
    const page = await browser.newPage();
    await page.goto(server.url("job-form"));
    const snapshotter = createSnapshotter();
    const before = await snapshotter.capture(page);
    const full = render(before.state, options);
    assert.ok(tokens(full) <= 800, `job-form snapshot is ${String(tokens(full))} estimated tokens`);

    await page.getByRole("combobox", { name: "Country" }).click();
    await page.getByRole("option", { name: "Canada" }).click();
    await page.getByLabel("Province").waitFor();
    const after = await snapshotter.capture(page);
    const diff = renderDiff(before.state, after.state, options);
    assert.ok(tokens(diff) <= 100, `country diff is ${String(tokens(diff))} estimated tokens`);
  } finally {
    await browser?.close();
    await server?.close();
  }
});
