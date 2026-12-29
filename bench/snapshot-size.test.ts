import assert from "node:assert/strict";
import { test } from "node:test";

test("CI checks fixture snapshot size against spec 04 limits once snapshot is merged", async () => {
  let snapshot: { createSnapshotter?: unknown; render?: unknown } | undefined;
  try {
    const snapshotModule = "../src/snapshot/index.ts";
    snapshot = (await import(snapshotModule)) as {
      createSnapshotter?: unknown;
      render?: unknown;
    };
  } catch {
    snapshot = undefined;
  }
  if (snapshot?.createSnapshotter === undefined || snapshot.render === undefined) {
    assert.equal(snapshot, undefined);
    return;
  }
  const { chromium } = await import("playwright");
  const { startFixtureServer } = await import("../test/support/fixture-server.ts");
  const server = await startFixtureServer();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(server.url("job-form"));
    const capturer = (
      snapshot.createSnapshotter as () => { capture: (page: unknown) => Promise<{ state: unknown }> }
    )();
    const captured = await capturer.capture(page);
    const render = snapshot.render as (state: unknown, options: { tier: string; budget: number }) => string;
    const text = render(captured.state, { tier: "browser", budget: 2000 });
    const tokens = Math.ceil(text.length / 4);
    assert.ok(tokens <= 800, `job-form snapshot is ${String(tokens)} estimated tokens`);
  } finally {
    await browser.close();
    await server.close();
  }
});
