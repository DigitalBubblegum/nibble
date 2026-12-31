import type { SessionStatus } from "../contracts.ts";

const SESSION_ID = /^s[0-9a-f]{6}$/;
const STATUSES: ReadonlySet<SessionStatus> = new Set([
  "ready",
  "needs-approval",
  "blocked",
  "failed",
  "finished",
]);

/** Compact first line of every Result, built once so CLI and MCP share it. */
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- static header helpers grouped without module-level functions
export class ResultHeader {
  /** `session <id> · <status>`, or empty when there is no session. */
  static line(session: string | undefined, status: SessionStatus | undefined): string {
    if (session === undefined || status === undefined) return "";
    if (!SESSION_ID.test(session) || !STATUSES.has(status)) return "";
    return `session ${session} · ${status}`;
  }

  /** Puts the header first. Leaves `text` unchanged when there is no session. */
  static apply(session: string | undefined, status: SessionStatus | undefined, text: string): string {
    const header = ResultHeader.line(session, status);
    if (header === "") return text;
    if (text === header || text.startsWith(`${header}\n`)) return text;
    return text === "" ? header : `${header}\n${text}`;
  }

  /** An error the caller should see, with the header when a session exists. */
  static wrap(session: string | undefined, status: SessionStatus | undefined, error: unknown): Error {
    const original = error instanceof Error ? error : new Error("The operation failed.");
    const message = ResultHeader.apply(session, status, original.message);
    if (message === original.message) return original;
    const headed = new Error(message);
    headed.name = original.name;
    return headed;
  }
}
