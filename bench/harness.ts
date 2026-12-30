import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Arms, type Arm } from "./arms.ts";
import { Claude, type ClaudeClient, type ClaudeRunResult } from "./claude.ts";
import { Fixtures, type BenchSubmission } from "./fixtures.ts";
import { Grade } from "./grade.ts";
import type { RunRecord, RunsFile, RunStatus } from "./report.ts";
import { isOneLine } from "./runs-file.ts";
import { Tasks } from "./tasks.ts";
import { Tokens } from "./tokens.ts";

/** One model for every arm. Pass --model to change it, and keep it the same across arms. */
export const DEFAULT_MODEL = "claude-sonnet-5-6";

export interface HarnessOptions {
  arm: string;
  repeats: number;
  tasks: string[];
  confirm: () => Promise<boolean>;
  log: (line: string) => void;
  claude: ClaudeClient;
  model?: string;
  /** Where the runs file goes. Raw streams go in a folder beside it. */
  out?: string;
  maxBudgetUsd?: number;
  /** The Claude Code command, for recording its version. */
  claudeCommand?: string;
  /** Prints a tool's installed version. Tests inject a fake. */
  versionOf?: (command: string, args: string[]) => Promise<string>;
  now?: () => Date;
}

export interface HarnessResult {
  started: boolean;
  planned: number;
  runs: RunRecord[];
  out?: string;
}

/** A tiny valid PDF, so form tasks can upload a resume. */
const RESUME =
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";

const MODEL_ID = /^[A-Za-z0-9._:[\]-]{1,100}$/;

/** Plans runs, asks the owner, then executes one arm against local fixtures. */
export class Harness {
  private readonly options: HarnessOptions;

  constructor(options: HarnessOptions) {
    this.options = options;
  }

  static run(options: HarnessOptions): Promise<HarnessResult> {
    return new Harness(options).execute();
  }

  async execute(): Promise<HarnessResult> {
    const arms = Arms.catalog();
    const catalog = Tasks.catalog();
    const arm = arms.get(this.options.arm);
    const taskIds = this.options.tasks.length > 0 ? this.options.tasks : catalog.all().map((task) => task.id);
    for (const id of taskIds) catalog.get(id);
    if (!arm.available) {
      throw new Error(`Arm ${arm.id} needs 11-mcp. Add results after that module is merged.`);
    }
    const planned = taskIds.length * this.options.repeats;
    this.options.log(`${String(planned)} runs planned. These runs use the owner's allowance.`);
    const accepted = await this.options.confirm();
    if (!accepted) {
      this.options.log("Stopped before starting.");
      return { started: false, planned, runs: [] };
    }

    const now = this.options.now ?? (() => new Date());
    const started = now();
    const model = this.options.model ?? DEFAULT_MODEL;
    const out =
      this.options.out ??
      join("bench", "results", `${arm.id}-${started.toISOString().replace(/[:.]/g, "-")}.json`);
    const rawDir = join(dirname(out), `${basename(out, ".json")}.raw`);
    await mkdir(rawDir, { recursive: true });

    const toolVersions = await this.toolVersions(arm);
    const reportedModels = new Set<string>();
    const claudeVersions = new Set<string>();
    const server = new Fixtures();
    await server.start();
    const work = await mkdtemp(join(tmpdir(), "nibble-bench-"));
    const mcpPath = join(work, "mcp.json");
    // job-form needs a resume file, and browser tools upload only from inside the run folder.
    const resumePath = join(work, catalog.applicant().resume);
    await writeFile(resumePath, RESUME);
    await writeFile(mcpPath, JSON.stringify(arms.mcpConfig(arm)));
    const claude = new Claude("claude");
    const runs: RunRecord[] = [];
    const save = async (): Promise<void> => {
      if (claudeVersions.size > 0) toolVersions["claude-code"] = [...claudeVersions].sort().join(", ");
      const file: RunsFile = {
        model,
        reportedModels: [...reportedModels].sort(),
        date: started.toISOString().slice(0, 10),
        toolVersions,
        runs,
      };
      await writeFile(out, `${JSON.stringify(file, null, 2)}\n`);
    };

    try {
      for (const taskId of taskIds) {
        const task = catalog.get(taskId);
        for (let repeat = 1; repeat <= this.options.repeats; repeat += 1) {
          server.clearSubmissions();
          const prompt = this.prompt(catalog, task.id, server.origin, resumePath);
          const argv = claude.argv({
            prompt,
            arm,
            model,
            mcpConfigPath: mcpPath,
            ...(this.options.maxBudgetUsd === undefined ? {} : { maxBudgetUsd: this.options.maxBudgetUsd }),
          });
          const clock = Date.now();
          let result: ClaudeRunResult | undefined;
          let spawnError: string | undefined;
          try {
            result = await this.options.claude.run({ argv, cwd: work });
          } catch (error: unknown) {
            spawnError = `Claude Code did not start: ${error instanceof Error ? error.message : String(error)}`;
            this.options.log(spawnError);
          }
          const stdout = result?.stdout ?? "";
          const rawName = `${arm.id}-${task.id.replace(/\//g, "_")}-${String(repeat)}.jsonl`;
          await writeFile(join(rawDir, rawName), stdout);
          if (result !== undefined && result.stderr.trim() !== "") {
            await writeFile(join(rawDir, `${rawName}.stderr.txt`), result.stderr);
          }

          const parsed = Tokens.parse(stdout);
          if (parsed.model !== undefined && MODEL_ID.test(parsed.model)) reportedModels.add(parsed.model);
          if (parsed.claudeCodeVersion !== undefined && MODEL_ID.test(parsed.claudeCodeVersion)) {
            claudeVersions.add(parsed.claudeCodeVersion);
          }
          const { status, error } = Harness.outcome(parsed.status, result, spawnError);
          const correct =
            status === "complete" && this.grade(catalog, task.id, parsed.answer, server.submissions);
          const record: RunRecord = {
            arm: arm.id,
            task: task.id,
            repeat,
            status,
            correct,
            contextTokens: parsed.contextTokens(),
            fixedOverhead: parsed.fixedOverhead(),
            usage: parsed.totalUsage(),
            costUsd: parsed.costUsd,
            durationMs: parsed.durationMs ?? Date.now() - clock,
            turns: parsed.turns.length,
            dropped: false,
            rawFile: join(basename(rawDir), rawName),
          };
          if (error !== undefined) record.error = Harness.oneLine(error);
          runs.push(record);
          await save();
        }
      }
    } finally {
      await server.close();
      await save();
      await rm(work, { recursive: true, force: true });
    }
    this.options.log(`Saved ${String(runs.length)} runs to ${out}.`);
    return { started: true, planned, runs, out };
  }

  /** A crash, a signal or a non-zero exit is a failed run, never a 0-token success. */
  static outcome(
    parsed: RunStatus,
    result: ClaudeRunResult | undefined,
    spawnError: string | undefined,
  ): { status: RunStatus; error?: string } {
    if (spawnError !== undefined) return { status: "failed", error: spawnError };
    if (result === undefined) return { status: "failed", error: "Claude Code returned no result." };
    if (result.exitCode !== 0) {
      const code = result.exitCode === null ? "was killed" : `exited ${String(result.exitCode)}`;
      const detail = result.stderr.trim().split("\n")[0]?.slice(0, 200) ?? "";
      return { status: "failed", error: `Claude Code ${code}${detail === "" ? "" : `: ${detail}`}` };
    }
    if (parsed === "incomplete") return { status: "incomplete", error: "The stream ended without a result." };
    return { status: parsed };
  }

  /** Error text from a crashed process, made safe for the runs file and the markdown report. */
  static oneLine(text: string): string {
    let line = "";
    for (const char of text) line += isOneLine(char) ? char : " ";
    line = line.replace(/ +/g, " ").trim().slice(0, 300);
    return line === "" ? "unknown error" : line;
  }

  prompt(catalog: Tasks, taskId: string, origin: string, resumePath: string): string {
    const task = catalog.get(taskId);
    const applicant = catalog.applicant();
    const urls = task.pages.map((page) => `${origin}/${page}`).join("\n");
    return [
      task.prompt,
      "Use only the local fixture pages below. Do not open any other site.",
      urls,
      `Invented applicant: ${JSON.stringify(applicant)}`,
      `Upload this file where a form asks for a resume: ${resumePath}`,
      "For a read task, reply with the fact. For a form, submit it.",
    ].join("\n");
  }

  private async toolVersions(arm: Arm): Promise<Record<string, string>> {
    const versionOf = this.options.versionOf ?? ((command, args) => Claude.version(command, args));
    const versions: Record<string, string> = {};
    if (arm.tool !== undefined) versions[arm.tool.name] = arm.tool.version;
    if (arm.versionCommand !== undefined) {
      versions[arm.versionCommand.command] = await versionOf(
        arm.versionCommand.command,
        arm.versionCommand.args,
      );
    }
    versions["claude-code"] = await versionOf(this.options.claudeCommand ?? "claude", ["--version"]);
    return versions;
  }

  private grade(catalog: Tasks, taskId: string, answer: string, submissions: BenchSubmission[]): boolean {
    const task = catalog.get(taskId);
    if (task.kind === "read") return Grade.answer(catalog.expectedAnswer(task.id), answer);
    if (task.kind === "volume") return new Grade(catalog.expected("job-form")).volume(submissions).correct;
    const form = task.pages[0];
    if (form === undefined) return false;
    const match = [...submissions].reverse().find((item) => item.form === form);
    return new Grade(catalog.expected(form)).submission(match).correct;
  }
}
