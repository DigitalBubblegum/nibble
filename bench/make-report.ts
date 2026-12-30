import { readFile, writeFile } from "node:fs/promises";
import { stderr, stdout } from "node:process";
import { Report, type RunsFile } from "./report.ts";
import { RunsFileReader } from "./runs-file.ts";

interface Cli {
  inputs: string[];
  json: string;
  md: string;
}

const usage =
  "Usage: node bench/make-report.ts --in runs-a.json [--in runs-b.json ...] --json report.json --md report.md\n";

function parse(argv: string[]): Cli {
  const cli: Cli = { inputs: [], json: "bench/report.json", md: "bench/report.md" };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--in" && value !== undefined) {
      cli.inputs.push(value);
      i += 1;
    } else if (flag === "--json" && value !== undefined) {
      cli.json = value;
      i += 1;
    } else if (flag === "--md" && value !== undefined) {
      cli.md = value;
      i += 1;
    } else if (flag === "--help") {
      stdout.write(usage);
      process.exit(0);
    } else {
      throw new Error(`Unknown or incomplete option ${String(flag)}. ${usage}`);
    }
  }
  if (cli.inputs.length === 0) throw new Error("Pass --in with a runs file written by bench/run.ts.");
  return cli;
}

async function load(path: string): Promise<RunsFile> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    throw new Error(`Cannot read runs file ${path}.`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`Runs file ${path} is not valid JSON.`);
  }
  return RunsFileReader.parse(raw, path);
}

try {
  const cli = parse(process.argv.slice(2));
  const files = await Promise.all(cli.inputs.map((path) => load(path)));
  const report = new Report(files).build();
  await writeFile(cli.json, `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(cli.md, report.markdown);
  stdout.write(`${report.target80.reason}\n`);
} catch (error: unknown) {
  stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
