import assert from "node:assert/strict";
import { test } from "node:test";
import { RunsFileReader } from "./runs-file.ts";

const good = {
  arm: "playwright-mcp",
  task: "job-form",
  repeat: 1,
  status: "complete",
  correct: true,
  contextTokens: 120,
  fixedOverhead: 1000,
  usage: { input: 10, cacheWrite: 5, cacheRead: 100, output: 20 },
  costUsd: 0.01,
  durationMs: 1000,
  turns: 3,
  dropped: false,
  rawFile: "runs.raw/playwright-mcp-job-form-1.jsonl",
};

function body(run: unknown): unknown {
  return {
    model: "m",
    reportedModels: ["m"],
    date: "2026-12-30",
    toolVersions: { "claude-code": "1" },
    runs: [run],
  };
}

test("the runs file is validated before the report uses it", () => {
  assert.equal(RunsFileReader.parse(body(good)).runs[0]?.contextTokens, 120);
  const cases: [unknown, RegExp][] = [
    [null, /runs\[0\] must be a JSON object/],
    ["x", /runs\[0\] must be a JSON object/],
    [{ ...good, status: "done" }, /status must be one of/],
    [{ ...good, contextTokens: Number.NaN }, /contextTokens must be a finite number/],
    [{ ...good, turns: -1 }, /turns must be a whole number/],
    [{ ...good, usage: { input: 1 } }, /usage\.cacheWrite/],
    [{ ...good, dropped: true }, /dropped run needs a reason/],
    [{ ...good, dropReason: "why" }, /not dropped/],
    [{ ...good, arm: "Bad | arm" }, /arm must be a lower-case id/],
    [{ ...good, rawFile: "../../etc/passwd" }, /relative path/],
    [{ ...good, costUsd: "1" }, /costUsd/],
  ];
  for (const [run, message] of cases) {
    assert.throws(() => RunsFileReader.parse(body(run)), message);
  }
  assert.throws(() => RunsFileReader.parse({ ...(body(good) as object), date: "today" }), /date/);
  assert.throws(() => RunsFileReader.parse([]), /must be a JSON object/);
});

test("text that would break the markdown report is refused", () => {
  const base = body(good) as Record<string, unknown>;
  assert.throws(
    () => RunsFileReader.parse({ ...base, toolVersions: { "x\n# heading": "1" } }),
    /bad tool name/,
  );
  assert.throws(
    () => RunsFileReader.parse({ ...base, toolVersions: { "claude-code": "1 | 2" } }),
    /one line/,
  );
  assert.throws(() => RunsFileReader.parse({ ...base, model: "a\nb" }), /one line/);
});
