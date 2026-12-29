import { readFile, writeFile } from "node:fs/promises";
import { stdout } from "node:process";
import { Report, type ReportInput, type RunRecord } from "./report.ts";

interface Cli {
  input: string;
  json: string;
  md: string;
}

function parse(argv: string[]): Cli {
  const cli: Cli = { input: "", json: "bench/report.json", md: "bench/report.md" };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--in" && value !== undefined) {
      cli.input = value;
      i += 1;
    } else if (flag === "--json" && value !== undefined) {
      cli.json = value;
      i += 1;
    } else if (flag === "--md" && value !== undefined) {
      cli.md = value;
      i += 1;
    } else if (flag === "--help") {
      stdout.write("Usage: node bench/make-report.ts --in runs.json --json report.json --md report.md\n");
      process.exit(0);
    }
  }
  if (cli.input === "") throw new Error("Pass --in with the runs JSON written by bench/run.ts.");
  return cli;
}

function readInput(raw: unknown): ReportInput {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Runs file must be a JSON object.");
  }
  const body = raw as Record<string, unknown>;
  if (typeof body.model !== "string" || typeof body.date !== "string") {
    throw new Error("Runs file must include model and date.");
  }
  if (
    body.toolVersions === null ||
    typeof body.toolVersions !== "object" ||
    Array.isArray(body.toolVersions)
  ) {
    throw new Error("Runs file must include toolVersions.");
  }
  if (!Array.isArray(body.runs)) throw new Error("Runs file must include a runs array.");
  const toolVersions: Record<string, string> = {};
  for (const [key, value] of Object.entries(body.toolVersions as Record<string, unknown>)) {
    if (typeof value !== "string") throw new Error("Each tool version must be a string.");
    toolVersions[key] = value;
  }
  return {
    model: body.model,
    date: body.date,
    toolVersions,
    runs: body.runs as RunRecord[],
  };
}

const cli = parse(process.argv.slice(2));
const input = readInput(JSON.parse(await readFile(cli.input, "utf8")) as unknown);
const report = new Report(input).build();
await writeFile(cli.json, `${JSON.stringify(report, null, 2)}\n`);
await writeFile(cli.md, report.markdown);
