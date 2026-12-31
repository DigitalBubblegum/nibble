import assert from "node:assert/strict";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { createConnection, createServer, Socket } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Action, Result } from "../contracts.ts";
import { connect, DaemonClient, PROTOCOL_VERSION, runtimeDir, startDaemon, type Service } from "./index.ts";
import { socketPath } from "./server.ts";

/** A service that records calls, standing in for the engine. */
class FakeService implements Service {
  readonly calls: { op: string; input: unknown }[] = [];
  openSessions = 0;
  closed = 0;
  sweeps = 0;

  #result(op: string, input: unknown): Promise<Result> {
    this.calls.push({ op, input });
    return Promise.resolve({ session: "s000001", status: "ready", text: `did ${op}` });
  }
  open(input: unknown): Promise<Result> {
    return this.#result("open", input);
  }
  act(input: { session: string; actions: Action[] }): Promise<Result> {
    if (input.session === "boom") return Promise.reject(new Error("Session with that id is not open."));
    return this.#result("act", input);
  }
  look(input: unknown): Promise<Result> {
    return this.#result("look", input);
  }
  finish(input: unknown): Promise<Result> {
    return this.#result("finish", input);
  }
  replay(input: unknown): Promise<Result> {
    return this.#result("replay", input);
  }
  sessions(): Promise<{ session: string; status: "ready" }[]> {
    this.calls.push({ op: "sessions", input: {} });
    return Promise.resolve([{ session: "s000001", status: "ready" }]);
  }
  recipes(): Promise<{ name: string; startUrl: string; params: Record<string, string> }[]> {
    return Promise.resolve([]);
  }
  pending(): Promise<{ session: string; status: "blocked"; summary: string }[]> {
    this.calls.push({ op: "pending", input: {} });
    return Promise.resolve([{ session: "s000001", status: "blocked", summary: "a CAPTCHA on example.test" }]);
  }
  decide(input: unknown): Promise<Result> {
    return this.#result("decide", input);
  }
  takeOver(input: unknown): Promise<void> {
    this.calls.push({ op: "takeOver", input });
    return Promise.resolve();
  }
  resume(input: unknown): Promise<Result> {
    return this.#result("resume", input);
  }
  login(input: unknown): Promise<void> {
    this.calls.push({ op: "login", input });
    return Promise.resolve();
  }
  loginDone(input: unknown): Promise<void> {
    this.calls.push({ op: "loginDone", input });
    return Promise.resolve();
  }
  sweep(): Promise<void> {
    this.sweeps += 1;
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.closed += 1;
    return Promise.resolve();
  }
}

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "nibble-daemon-"));
}

/** A raw connection that sends lines and reads replies, as a buggy or hostile client would. */
async function raw(
  dir: string,
): Promise<{ socket: Socket; send: (line: string) => Promise<unknown>; closed: Promise<void> }> {
  const socket = createConnection(socketPath(dir));
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  socket.setEncoding("utf8");
  const replies: string[] = [];
  const waiters: ((line: string) => void)[] = [];
  let buffered = "";
  socket.on("data", (chunk: string) => {
    buffered += chunk;
    for (let end = buffered.indexOf("\n"); end !== -1; end = buffered.indexOf("\n")) {
      const line = buffered.slice(0, end);
      buffered = buffered.slice(end + 1);
      const waiter = waiters.shift();
      if (waiter) waiter(line);
      else replies.push(line);
    }
  });
  const closed = new Promise<void>((resolve) =>
    socket.once("close", () => {
      resolve();
    }),
  );
  const next = (): Promise<string> => {
    const line = replies.shift();
    if (line !== undefined) return Promise.resolve(line);
    return new Promise((resolve) => waiters.push(resolve));
  };
  return {
    socket,
    closed,
    send: async (line) => {
      socket.write(line);
      return JSON.parse(await next()) as unknown;
    },
  };
}

/** Rejects, after running `giveUp`, when the promise has not settled in time. */
async function within<T>(promise: Promise<T>, ms: number, giveUp: () => void): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      giveUp();
      reject(new Error(`No answer within ${String(ms)} ms.`));
    }, ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

async function inProcess(): Promise<{ dir: string; service: FakeService; stop: () => Promise<void> }> {
  const dir = await tempDir();
  const service = new FakeService();
  const daemon = await startDaemon({ dir, service: () => service });
  assert.ok(daemon);
  return {
    dir,
    service,
    stop: async () => {
      await daemon.stop();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

function request(ns: string, op: string, input: unknown, version = PROTOCOL_VERSION): string {
  return `${JSON.stringify({ id: 1, version, ns, op, input })}\n`;
}

test("the socket lives in a directory with mode 0700", { timeout: 30_000 }, async () => {
  const daemon = await inProcess();
  try {
    const mode = (await stat(daemon.dir)).mode & 0o777;
    assert.equal(mode, 0o700);
  } finally {
    await daemon.stop();
  }
});

test("a client calls agent and owner operations through the socket", { timeout: 30_000 }, async () => {
  const daemon = await inProcess();
  const client = new DaemonClient({ dir: daemon.dir, start: false });
  try {
    const opened = await client.agent.open({ url: "https://example.test/", mode: "read" });
    assert.deepEqual(opened, { session: "s000001", status: "ready", text: "did open" });
    await client.agent.act({ session: "s000001", actions: [{ kind: "fill", ref: "e1", value: "Ada" }] });
    assert.deepEqual(await client.owner.pending(), [
      { session: "s000001", status: "blocked", summary: "a CAPTCHA on example.test" },
    ]);
    await client.owner.takeOver({ session: "s000001" });
    assert.equal(client.daemonPid, process.pid);
    assert.deepEqual(
      daemon.service.calls.map((call) => call.op),
      ["open", "act", "pending", "takeOver"],
    );
    // Optional fields that were not given stay absent.
    assert.deepEqual(daemon.service.calls[0]?.input, { url: "https://example.test/", mode: "read" });
    await assert.rejects(
      client.agent.act({ session: "boom", actions: [{ kind: "click", ref: "e1" }] }),
      /is not open/,
    );
  } finally {
    await client.close();
    await daemon.stop();
  }
});

test("agent and owner operations are kept in separate namespaces", { timeout: 30_000 }, async () => {
  const daemon = await inProcess();
  const connection = await raw(daemon.dir);
  try {
    const refused = await connection.send(request("agent", "decide", { session: "s000001", approve: true }));
    assert.deepEqual(refused, { id: 1, ok: false, error: "Unknown agent operation decide." });
    const ownerOnly = await connection.send(request("agent", "takeOver", { session: "s000001" }));
    assert.match(JSON.stringify(ownerOnly), /Unknown agent operation takeOver/);
    assert.equal(daemon.service.calls.length, 0);
    const agentInOwner = await connection.send(
      request("owner", "open", { url: "https://example.test/", mode: "act" }),
    );
    assert.match(JSON.stringify(agentInOwner), /Unknown owner operation open/);
  } finally {
    connection.socket.destroy();
    await daemon.stop();
  }
});

test("malformed and oversized messages are refused without a crash", { timeout: 10_000 }, async () => {
  const daemon = await inProcess();
  try {
    const connection = await raw(daemon.dir);
    assert.deepEqual(await connection.send("this is not json\n"), {
      id: null,
      ok: false,
      code: "invalid",
      error: "Malformed message: send one JSON object per line.",
    });
    assert.match(JSON.stringify(await connection.send('{"id":"x"}\n')), /not a valid Nibble request/);
    assert.match(
      JSON.stringify(
        await connection.send(request("agent", "act", { session: "s1", actions: [{ kind: "explode" }] })),
      ),
      /Invalid input for this operation/,
    );
    assert.match(
      JSON.stringify(
        await connection.send(
          request("agent", "open", { url: "https://example.test/", mode: "act", extra: 1 }),
        ),
      ),
      /Invalid input for this operation/,
    );
    // The same connection still works after those.
    assert.match(JSON.stringify(await connection.send(request("agent", "sessions", {}))), /"ok":true/);

    const big = await raw(daemon.dir);
    // Without the limit the daemon would wait for a newline forever, so fail fast instead of hanging.
    const reply = await within(big.send("x".repeat(1024 * 1024 + 10)), 3_000, () => big.socket.destroy());
    assert.deepEqual(reply, {
      id: null,
      ok: false,
      code: "too-large",
      error: "Message too large: the limit is 1 MB.",
    });
    await within(big.closed, 3_000, () => big.socket.destroy());

    // The daemon carries on serving.
    const after = new DaemonClient({ dir: daemon.dir, start: false });
    assert.deepEqual(await after.agent.sessions(), [{ session: "s000001", status: "ready" }]);
    await after.close();
    connection.socket.destroy();
    assert.equal(daemon.service.calls.filter((call) => call.op === "act" || call.op === "open").length, 0);
  } finally {
    await daemon.stop();
  }
});

test("a version mismatch between client and daemon is reported clearly", { timeout: 30_000 }, async () => {
  const daemon = await inProcess();
  const connection = await raw(daemon.dir);
  try {
    const reply = await connection.send(request("agent", "sessions", {}, "0"));
    assert.deepEqual(reply, {
      id: 1,
      ok: false,
      code: "version",
      error: `This Nibble client uses protocol 0, but the running daemon uses protocol ${PROTOCOL_VERSION}. Stop the daemon with \`nibble stop\` and run the command again.`,
    });
    assert.equal(daemon.service.calls.length, 0);
  } finally {
    connection.socket.destroy();
    await daemon.stop();
  }
});

test("a second daemon for the same directory does not start", { timeout: 30_000 }, async () => {
  const daemon = await inProcess();
  try {
    assert.equal(await startDaemon({ dir: daemon.dir, service: () => new FakeService() }), null);
  } finally {
    await daemon.stop();
  }
});

test(
  "the daemon exits after its idle time with no sessions, and closes the browser and proxy",
  { timeout: 30_000 },
  async () => {
    const dir = await tempDir();
    const service = new FakeService();
    const daemon = await startDaemon({ dir, service: () => service, idleMs: 100, tickMs: 20 });
    assert.ok(daemon);
    try {
      service.openSessions = 1;
      const client = new DaemonClient({ dir, start: false });
      await client.agent.sessions();
      await client.close();
      await delay(250);
      assert.equal(service.closed, 0, "an open session keeps the daemon running");
      assert.ok(service.sweeps > 0);
      service.openSessions = 0;
      await daemon.stopped;
      assert.equal(service.closed, 1);
      await assert.rejects(stat(socketPath(dir)), /ENOENT/);
    } finally {
      await daemon.stop();
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test("stop closes the service and removes the socket", { timeout: 30_000 }, async () => {
  const daemon = await inProcess();
  const client = new DaemonClient({ dir: daemon.dir, start: false });
  await client.agent.sessions();
  await client.stop();
  await client.close();
  for (let tries = 0; tries < 50 && daemon.service.closed === 0; tries += 1) await delay(10);
  assert.equal(daemon.service.closed, 1);
  await daemon.stop();
});

test("ten clients starting together share one daemon", { timeout: 30_000 }, async () => {
  const dir = await tempDir();
  const previous = process.env["NIBBLE_RUNTIME_DIR"];
  const started: number[] = [];
  const clients = Array.from(
    { length: 10 },
    () => new DaemonClient({ dir, onStart: (pid) => started.push(pid), timeoutMs: 20_000 }),
  );
  try {
    await Promise.all(clients.map((client) => client.ready()));
    const pids = new Set(clients.map((client) => client.daemonPid));
    assert.equal(pids.size, 1, `clients reached ${String(pids.size)} daemons`);
    const [daemonPid] = [...pids];
    assert.ok(daemonPid !== undefined && daemonPid !== process.pid && started.includes(daemonPid));

    // Every other daemon that was started gave way and exited.
    for (const pid of started.filter((item) => item !== daemonPid)) {
      let running = true;
      for (let tries = 0; tries < 100 && running; tries += 1) {
        try {
          process.kill(pid, 0);
          await delay(50);
        } catch {
          running = false;
        }
      }
      assert.equal(running, false, `daemon ${String(pid)} is still running`);
    }
    // `connect` uses the same directory when NIBBLE_RUNTIME_DIR names it.
    process.env["NIBBLE_RUNTIME_DIR"] = dir;
    const viaConnect = await connect();
    assert.deepEqual(await viaConnect.agent.sessions(), []);
    await viaConnect.close();
  } finally {
    if (previous === undefined) delete process.env["NIBBLE_RUNTIME_DIR"];
    else process.env["NIBBLE_RUNTIME_DIR"] = previous;
    const [first] = clients;
    await first?.stop().catch(() => undefined);
    await Promise.all(clients.map((client) => client.close()));
    for (let tries = 0; tries < 100; tries += 1) {
      try {
        await stat(socketPath(dir));
        await delay(50);
      } catch {
        break;
      }
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test("a lost daemon is started again by the next call", { timeout: 30_000 }, async () => {
  const dir = await tempDir();
  const client = new DaemonClient({ dir, timeoutMs: 20_000 });
  try {
    await client.ready();
    const first = client.daemonPid;
    await client.stop();
    for (let tries = 0; tries < 100; tries += 1) {
      try {
        process.kill(first, 0);
        await delay(50);
      } catch {
        break;
      }
    }
    assert.deepEqual(await client.agent.sessions(), []);
    assert.notEqual(client.daemonPid, first);
  } finally {
    await client.stop().catch(() => undefined);
    await client.close();
    await delay(200);
    await rm(dir, { recursive: true, force: true });
  }
});

test("an existing directory is made private before the daemon listens", { timeout: 30_000 }, async () => {
  const parent = await tempDir();
  const dir = join(parent, "run");
  await mkdir(dir, { mode: 0o755 });
  await chmod(dir, 0o755);
  const daemon = await startDaemon({ dir, service: () => new FakeService() });
  try {
    assert.ok(daemon);
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
  } finally {
    await daemon?.stop();
    await rm(parent, { recursive: true, force: true });
  }
});

test(
  "a client refuses a socket directory that other users can reach, and sends nothing",
  { timeout: 30_000 },
  async () => {
    const parent = await tempDir();
    const dir = join(parent, "shared");
    await mkdir(dir);
    await chmod(dir, 0o777);
    // Someone else's listener, waiting in the shared directory.
    const received: string[] = [];
    const impostor = createServer((socket) => {
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => received.push(chunk));
    });
    await new Promise<void>((resolve) => impostor.listen(socketPath(dir), resolve));
    const client = new DaemonClient({ dir, timeoutMs: 2_000 });
    try {
      await assert.rejects(
        client.agent.act({
          session: "s000001",
          actions: [{ kind: "fill", ref: "e1", value: "SECRET-VALUE" }],
        }),
        /can be reached by other users/,
      );
      assert.deepEqual(received, []);
    } finally {
      await client.close();
      await new Promise((resolve) => impostor.close(resolve));
      await rm(parent, { recursive: true, force: true });
    }
  },
);

test("the default socket directory is never a shared temporary directory", { timeout: 30_000 }, () => {
  const saved = { set: process.env["NIBBLE_RUNTIME_DIR"], runtime: process.env["XDG_RUNTIME_DIR"] };
  try {
    delete process.env["NIBBLE_RUNTIME_DIR"];
    delete process.env["XDG_RUNTIME_DIR"];
    assert.equal(runtimeDir(), join(homedir(), ".local", "state", "nibble", "run"));
    const own = mkdtempSync(join(tmpdir(), "nibble-xdg-"));
    process.env["XDG_RUNTIME_DIR"] = own;
    assert.equal(runtimeDir(), join(own, "nibble"));
    // A runtime directory that other users can write is not used.
    chmodSync(own, 0o777);
    assert.equal(runtimeDir(), join(homedir(), ".local", "state", "nibble", "run"));
    rmSync(own, { recursive: true, force: true });
    process.env["XDG_RUNTIME_DIR"] = join(tmpdir(), "nibble-missing-runtime");
    assert.equal(runtimeDir(), join(homedir(), ".local", "state", "nibble", "run"));
    process.env["NIBBLE_RUNTIME_DIR"] = "/somewhere/private";
    assert.equal(runtimeDir(), "/somewhere/private");
  } finally {
    if (saved.set === undefined) delete process.env.NIBBLE_RUNTIME_DIR;
    else process.env.NIBBLE_RUNTIME_DIR = saved.set;
    if (saved.runtime === undefined) delete process.env.XDG_RUNTIME_DIR;
    else process.env.XDG_RUNTIME_DIR = saved.runtime;
  }
});

test(
  "a client refuses a private directory whose parent other users can write",
  { timeout: 30_000 },
  async () => {
    const parent = await tempDir();
    const open = join(parent, "open");
    const dir = join(open, "run");
    await mkdir(dir, { recursive: true });
    await chmod(dir, 0o700);
    await chmod(open, 0o777);
    const received: string[] = [];
    const impostor = createServer((socket) => {
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => received.push(chunk));
    });
    await new Promise<void>((resolve) => impostor.listen(socketPath(dir), resolve));
    const client = new DaemonClient({ dir, timeoutMs: 2_000 });
    try {
      await assert.rejects(client.agent.sessions(), /lets other users replace/);
      assert.deepEqual(received, []);
    } finally {
      await client.close();
      await new Promise((resolve) => impostor.close(resolve));
      await rm(parent, { recursive: true, force: true });
    }
  },
);

test(
  "an empty lock left for seconds by a starter that died does not stop the daemon",
  { timeout: 30_000 },
  async () => {
    const dir = await tempDir();
    const lock = join(dir, "daemon.lock");
    await writeFile(lock, "");
    const old = new Date(Date.now() - 10_000);
    await utimes(lock, old, old);
    const daemon = await startDaemon({ dir, service: () => new FakeService() });
    try {
      assert.ok(daemon);
    } finally {
      await daemon?.stop();
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test("when a connection closes, only its own calls fail", { timeout: 30_000 }, async () => {
  const daemon = await inProcess();
  const first = new DaemonClient({ dir: daemon.dir, start: false });
  const second = new DaemonClient({ dir: daemon.dir, start: false });
  try {
    await Promise.all([first.ready(), second.ready()]);
    await first.close();
    assert.deepEqual(await second.agent.sessions(), [{ session: "s000001", status: "ready" }]);
  } finally {
    await second.close();
    await daemon.stop();
  }
});

/** Runs `onSocket` for each client socket this process creates while `body` runs. */
async function watchingClientSockets<T>(
  onSocket: (socket: Socket) => void,
  body: () => Promise<T>,
): Promise<T> {
  const listener = (message: unknown): void => {
    if (typeof message === "object" && message !== null && "socket" in message) {
      const { socket } = message;
      if (socket instanceof Socket) onSocket(socket);
    }
  };
  subscribe("net.client.socket", listener);
  try {
    return await body();
  } finally {
    unsubscribe("net.client.socket", listener);
  }
}

/** A stand-in daemon that answers hello with the given version, records requests and lets the test answer them. */
async function fakeDaemon(
  dir: string,
  helloVersion: (connection: number) => string,
): Promise<{
  connections: () => number;
  requests: { connection: number; op: string; reply: (result: unknown) => void }[];
  close: () => Promise<void>;
}> {
  const requests: { connection: number; op: string; reply: (result: unknown) => void }[] = [];
  const sockets: Socket[] = [];
  const server = createServer((socket) => {
    sockets.push(socket);
    const connection = sockets.length;
    let buffered = "";
    socket.setEncoding("utf8");
    socket.on("error", () => undefined);
    socket.on("data", (chunk: string) => {
      buffered += chunk;
      for (let end = buffered.indexOf("\n"); end !== -1; end = buffered.indexOf("\n")) {
        const parsed = JSON.parse(buffered.slice(0, end)) as { id: number; op: string };
        buffered = buffered.slice(end + 1);
        const reply = (result: unknown): void => {
          socket.write(`${JSON.stringify({ id: parsed.id, ok: true, result })}\n`);
        };
        if (parsed.op === "hello") reply({ version: helloVersion(connection), pid: 4242 });
        else requests.push({ connection, op: parsed.op, reply });
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(socketPath(dir), resolve));
  return {
    connections: () => sockets.length,
    requests,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test(
  "in one client, an old connection that closes late does not fail a call waiting on the new one",
  { timeout: 30_000 },
  async () => {
    const dir = await tempDir();
    // The first connection gets a version the client refuses, so it drops it and the next call connects again.
    const daemon = await fakeDaemon(dir, (connection) => (connection === 1 ? "0" : PROTOCOL_VERSION));
    const client = new DaemonClient({ dir, start: false });
    let releaseOldClose: (() => void) | undefined;
    try {
      await watchingClientSockets(
        (socket) => {
          if (releaseOldClose !== undefined) return;
          releaseOldClose = () => undefined;
          // Hold the first connection's close event, so it arrives after the second connection is in use.
          const emit = socket.emit.bind(socket);
          socket.emit = (event: string | symbol, ...args: unknown[]): boolean => {
            if (event !== "close") return emit(event, ...args);
            releaseOldClose = () => emit(event, ...args);
            return true;
          };
        },
        async () => {
          await assert.rejects(client.agent.sessions(), /uses protocol 0/);
          const waiting = client.agent.sessions();
          for (let tries = 0; tries < 200 && daemon.requests.length === 0; tries += 1) await delay(10);
          assert.deepEqual(
            daemon.requests.map((item) => [item.connection, item.op]),
            [[2, "sessions"]],
          );
          // The old connection's close arrives now, while the call on the new one waits.
          releaseOldClose?.();
          daemon.requests[0]?.reply([{ session: "s000001", status: "ready" }]);
          assert.deepEqual(await waiting, [{ session: "s000001", status: "ready" }]);
          // The client keeps using the new connection.
          const next = client.agent.sessions();
          for (let tries = 0; tries < 200 && daemon.requests.length === 1; tries += 1) await delay(10);
          daemon.requests[1]?.reply([]);
          assert.deepEqual(await next, []);
          assert.equal(daemon.requests[1]?.connection, 2);
          assert.equal(daemon.connections(), 2);
        },
      );
    } finally {
      await client.close();
      await daemon.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test(
  "a client checks the directory again once connected, and refuses one opened to others meanwhile",
  { timeout: 30_000 },
  async () => {
    const dir = await tempDir();
    const received: string[] = [];
    const impostor = createServer((socket) => {
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => received.push(chunk));
    });
    await new Promise<void>((resolve) => impostor.listen(socketPath(dir), resolve));
    const client = new DaemonClient({ dir, start: false });
    try {
      // The directory is private when the client first looks, and opened to others as the client connects.
      await watchingClientSockets(
        () => {
          chmodSync(dir, 0o777);
        },
        () =>
          assert.rejects(
            client.agent.act({
              session: "s000001",
              actions: [{ kind: "fill", ref: "e1", value: "SECRET-VALUE" }],
            }),
            /can be reached by other users/,
          ),
      );
      assert.deepEqual(received, []);
    } finally {
      await client.close();
      await new Promise((resolve) => impostor.close(resolve));
      await rm(dir, { recursive: true, force: true });
    }
  },
);
