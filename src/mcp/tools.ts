import { z } from "zod";
import type { Action, Mode, ParamValue, Ref } from "../contracts.ts";

const text = z.string().max(8_192);
const name = z.string().max(100);
const session = z.string().min(1).max(100);
const ref = z.string().max(20);

const action = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("goto"), url: text }),
  z.strictObject({ kind: z.literal("click"), ref }),
  z.strictObject({ kind: z.literal("fill"), ref, value: z.string().max(100_000) }),
  z.strictObject({ kind: z.literal("select"), ref, values: z.array(text).max(100) }),
  z.strictObject({ kind: z.literal("check"), ref, checked: z.boolean() }),
  z.strictObject({ kind: z.literal("upload"), ref, path: text }),
  z.strictObject({ kind: z.literal("press"), ref, key: z.string().max(50) }),
]);

const paramValue = z.union([z.string().max(100_000), z.array(text).max(100), z.boolean()]);

/** Agent MCP tools: names and inputs match AgentApi. */
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- static catalogue of agent tools, matching other modules' helper classes
export class Tools {
  static readonly agent = ["open", "act", "look", "finish", "replay", "sessions", "recipes"] as const;

  static readonly owner = new Set([
    "pending",
    "decide",
    "takeOver",
    "resume",
    "login",
    "loginDone",
    "approve",
    "deny",
    "takeover",
    "stop",
    "hello",
  ]);

  static readonly schemas = {
    open: z.strictObject({ url: text, mode: z.enum(["read", "act"]), profile: name.optional() }),
    act: z.strictObject({ session, actions: z.array(action).min(1).max(100) }),
    look: z.strictObject({
      session,
      cursor: text.optional(),
      ref: ref.optional(),
      filter: text.optional(),
    }),
    finish: z.strictObject({ session, success: z.boolean(), recipe: name.optional() }),
    replay: z.strictObject({
      recipe: name,
      params: z.record(z.string().max(100), paramValue),
      url: text.optional(),
      profile: name.optional(),
    }),
    sessions: z.strictObject({}),
    recipes: z.strictObject({}),
  } as const;

  static readonly descriptions: Record<(typeof Tools.agent)[number], string> = {
    open: "Open a URL in read or act mode. Optional profile. Then fill many fields in one act.",
    act: "Run actions in order. Fill many fields in one act and rely on the diff. If the session is parked or waiting for the owner, leave it and do other work.",
    look: "Full snapshot, the next part, or one element's options. Use look only when the last diff is missing something.",
    finish: "Close the session. success true saves a recipe when the run can be recorded.",
    replay: "Replay a saved recipe with params. Optional url and profile.",
    sessions: "List open sessions and their status. Check this after leaving a parked session.",
    recipes: "List saved recipes, start URLs and parameter names.",
  };

  static isAgent(name: string): name is (typeof Tools.agent)[number] {
    return (Tools.agent as readonly string[]).includes(name);
  }

  static isOwner(name: string): boolean {
    return Tools.owner.has(name);
  }

  static parse(name: (typeof Tools.agent)[number], input: unknown): unknown {
    return Tools.schemas[name].parse(input ?? {});
  }
}

export type OpenInput = { url: string; mode: Mode; profile?: string };
export type ActInput = { session: string; actions: Action[] };
export type LookInput = { session: string; cursor?: string; ref?: Ref; filter?: string };
export type FinishInput = { session: string; success: boolean; recipe?: string };
export type ReplayInput = {
  recipe: string;
  params: Record<string, ParamValue>;
  url?: string;
  profile?: string;
};
