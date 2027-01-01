import assert from "node:assert/strict";
import { test } from "node:test";
import type { PageState } from "../contracts.ts";
import { render } from "./index.ts";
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

test("a link-like sequence inside a bare URL's query does not end the URL", () => {
  for (const input of [
    `https://a.test/?a=](x)${SECRET}`,
    `see https://a.test/p?a=1](y)&b=${SECRET} end`,
    `https://a.test/p#](x)${SECRET}`,
    String.raw`[https://a.test/?a=\](x)${SECRET}](https://a.test/p)`,
  ]) {
    const out = shortenUrlsInText(input);
    assert.equal(out.includes(SECRET), false, out);
  }
  assert.equal(
    shortenUrlsInText(String.raw`[https://a.test/?a=\](x)${SECRET}](https://a.test/p)`),
    "[https://a.test/?…](https://a.test/p)",
  );
});

test("a bare URL in inline code or before full-width punctuation leaves the text after it", () => {
  assert.equal(
    shortenUrlsInText(`Call \`https://api.test/v1/items?key=${SECRET}\` first`),
    "Call `https://api.test/v1/items?…` first",
  );
  assert.equal(
    shortenUrlsInText(`见https://ex.test/a?t=${SECRET}。然后继续`),
    "见https://ex.test/a?…。然后继续",
  );
});

test("an angle-bracket link target with an escaped > drops its whole query", () => {
  const out = shortenUrlsInText(String.raw`![](</i.png?t=a b\>${SECRET}>)`);
  assert.equal(out.includes(SECRET), false, out);
  assert.equal(out, "![](</i.png?…>)");
});

test("a relative reference definition drops its query", () => {
  const out = shortenUrlsInText(`[ref]: /p?t=${SECRET} "Title"`);
  assert.equal(out, '[ref]: /p?… "Title"');
});

test("unquoted and less common URL attributes drop their query", () => {
  const out = shortenUrlsInText(
    `<a href=/a?t=${SECRET}>x</a> <button formaction="/go?t=${SECRET}"> <video poster='/p.png?t=${SECRET}'>`,
  );
  assert.equal(out, `<a href=/a?…>x</a> <button formaction="/go?…"> <video poster='/p.png?…'>`);
});

test("an apostrophe in a URL's path does not end the URL", () => {
  const cases: [string, string][] = [
    [`Visit https://a.test/it's?q=${SECRET} now`, "Visit https://a.test/it's?… now"],
    [
      `[https://a.test/it's?q=${SECRET}](https://a.test/it's?q=${SECRET})`,
      "[https://a.test/it's?…](https://a.test/it's?…)",
    ],
    [`see https://a.test/(x)'s?q=${SECRET}.`, "see https://a.test/(x)'s?…."],
    [`'https://a.test/what's-new?q=${SECRET}'`, "'https://a.test/what's-new?…'"],
  ];
  for (const [input, expected] of cases) {
    assert.equal(shortenUrlsInText(input), expected);
  }
  assert.equal(
    shortenUrlsInText("'https://a.test/plain' and https://a.test/it's"),
    "'https://a.test/plain' and https://a.test/it's",
  );
});

test("an unmatched closing parenthesis inside a URL's path does not end the URL", () => {
  assert.equal(shortenUrlsInText(`go https://a.test/p)x?q=${SECRET} now`), "go https://a.test/p)x?… now");
  assert.equal(shortenUrlsInText(`(see https://a.test/p)`), "(see https://a.test/p)");
  assert.equal(shortenUrlsInText(`(see https://a.test/p), then`), "(see https://a.test/p), then");
});

test("a URL right after a backslash that is not an escape is still shortened", () => {
  assert.equal(shortenUrlsInText(`\\https://a.test/p?q=${SECRET}`), "\\https://a.test/p?…");
});

test("very long lines are shortened in linear time", () => {
  const size = 200_000;
  const inputs = [
    "](".repeat(size / 2),
    "[](".repeat(size / 3),
    "](<".repeat(size / 3),
    "a.".repeat(size / 2),
    "a1".repeat(size / 2),
    "x-".repeat(size / 2),
    `[https://h.test/?${"](".repeat(size / 2)}`,
    `https://h.test/p${".".repeat(size)}`,
    `https://h.test/p?${".".repeat(size)}`,
    'href="'.repeat(size / 6),
    "(".repeat(size),
    `[x](${"(".repeat(size)}`,
    "\\".repeat(size),
    "a://<".repeat(size / 5),
    "[a://x)".repeat(size / 7),
    `[x](a ${"](a ".repeat(size / 4)}${")".repeat(size / 4 + 1)}`,
    "[x](a ".repeat(size / 6),
    'https://a.test/p")'.repeat(size / 18),
  ];
  for (const input of inputs) {
    const started = performance.now();
    shortenUrlsInText(input);
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 1_500, `${input.slice(0, 12)}… took ${Math.round(elapsed).toString()} ms`);
  }
});

test("rendering a long field value made of nested link titles finishes quickly", () => {
  const value = `[x](a ${"](a ".repeat(25_000)}${")".repeat(25_001)}`;
  const state: PageState = {
    documentId: "nested",
    url: "https://a.test/form",
    title: value,
    content: value,
    elements: [{ ref: "e1", key: { role: "textbox", label: value, nth: 0, frames: [] }, value }],
    messages: [value],
  };
  const started = performance.now();
  render(state, { tier: "browser", budget: 2_000 });
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 1_500, `render took ${Math.round(elapsed).toString()} ms`);
});

test("a URL in a link title is shortened without treating the title as more links", () => {
  assert.equal(
    shortenUrlsInText(`[a](/p "see https://a.test/x?q=${SECRET} ](b) https://a.test/y#${SECRET}")`),
    '[a](/p "see https://a.test/x?… ](b) https://a.test/y")',
  );
});

test("two links side by side keep each other's userinfo and query out", () => {
  for (const [input, expected] of [
    [
      `(see https://a.test/p)[b](https://u:${SECRET}@h.test/x?y=${SECRET})`,
      "(see https://a.test/p)[b](https://h.test/x?…)",
    ],
    [
      `Mirror "https://a.test/"[b](https://u:${SECRET}@h.test/x?y=1)`,
      'Mirror "https://a.test/"[b](https://h.test/x?…)',
    ],
    [
      `<https://a.test>![logo](https://u:${SECRET}@cdn.test/l.png?v=1)`,
      "<https://a.test>![logo](https://cdn.test/l.png?…)",
    ],
    [`["https://a.test/x","https://u:${SECRET}@c.test/z?k=1"]`, '["https://a.test/x","https://c.test/z?…"]'],
  ] as const) {
    assert.equal(shortenUrlsInText(input), expected);
  }
});

test("a query parameter named like an HTML attribute does not break the link", () => {
  assert.equal(
    shortenUrlsInText(`[Reset](/reset?token=${SECRET}&src=email#form) and ![](/p.gif?uid=${SECRET}&href=x)`),
    "[Reset](/reset?…) and ![](/p.gif?…)",
  );
  assert.equal(
    shortenUrlsInText(`[Read](https://h.test/?src=y#z)![logo](https://h.test/a.png?t=${SECRET})`),
    "[Read](https://h.test/?…)![logo](https://h.test/a.png?…)",
  );
  assert.equal(shortenUrlsInText(`<img src="/a.png?t=${SECRET}">`), '<img src="/a.png?…">');
});

test("a URL glued to a following link or image does not swallow it", () => {
  for (const [input, expected] of [
    [
      `See https://a.test/p[b](https://u:${SECRET}@h.test/x?y=1)`,
      "See https://a.test/p[b](https://h.test/x?…)",
    ],
    [
      `See https://a.test/p![x](https://u:${SECRET}@h.test/i.png?sig=1)`,
      "See https://a.test/p![x](https://h.test/i.png?…)",
    ],
    [`\`https://a.test/p\`[b](https://u:${SECRET}@h.test/)`, "`https://a.test/p`[b](https://h.test/)"],
    [`https://a.test/p**[b](https://u:${SECRET}@h.test/)**`, "https://a.test/p**[b](https://h.test/)**"],
    [`http://[::1]:8080/x?t=${SECRET}`, "http://[::1]:8080/x?…"],
  ] as const) {
    assert.equal(shortenUrlsInText(input), expected);
  }
});
