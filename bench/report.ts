import type { UsageTotals } from "./tokens.ts";

export interface RunRecord {
  arm: string;
  task: string;
  repeat: number;
  status: "complete" | "failed" | "incomplete";
  correct: boolean;
  contextTokens: number;
  fixedOverhead: number;
  usage: UsageTotals;
  costUsd: number | undefined;
  durationMs: number;
  turns: number;
  dropped: boolean;
  dropReason?: string;
}

export interface ReportInput {
  model: string;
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
  n: number;
  context: RangeStat;
  durationMs: RangeStat;
  turns: RangeStat;
  correct: number;
}

export interface BuiltReport {
  model: string;
  date: string;
  toolVersions: Record<string, string>;
  cells: ReportCell[];
  failures: RunRecord[];
  dropped: RunRecord[];
  target80: { met: boolean | null; saving: number | null; reason: string };
  markdown: string;
  runs: RunRecord[];
}

/** Builds the JSON and markdown benchmark report from saved runs. */
export class Report {
  private readonly input: ReportInput;

  constructor(input: ReportInput) {
    this.input = input;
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

  build(): BuiltReport {
    const kept = this.input.runs.filter((run) => !run.dropped);
    const dropped = this.input.runs.filter((run) => run.dropped);
    const failures = kept.filter((run) => run.status !== "complete" || !run.correct);
    const cells = this.cells(kept);
    const target80 = this.target(cells);
    const markdown = this.markdown(cells, failures, dropped, target80);
    return {
      model: this.input.model,
      date: this.input.date,
      toolVersions: this.input.toolVersions,
      cells,
      failures,
      dropped,
      target80,
      markdown,
      runs: this.input.runs,
    };
  }

  private cells(runs: RunRecord[]): ReportCell[] {
    const groups = new Map<string, RunRecord[]>();
    for (const run of runs) {
      const key = `${run.arm}\t${run.task}`;
      const list = groups.get(key) ?? [];
      list.push(run);
      groups.set(key, list);
    }
    return [...groups.entries()].map(([key, group]) => {
      const [arm, task] = key.split("\t");
      return {
        arm: arm ?? "",
        task: task ?? "",
        n: group.length,
        context: this.range(group.map((run) => run.contextTokens)),
        durationMs: this.range(group.map((run) => run.durationMs)),
        turns: this.range(group.map((run) => run.turns)),
        correct: group.filter((run) => run.correct).length,
      };
    });
  }

  private range(values: number[]): RangeStat {
    if (values.length === 0) return { median: 0, min: 0, max: 0 };
    return { median: Report.median(values), min: Math.min(...values), max: Math.max(...values) };
  }

  private target(cells: ReportCell[]): BuiltReport["target80"] {
    const screenshots = cells.filter((cell) => cell.arm === "screenshots");
    const nibble = cells.filter((cell) => cell.arm === "nibble");
    if (screenshots.length === 0 || nibble.length === 0) {
      return {
        met: null,
        saving: null,
        reason: "The 80% target was not evaluated because Nibble or screenshot results are missing.",
      };
    }
    const shot = Report.median(screenshots.map((cell) => cell.context.median));
    const nib = Report.median(nibble.map((cell) => cell.context.median));
    if (shot <= 0) {
      return { met: false, saving: null, reason: "The 80% target was not met." };
    }
    const saving = (shot - nib) / shot;
    const met = saving >= 0.8;
    return {
      met,
      saving,
      reason: met ? "The 80% target was met." : "The 80% target was not met.",
    };
  }

  private markdown(
    cells: ReportCell[],
    failures: RunRecord[],
    dropped: RunRecord[],
    target80: BuiltReport["target80"],
  ): string {
    const lines = [
      "# Nibble benchmark",
      "",
      `Model: ${this.input.model}`,
      `Date: ${this.input.date}`,
      `Tools: ${JSON.stringify(this.input.toolVersions)}`,
      "",
      target80.reason,
      "",
      "| Arm | Task | Runs | Context median (range) | Time median ms | Turns median | Correct |",
      "|---|---|---|---|---|---|---|",
    ];
    for (const cell of cells) {
      const label = cell.arm === "claude-in-chrome" ? `${cell.arm} (hand-recorded)` : cell.arm;
      lines.push(
        `| ${label} | ${cell.task} | ${String(cell.n)} | ${String(cell.context.median)} (${String(cell.context.min)}–${String(cell.context.max)}) | ${String(cell.durationMs.median)} | ${String(cell.turns.median)} | ${String(cell.correct)}/${String(cell.n)} |`,
      );
    }
    lines.push("", "## Failures", "");
    if (failures.length === 0) lines.push("None.");
    for (const run of failures) {
      lines.push(
        `- ${run.arm} ${run.task} repeat ${String(run.repeat)}: ${run.status}${run.correct ? "" : ", incorrect"}`,
      );
    }
    lines.push("", "## Dropped runs", "");
    if (dropped.length === 0) lines.push("None.");
    for (const run of dropped) {
      lines.push(`- ${run.arm} ${run.task} repeat ${String(run.repeat)}: ${run.dropReason ?? "dropped"}`);
    }
    lines.push("");
    return lines.join("\n");
  }
}
