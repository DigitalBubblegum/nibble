// Fills every benchmark figure on the site from the committed report, so none is typed by hand.
// Run `node site/build.js` after the report changes, and `node site/build.js --check` to fail
// when a page is out of date. Both fail when bench/report.json is missing or malformed.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as prettier from "prettier";

export const root = fileURLToPath(new URL("..", import.meta.url));

/** The arms, in the order the spec lists them. Only the first two are in the report so far. */
export const ARMS = [
  { id: "screenshots", name: "Screenshots" },
  { id: "playwright-mcp", name: "Playwright MCP" },
  { id: "agent-browser", name: "agent-browser" },
  { id: "nibble", name: "Nibble" },
  { id: "nibble-replay", name: "Nibble replay" },
];

const TASKS = [
  { id: "article", name: "Find a fact in an article" },
  { id: "spa", name: "Find a fact in a single-page app" },
  { id: "job-form", name: "Fill in a job form" },
  { id: "framed-form", name: "Fill in a form inside a frame" },
  { id: "multi-step", name: "Fill in a three-step form" },
  { id: "volume", name: "Fill in ten job forms in one conversation" },
];

/** Files that carry generated blocks, relative to the repository root. */
export const TARGETS = ["site/index.html", "site/index.md", "site/posts.md", "README.md"];

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value) => Number.isInteger(value) && value >= 0;
const isRange = (value) =>
  isRecord(value) && [value.median, value.min, value.max].every((n) => Number.isFinite(n) && n >= 0);

/** Checks the parts of the report the site uses, and returns them. Throws on anything else. */
export function parseReport(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("bench/report.json is not valid JSON.");
  }
  const fail = (what) => {
    throw new Error(`bench/report.json is not a benchmark report: ${what}.`);
  };
  if (!isRecord(value)) fail("not an object");
  const strings = (list) =>
    Array.isArray(list) && list.length > 0 && list.every((s) => typeof s === "string");
  if (!strings(value.models)) fail("models missing");
  if (!strings(value.dates)) fail("dates missing");
  if (!isRecord(value.toolVersions)) fail("toolVersions missing");
  const tools = Object.entries(value.toolVersions);
  if (!tools.every(([, v]) => typeof v === "string")) fail("toolVersions malformed");
  if (!isRecord(value.totals) || !isCount(value.totals.runs) || !Number.isFinite(value.totals.costUsd)) {
    fail("totals missing");
  }
  if (!isRecord(value.target80) || typeof value.target80.reason !== "string" || !("met" in value.target80)) {
    fail("target80 missing");
  }
  // The site has no wording for an evaluated target yet, so it refuses to guess one.
  if (value.target80.met !== null) {
    throw new Error("bench/report.json evaluates the 80% target. Update site/build.js to show the result.");
  }
  if (!Array.isArray(value.failures) || !Array.isArray(value.dropped)) fail("failures or dropped missing");
  if (!Array.isArray(value.cells) || value.cells.length === 0) fail("no results");
  const cells = value.cells.map((cell) => {
    if (!isRecord(cell)) fail("a result is not an object");
    const ok =
      ARMS.some((arm) => arm.id === cell.arm) &&
      TASKS.some((task) => task.id === cell.task) &&
      [cell.n, cell.succeeded, cell.correct].every(isCount) &&
      cell.correct <= cell.n &&
      Number.isFinite(cell.costUsd) &&
      (cell.correct === 0 || (isRange(cell.context) && isRange(cell.durationMs)));
    if (!ok) fail(`the ${String(cell.arm)} ${String(cell.task)} result is malformed`);
    return {
      arm: cell.arm,
      task: cell.task,
      n: cell.n,
      correct: cell.correct,
      context: cell.correct === 0 ? null : cell.context,
      durationMs: cell.correct === 0 ? null : cell.durationMs,
      costUsd: cell.costUsd,
    };
  });
  const failures = value.failures.map((run) => {
    if (
      !isRecord(run) ||
      typeof run.arm !== "string" ||
      typeof run.task !== "string" ||
      !isCount(run.repeat)
    ) {
      fail("a failure is malformed");
    }
    return { arm: run.arm, task: run.task, repeat: run.repeat };
  });
  return {
    models: value.models,
    dates: value.dates,
    tools: tools.map(([name, version]) => `${name} ${version}`),
    runs: value.totals.runs,
    costUsd: value.totals.costUsd,
    target: value.target80.reason,
    dropped: value.dropped.length,
    failures,
    cells,
  };
}

const num = (n) => Math.round(n).toLocaleString("en-US");
const money = (n) => `$${n.toFixed(2)}`;
const seconds = (ms) => `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
const escape = (text) =>
  text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);
const armName = (id) => ARMS.find((arm) => arm.id === id)?.name ?? id;
const taskName = (id) => TASKS.find((task) => task.id === id)?.name ?? id;

/** The text of one result for the site, or the reason there is none. */
function describe(report, arm, task) {
  const cell = report.cells.find((c) => c.arm === arm && c.task === task);
  if (cell === undefined) return null;
  return {
    tokens: cell.context === null ? "none correct" : `${num(cell.context.median)} tokens`,
    range: cell.context === null ? "" : `${num(cell.context.min)} to ${num(cell.context.max)}`,
    correct: `${cell.correct} of ${cell.n} correct`,
    time: cell.durationMs === null ? "" : `median ${seconds(cell.durationMs.median)}`,
    cost: `${money(cell.costUsd)} for all ${cell.n} runs`,
  };
}

const missing = {
  "agent-browser": "Not measured yet",
  nibble: "Coming soon: not run yet",
  "nibble-replay": "Coming soon: not run yet",
};

function summary(report) {
  const groups = new Map();
  for (const f of report.failures) {
    const key = `${armName(f.arm)}, ${taskName(f.task).toLowerCase()}`;
    groups.set(key, [...(groups.get(key) ?? []), f.repeat]);
  }
  const list = (items) =>
    items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
  const failed = [...groups].map(
    ([key, repeats]) => `${key}: run${repeats.length > 1 ? "s" : ""} ${list(repeats)}`,
  );
  return {
    setup: `${report.models.join(", ")} on ${report.dates.join(", ")}, with ${report.tools.join(", ")}.`,
    runs: `${num(report.runs)} runs in all, costing ${money(report.costUsd)}.`,
    failures:
      failed.length === 0
        ? "No run failed."
        : `Runs that failed or got an answer wrong: ${failed.join("; ")}.`,
    dropped:
      report.dropped === 0
        ? `None of these ${num(report.runs)} runs was dropped.`
        : `${num(report.dropped)} runs were dropped and are listed in the report.`,
    target: report.cells.some((c) => c.arm.startsWith("nibble"))
      ? `The report says: ${report.target}`
      : "The 80% target has not been evaluated, because Nibble has no results yet.",
  };
}

export function renderHtml(report) {
  const head = ARMS.map((arm) => `<th scope="col">${arm.name}</th>`).join("");
  const rows = TASKS.map((task) => {
    const cells = ARMS.map((arm) => {
      const d = describe(report, arm.id, task.id);
      if (d === null) return `<td class="none">${missing[arm.id] ?? "Not measured"}</td>`;
      const range = d.range === "" ? "" : `<small>range ${d.range}</small>`;
      const time = d.time === "" ? "" : `, ${d.time}`;
      return `<td><b>${d.tokens}</b>${range}<small>${d.correct}${time}</small><small>${d.cost}</small></td>`;
    }).join("");
    return `<tr><th scope="row">${task.name}</th>${cells}</tr>`;
  }).join("\n");
  const s = summary(report);
  return [
    `<div class="table" role="region" aria-labelledby="results-caption" tabindex="0">`,
    `<table>`,
    `<caption id="results-caption">Context tokens per task: median of correct runs, lower is better</caption>`,
    `<thead><tr><th scope="col">Task</th>${head}</tr></thead>`,
    `<tbody>`,
    rows,
    `</tbody>`,
    `</table>`,
    `</div>`,
    `<ul class="notes">`,
    `<li>Model and tools: ${escape(s.setup)}</li>`,
    `<li>${escape(s.runs)} ${escape(s.failures)} ${escape(s.dropped)}</li>`,
    `<li>${escape(s.target)}</li>`,
    `</ul>`,
  ].join("\n");
}

export function renderMarkdown(report) {
  const head = `| Task | ${ARMS.map((arm) => arm.name).join(" | ")} |`;
  const rule = `|---|${ARMS.map(() => "---").join("|")}|`;
  const rows = TASKS.map((task) => {
    const cells = ARMS.map((arm) => {
      const d = describe(report, arm.id, task.id);
      if (d === null) return missing[arm.id] ?? "Not measured";
      return `${d.tokens} (${d.correct}; ${d.cost})`;
    });
    return `| ${task.name} | ${cells.join(" | ")} |`;
  });
  const s = summary(report);
  return [
    "Context tokens per task, median of correct runs (lower is better):",
    "",
    head,
    rule,
    ...rows,
    "",
    `- Model and tools: ${s.setup}`,
    `- ${s.runs} ${s.failures} ${s.dropped}`,
    `- ${s.target}`,
  ].join("\n");
}

/** One sentence for the draft posts, from the job-form results. */
export function renderPostLine(report) {
  const shot = describe(report, "screenshots", "job-form");
  const mcp = describe(report, "playwright-mcp", "job-form");
  if (shot === null || mcp === null) throw new Error("bench/report.json has no job-form baseline.");
  return `On our practice job form, an agent working from screenshots grew its context by ${shot.tokens}; with Playwright MCP's text snapshots it grew by ${mcp.tokens} (medians, ${report.models.join(", ")}).`;
}

const BLOCKS = {
  "site/index.html": { results: renderHtml },
  "site/index.md": { results: renderMarkdown },
  "README.md": { results: renderMarkdown },
  "site/posts.md": { post: renderPostLine },
};

/** Replaces the text between `<!-- build:name -->` and `<!-- /build:name -->`. */
export function fill(text, name, content) {
  const start = `<!-- build:${name} -->`;
  const end = `<!-- /build:${name} -->`;
  const from = text.indexOf(start);
  const to = text.indexOf(end);
  if (from === -1 || to < from) throw new Error(`Missing the ${name} block.`);
  return `${text.slice(0, from + start.length)}\n${content}\n${text.slice(to)}`;
}

/** Builds every target in memory. Returns the files whose text would change. */
export async function build({ dir = root, reportFile = "bench/report.json" } = {}) {
  let text;
  try {
    text = await readFile(join(dir, reportFile), "utf8");
  } catch {
    throw new Error(`No benchmark report at ${reportFile}. The site shows only committed figures.`);
  }
  const report = parseReport(text);
  const changed = [];
  for (const target of TARGETS) {
    const file = join(dir, target);
    const before = await readFile(file, "utf8");
    let after = before;
    for (const [name, render] of Object.entries(BLOCKS[target] ?? {})) {
      try {
        after = fill(after, name, render(report));
      } catch (error) {
        throw new Error(`${target}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    // Prettier checks the HTML in CI, so write it the way Prettier would.
    if (target.endsWith(".html")) {
      after = await prettier.format(after, { ...(await prettier.resolveConfig(file)), filepath: file });
    }
    if (after !== before) changed.push({ target, file, text: after });
  }
  return changed;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check");
  try {
    const changed = await build();
    if (check && changed.length > 0) {
      throw new Error(`Out of date: ${changed.map((c) => c.target).join(", ")}. Run node site/build.js.`);
    }
    if (!check) for (const c of changed) await writeFile(c.file, c.text);
    console.log(check ? "Site figures match bench/report.json." : `Updated ${changed.length} files.`);
  } catch (error) {
    console.error(`site build: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
