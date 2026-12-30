export interface TurnUsage {
  id: string;
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

export interface UsageTotals {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

export interface ParsedStream {
  status: "complete" | "failed" | "incomplete";
  turns: TurnUsage[];
  costUsd: number | undefined;
  durationMs: number | undefined;
  answer: string;
  model: string | undefined;
  claudeCodeVersion: string | undefined;
}

interface AssistantHold {
  id: string;
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

/** Token arithmetic over Claude Code streamed JSON. */
export class Tokens {
  readonly status: ParsedStream["status"];
  readonly turns: TurnUsage[];
  readonly costUsd: number | undefined;
  readonly durationMs: number | undefined;
  readonly answer: string;
  readonly model: string | undefined;
  readonly claudeCodeVersion: string | undefined;

  constructor(parsed: ParsedStream) {
    this.status = parsed.status;
    this.turns = parsed.turns;
    this.costUsd = parsed.costUsd;
    this.durationMs = parsed.durationMs;
    this.answer = parsed.answer;
    this.model = parsed.model;
    this.claudeCodeVersion = parsed.claudeCodeVersion;
  }

  static parse(ndjson: string): Tokens {
    return new Tokens(Tokens.read(ndjson));
  }

  static turnInput(turn: TurnUsage): number {
    return turn.input + turn.cacheWrite + turn.cacheRead;
  }

  fixedOverhead(): number {
    const first = this.turns[0];
    return first === undefined ? 0 : Tokens.turnInput(first);
  }

  contextTokens(): number {
    const first = this.turns[0];
    const last = this.turns[this.turns.length - 1];
    if (first === undefined || last === undefined) return 0;
    return Tokens.turnInput(last) - Tokens.turnInput(first) + last.output;
  }

  totalUsage(): UsageTotals {
    const totals: UsageTotals = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
    for (const turn of this.turns) {
      totals.input += turn.input;
      totals.cacheWrite += turn.cacheWrite;
      totals.cacheRead += turn.cacheRead;
      totals.output += turn.output;
    }
    return totals;
  }

  private static read(ndjson: string): ParsedStream {
    const turns = new Map<string, AssistantHold>();
    const order: string[] = [];
    let status: ParsedStream["status"] = "incomplete";
    let costUsd: number | undefined;
    let durationMs: number | undefined;
    let answer = "";
    let model: string | undefined;
    let claudeCodeVersion: string | undefined;
    let sawResult = false;

    for (const line of ndjson.split("\n")) {
      const trimmed = line.trim();
      if (trimmed === "") continue;
      const event = Tokens.readEvent(trimmed);
      if (event === undefined) continue;
      if (event.type === "system" && event.subtype === "init") {
        if (typeof event.model === "string") model = event.model;
        if (typeof event.claude_code_version === "string") claudeCodeVersion = event.claude_code_version;
      }
      if (event.type === "assistant") {
        const hold = Tokens.readAssistant(event);
        if (hold === undefined) continue;
        const previous = turns.get(hold.id);
        if (previous === undefined) {
          order.push(hold.id);
          turns.set(hold.id, hold);
        } else if (hold.output >= previous.output) {
          turns.set(hold.id, hold);
        }
      }
      if (event.type === "result") {
        sawResult = true;
        status = event.is_error === true ? "failed" : "complete";
        if (typeof event.total_cost_usd === "number") costUsd = event.total_cost_usd;
        if (typeof event.duration_ms === "number") durationMs = event.duration_ms;
        if (typeof event.result === "string") answer = event.result;
      }
    }

    if (!sawResult) status = "incomplete";
    return {
      status,
      turns: order.map((id) => {
        const turn = turns.get(id);
        if (turn === undefined) {
          throw new Error(`Missing turn ${id}. Re-parse the recorded stream.`);
        }
        return turn;
      }),
      costUsd,
      durationMs,
      answer,
      model,
      claudeCodeVersion,
    };
  }

  private static readEvent(line: string): Record<string, unknown> | undefined {
    try {
      const value: unknown = JSON.parse(line);
      if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
      return value as Record<string, unknown>;
    } catch {
      return undefined;
    }
  }

  private static readAssistant(event: Record<string, unknown>): AssistantHold | undefined {
    const message = event.message;
    if (message === null || typeof message !== "object" || Array.isArray(message)) return undefined;
    const body = message as Record<string, unknown>;
    const usage = body.usage;
    if (usage === null || typeof usage !== "object" || Array.isArray(usage)) return undefined;
    const counts = usage as Record<string, unknown>;
    const id = typeof body.id === "string" ? body.id : typeof event.uuid === "string" ? event.uuid : "";
    if (id === "") return undefined;
    return {
      id,
      input: Tokens.num(counts.input_tokens),
      cacheWrite: Tokens.num(counts.cache_creation_input_tokens),
      cacheRead: Tokens.num(counts.cache_read_input_tokens),
      output: Tokens.num(counts.output_tokens),
    };
  }

  private static num(value: unknown): number {
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
  }
}
