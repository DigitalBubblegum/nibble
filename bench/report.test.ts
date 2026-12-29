import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Report, type RunRecord } from "./report.ts";

function run(partial: Partial<RunRecord> & Pick<RunRecord, "arm" | "task" | "repeat">): RunRecord {
  return {
    status: "complete",
    correct: true,
    contextTokens: 100,
    fixedOverhead: 1000,
    usage: { input: 200, cacheWrite: 50, cacheRead: 150, output: 20 },
    costUsd: 0.01,
    durationMs: 1000,
    turns: 4,
    dropped: false,
    ...partial,
  };
}

test("the report states whether the 80% target was met, whichever way it goes", () => {
  const met = new Report({
    model: "claude-sonnet-5",
    date: "2026-12-29",
    toolVersions: { screenshots: "playwright-mcp", nibble: "nibble" },
    runs: [
      run({ arm: "screenshots", task: "job-form", repeat: 1, contextTokens: 1000 }),
      run({ arm: "nibble", task: "job-form", repeat: 1, contextTokens: 150 }),
    ],
  }).build();
  assert.equal(met.target80.met, true);
  assert.match(met.markdown, /80% target was met/);

  const missed = new Report({
    model: "claude-sonnet-5",
    date: "2026-12-29",
    toolVersions: { screenshots: "playwright-mcp", nibble: "nibble" },
    runs: [
      run({ arm: "screenshots", task: "job-form", repeat: 1, contextTokens: 1000 }),
      run({ arm: "nibble", task: "job-form", repeat: 1, contextTokens: 400 }),
    ],
  }).build();
  assert.equal(missed.target80.met, false);
  assert.match(missed.markdown, /80% target was not met/);
});

test("median and range use every run, and failures stay listed", () => {
  const report = new Report({
    model: "claude-sonnet-5",
    date: "2026-12-29",
    toolVersions: { screenshots: "1" },
    runs: [
      run({ arm: "screenshots", task: "article", repeat: 1, contextTokens: 10 }),
      run({ arm: "screenshots", task: "article", repeat: 2, contextTokens: 30 }),
      run({ arm: "screenshots", task: "article", repeat: 3, contextTokens: 20 }),
      run({
        arm: "screenshots",
        task: "article",
        repeat: 4,
        contextTokens: 40,
        correct: false,
        status: "failed",
      }),
      run({
        arm: "screenshots",
        task: "article",
        repeat: 5,
        contextTokens: 50,
        correct: false,
        status: "incomplete",
      }),
    ],
  }).build();
  const cell = report.cells.find((item) => item.arm === "screenshots" && item.task === "article");
  assert.ok(cell);
  assert.equal(cell.n, 5);
  assert.equal(cell.context.median, 30);
  assert.equal(cell.context.min, 10);
  assert.equal(cell.context.max, 50);
  assert.equal(report.failures.length, 2);
  assert.match(report.markdown, /failed/);
  assert.match(report.markdown, /incomplete/);
});

test("one command creates the report as JSON and markdown", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nibble-bench-"));
  const input = join(dir, "runs.json");
  const jsonOut = join(dir, "report.json");
  const mdOut = join(dir, "report.md");
  const { writeFile } = await import("node:fs/promises");
  await writeFile(
    input,
    JSON.stringify({
      model: "claude-sonnet-5",
      date: "2026-12-29",
      toolVersions: { screenshots: "playwright-mcp" },
      runs: [run({ arm: "screenshots", task: "article", repeat: 1 })],
    }),
  );
  const { spawnSync } = await import("node:child_process");
  const result = spawnSync(
    process.execPath,
    ["bench/make-report.ts", "--in", input, "--json", jsonOut, "--md", mdOut],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(await readFile(jsonOut, "utf8")) as { target80: { met: boolean | null } };
  assert.equal(parsed.target80.met, null);
  const markdown = await readFile(mdOut, "utf8");
  assert.match(markdown, /80% target/);
});
