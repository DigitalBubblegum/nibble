import { chmod, lstat, mkdir, open, readFile, unlink } from "node:fs/promises";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { AgentApi, OwnerApi } from "../contracts.ts";
import {
  agentInputs,
  controlInputs,
  defined,
  MAX_MESSAGE_BYTES,
  ownerInputs,
  PROTOCOL_VERSION,
  request,
  versionMismatch,
  type Response,
} from "./protocol.ts";

/** What the daemon serves: the engine, or a fake in tests. */
export interface Service extends AgentApi, OwnerApi {
  readonly openSessions: number;
  sweep(): Promise<void>;
  close(): Promise<void>;
}

export interface DaemonOptions {
  /** Directory for the socket and its lock. Created with mode 0700. */
  dir: string;
  /** Built on the first operation that needs it, so a daemon that gives way loads nothing heavy. */
  service: () => Service | Promise<Service>;
  /** Exit after this long with no sessions and no requests. Default 30 minutes. */
  idleMs?: number;
  /** How often to sweep idle sessions and check for the idle exit. Default 1 minute. */
  tickMs?: number;
}

export interface Daemon {
  /** Resolves once the daemon has stopped, for whatever reason. */
  readonly stopped: Promise<void>;
  stop(): Promise<void>;
}

export function socketPath(dir: string): string {
  return join(dir, "daemon.sock");
}

const UNSAFE =
  "Stop the process using it or remove it, then try again, or set NIBBLE_RUNTIME_DIR to a private directory.";

/**
 * Refuses a directory or socket that someone else could have put there: it must belong to this
 * user, and the directory must be closed to everyone else. Used by the client before it connects.
 */
export async function assertPrivate(dir: string): Promise<void> {
  const info = await lstat(dir);
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error(`${dir} is not a plain directory. ${UNSAFE}`);
  if (uid !== undefined && info.uid !== uid) throw new Error(`${dir} belongs to another user. ${UNSAFE}`);
  if ((info.mode & 0o077) !== 0) throw new Error(`${dir} can be reached by other users. ${UNSAFE}`);
  // Whoever can write the parent could swap this directory for their own, unless the sticky bit stops them.
  const parent = await lstat(dirname(dir));
  const parentOwned = uid === undefined || parent.uid === uid || parent.uid === 0;
  const parentWritable = (parent.mode & 0o022) !== 0 && (parent.mode & 0o1000) === 0;
  if (!parentOwned || parentWritable) {
    throw new Error(`${dirname(dir)} lets other users replace ${dir}. ${UNSAFE}`);
  }
  let socket;
  try {
    socket = await lstat(socketPath(dir));
  } catch {
    return;
  }
  if (!socket.isSocket() || (uid !== undefined && socket.uid !== uid)) {
    throw new Error(`${socketPath(dir)} was not made by this user. ${UNSAFE}`);
  }
}

/** Makes the directory private to this user, or refuses one that another user could reach. */
export async function privateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new Error(`${dir} is not a plain directory. Remove it and try again.`);
  }
  if (typeof process.getuid === "function" && info.uid !== process.getuid()) {
    throw new Error(`${dir} belongs to another user. Remove it or set NIBBLE_RUNTIME_DIR.`);
  }
  await chmod(dir, 0o700);
  // A socket left by someone else while the directory was open is refused, not trusted.
  await assertPrivate(dir);
}

/**
 * Starts the daemon, or returns null when another one is already serving this directory.
 * A lock file makes the check and the claim one step, so racing starters end with one daemon.
 */
export async function startDaemon(options: DaemonOptions): Promise<Daemon | null> {
  await privateDir(options.dir);
  const path = socketPath(options.dir);
  // Handlers go on before the socket exists, so no early connection is left unanswered.
  const server = createServer();
  const served = serve(server, path, options);
  const inode = await claim(path, join(options.dir, "daemon.lock"), server);
  if (inode === null) return null;
  served.begin(inode);
  return served.daemon;
}

async function claim(path: string, lockPath: string, server: Server): Promise<number | null> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    let lock;
    try {
      lock = await open(lockPath, "wx", 0o600);
    } catch (error) {
      if (code(error) !== "EEXIST") throw error;
      await removeStaleLock(lockPath);
      await delay(25);
      continue;
    }
    try {
      await lock.writeFile(String(process.pid));
      if (await alive(path)) return null;
      await unlink(path).catch(() => undefined);
      await listen(server, path);
      return (await lstat(path)).ino;
    } finally {
      await lock.close();
      await unlink(lockPath).catch(() => undefined);
    }
  }
  throw new Error("Could not start the Nibble daemon: its lock stayed taken. Try again.");
}

async function removeStaleLock(lockPath: string): Promise<void> {
  let owner: number;
  let age: number;
  try {
    owner = Number.parseInt(await readFile(lockPath, "utf8"), 10);
    age = Date.now() - (await lstat(lockPath)).mtimeMs;
  } catch {
    return;
  }
  // An empty lock is usually being written now. One left empty for seconds lost its writer.
  if (!Number.isInteger(owner) || owner <= 0) {
    if (age > 3_000) await unlink(lockPath).catch(() => undefined);
    return;
  }
  try {
    process.kill(owner, 0);
  } catch (error) {
    if (code(error) === "ESRCH") await unlink(lockPath).catch(() => undefined);
  }
}

function alive(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection(path);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => {
      resolve(false);
    });
  });
}

function listen(server: Server, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

function serve(
  server: Server,
  path: string,
  options: DaemonOptions,
): { daemon: Daemon; begin: (inode: number) => void } {
  let inode = -1;
  let timer: NodeJS.Timeout | undefined;
  let built: Service | undefined;
  let building: Promise<Service> | undefined;
  const service = (): Promise<Service> => {
    building ??= Promise.resolve(options.service()).then(
      (made) => {
        built = made;
        return made;
      },
      (error: unknown) => {
        building = undefined;
        throw error;
      },
    );
    return building;
  };
  const idleMs = options.idleMs ?? 30 * 60_000;
  const connections = new Set<Socket>();
  let lastActivity = Date.now();
  let busy = 0;
  let stopping: Promise<void> | undefined;
  let finished: () => void = () => undefined;
  const stopped = new Promise<void>((resolve) => {
    finished = resolve;
  });

  const stop = (): Promise<void> => {
    stopping ??= (async () => {
      clearInterval(timer);
      server.close();
      for (const socket of connections) socket.destroy();
      // Remove the socket only while it is still ours: a new daemon may already have replaced it.
      try {
        if ((await lstat(path)).ino === inode) await unlink(path);
      } catch {
        // Already gone.
      }
      // Closing the engine closes the browser and the proxy.
      const made = building ? await building.catch(() => undefined) : undefined;
      await made?.close().catch(() => undefined);
      finished();
    })();
    return stopping;
  };

  const begin = (claimed: number): void => {
    inode = claimed;
    lastActivity = Date.now();
    timer = setInterval(() => {
      void (async () => {
        await built?.sweep().catch(() => undefined);
        const open = built?.openSessions ?? 0;
        if (busy === 0 && open === 0 && Date.now() - lastActivity >= idleMs) await stop();
      })();
    }, options.tickMs ?? 60_000);
  };

  const handle = async (line: string): Promise<Response> => {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      return {
        id: null,
        ok: false,
        code: "invalid",
        error: "Malformed message: send one JSON object per line.",
      };
    }
    const parsed = request.safeParse(value);
    if (!parsed.success) {
      return {
        id: null,
        ok: false,
        code: "invalid",
        error: "Malformed message: it is not a valid Nibble request.",
      };
    }
    const { id, version, ns, op, input } = parsed.data;
    if (version !== PROTOCOL_VERSION) {
      return { id, ok: false, code: "version", error: versionMismatch(version, PROTOCOL_VERSION) };
    }
    try {
      return { id, ok: true, result: await dispatch(ns, op, input ?? {}) };
    } catch (error) {
      return {
        id,
        ok: false,
        error: error instanceof Error && error.message !== "" ? error.message : "The operation failed.",
      };
    }
  };

  const dispatch = async (
    ns: "agent" | "owner" | "control",
    op: string,
    input: unknown,
  ): Promise<unknown> => {
    if (ns === "control") {
      if (op === "hello") {
        controlInputs.hello.parse(input);
        return { version: PROTOCOL_VERSION, pid: process.pid };
      }
      if (op === "stop") {
        controlInputs.stop.parse(input);
        setImmediate(() => void stop());
        return null;
      }
      throw new Error(`Unknown control operation ${op.slice(0, 50)}.`);
    }
    if (ns === "agent") return dispatchAgent(await service(), op, input);
    return dispatchOwner(await service(), op, input);
  };

  const dispatchAgent = async (service: Service, op: string, input: unknown): Promise<unknown> => {
    switch (op) {
      case "open":
        return service.open(defined(checked(agentInputs.open, input)) as Parameters<AgentApi["open"]>[0]);
      case "act":
        return service.act(checked(agentInputs.act, input));
      case "look":
        return service.look(defined(checked(agentInputs.look, input)) as Parameters<AgentApi["look"]>[0]);
      case "finish":
        return service.finish(
          defined(checked(agentInputs.finish, input)) as Parameters<AgentApi["finish"]>[0],
        );
      case "replay":
        return service.replay(
          defined(checked(agentInputs.replay, input)) as Parameters<AgentApi["replay"]>[0],
        );
      case "sessions":
        checked(agentInputs.sessions, input);
        return service.sessions();
      case "recipes":
        checked(agentInputs.recipes, input);
        return service.recipes();
      default:
        throw new Error(`Unknown agent operation ${op.slice(0, 50)}.`);
    }
  };

  const dispatchOwner = async (service: Service, op: string, input: unknown): Promise<unknown> => {
    switch (op) {
      case "pending":
        checked(ownerInputs.pending, input);
        return service.pending();
      case "decide":
        return service.decide(checked(ownerInputs.decide, input));
      case "takeOver":
        await service.takeOver(checked(ownerInputs.takeOver, input));
        return null;
      case "resume":
        return service.resume(checked(ownerInputs.resume, input));
      case "login":
        await service.login(checked(ownerInputs.login, input));
        return null;
      case "loginDone":
        await service.loginDone(checked(ownerInputs.loginDone, input));
        return null;
      default:
        throw new Error(`Unknown owner operation ${op.slice(0, 50)}.`);
    }
  };

  server.on("connection", (socket) => {
    connections.add(socket);
    lastActivity = Date.now();
    let buffered = Buffer.alloc(0);
    let refused = false;
    const send = (message: Response): void => {
      if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
    };
    socket.on("data", (chunk: Buffer) => {
      if (refused) return;
      lastActivity = Date.now();
      buffered = Buffer.concat([buffered, chunk]);
      for (;;) {
        const end = buffered.indexOf(10);
        if (end === -1) break;
        if (end + 1 > MAX_MESSAGE_BYTES) break;
        const line = buffered.subarray(0, end).toString("utf8");
        buffered = buffered.subarray(end + 1);
        if (line.trim() === "") continue;
        busy += 1;
        void handle(line).then((message) => {
          busy -= 1;
          lastActivity = Date.now();
          send(message);
        });
      }
      const pending = buffered.indexOf(10);
      if ((pending === -1 ? buffered.length : pending + 1) > MAX_MESSAGE_BYTES) {
        // Nothing of an oversized message is parsed. The connection ends; the daemon carries on.
        buffered = Buffer.alloc(0);
        refused = true;
        socket.pause();
        socket.end(
          `${JSON.stringify({ id: null, ok: false, code: "too-large", error: "Message too large: the limit is 1 MB." } satisfies Response)}\n`,
        );
      }
    });
    socket.on("error", () => undefined);
    socket.on("close", () => {
      connections.delete(socket);
    });
  });

  return { daemon: { stopped, stop }, begin };
}

function checked<T>(schema: { parse(value: unknown): T }, input: unknown): T {
  try {
    return schema.parse(input);
  } catch {
    throw new Error("Invalid input for this operation. Check the field names and types.");
  }
}

function code(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}
