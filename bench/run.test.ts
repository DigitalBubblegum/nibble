import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { Arms, PLAYWRIGHT_MCP_VERSION } from "./arms.ts";
import { Claude, type ClaudeClient, type ClaudeRunResult } from "./claude.ts";
import { Harness } from "./harness.ts";
import { RunsFileReader } from "./runs-file.ts";
import { Tasks } from "./tasks.ts";

test("the harness prints the number of runs planned and asks before starting", async () => {
  const lines: string[] = [];
  let asked = false;
  const result = await Harness.run({
    arm: "playwright-mcp",
    repeats: 5,
    tasks: ["article"],
    confirm: () => {
      asked = true;
      return Promise.resolve(false);
    },
    log: (line) => {
      lines.push(line);
    },
    claude: {
      run: () => {
        throw new Error("must not start a model when the owner declines");
      },
    },
  });
  assert.equal(asked, true);
  assert.equal(result.started, false);
  assert.match(lines.join("\n"), /5/);
  assert.match(lines.join("\n"), /planned/i);
});

test("one command runs an arm", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nibble-run-"));
  const stub = join(dir, "claude-stub.mjs");
  const recorded = await readFile(new URL("./recorded/success.jsonl", import.meta.url), "utf8");
  await writeFile(
    stub,
    `import { writeFileSync } from "node:fs";
const out = process.env.BENCH_STREAM_OUT;
if (out) writeFileSync(out, ${JSON.stringify(recorded)});
process.stdout.write(${JSON.stringify(recorded)});
`,
  );
  const out = join(dir, "runs.json");
  const result = spawnSync(
    process.execPath,
    [
      "bench/run.ts",
      "--arm",
      "playwright-mcp",
      "--task",
      "article",
      "--repeats",
      "1",
      "--yes",
      "--claude",
      stub,
      "--out",
      out,
    ],
    { encoding: "utf8", env: { ...process.env, BENCH_STREAM_OUT: join(dir, "stream.jsonl") } },
  );
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const saved = RunsFileReader.parse(JSON.parse(await readFile(out, "utf8")) as unknown);
  assert.equal(saved.runs.length, 1);
  assert.equal(saved.runs[0]?.arm, "playwright-mcp");
});

function fakeClient(result: Partial<ClaudeRunResult> | Error): ClaudeClient {
  return {
    run: () =>
      result instanceof Error
        ? Promise.reject(result)
        : Promise.resolve({ stdout: "", stderr: "", exitCode: 0, durationMs: 5, ...result }),
  };
}

async function runOnce(client: ClaudeClient, arm = "playwright-mcp", task = "article") {
  const dir = await mkdtemp(join(tmpdir(), "nibble-harness-"));
  const out = join(dir, "runs.json");
  const result = await Harness.run({
    arm,
    repeats: 1,
    tasks: [task],
    confirm: () => Promise.resolve(true),
    log: () => undefined,
    claude: client,
    out,
    versionOf: (command) => Promise.resolve(`${command} 9.9.9`),
  });
  const saved = RunsFileReader.parse(JSON.parse(await readFile(out, "utf8")) as unknown);
  return { dir, result, saved };
}

test("a crashed Claude process is a failed run with its reason, not a 0-token success", async () => {
  const { saved } = await runOnce(fakeClient({ exitCode: 3, stderr: "boom | \u001b[31mred\nmore" }));
  const run = saved.runs[0];
  assert.ok(run);
  assert.equal(run.status, "failed");
  assert.equal(run.correct, false);
  assert.match(run.error ?? "", /exited 3: boom/);
  assert.doesNotMatch(run.error ?? "", /[|\n]/);

  const missing = await runOnce(fakeClient(new Error("spawn claude ENOENT")));
  const missingRun = missing.saved.runs[0];
  assert.ok(missingRun);
  assert.equal(missingRun.status, "failed");
  assert.match(missingRun.error ?? "", /did not start/);

  const killed = await runOnce(fakeClient({ exitCode: null }));
  assert.match(killed.saved.runs[0]?.error ?? "", /was killed/);
});

test("an answer is not graded correct when Claude Code exited with an error", async () => {
  const recorded = await readFile(new URL("./recorded/success.jsonl", import.meta.url), "utf8");
  const { saved } = await runOnce(fakeClient({ stdout: recorded, exitCode: 1 }));
  const run = saved.runs[0];
  assert.ok(run);
  assert.equal(run.status, "failed");
  assert.equal(run.correct, false);
});

test("the runs file saves tool versions, the reported model and the raw stream of every run", async () => {
  const recorded = await readFile(new URL("./recorded/success.jsonl", import.meta.url), "utf8");
  const { dir, saved } = await runOnce(fakeClient({ stdout: recorded }));
  assert.equal(saved.model, "claude-sonnet-5-6");
  assert.deepEqual(saved.reportedModels, ["claude-sonnet-5"]);
  assert.equal(saved.toolVersions["@playwright/mcp"], PLAYWRIGHT_MCP_VERSION);
  assert.equal(saved.toolVersions["claude-code"], "2.1.200");
  const run = saved.runs[0];
  assert.ok(run?.rawFile);
  assert.equal(await readFile(join(dir, run.rawFile), "utf8"), recorded);
  assert.equal(run.status, "complete");
  assert.equal(run.correct, true);

  const cli = await runOnce(fakeClient({ stdout: recorded }), "agent-browser");
  assert.equal(cli.saved.toolVersions["agent-browser"], "agent-browser 9.9.9");
});

test("Playwright MCP is pinned and agent-browser loads no MCP server", () => {
  const arms = Arms.catalog();
  for (const id of ["screenshots", "playwright-mcp"]) {
    assert.ok(arms.get(id).mcp?.args.includes(`@playwright/mcp@${PLAYWRIGHT_MCP_VERSION}`), id);
  }
  assert.deepEqual(arms.mcpConfig(arms.get("agent-browser")), { mcpServers: {} });
});

test("the screenshots arm gets no text snapshot of the page with its tool results", () => {
  const args = Arms.catalog().get("screenshots").mcp?.args ?? [];
  assert.equal(args[args.indexOf("--snapshot-mode") + 1], "none");
  assert.ok(args.indexOf("--snapshot-mode") > 0);
  // Playwright MCP's own arm keeps its default text snapshots.
  assert.ok(!(Arms.catalog().get("playwright-mcp").mcp?.args ?? []).includes("--snapshot-mode"));
});

test("unknown tasks and unavailable arms are refused before the owner is asked", async () => {
  let asked = false;
  const base = {
    repeats: 1,
    confirm: () => {
      asked = true;
      return Promise.resolve(true);
    },
    log: () => undefined,
    claude: fakeClient({}),
  };
  await assert.rejects(Harness.run({ ...base, arm: "playwright-mcp", tasks: ["nope"] }), /Unknown task/);
  await assert.rejects(Harness.run({ ...base, arm: "nibble", tasks: ["article"] }), /needs 11-mcp/);
  assert.equal(asked, false);
});

test("Claude argv loads only the arm MCP server and streams JSON", () => {
  const arm = Arms.catalog().get("playwright-mcp");
  const argv = new Claude("claude").argv({
    prompt: "Read the page",
    arm,
    model: "claude-sonnet-5-6",
    mcpConfigPath: "/tmp/mcp.json",
  });
  assert.ok(argv.includes("-p"));
  assert.ok(argv.includes("--output-format"));
  assert.ok(argv.includes("stream-json"));
  assert.ok(argv.includes("--verbose"));
  assert.deepEqual(argv.slice(argv.indexOf("--setting-sources"), argv.indexOf("--setting-sources") + 2), [
    "--setting-sources",
    "project",
  ]);
  assert.ok(argv.includes("--strict-mcp-config"));
  assert.ok(argv.includes("--mcp-config"));
  assert.ok(argv.includes("/tmp/mcp.json"));
  assert.ok(argv.includes("--model"));
  assert.ok(argv.includes("claude-sonnet-5-6"));
});

test("baseline arms are config entries for screenshots, Playwright MCP and agent-browser", () => {
  const arms = Arms.catalog();
  assert.equal(arms.get("screenshots").id, "screenshots");
  assert.equal(arms.get("playwright-mcp").id, "playwright-mcp");
  assert.equal(arms.get("agent-browser").id, "agent-browser");
  assert.match(arms.get("screenshots").promptAddition, /screenshot/i);
  assert.ok(arms.get("screenshots").mcp);
  assert.ok(arms.get("playwright-mcp").mcp);
  assert.ok(arms.get("agent-browser").cli ?? arms.get("agent-browser").mcp);
});

test("tasks cover read, form and volume work on the fixture pages", () => {
  const ids = Tasks.catalog()
    .all()
    .map((task) => task.id);
  for (const id of ["article", "spa", "job-form", "framed-form", "multi-step", "volume"]) {
    assert.ok(ids.includes(id), id);
  }
});

test("form runs get a resume file in the run folder, named in the prompt", async () => {
  let seen: { prompt: string; resume: string } | undefined;
  const client: ClaudeClient = {
    run: async ({ argv, cwd }) => {
      const prompt = argv[argv.indexOf("-p") + 1] ?? "";
      seen = { prompt, resume: await readFile(join(cwd, "resume.pdf"), "utf8") };
      return { stdout: "", stderr: "", exitCode: 0, durationMs: 1 };
    },
  };
  await runOnce(client, "playwright-mcp", "job-form");
  assert.ok(seen);
  assert.match(seen.resume, /^%PDF-/);
  assert.match(seen.prompt, /resume: .*resume\.pdf/);
});

test("a relative --claude script path still runs from the temporary run folder", async () => {
  const dir = await mkdtemp(join(process.cwd(), "bench", ".tmp-stub-"));
  try {
    const recorded = await readFile(new URL("./recorded/success.jsonl", import.meta.url), "utf8");
    await writeFile(join(dir, "stub.mjs"), `process.stdout.write(${JSON.stringify(recorded)});\n`);
    const out = join(dir, "runs.json");
    const relative = join("bench", basename(dir), "stub.mjs");
    const result = spawnSync(
      process.execPath,
      [
        "bench/run.ts",
        "--arm",
        "playwright-mcp",
        "--task",
        "article",
        "--repeats",
        "1",
        "--yes",
        "--claude",
        relative,
        "--out",
        out,
      ],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    const saved = RunsFileReader.parse(JSON.parse(await readFile(out, "utf8")) as unknown);
    assert.equal(saved.runs[0]?.status, "complete");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("without a terminal the run command refuses in one line, with no stack trace", () => {
  const result = spawnSync(
    process.execPath,
    ["bench/run.ts", "--arm", "playwright-mcp", "--task", "article"],
    {
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Refusing to start without a terminal/);
  assert.doesNotMatch(result.stderr, /at .*\.ts:\d+/);
});

test("raw run streams are kept out of git, and runs files are not", () => {
  const check = (path: string) =>
    spawnSync("git", ["check-ignore", "--no-index", "-q", path], { encoding: "utf8" }).status;
  assert.equal(check("bench/results/screenshots-2026-12-30.raw/screenshots-article-1.jsonl"), 0);
  assert.equal(check("bench/results/screenshots-2026-12-30.json"), 1);
});
