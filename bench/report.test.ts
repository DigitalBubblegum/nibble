import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Report, type RunRecord, type RunsFile } from "./report.ts";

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
    model: "claude-sonnet-5-6",
    reportedModels: ["claude-sonnet-5-6"],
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
    model: "claude-sonnet-5-6",
    reportedModels: ["claude-sonnet-5-6"],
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
    model: "claude-sonnet-5-6",
    reportedModels: ["claude-sonnet-5-6"],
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
  assert.equal(cell.succeeded, 3);
  assert.deepEqual(cell.context, { median: 20, min: 10, max: 30 });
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
      model: "claude-sonnet-5-6",
      reportedModels: ["claude-sonnet-5-6"],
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

function file(runs: RunRecord[], model = "claude-sonnet-5-6"): RunsFile {
  return {
    model,
    reportedModels: [model],
    date: "2026-12-30",
    toolVersions: { "claude-code": "2.1.358" },
    runs,
  };
}

test("failed or incomplete Nibble runs never count as 0 tokens or meet the 80% target", () => {
  const shots = [1, 2, 3, 4, 5].map((repeat) =>
    run({ arm: "screenshots", task: "job-form", repeat, contextTokens: 1000 }),
  );
  const broken = [1, 2, 3, 4, 5].map((repeat) =>
    run({
      arm: "nibble",
      task: "job-form",
      repeat,
      status: "incomplete",
      correct: false,
      contextTokens: 0,
      usage: { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 },
    }),
  );
  const report = new Report(file([...shots, ...broken])).build();
  assert.equal(report.target80.met, false);
  assert.doesNotMatch(report.markdown, /target was met/);
  assert.match(report.markdown, /Nibble runs failed or were wrong on job-form \(5 of 5\)/);
  const cell = report.cells.find((item) => item.arm === "nibble");
  assert.ok(cell);
  assert.equal(cell.context, null);
  assert.equal(cell.succeeded, 0);

  const oneFailed = new Report(
    file([
      ...shots,
      run({ arm: "nibble", task: "job-form", repeat: 1, contextTokens: 50 }),
      broken[1] as RunRecord,
    ]),
  ).build();
  assert.equal(oneFailed.target80.met, false);
});

test("the 80% target is checked per task, against the screenshot run of the same task", () => {
  const report = new Report(
    file([
      run({ arm: "screenshots", task: "job-form", repeat: 1, contextTokens: 1000 }),
      run({ arm: "screenshots", task: "article", repeat: 1, contextTokens: 100 }),
      run({ arm: "nibble", task: "job-form", repeat: 1, contextTokens: 150 }),
    ]),
  ).build();
  assert.deepEqual(
    report.target80.perTask.map((item) => item.task),
    ["job-form"],
  );
  assert.equal(report.target80.met, true);

  const weak = new Report(
    file([
      run({ arm: "screenshots", task: "job-form", repeat: 1, contextTokens: 1000 }),
      run({ arm: "screenshots", task: "article", repeat: 1, contextTokens: 1000 }),
      run({ arm: "nibble", task: "job-form", repeat: 1, contextTokens: 100 }),
      run({ arm: "nibble", task: "article", repeat: 1, contextTokens: 500 }),
    ]),
  ).build();
  assert.equal(weak.target80.met, false);
  assert.equal(weak.target80.saving, 0.5);
});

test("a zero screenshot median or mixed models leave the target not evaluated", () => {
  const zero = new Report(
    file([
      run({ arm: "screenshots", task: "job-form", repeat: 1, contextTokens: 0 }),
      run({ arm: "nibble", task: "job-form", repeat: 1, contextTokens: 0 }),
    ]),
  ).build();
  assert.equal(zero.target80.met, null);

  const mixed = new Report([
    file([run({ arm: "screenshots", task: "job-form", repeat: 1, contextTokens: 1000 })], "a-model"),
    file([run({ arm: "nibble", task: "job-form", repeat: 1, contextTokens: 10 })], "b-model"),
  ]).build();
  assert.equal(mixed.target80.met, null);
  assert.match(mixed.markdown, /different models/);
});

test("the report gives fixed overhead, total usage and cost, and ranges for time and turns", () => {
  const report = new Report(
    file([
      run({
        arm: "playwright-mcp",
        task: "article",
        repeat: 1,
        fixedOverhead: 900,
        durationMs: 100,
        turns: 2,
      }),
      run({
        arm: "playwright-mcp",
        task: "article",
        repeat: 2,
        fixedOverhead: 1100,
        durationMs: 300,
        turns: 6,
      }),
      run({
        arm: "playwright-mcp",
        task: "article",
        repeat: 3,
        status: "failed",
        correct: false,
        error: "Claude Code exited 3",
      }),
    ]),
  ).build();
  const cell = report.cells[0];
  assert.ok(cell);
  assert.deepEqual(cell.fixedOverhead, { median: 1000, min: 900, max: 1100 });
  assert.deepEqual(cell.durationMs, { median: 200, min: 100, max: 300 });
  assert.deepEqual(cell.turns, { median: 4, min: 2, max: 6 });
  // Failures still spend usage, so they are in the totals.
  assert.deepEqual(cell.usage, { input: 600, cacheWrite: 150, cacheRead: 450, output: 60 });
  assert.ok(Math.abs((cell.costUsd ?? 0) - 0.03) < 1e-9);
  assert.equal(report.totals.runs, 3);
  assert.match(report.markdown, /Fixed overhead/);
  assert.match(report.markdown, /Total usage/);
  assert.match(report.markdown, /\$0\.0300/);
  assert.match(report.markdown, /claude-code: 2\.1\.358/);
  assert.match(report.markdown, /exited 3/);
});

test("make-report merges several runs files and rejects bad run records", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nibble-merge-"));
  const { writeFile } = await import("node:fs/promises");
  const { spawnSync } = await import("node:child_process");
  const a = join(dir, "a.json");
  const b = join(dir, "b.json");
  await writeFile(a, JSON.stringify(file([run({ arm: "screenshots", task: "article", repeat: 1 })])));
  await writeFile(b, JSON.stringify(file([run({ arm: "playwright-mcp", task: "article", repeat: 1 })])));
  const out = join(dir, "r.json");
  const ok = spawnSync(
    process.execPath,
    ["bench/make-report.ts", "--in", a, "--in", b, "--json", out, "--md", join(dir, "r.md")],
    { encoding: "utf8" },
  );
  assert.equal(ok.status, 0, ok.stderr);
  const merged = JSON.parse(await readFile(out, "utf8")) as { cells: unknown[] };
  assert.equal(merged.cells.length, 2);

  const bad = join(dir, "bad.json");
  await writeFile(bad, JSON.stringify({ ...file([]), runs: [{ arm: "screenshots" }, "x", null] }));
  const refused = spawnSync(process.execPath, ["bench/make-report.ts", "--in", bad, "--json", out], {
    encoding: "utf8",
  });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /runs\[0\]\.task/);
  assert.doesNotMatch(refused.stderr, /TypeError/);
});

test("a Nibble task with no successful screenshot run leaves the target not evaluated, and is named", () => {
  const report = new Report(
    file([
      run({ arm: "screenshots", task: "article", repeat: 1, contextTokens: 1000 }),
      run({ arm: "screenshots", task: "job-form", repeat: 1, status: "failed", correct: false }),
      run({ arm: "nibble", task: "article", repeat: 1, contextTokens: 100 }),
      run({ arm: "nibble", task: "job-form", repeat: 1, contextTokens: 5000 }),
    ]),
  ).build();
  assert.equal(report.target80.met, null);
  assert.match(report.target80.reason, /not evaluated: .*job-form/);
  assert.doesNotMatch(report.markdown, /target was met/);
});

test("merged reports keep every distinct tool version", () => {
  const a = file([run({ arm: "screenshots", task: "article", repeat: 1 })]);
  const b = {
    ...file([run({ arm: "playwright-mcp", task: "article", repeat: 1 })]),
    toolVersions: { "claude-code": "2.1.400" },
  };
  const report = new Report([a, b]).build();
  assert.equal(report.toolVersions["claude-code"], "2.1.358, 2.1.400");
  assert.equal(new Report([b, a]).build().toolVersions["claude-code"], "2.1.358, 2.1.400");
  assert.match(report.markdown, /claude-code: 2\.1\.358, 2\.1\.400/);
});
