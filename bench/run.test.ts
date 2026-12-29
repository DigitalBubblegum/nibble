import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Arms } from "./arms.ts";
import { Claude } from "./claude.ts";
import { Harness } from "./harness.ts";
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
  const saved = JSON.parse(await readFile(out, "utf8")) as { runs: { arm: string }[] };
  assert.equal(saved.runs.length, 1);
  assert.equal(saved.runs[0]?.arm, "playwright-mcp");
});

test("Claude argv loads only the arm MCP server and streams JSON", () => {
  const arm = Arms.catalog().get("playwright-mcp");
  const argv = new Claude("claude").argv({
    prompt: "Read the page",
    arm,
    model: "claude-sonnet-5",
    mcpConfigPath: "/tmp/mcp.json",
  });
  assert.ok(argv.includes("-p"));
  assert.ok(argv.includes("--output-format"));
  assert.ok(argv.includes("stream-json"));
  assert.ok(argv.includes("--verbose"));
  assert.ok(argv.includes("--strict-mcp-config"));
  assert.ok(argv.includes("--mcp-config"));
  assert.ok(argv.includes("/tmp/mcp.json"));
  assert.ok(argv.includes("--model"));
  assert.ok(argv.includes("claude-sonnet-5"));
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
