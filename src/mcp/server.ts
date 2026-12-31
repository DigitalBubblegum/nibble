import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Recipe, Result } from "../contracts.ts";
import { Bridge } from "./bridge.ts";
import {
  Tools,
  type ActInput,
  type FinishInput,
  type LookInput,
  type OpenInput,
  type ReplayInput,
} from "./tools.ts";

const OWNER_ONLY =
  "Only the owner can approve, deny, take over, resume or log in. Ask the owner to do that, then check sessions.";

/** MCP server over AgentApi. Owner operations are not registered. */
export class NibbleMcp {
  /** Engine stop lines that mean the act or replay failed. Approval and parked waits are absent. */
  static readonly failureStops = [
    /^Could not read the page: /,
    /^Action \d+ \(.*\) (?:was denied|failed): /,
    /^(?:Denied\. )?The replay stopped/,
  ] as const;

  readonly #bridge: Bridge;
  readonly #mcp: McpServer;

  constructor(bridge: Bridge) {
    this.#bridge = bridge;
    this.#mcp = new McpServer(
      { name: "nibble", version: "0.0.0" },
      {
        instructions:
          "Fill many fields in one act and rely on the diff. Use look only when something is missing. If a session is parked, leave it and do other work. Only the owner can approve or take over.",
      },
    );
    this.#register();
    this.#guardOwnerCalls();
  }

  /** Sends console output to stderr so standard output stays protocol-only. */
  static logsToStderr(): void {
    const write = (...args: unknown[]): void => {
      process.stderr.write(`${args.map((item) => String(item)).join(" ")}\n`);
    };
    console.log = write;
    console.info = write;
    console.debug = write;
    console.warn = write;
  }

  async listen(): Promise<void> {
    await this.#bridge.ready();
    const transport = new StdioServerTransport();
    await this.#mcp.connect(transport);
  }

  async close(): Promise<void> {
    await this.#mcp.close();
    await this.#bridge.close();
  }

  #register(): void {
    for (const name of Tools.agent) {
      this.#mcp.registerTool(
        name,
        { description: Tools.descriptions[name], inputSchema: Tools.schemas[name] },
        async (args: unknown) => this.#call(name, args),
      );
    }
  }

  /** Owner names stay off the tool list. A call still says that only the owner can. */
  #guardOwnerCalls(): void {
    this.#mcp.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const tool = request.params.name;
      if (Tools.isOwner(tool)) return NibbleMcp.error(OWNER_ONLY);
      if (!Tools.isAgent(tool)) {
        return NibbleMcp.error(
          `Unknown tool ${tool}. Use open, act, look, finish, replay, sessions or recipes.`,
        );
      }
      return this.#call(tool, request.params.arguments ?? {});
    });
  }

  async #call(name: (typeof Tools.agent)[number], args: unknown): Promise<CallToolResult> {
    try {
      const input = Tools.parse(name, args);
      switch (name) {
        case "open":
          return NibbleMcp.ok(NibbleMcp.result(await this.#bridge.open(input as OpenInput)));
        case "act":
          return NibbleMcp.outcome(await this.#bridge.act(input as ActInput));
        case "look":
          return NibbleMcp.ok(NibbleMcp.result(await this.#bridge.look(NibbleMcp.look(input as LookInput))));
        case "finish":
          return NibbleMcp.ok(NibbleMcp.result(await this.#bridge.finish(input as FinishInput)));
        case "replay":
          return NibbleMcp.outcome(await this.#bridge.replay(input as ReplayInput));
        case "sessions":
          return NibbleMcp.ok(NibbleMcp.sessions(await this.#bridge.sessions()));
        case "recipes":
          return NibbleMcp.ok(NibbleMcp.recipes(await this.#bridge.recipes()));
      }
    } catch (error) {
      const message = error instanceof Error && error.message !== "" ? error.message : "The call failed.";
      return NibbleMcp.error(NibbleMcp.nextStep(message));
    }
  }

  static look(input: LookInput): LookInput {
    const next: LookInput = { session: input.session };
    if (input.cursor !== undefined) next.cursor = input.cursor;
    if (input.ref !== undefined) next.ref = input.ref;
    if (input.filter !== undefined) next.filter = input.filter;
    return next;
  }

  /** Temporary until the engine header lands in a separate PR. */
  static result(result: Result): string {
    const header = `Session ${result.session} is ${result.status}.`;
    if (result.text.startsWith(header) || result.text.includes(header)) return result.text;
    return `${header}\n\n${result.text}`;
  }

  static sessions(list: Pick<Result, "session" | "status">[]): string {
    if (list.length === 0) return "No sessions are open. Open a page to start.";
    return list.map((item) => `Session ${item.session} is ${item.status}.`).join("\n");
  }

  static recipes(list: Pick<Recipe, "name" | "startUrl" | "params">[]): string {
    if (list.length === 0) return "No recipes are saved. Finish a successful session to record one.";
    return list
      .map((item) => {
        const params = Object.keys(item.params);
        const extra = params.length > 0 ? ` params ${params.join(", ")}` : "";
        return `${item.name} ${item.startUrl}${extra}`;
      })
      .join("\n");
  }

  static ok(text: string): CallToolResult {
    return { content: [{ type: "text", text }] };
  }

  /** Failed or denied work is a tool error. Approval and parked waits stay normal replies. */
  static outcome(result: Result): CallToolResult {
    const text = NibbleMcp.result(result);
    if (NibbleMcp.failed(result, text)) return NibbleMcp.error(NibbleMcp.nextStep(text));
    return NibbleMcp.ok(text);
  }

  static failed(result: Result, text: string): boolean {
    if (result.status === "failed") return true;
    const stop = NibbleMcp.stopLine(text);
    if (stop === undefined) return false;
    return NibbleMcp.failureStops.some((pattern) => pattern.test(stop));
  }

  /**
   * The engine's own stop line: the line after the last `Ran N of M actions.`,
   * or the last non-empty line of a replay. Page content is never used.
   */
  static stopLine(text: string): string | undefined {
    const lines = text.split("\n");
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      if (/^Ran \d+ of \d+ actions\.$/.test(lines[index] ?? "")) {
        const next = lines[index + 1];
        return next === undefined || next === "" ? undefined : next;
      }
    }
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index];
      if (line !== undefined && line !== "") return line;
    }
    return undefined;
  }

  static error(text: string): CallToolResult {
    return { content: [{ type: "text", text }], isError: true };
  }

  static nextStep(message: string): string {
    if (/[.!?]$/.test(message) && /again|check|open|look|ask|owner|finish|wait/i.test(message))
      return message;
    return `${message} Check the inputs and try again.`;
  }
}
