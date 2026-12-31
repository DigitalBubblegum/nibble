import assert from "node:assert/strict";
import { test } from "node:test";
import { shortenUrlsInText } from "./text.ts";

const SECRET = "nibble-secret-not-real";

test("a markdown-escaped character in a bare URL keeps the path as written", () => {
  const out = shortenUrlsInText(String.raw`See https://ex.test/my\_page?token=${SECRET} now`);
  assert.equal(out.includes(SECRET), false, out);
  assert.equal(out.includes(String.raw`https://ex.test/my\_page?…`), true, out);
  assert.equal(out.includes("/my/_page"), false, out);
});

test("a markdown-escaped character in a link target keeps the path as written", () => {
  const out = shortenUrlsInText(String.raw`[Doc](https://ex.test/a\_b?token=${SECRET})`);
  assert.equal(out.includes(SECRET), false, out);
  assert.equal(out, "[Doc](https://ex.test/a_b?…)");
});

test("userinfo is stripped even when the URL does not parse", () => {
  const out = shortenUrlsInText(`go http://user:${SECRET}@host.test:99999/x?token=${SECRET}`);
  assert.equal(out.includes(SECRET), false, out);
  assert.equal(out.includes("http://host.test:99999/x?…"), true, out);
});

test("bare URLs with other schemes drop userinfo, query and fragment", () => {
  const out = shortenUrlsInText(
    `ftp://user:${SECRET}@files.test/a and wss://ex.test/s?token=${SECRET} and git+ssh://ex.test/r#${SECRET}`,
  );
  assert.equal(out.includes(SECRET), false, out);
  assert.equal(out, "ftp://files.test/a and wss://ex.test/s?… and git+ssh://ex.test/r");
});

test("an @ in the query does not change the host that is shown", () => {
  const out = shortenUrlsInText(`[Next](https://ex.test/?next=a@evil.test/x&token=${SECRET})`);
  assert.equal(out, "[Next](https://ex.test/?…)");
});
