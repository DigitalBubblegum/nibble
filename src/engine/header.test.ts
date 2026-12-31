import assert from "node:assert/strict";
import { test } from "node:test";
import { ResultHeader } from "./header.ts";

test("a session header is one compact line: session <id> · <status>", () => {
  assert.equal(ResultHeader.line("s1a2b3c", "ready"), "session s1a2b3c · ready");
  assert.equal(ResultHeader.line("s1a2b3c", "needs-approval"), "session s1a2b3c · needs-approval");
  assert.equal(ResultHeader.line("s1a2b3c", "blocked"), "session s1a2b3c · blocked");
  assert.equal(ResultHeader.line("s1a2b3c", "failed"), "session s1a2b3c · failed");
  assert.equal(ResultHeader.line("s1a2b3c", "finished"), "session s1a2b3c · finished");
});

test("Result text is prefixed with the header once", () => {
  assert.equal(
    ResultHeader.apply("s1a2b3c", "ready", "Closed the session."),
    "session s1a2b3c · ready\nClosed the session.",
  );
  assert.equal(
    ResultHeader.apply("s1a2b3c", "ready", "session s1a2b3c · ready\nAlready headed."),
    "session s1a2b3c · ready\nAlready headed.",
  );
});

test("with no session the header is left out", () => {
  assert.equal(ResultHeader.line("", "ready"), "");
  assert.equal(ResultHeader.apply("", "ready", "Cannot open this URL."), "Cannot open this URL.");
  assert.equal(ResultHeader.apply(undefined, "ready", "Cannot open this URL."), "Cannot open this URL.");
});

test("the header never includes a typed value, a secret or a full URL", () => {
  const header = ResultHeader.line("s1a2b3c", "ready");
  assert.equal(header.includes("MARKER-7f3a9c"), false);
  assert.equal(header.includes("http://"), false);
  assert.equal(header.includes("https://"), false);
  assert.equal(header.includes("?"), false);
  assert.match(header, /^session s1a2b3c · ready$/);
});
