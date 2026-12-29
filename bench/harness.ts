import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Arms } from "./arms.ts";
import { Claude, type ClaudeClient } from "./claude.ts";
import { Fixtures } from "./fixtures.ts";
import { Grade } from "./grade.ts";
import type { RunRecord } from "./report.ts";
import { Tasks } from "./tasks.ts";
import { Tokens } from "./tokens.ts";

export interface HarnessOptions {
  arm: string;
  repeats: number;
  tasks: string[];
  confirm: () => Promise<boolean>;
  log: (line: string) => void;
  claude: ClaudeClient;
  model?: string;
  out?: string;
}

export interface HarnessResult {
  started: boolean;
  planned: number;
  runs: RunRecord[];
}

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
    const planned = taskIds.length * this.options.repeats;
    this.options.log(`${String(planned)} runs planned. These runs use the owner's allowance.`);
    const accepted = await this.options.confirm();
    if (!accepted) {
      this.options.log("Stopped before starting.");
      return { started: false, planned, runs: [] };
    }
    if (!arm.available) {
      throw new Error(`Arm ${arm.id} needs 11-mcp. Add results after that module is merged.`);
    }

    const model = this.options.model ?? "claude-sonnet-5";
    const server = new Fixtures();
    await server.start();
    const work = await mkdtemp(join(tmpdir(), "nibble-bench-"));
    const mcpPath = join(work, "mcp.json");
    await writeFile(mcpPath, JSON.stringify(arms.mcpConfig(arm)));
    const claude = new Claude("claude");
    const runs: RunRecord[] = [];

    try {
      for (const taskId of taskIds) {
        const task = catalog.get(taskId);
        for (let repeat = 1; repeat <= this.options.repeats; repeat += 1) {
          server.submissions.length = 0;
          const prompt = this.prompt(catalog, task.id, server.origin);
          const argv = claude.argv({ prompt, arm, model, mcpConfigPath: mcpPath });
          const started = Date.now();
          let stdout = "";
          try {
            const result = await this.options.claude.run({ argv, cwd: work });
            stdout = result.stdout;
          } catch (error: unknown) {
            this.options.log(error instanceof Error ? error.message : String(error));
          }
          const parsed = Tokens.parse(stdout);
          const durationMs = parsed.durationMs ?? Date.now() - started;
          const correct = this.grade(catalog, task.id, parsed.answer, server.submissions);
          runs.push({
            arm: arm.id,
            task: task.id,
            repeat,
            status: parsed.status,
            correct,
            contextTokens: parsed.contextTokens(),
            fixedOverhead: parsed.fixedOverhead(),
            usage: parsed.totalUsage(),
            costUsd: parsed.costUsd,
            durationMs,
            turns: parsed.turns.length,
            dropped: false,
          });
        }
      }
    } finally {
      await server.close();
    }

    if (this.options.out !== undefined) {
      await writeFile(
        this.options.out,
        JSON.stringify(
          { model, date: new Date().toISOString().slice(0, 10), toolVersions: { [arm.id]: arm.title }, runs },
          null,
          2,
        ),
      );
    }
    return { started: true, planned, runs };
  }

  prompt(catalog: Tasks, taskId: string, origin: string): string {
    const task = catalog.get(taskId);
    const applicant = catalog.applicant();
    const urls = task.pages.map((page) => `${origin}/${page}`).join("\n");
    return [
      task.prompt,
      "Use only the local fixture pages below. Do not open any other site.",
      urls,
      `Invented applicant: ${JSON.stringify(applicant)}`,
      "For a read task, reply with the fact. For a form, submit it.",
    ].join("\n");
  }

  private grade(
    catalog: Tasks,
    taskId: string,
    answer: string,
    submissions: { form: string; fields: Record<string, string[]> }[],
  ): boolean {
    const task = catalog.get(taskId);
    if (task.kind === "read") return Grade.answer(catalog.expectedAnswer(task.id), answer);
    if (task.kind === "volume") return new Grade(catalog.expected("job-form")).volume(submissions).correct;
    const form = task.pages[0];
    if (form === undefined) return false;
    const match = [...submissions].reverse().find((item) => item.form === form);
    return new Grade(catalog.expected(form)).submission(match).correct;
  }
}
