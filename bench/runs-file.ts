import type { RunRecord, RunsFile, RunStatus } from "./report.ts";
import type { UsageTotals } from "./tokens.ts";

const ID = /^[a-z0-9][a-z0-9/-]{0,63}$/;
const STATUSES: readonly RunStatus[] = ["complete", "failed", "incomplete"];

type Fields = Record<string, unknown>;

/** True for text with no control characters and no "|", so it cannot break a markdown table. */
export function isOneLine(text: string): boolean {
  for (const char of text) {
    const code = char.charCodeAt(0);
    if (code < 0x20 || code === 0x7f || char === "|") return false;
  }
  return true;
}

/** Validates a runs file written by bench/run.ts before the report uses it. */
export const RunsFileReader = { parse: parseRunsFile };

function parseBody(raw: unknown, source = "Runs file"): RunsFile {
  const body = object(raw, source);
  const model = text(body.model, `${source}: model`);
  const date = text(body.date, `${source}: date`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`${source}: date must look like 2026-12-30.`);
  const reportedRaw = body.reportedModels;
  if (!Array.isArray(reportedRaw)) throw new Error(`${source}: reportedModels must be an array.`);
  const reportedModels = reportedRaw.map((value, index) =>
    text(value, `${source}: reportedModels[${String(index)}]`),
  );
  const versions = object(body.toolVersions, `${source}: toolVersions`);
  const toolVersions: Record<string, string> = {};
  for (const [key, value] of Object.entries(versions)) {
    if (!/^[@a-z0-9][a-z0-9@._/-]{0,63}$/.test(key)) {
      throw new Error(`${source}: toolVersions has a bad tool name ${JSON.stringify(key.slice(0, 64))}.`);
    }
    toolVersions[key] = text(value, `${source}: toolVersions.${key}`);
  }
  if (!Array.isArray(body.runs)) throw new Error(`${source}: runs must be an array.`);
  const runs = body.runs.map((value, index) => run(value, `${source}: runs[${String(index)}]`));
  return { model, reportedModels, date, toolVersions, runs };
}

function run(raw: unknown, where: string): RunRecord {
  const body = object(raw, where);
  const arm = id(body.arm, `${where}.arm`);
  const task = id(body.task, `${where}.task`);
  const status = body.status;
  if (typeof status !== "string" || !STATUSES.includes(status as RunStatus)) {
    throw new Error(`${where}.status must be one of ${STATUSES.join(", ")}.`);
  }
  const repeat = count(body.repeat, `${where}.repeat`);
  if (repeat < 1) throw new Error(`${where}.repeat must be 1 or more.`);
  const record: RunRecord = {
    arm,
    task,
    repeat,
    status: status as RunStatus,
    correct: bool(body.correct, `${where}.correct`),
    contextTokens: number(body.contextTokens, `${where}.contextTokens`),
    fixedOverhead: count(body.fixedOverhead, `${where}.fixedOverhead`),
    usage: usage(body.usage, `${where}.usage`),
    costUsd: undefined,
    durationMs: count(body.durationMs, `${where}.durationMs`),
    turns: count(body.turns, `${where}.turns`),
    dropped: bool(body.dropped, `${where}.dropped`),
  };
  if (body.costUsd !== undefined && body.costUsd !== null) {
    record.costUsd = count(body.costUsd, `${where}.costUsd`, false);
  }
  if (record.dropped) {
    record.dropReason = text(body.dropReason, `${where}.dropReason (a dropped run needs a reason)`);
  } else if (body.dropReason !== undefined) {
    throw new Error(`${where}.dropReason is set but the run is not dropped.`);
  }
  if (body.error !== undefined) record.error = text(body.error, `${where}.error`);
  if (body.rawFile !== undefined) {
    const rawFile = text(body.rawFile, `${where}.rawFile`);
    if (rawFile.startsWith("/") || rawFile.split(/[\\/]/).includes("..")) {
      throw new Error(`${where}.rawFile must be a relative path inside the results folder.`);
    }
    record.rawFile = rawFile;
  }
  return record;
}

function usage(raw: unknown, where: string): UsageTotals {
  const body = object(raw, where);
  return {
    input: count(body.input, `${where}.input`),
    cacheWrite: count(body.cacheWrite, `${where}.cacheWrite`),
    cacheRead: count(body.cacheRead, `${where}.cacheRead`),
    output: count(body.output, `${where}.output`),
  };
}

function object(raw: unknown, where: string): Fields {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${where} must be a JSON object.`);
  }
  return raw as Fields;
}

function text(raw: unknown, where: string): string {
  if (typeof raw !== "string" || raw.trim() === "" || raw.length > 500 || !isOneLine(raw)) {
    throw new Error(
      `${where} must be one line of at most 500 characters, without control characters or "|".`,
    );
  }
  return raw;
}

function id(raw: unknown, where: string): string {
  if (typeof raw !== "string" || !ID.test(raw)) {
    throw new Error(`${where} must be a lower-case id such as playwright-mcp.`);
  }
  return raw;
}

function bool(raw: unknown, where: string): boolean {
  if (typeof raw !== "boolean") throw new Error(`${where} must be true or false.`);
  return raw;
}

/** Any finite number. Context tokens can be negative if a run's context shrank. */
function number(raw: unknown, where: string): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) throw new Error(`${where} must be a finite number.`);
  return raw;
}

function count(raw: unknown, where: string, integer = true): number {
  const value = number(raw, where);
  if (value < 0 || (integer && !Number.isInteger(value))) {
    throw new Error(`${where} must be ${integer ? "a whole number" : "a number"} of 0 or more.`);
  }
  return value;
}

function parseRunsFile(raw: unknown, source = "Runs file"): RunsFile {
  return parseBody(raw, source);
}
