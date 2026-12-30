import { z } from "zod";

/** Raised whenever a message's shape changes. Client and daemon must match. */
export const PROTOCOL_VERSION = "1";

/** One message, including its newline, may be at most this many bytes. */
export const MAX_MESSAGE_BYTES = 1024 * 1024;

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

/** Agent operations. The MCP server reaches only these. */
export const agentInputs = {
  open: z.strictObject({ url: text, mode: z.enum(["read", "act"]), profile: name.optional() }),
  act: z.strictObject({ session, actions: z.array(action).min(1).max(100) }),
  look: z.strictObject({ session, cursor: text.optional(), ref: ref.optional(), filter: text.optional() }),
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

/** Owner operations, in their own namespace so an agent client cannot call them by accident. */
export const ownerInputs = {
  pending: z.strictObject({}),
  decide: z.strictObject({ session, approve: z.boolean() }),
  takeOver: z.strictObject({ session }),
  resume: z.strictObject({ session }),
  login: z.strictObject({ profile: name, url: text }),
  loginDone: z.strictObject({ profile: name }),
} as const;

/** Daemon housekeeping. */
export const controlInputs = {
  hello: z.strictObject({}),
  stop: z.strictObject({}),
} as const;

export type Namespace = "agent" | "owner" | "control";

export const request = z.strictObject({
  id: z.number().int().nonnegative(),
  version: z.string().max(20),
  ns: z.enum(["agent", "owner", "control"]),
  op: z.string().max(50),
  input: z.unknown().optional(),
});
export type Request = z.infer<typeof request>;

export type Response =
  | { id: number; ok: true; result: unknown }
  | { id: number | null; ok: false; error: string; code?: "version" | "invalid" | "too-large" };

export const response = z.union([
  z.strictObject({ id: z.number(), ok: z.literal(true), result: z.unknown() }),
  z.strictObject({
    id: z.number().nullable(),
    ok: z.literal(false),
    error: z.string(),
    code: z.enum(["version", "invalid", "too-large"]).optional(),
  }),
]);

export const hello = z.strictObject({ version: z.string(), pid: z.number() });

export function versionMismatch(client: string, daemon: string): string {
  return `This Nibble client uses protocol ${client}, but the running daemon uses protocol ${daemon}. Stop the daemon with \`nibble stop\` and run the command again.`;
}

/** Removes keys whose value is undefined, so optional fields stay absent. */
export function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}
