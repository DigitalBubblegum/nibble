import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { Tokens } from "./tokens.ts";

async function recorded(name: string): Promise<string> {
  return readFile(new URL(`./recorded/${name}`, import.meta.url), "utf8");
}

test("grading and token arithmetic are tested with recorded output, including failed and incomplete runs", async () => {
  const success = Tokens.parse(await recorded("success.jsonl"));
  assert.equal(success.status, "complete");
  assert.equal(success.turns.length, 2);
  const first = success.turns[0];
  const second = success.turns[1];
  assert.ok(first);
  assert.ok(second);
  assert.equal(first.input, 100);
  assert.equal(first.cacheWrite, 900);
  assert.equal(first.cacheRead, 0);
  assert.equal(first.output, 40);
  assert.equal(second.input, 10);
  assert.equal(second.cacheRead, 1000);
  assert.equal(second.output, 15);

  const firstInput = 100 + 900 + 0;
  const lastInput = 10 + 0 + 1000;
  assert.equal(success.fixedOverhead(), firstInput);
  assert.equal(success.contextTokens(), lastInput - firstInput + 15);
  assert.deepEqual(success.totalUsage(), {
    input: 110,
    cacheWrite: 900,
    cacheRead: 1000,
    output: 55,
  });
  assert.equal(success.costUsd, 0.012);
  assert.equal(success.durationMs, 1500);
  assert.equal(success.answer, "Sample Bay range is 11.7 metres.");

  const failed = Tokens.parse(await recorded("failed.jsonl"));
  assert.equal(failed.status, "failed");
  assert.equal(failed.turns.length, 1);
  assert.equal(failed.contextTokens(), 12);
  assert.equal(failed.totalUsage().output, 12);

  const incomplete = Tokens.parse(await recorded("incomplete.jsonl"));
  assert.equal(incomplete.status, "incomplete");
  assert.equal(incomplete.turns.length, 2);
  const incFirst = 50 + 200;
  const incLast = 5 + 250;
  assert.equal(incomplete.contextTokens(), incLast - incFirst + 6);
});

test("duplicate assistant lines for one message id are counted once", async () => {
  const parsed = Tokens.parse(await recorded("success.jsonl"));
  assert.equal(parsed.turns.length, 2);
  assert.equal(parsed.totalUsage().input, 110);
});

test("cached input is included in context size and is not added twice", async () => {
  const parsed = Tokens.parse(await recorded("success.jsonl"));
  const last = parsed.turns[1];
  assert.ok(last);
  assert.equal(Tokens.turnInput(last), 1010);
  assert.notEqual(Tokens.turnInput(last), last.input);
});
