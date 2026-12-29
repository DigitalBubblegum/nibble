import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { Claude } from "./claude.ts";
import { Harness } from "./harness.ts";

interface Cli {
  arm: string;
  tasks: string[];
  repeats: number;
  yes: boolean;
  claude: string;
  out: string | undefined;
  model: string;
}

function parse(argv: string[]): Cli {
  const cli: Cli = {
    arm: "",
    tasks: [],
    repeats: 5,
    yes: false,
    claude: "claude",
    out: undefined,
    model: "claude-sonnet-5",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--arm" && value !== undefined) {
      cli.arm = value;
      i += 1;
    } else if (flag === "--task" && value !== undefined) {
      cli.tasks.push(value);
      i += 1;
    } else if (flag === "--repeats" && value !== undefined) {
      cli.repeats = Number(value);
      i += 1;
    } else if (flag === "--yes") {
      cli.yes = true;
    } else if (flag === "--claude" && value !== undefined) {
      cli.claude = value;
      i += 1;
    } else if (flag === "--out" && value !== undefined) {
      cli.out = value;
      i += 1;
    } else if (flag === "--model" && value !== undefined) {
      cli.model = value;
      i += 1;
    } else if (flag === "--help") {
      stdout.write(
        "Usage: node bench/run.ts --arm <id> [--task <id>] [--repeats 5] [--yes] [--claude claude] [--out runs.json]\n",
      );
      process.exit(0);
    }
  }
  if (cli.arm === "") throw new Error("Pass --arm. Example: node bench/run.ts --arm playwright-mcp");
  if (!Number.isInteger(cli.repeats) || cli.repeats < 1)
    throw new Error("--repeats must be a positive integer.");
  return cli;
}

async function confirm(yes: boolean): Promise<boolean> {
  if (yes) return true;
  if (!stdin.isTTY) {
    throw new Error(
      "Refusing to start without a terminal. Re-run with --yes after checking the planned run count.",
    );
  }
  const rl = createInterface({ input: stdin, output: stdout });
  const answer = await rl.question("Type yes to start: ");
  rl.close();
  return answer.trim().toLowerCase() === "yes";
}

const cli = parse(process.argv.slice(2));
const result = await Harness.run({
  arm: cli.arm,
  repeats: cli.repeats,
  tasks: cli.tasks,
  confirm: () => confirm(cli.yes),
  log: (line) => {
    stdout.write(`${line}\n`);
  },
  claude: new Claude(cli.claude).client(),
  model: cli.model,
  ...(cli.out === undefined ? {} : { out: cli.out }),
});
if (!result.started) process.exit(2);
