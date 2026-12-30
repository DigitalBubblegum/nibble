import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { Fixtures } from "./fixtures.ts";

test("the benchmark serves the shared test fixture pages, plus ten job-form variants", async () => {
  const fixtures = new Fixtures();
  await fixtures.start();
  try {
    const shared = await readFile(new URL("../test/fixtures/article.html", import.meta.url), "utf8");
    assert.equal(await (await fetch(fixtures.url("article"))).text(), shared);

    // The shared server's behaviour, not a copy: the country list filters on ?q= and has 15 entries.
    const all = (await (await fetch(fixtures.url("api/countries"))).json()) as string[];
    assert.equal(all.length, 15);
    const filtered = (await (await fetch(fixtures.url("api/countries?q=can"))).json()) as string[];
    assert.deepEqual(filtered, ["Canada"]);
    assert.equal((await fetch(fixtures.url("recaptcha/frame"))).status, 200);

    const variant = await (await fetch(fixtures.url("job-form/7"))).text();
    assert.match(variant, /Apply: Backend Engineer 7/);
    assert.match(variant, /action="\/submit\/job-form\/7"/);
    assert.equal((await fetch(fixtures.url("job-form/11"))).status, 404);

    const form = new FormData();
    form.append("email", "sam@example.test");
    await fetch(fixtures.url("submit/job-form/7"), { method: "POST", body: form });
    assert.deepEqual(fixtures.submissions, [{ form: "job-form/7", fields: { email: ["sam@example.test"] } }]);
    fixtures.clearSubmissions();
    assert.deepEqual(fixtures.submissions, []);
  } finally {
    await fixtures.close();
  }
});
