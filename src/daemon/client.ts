import { spawn } from "node:child_process";
import { lstatSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { AgentApi, Client, OwnerApi } from "../contracts.ts";
import {
  hello,
  MAX_MESSAGE_BYTES,
  PROTOCOL_VERSION,
  response,
  versionMismatch,
  type Namespace,
} from "./protocol.ts";
import { assertPrivate, socketPath } from "./server.ts";

export interface ConnectOptions {
  /** Directory of the daemon's socket. Defaults to `runtimeDir()`. */
  dir?: string;
  /** Start the daemon when none answers. Default true. */
  start?: boolean;
  /** How long to wait for a daemon that is starting. Default 10 seconds. */
  timeoutMs?: number;
  /** Told the process id of each daemon this client starts. For tests. */
  onStart?: (pid: number) => void;
}

/**
 * `NIBBLE_RUNTIME_DIR`, else `$XDG_RUNTIME_DIR/nibble`, else a directory in the user's home.
 * Never a shared temporary directory, where another user could prepare the path first.
 */
export function runtimeDir(): string {
  const set = process.env["NIBBLE_RUNTIME_DIR"];
  if (set !== undefined && set !== "") return set;
  const runtime = process.env["XDG_RUNTIME_DIR"];
  if (runtime !== undefined && runtime !== "" && ownPrivateDir(runtime)) return join(runtime, "nibble");
  return join(homedir(), ".local", "state", "nibble", "run");
}

/** True for a real directory that belongs to this user and is closed to everyone else. */
function ownPrivateDir(path: string): boolean {
  try {
    const info = lstatSync(path);
    const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
    return info.isDirectory() && (uid === undefined || info.uid === uid) && (info.mode & 0o077) === 0;
  } catch {
    return false;
  }
}

const status = z.enum(["ready", "needs-approval", "blocked", "failed", "finished"]);
const result = z.object({ session: z.string(), status, text: z.string() });
const recipeInfo = z.object({
  name: z.string(),
  startUrl: z.string(),
  params: z.record(z.string(), z.string()),
});
const sessionList = z.array(z.object({ session: z.string(), status }));
const pendingList = z.array(
  z.object({ session: z.string(), status: z.enum(["needs-approval", "blocked"]), summary: z.string() }),
);
const nothing = z.null();

/** The connection closed before an answer came. */
class LostError extends Error {}

/** The socket's directory is not private to this user. Never retried. */
class UnsafeError extends Error {}

/** A connection to the daemon. Reconnects, starting the daemon again if needed, after it is lost. */
export class DaemonClient implements Client {
  readonly agent: AgentApi;
  readonly owner: OwnerApi;
  readonly #dir: string;
  readonly #options: ConnectOptions;
  readonly #pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void; socket: Socket }
  >();
  #socket: Promise<Socket> | undefined;
  #current: Socket | undefined;
  #nextId = 1;
  #daemonPid = 0;
  #closed = false;

  constructor(options: ConnectOptions = {}) {
    this.#options = options;
    this.#dir = options.dir ?? runtimeDir();
    const call =
      <T>(ns: Namespace, op: string, schema: z.ZodType<T>) =>
      async (input: object) =>
        schema.parse(await this.#call(ns, op, input));
    this.agent = {
      open: call("agent", "open", result),
      act: call("agent", "act", result),
      look: call("agent", "look", result),
      finish: call("agent", "finish", result),
      replay: call("agent", "replay", result),
      sessions: () => call("agent", "sessions", sessionList)({}),
      recipes: () => call("agent", "recipes", z.array(recipeInfo))({}),
    };
    this.owner = {
      pending: () => call("owner", "pending", pendingList)({}),
      decide: call("owner", "decide", result),
      takeOver: async (input) => {
        await call("owner", "takeOver", nothing)(input);
      },
      resume: call("owner", "resume", result),
      login: async (input) => {
        await call("owner", "login", nothing)(input);
      },
      loginDone: async (input) => {
        await call("owner", "loginDone", nothing)(input);
      },
    };
  }

  /** Process id of the daemon this client last reached. */
  get daemonPid(): number {
    return this.#daemonPid;
  }

  /** Connects now, so a version mismatch is reported before any work. */
  async ready(): Promise<void> {
    await this.#connection();
  }

  /** Asks the daemon to exit. It closes the browser and the proxy first. */
  async stop(): Promise<void> {
    await this.#call("control", "stop", {});
  }

  async close(): Promise<void> {
    this.#closed = true;
    const socket = this.#socket;
    this.#socket = undefined;
    if (socket) (await socket.catch(() => undefined))?.destroy();
  }

  async #call(ns: Namespace, op: string, input: object): Promise<unknown> {
    if (this.#closed) throw new Error("This Nibble client is closed.");
    const socket = await this.#connection();
    return this.#send(socket, ns, op, input);
  }

  #send(socket: Socket, ns: Namespace, op: string, input: object): Promise<unknown> {
    const id = this.#nextId++;
    const line = `${JSON.stringify({ id, version: PROTOCOL_VERSION, ns, op, input })}\n`;
    if (Buffer.byteLength(line) > MAX_MESSAGE_BYTES) {
      return Promise.reject(new Error("This request is larger than 1 MB. Send fewer or smaller actions."));
    }
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, socket });
      socket.write(line);
    });
  }

  #connection(): Promise<Socket> {
    this.#socket ??= this.#open().catch((error: unknown) => {
      this.#socket = undefined;
      throw error;
    });
    return this.#socket;
  }

  async #open(): Promise<Socket> {
    const path = socketPath(this.#dir);
    const deadline = Date.now() + (this.#options.timeoutMs ?? 10_000);
    let startedAt = 0;
    for (;;) {
      try {
        await assertPrivateIfThere(this.#dir);
        const socket = await attach(path);
        // Check again, strictly, once connected: the directory may have appeared since the first look.
        try {
          await assertPrivate(this.#dir);
        } catch (error) {
          socket.destroy();
          throw new UnsafeError(
            error instanceof Error ? error.message : "The socket directory is not private.",
          );
        }
        this.#listen(socket);
        const greeting = hello.parse(
          await answerWithin(this.#send(socket, "control", "hello", {}), 5_000, socket),
        );
        if (greeting.version !== PROTOCOL_VERSION) {
          socket.destroy();
          throw new Error(versionMismatch(PROTOCOL_VERSION, greeting.version));
        }
        this.#daemonPid = greeting.pid;
        this.#current = socket;
        return socket;
      } catch (error) {
        const reason = code(error);
        if (reason !== "ENOENT" && reason !== "ECONNREFUSED" && !(error instanceof LostError)) throw error;
        if (this.#options.start === false) {
          throw new Error("The Nibble daemon is not running.", { cause: error });
        }
        // Start one daemon, and another now and then in case the first lost a race with one that was stopping.
        if (Date.now() - startedAt > 2_000) {
          startedAt = Date.now();
          this.#startDaemon();
        }
        if (Date.now() > deadline) {
          throw new Error("The Nibble daemon did not start. Run the command again.", { cause: error });
        }
        await delay(50);
      }
    }
  }

  #startDaemon(): void {
    const own = fileURLToPath(import.meta.url);
    const entry = fileURLToPath(new URL(`./main${extname(own)}`, import.meta.url));
    const child = spawn(process.execPath, [entry], {
      detached: true,
      stdio: "ignore",
      env: { ...process.env, NIBBLE_RUNTIME_DIR: this.#dir },
    });
    child.on("error", () => undefined);
    if (child.pid !== undefined) this.#options.onStart?.(child.pid);
    child.unref();
  }

  #listen(socket: Socket): void {
    let buffered = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffered += chunk;
      for (let end = buffered.indexOf("\n"); end !== -1; end = buffered.indexOf("\n")) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        this.#receive(socket, line);
      }
      if (buffered.length > MAX_MESSAGE_BYTES) socket.destroy();
    });
    socket.on("error", () => undefined);
    socket.on("close", () => {
      // Only this connection's calls are lost; a newer connection keeps its own.
      if (this.#current === socket) {
        this.#current = undefined;
        this.#socket = undefined;
      }
      for (const [id, waiter] of this.#pending) {
        if (waiter.socket !== socket) continue;
        this.#pending.delete(id);
        waiter.reject(new LostError("Lost the connection to the Nibble daemon. Run the command again."));
      }
    });
  }

  #receive(socket: Socket, line: string): void {
    let parsed: z.infer<typeof response>;
    try {
      parsed = response.parse(JSON.parse(line));
    } catch {
      return;
    }
    if (parsed.id === null) {
      // A refusal of the whole connection reaches every waiting call.
      const error = parsed.ok ? "" : parsed.error;
      for (const [id, waiter] of this.#pending) {
        if (waiter.socket !== socket) continue;
        this.#pending.delete(id);
        waiter.reject(new Error(error));
      }
      return;
    }
    const waiter = this.#pending.get(parsed.id);
    if (waiter === undefined) return;
    this.#pending.delete(parsed.id);
    if (parsed.ok) waiter.resolve(parsed.result);
    else waiter.reject(new Error(parsed.error));
  }
}

/** A missing directory is fine: the daemon creates it privately. Anything else must be private already. */
async function assertPrivateIfThere(dir: string): Promise<void> {
  try {
    await assertPrivate(dir);
  } catch (error) {
    if (code(error) === "ENOENT") return;
    throw error;
  }
}

/** A daemon that accepts but never answers is treated as gone, so the caller tries again. */
async function answerWithin<T>(answer: Promise<T>, ms: number, socket: Socket): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      socket.destroy();
      reject(Object.assign(new Error("The Nibble daemon did not answer."), { code: "ECONNREFUSED" }));
    }, ms);
  });
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
  }
}

function attach(path: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    socket.once("connect", () => {
      socket.off("error", reject);
      resolve(socket);
    });
    socket.once("error", reject);
  });
}

function code(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}
