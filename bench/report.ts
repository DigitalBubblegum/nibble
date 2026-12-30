import type { UsageTotals } from "./tokens.ts";

export type RunStatus = "complete" | "failed" | "incomplete";

export interface RunRecord {
  arm: string;
  task: string;
  repeat: number;
  status: RunStatus;
  correct: boolean;
  contextTokens: number;
  fixedOverhead: number;
  usage: UsageTotals;
  costUsd: number | undefined;
  durationMs: number;
  turns: number;
  dropped: boolean;
  dropReason?: string;
  /** Why the run failed, when Claude Code crashed or exited with an error. */
  error?: string;
  /** Raw stream-json output, relative to the runs file. */
  rawFile?: string;
}

/** What bench/run.ts saves for one arm. */
export interface RunsFile {
  /** The model the harness asked for. */
  model: string;
  /** The models Claude Code reported in its streams. */
  reportedModels: string[];
  date: string;
  toolVersions: Record<string, string>;
  runs: RunRecord[];
}

export interface RangeStat {
  median: number;
  min: number;
  max: number;
}

export interface ReportCell {
  arm: string;
  task: string;
  /** Every kept run, including failed and incorrect ones. */
  n: number;
  /** Runs that completed and were graded correct. Token, time and turn stats use only these. */
  succeeded: number;
  correct: number;
  context: RangeStat | null;
  fixedOverhead: RangeStat | null;
  durationMs: RangeStat | null;
  turns: RangeStat | null;
  /** Summed over every kept run, failures included, because failures still spend usage. */
  usage: UsageTotals;
  costUsd: number | null;
}

export interface TaskSaving {
  task: string;
  screenshots: number;
  nibble: number;
  saving: number;
}

export interface Target80 {
  met: boolean | null;
  /** The smallest per-task saving, or null when not evaluated. */
  saving: number | null;
  perTask: TaskSaving[];
  reason: string;
}

export interface BuiltReport {
  models: string[];
  reportedModels: string[];
  dates: string[];
  toolVersions: Record<string, string>;
  cells: ReportCell[];
  totals: { usage: UsageTotals; costUsd: number | null; runs: number };
  failures: RunRecord[];
  dropped: RunRecord[];
  target80: Target80;
  markdown: string;
  runs: RunRecord[];
}

const TARGET = 0.8;

/** Builds the JSON and markdown benchmark report from one or more saved runs files. */
export class Report {
  private readonly files: RunsFile[];

  constructor(files: RunsFile | RunsFile[]) {
    this.files = Array.isArray(files) ? files : [files];
  }

  static median(values: number[]): number {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const even = sorted.length % 2 === 0;
    if (!even) {
      const value = sorted[mid];
      return value === undefined ? 0 : value;
    }
    const left = sorted[mid - 1];
    const right = sorted[mid];
    if (left === undefined || right === undefined) return 0;
    return (left + right) / 2;
  }

  static succeeded(run: RunRecord): boolean {
    return run.status === "complete" && run.correct;
  }

  build(): BuiltReport {
    const runs = this.files.flatMap((file) => file.runs);
    const kept = runs.filter((run) => !run.dropped);
    const dropped = runs.filter((run) => run.dropped);
    const failures = kept.filter((run) => !Report.succeeded(run));
    const cells = this.cells(kept);
    const models = Report.unique(this.files.map((file) => file.model));
    const reportedModels = Report.unique(this.files.flatMap((file) => file.reportedModels));
    const target80 = this.target(cells, models, reportedModels);
    // Keep every distinct version, so a tool that updated between arm runs is visible in the report.
    const seen = new Map<string, Set<string>>();
    for (const file of this.files) {
      for (const [tool, version] of Object.entries(file.toolVersions)) {
        const values = seen.get(tool) ?? new Set<string>();
        for (const part of version.split(", ")) values.add(part);
        seen.set(tool, values);
      }
    }
    const toolVersions: Record<string, string> = {};
    for (const [tool, values] of [...seen.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      toolVersions[tool] = [...values].sort().join(", ");
    }
    const totals = {
      usage: Report.sumUsage(kept),
      costUsd: Report.sumCost(kept),
      runs: kept.length,
    };
    const built: Omit<BuiltReport, "markdown"> = {
      models,
      reportedModels,
      dates: Report.unique(this.files.map((file) => file.date)),
      toolVersions,
      cells,
      totals,
      failures,
      dropped,
      target80,
      runs,
    };
    return { ...built, markdown: Report.markdown(built) };
  }

  private cells(runs: RunRecord[]): ReportCell[] {
    const groups = new Map<string, { arm: string; task: string; runs: RunRecord[] }>();
    for (const run of runs) {
      const key = JSON.stringify([run.arm, run.task]);
      const group = groups.get(key) ?? { arm: run.arm, task: run.task, runs: [] };
      group.runs.push(run);
      groups.set(key, group);
    }
    return [...groups.values()].map((group) => {
      const good = group.runs.filter((run) => Report.succeeded(run));
      return {
        arm: group.arm,
        task: group.task,
        n: group.runs.length,
        succeeded: good.length,
        correct: group.runs.filter((run) => run.correct).length,
        context: Report.range(good.map((run) => run.contextTokens)),
        fixedOverhead: Report.range(good.map((run) => run.fixedOverhead)),
        durationMs: Report.range(good.map((run) => run.durationMs)),
        turns: Report.range(good.map((run) => run.turns)),
        usage: Report.sumUsage(group.runs),
        costUsd: Report.sumCost(group.runs),
      };
    });
  }

  private target(cells: ReportCell[], models: string[], reportedModels: string[]): Target80 {
    const notEvaluated = (why: string): Target80 => ({
      met: null,
      saving: null,
      perTask: [],
      reason: `The 80% target was not evaluated: ${why}`,
    });
    if (models.length > 1 || reportedModels.length > 1) {
      return notEvaluated("the runs used different models, so the arms are not comparable.");
    }
    const nibble = cells.filter((cell) => cell.arm === "nibble");
    const shots = new Map(
      cells.filter((cell) => cell.arm === "screenshots").map((cell) => [cell.task, cell] as const),
    );
    if (nibble.length === 0 || shots.size === 0) {
      return notEvaluated("Nibble or screenshot results are missing.");
    }
    const compared = nibble.filter((cell) => shots.get(cell.task)?.context != null);
    const skipped = nibble.filter((cell) => !compared.includes(cell)).map((cell) => cell.task);
    if (skipped.length > 0) {
      return notEvaluated(
        `these Nibble tasks have no successful screenshot run to compare against: ${skipped.join(", ")}.`,
      );
    }

    const failed = compared.filter((cell) => cell.succeeded < cell.n);
    const perTask: TaskSaving[] = [];
    for (const cell of compared) {
      const shot = shots.get(cell.task)?.context?.median;
      const nib = cell.context?.median;
      if (shot === undefined || nib === undefined || shot <= 0) continue;
      perTask.push({ task: cell.task, screenshots: shot, nibble: nib, saving: (shot - nib) / shot });
    }
    const saving = perTask.length === 0 ? null : Math.min(...perTask.map((item) => item.saving));

    if (failed.length > 0) {
      const names = failed.map(
        (cell) => `${cell.task} (${String(cell.n - cell.succeeded)} of ${String(cell.n)})`,
      );
      return {
        met: false,
        saving,
        perTask,
        reason: `The 80% target was not met: Nibble runs failed or were wrong on ${names.join(", ")}.`,
      };
    }
    if (saving === null) {
      return notEvaluated("no task had a positive screenshot median to compare against.");
    }
    const met = perTask.length === compared.length && saving >= TARGET;
    const pct = `${(saving * 100).toFixed(1)}%`;
    return {
      met,
      saving,
      perTask,
      reason: met
        ? `The 80% target was met: the smallest saving on any task was ${pct}.`
        : `The 80% target was not met: the smallest saving on any task was ${pct}.`,
    };
  }

  private static range(values: number[]): RangeStat | null {
    if (values.length === 0) return null;
    return { median: Report.median(values), min: Math.min(...values), max: Math.max(...values) };
  }

  private static sumUsage(runs: RunRecord[]): UsageTotals {
    const totals: UsageTotals = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
    for (const run of runs) {
      totals.input += run.usage.input;
      totals.cacheWrite += run.usage.cacheWrite;
      totals.cacheRead += run.usage.cacheRead;
      totals.output += run.usage.output;
    }
    return totals;
  }

  private static sumCost(runs: RunRecord[]): number | null {
    const costs = runs.map((run) => run.costUsd).filter((cost): cost is number => cost !== undefined);
    if (costs.length === 0) return null;
    return costs.reduce((sum, cost) => sum + cost, 0);
  }

  private static unique(values: string[]): string[] {
    return [...new Set(values)].sort();
  }

  private static stat(value: RangeStat | null): string {
    if (value === null) return "n/a";
    return `${String(value.median)} (${String(value.min)}–${String(value.max)})`;
  }

  private static usage(value: UsageTotals): string {
    return `${String(value.input)} / ${String(value.cacheWrite)} / ${String(value.cacheRead)} / ${String(value.output)}`;
  }

  private static cost(value: number | null): string {
    return value === null ? "not reported" : `$${value.toFixed(4)}`;
  }

  private static markdown(report: Omit<BuiltReport, "markdown">): string {
    const reported = report.reportedModels.length === 0 ? "none reported" : report.reportedModels.join(", ");
    const lines = [
      "# Nibble benchmark",
      "",
      `Requested model: ${report.models.join(", ")}`,
      `Reported model: ${reported}`,
      `Date: ${report.dates.join(", ")}`,
      "",
      "Tool versions:",
      "",
      ...Object.entries(report.toolVersions).map(([tool, version]) => `- ${tool}: ${version}`),
      "",
      report.target80.reason,
      "",
    ];
    if (report.target80.perTask.length > 0) {
      lines.push("| Task | Screenshots context | Nibble context | Saving |", "|---|---|---|---|");
      for (const item of report.target80.perTask) {
        lines.push(
          `| ${item.task} | ${String(item.screenshots)} | ${String(item.nibble)} | ${(item.saving * 100).toFixed(1)}% |`,
        );
      }
      lines.push("");
    }
    lines.push(
      "Token, overhead, time and turn figures are the median (range) of runs that completed and were graded correct. Usage and cost are summed over every kept run, failures included. Usage is input / cache writes / cache reads / output.",
      "",
      "| Arm | Task | Succeeded | Context tokens | Fixed overhead | Time ms | Turns | Total usage | Cost |",
      "|---|---|---|---|---|---|---|---|---|",
    );
    for (const cell of report.cells) {
      const label = cell.arm === "claude-in-chrome" ? `${cell.arm} (hand-recorded)` : cell.arm;
      lines.push(
        `| ${label} | ${cell.task} | ${String(cell.succeeded)}/${String(cell.n)} | ${Report.stat(cell.context)} | ${Report.stat(cell.fixedOverhead)} | ${Report.stat(cell.durationMs)} | ${Report.stat(cell.turns)} | ${Report.usage(cell.usage)} | ${Report.cost(cell.costUsd)} |`,
      );
    }
    lines.push(
      "",
      `Total over ${String(report.totals.runs)} kept runs: usage ${Report.usage(report.totals.usage)}, cost ${Report.cost(report.totals.costUsd)}.`,
      "",
      "## Failures",
      "",
    );
    if (report.failures.length === 0) lines.push("None.");
    for (const run of report.failures) {
      const detail = [run.status, run.correct ? "" : "incorrect", run.error ?? ""].filter(
        (part) => part !== "",
      );
      lines.push(`- ${run.arm} ${run.task} repeat ${String(run.repeat)}: ${detail.join(", ")}`);
    }
    lines.push("", "## Dropped runs", "");
    if (report.dropped.length === 0) lines.push("None.");
    for (const run of report.dropped) {
      lines.push(`- ${run.arm} ${run.task} repeat ${String(run.repeat)}: ${run.dropReason ?? "dropped"}`);
    }
    lines.push("");
    return lines.join("\n");
  }
}
