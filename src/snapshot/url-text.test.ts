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

test("a bare URL loses its whole query even when the query holds quotes, brackets or parentheses", () => {
  for (const query of ["q=it's&token=", 'q="a"&token=', "q=<x>&token=", "a=1)&token=", "a=]&token="]) {
    const out = shortenUrlsInText(`see https://a.test/b?${query}${SECRET} ok`);
    assert.equal(out.includes(SECRET), false, out);
    assert.equal(out, "see https://a.test/b?… ok");
  }
  const escaped = shortenUrlsInText(String.raw`see https://a.test/b\?q=it's&token=${SECRET} ok`);
  assert.equal(escaped.includes(SECRET), false, escaped);
});

test("a bare URL is found right after an underscore, an escape or a digit", () => {
  for (const before of ["_", "foo_", String.raw`foo\_`, "1"]) {
    const out = shortenUrlsInText(`${before}https://a.test/b?token=${SECRET}_`);
    assert.equal(out.includes(SECRET), false, out);
    assert.equal(out, `${before}https://a.test/b?…_`);
  }
});

test("a URL inside a markdown link title drops its query", () => {
  const out = shortenUrlsInText(
    `A [link](https://ex.test/p?t=${SECRET} "mirror https://ex.test/m?t=${SECRET}") here`,
  );
  assert.equal(out, 'A [link](https://ex.test/p?… "mirror https://ex.test/m?…") here');
});

test("a bare mailto address drops its query", () => {
  const out = shortenUrlsInText(`write to mailto:hr@ex.test?subject=${SECRET} today`);
  assert.equal(out, "write to mailto:hr@ex.test?… today");
});

test("a link whose text is its own URL keeps its markdown shape", () => {
  assert.equal(
    shortenUrlsInText(`[https://ex.test/share?t=${SECRET}](https://ex.test/share?t=${SECRET})`),
    "[https://ex.test/share?…](https://ex.test/share?…)",
  );
  assert.equal(
    shortenUrlsInText(`[https://ex.test/p](https://ex.test/p?t=${SECRET}).`),
    "[https://ex.test/p](https://ex.test/p?…).",
  );
});

test("an unclosed link target does not stop later link targets being shortened", () => {
  const out = shortenUrlsInText(`a ](oops then [b](/rel?token=${SECRET})`);
  assert.equal(out.includes(SECRET), false, out);
  assert.equal(out.endsWith("[b](/rel?…)"), true, out);
});

test("an attribute value keeps its whole query out even when it holds the other quote", () => {
  const out = shortenUrlsInText(`<a href="/a?x='1'&token=${SECRET}">go</a>`);
  assert.equal(out, '<a href="/a?…">go</a>');
});
