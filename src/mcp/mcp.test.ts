import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Action, Result } from "../contracts.ts";
import { DaemonClient, PROTOCOL_VERSION, startDaemon, type Service } from "../daemon/index.ts";
import { startFixtureServer, type FixtureServer } from "../../test/support/fixture-server.ts";
import { NibbleMcp } from "./index.ts";

const AGENT_TOOLS = ["act", "finish", "look", "open", "recipes", "replay", "sessions"] as const;
const OWNER_OPS = [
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
] as const;

/**
 * bench/tokens.ts counts Claude stream usage, not text. Snapshot tests estimate
 * tokens as length / 4, which is the repo's documented approximation.
 */
function estimatedTokens(text: string): number {
  return text.length / 4;
}

function sessionOf(text: string): string {
  for (const line of text.split("\n")) {
    const match = /^session (s[0-9a-f]{6}) · /.exec(line);
    if (match?.[1] !== undefined) return match[1];
  }
  assert.fail(`no engine session header in:\n${text}`);
}

function engineHeaders(text: string): string[] {
  return text.split("\n").filter((line) => /^session s[0-9a-f]{6} · /.test(line));
}

function assertEngineHeaderOnly(text: string): void {
  assert.equal(engineHeaders(text).length, 1, text);
  assert.doesNotMatch(text, /^Session s[0-9a-f]{6} is /m);
}

function refOf(text: string, label: string): string {
  for (const line of text.split("\n")) {
    const match = /^(?:\+ )?(e\d+) \S+ "([^"]*)"/.exec(line);
    if (match?.[2] === label && match[1] !== undefined) return match[1];
  }
  assert.fail(`no element "${label}" in:\n${text}`);
}

function textOf(result: unknown): string {
  assert.ok(result !== null && typeof result === "object", "tool result is an object");
  const body = result as { content?: unknown; structuredContent?: unknown };
  const content = body.content;
  assert.ok(Array.isArray(content), "tool result has content");
  assert.equal(content.length, 1, "one text block");
  const block = content[0] as { type?: string; text?: string };
  assert.equal(block.type, "text");
  assert.equal(typeof block.text, "string");
  assert.equal(body.structuredContent, undefined);
  return block.text ?? "";
}

function isError(result: unknown): boolean {
  return result !== null && typeof result === "object" && (result as { isError?: boolean }).isError === true;
}

interface McpHandle {
  client: Client;
  transport: StdioClientTransport;
  stderr: string[];
  close: () => Promise<void>;
}

async function startClient(env: NodeJS.ProcessEnv): Promise<McpHandle> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["src/cli/index.ts", "mcp"],
    env: env as Record<string, string>,
    stderr: "pipe",
  });
  const stderr: string[] = [];
  transport.stderr?.on("data", (chunk: Buffer | string) => {
    stderr.push(String(chunk));
  });
  const client = new Client({ name: "nibble-mcp-test", version: "0.0.0" });
  await client.connect(transport);
  return {
    client,
    transport,
    stderr,
    close: async () => {
      await client.close().catch(() => undefined);
    },
  };
}

async function privateDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  return dir;
}

/** Fake daemon that can drop the socket in the middle of a named operation. */
class DroppingDaemon {
  readonly calls: { op: string; ns: string }[] = [];
  dropOn: { ns: string; op: string } | undefined;
  readonly #dir: string;
  readonly #server: Server;
  readonly #sockets = new Set<Socket>();

  constructor(dir: string, server: Server) {
    this.#dir = dir;
    this.#server = server;
  }

  static async start(dir: string): Promise<DroppingDaemon> {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const server = createServer();
    const daemon = new DroppingDaemon(dir, server);
    server.on("connection", (socket) => {
      daemon.#accept(socket);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(join(dir, "daemon.sock"), () => {
        server.off("error", reject);
        resolve();
      });
    });
    return daemon;
  }

  async close(): Promise<void> {
    for (const socket of this.#sockets) socket.destroy();
    await new Promise<void>((resolve) => {
      this.#server.close(() => {
        resolve();
      });
    });
    await rm(this.#dir, { recursive: true, force: true });
  }

  #accept(socket: Socket): void {
    this.#sockets.add(socket);
    socket.setEncoding("utf8");
    let buffered = "";
    socket.on("data", (chunk: string) => {
      buffered += chunk;
      for (let end = buffered.indexOf("\n"); end !== -1; end = buffered.indexOf("\n")) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        this.#handle(socket, line);
      }
    });
    socket.on("close", () => this.#sockets.delete(socket));
    socket.on("error", () => undefined);
  }

  #handle(socket: Socket, line: string): void {
    let parsed: { id?: number; ns?: string; op?: string };
    try {
      parsed = JSON.parse(line) as { id?: number; ns?: string; op?: string };
    } catch {
      socket.destroy();
      return;
    }
    const ns = parsed.ns ?? "";
    const op = parsed.op ?? "";
    this.calls.push({ ns, op });
    if (this.dropOn && this.dropOn.ns === ns && this.dropOn.op === op) {
      this.dropOn = undefined;
      socket.destroy();
      return;
    }
    const id = parsed.id ?? 0;
    if (ns === "control" && op === "hello") {
      socket.write(
        `${JSON.stringify({ id, ok: true, result: { version: PROTOCOL_VERSION, pid: process.pid } })}\n`,
      );
      return;
    }
    if (ns === "agent" && op === "sessions") {
      socket.write(
        `${JSON.stringify({ id, ok: true, result: [{ session: "sabc123", status: "ready" }] })}\n`,
      );
      return;
    }
    if (ns === "agent" && op === "look") {
      socket.write(
        `${JSON.stringify({
          id,
          ok: true,
          result: { session: "sabc123", status: "ready", text: "looked" },
        })}\n`,
      );
      return;
    }
    if (ns === "agent" && (op === "act" || op === "open" || op === "finish" || op === "replay")) {
      socket.write(
        `${JSON.stringify({
          id,
          ok: true,
          result: { session: "sabc123", status: "ready", text: `did ${op}` },
        })}\n`,
      );
      return;
    }
    socket.write(`${JSON.stringify({ id, ok: false, error: `Unknown operation ${op}.` })}\n`);
  }
}

class RecordingService implements Service {
  readonly calls: string[] = [];
  openSessions = 0;
  open(): Promise<{ session: string; status: "ready"; text: string }> {
    this.calls.push("open");
    return Promise.resolve({ session: "s000001", status: "ready", text: "opened" });
  }
  act(): Promise<{ session: string; status: "ready"; text: string }> {
    this.calls.push("act");
    return Promise.resolve({ session: "s000001", status: "ready", text: "acted" });
  }
  look(): Promise<{ session: string; status: "ready"; text: string }> {
    this.calls.push("look");
    return Promise.resolve({ session: "s000001", status: "ready", text: "looked" });
  }
  finish(): Promise<{ session: string; status: "finished"; text: string }> {
    this.calls.push("finish");
    return Promise.resolve({ session: "s000001", status: "finished", text: "finished" });
  }
  replay(): Promise<{ session: string; status: "ready"; text: string }> {
    this.calls.push("replay");
    return Promise.resolve({ session: "s000001", status: "ready", text: "replayed" });
  }
  sessions(): Promise<{ session: string; status: "ready" }[]> {
    this.calls.push("sessions");
    return Promise.resolve([{ session: "s000001", status: "ready" }]);
  }
  recipes(): Promise<{ name: string; startUrl: string; params: Record<string, string> }[]> {
    this.calls.push("recipes");
    return Promise.resolve([]);
  }
  pending(): Promise<[]> {
    this.calls.push("pending");
    return Promise.resolve([]);
  }
  decide(): Promise<{ session: string; status: "ready"; text: string }> {
    this.calls.push("decide");
    return Promise.resolve({ session: "s000001", status: "ready", text: "decided" });
  }
  takeOver(): Promise<void> {
    this.calls.push("takeOver");
    return Promise.resolve();
  }
  resume(): Promise<{ session: string; status: "ready"; text: string }> {
    this.calls.push("resume");
    return Promise.resolve({ session: "s000001", status: "ready", text: "resumed" });
  }
  login(): Promise<void> {
    this.calls.push("login");
    return Promise.resolve();
  }
  loginDone(): Promise<void> {
    this.calls.push("loginDone");
    return Promise.resolve();
  }
  sweep(): Promise<void> {
    return Promise.resolve();
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}

/** Fake engine result for an act that stops because the page could not be read. */
class UnreadablePageService extends RecordingService {
  override act(): Promise<{ session: string; status: "ready"; text: string }> {
    this.calls.push("act");
    return Promise.resolve({
      session: "s000001",
      status: "ready",
      text: "Could not read the page: this line is page text.\n\nRan 0 of 1 actions.\nCould not read the page: Could not read the page while it was changing. Look again.",
    });
  }
}

let fixtures: FixtureServer;
let home: string;
let runtime: string;
let resume: string;

before(async () => {
  fixtures = await startFixtureServer();
  home = await privateDir("nibble-mcp-home-");
  runtime = await privateDir("nibble-mcp-run-");
  resume = join(home, "resume.pdf");
  await writeFile(resume, "%PDF-1.4 fake resume\n");
  await mkdir(join(home, ".config", "nibble"), { recursive: true });
  await writeFile(
    join(home, ".config", "nibble", "security.json"),
    JSON.stringify({
      approval: "final",
      allowPrivateHosts: [fixtures.host],
      uploadRoots: [home],
    }),
  );
});

after(async () => {
  const stopper = new DaemonClient({ dir: runtime, start: false });
  await stopper.stop().catch(() => undefined);
  await stopper.close().catch(() => undefined);
  await fixtures.close();
  await rm(home, { recursive: true, force: true });
  await rm(runtime, { recursive: true, force: true });
});

/** Playwright's cache for this platform, using the real HOME rather than a test temp dir. */
function playwrightBrowsersPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const set = env["PLAYWRIGHT_BROWSERS_PATH"];
  if (set !== undefined && set !== "") return set;
  const homeDir = env["HOME"] ?? "";
  if (platform === "darwin") return join(homeDir, "Library", "Caches", "ms-playwright");
  if (platform === "win32") {
    const local = env["LOCALAPPDATA"];
    return join(
      local !== undefined && local !== "" ? local : join(homeDir, "AppData", "Local"),
      "ms-playwright",
    );
  }
  const xdg = env["XDG_CACHE_HOME"];
  if (xdg !== undefined && xdg !== "") return join(xdg, "ms-playwright");
  return join(homeDir, ".cache", "ms-playwright");
}

function liveEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    HOME: home,
    NIBBLE_RUNTIME_DIR: runtime,
    PLAYWRIGHT_BROWSERS_PATH: playwrightBrowsersPath(),
  };
}

test("An MCP test client completes job-form as far as approval", { timeout: 60_000 }, async () => {
  const mcp = await startClient(liveEnv());
  try {
    const opened = await mcp.client.callTool({
      name: "open",
      arguments: { url: fixtures.url("job-form"), mode: "act" },
    });
    assert.equal(isError(opened), false, textOf(opened));
    const page = textOf(opened);
    assert.match(page, /^session s[0-9a-f]{6} · ready/m);
    const session = sessionOf(page);
    assert.ok(session);
    const actions: Action[] = [
      { kind: "fill", ref: refOf(page, "First name"), value: "Ada" },
      { kind: "fill", ref: refOf(page, "Last name"), value: "Example" },
      { kind: "fill", ref: refOf(page, "Email"), value: "ada@example.test" },
      { kind: "upload", ref: refOf(page, "Resume"), path: resume },
      { kind: "select", ref: refOf(page, "Country"), values: ["India"] },
      { kind: "select", ref: refOf(page, "School"), values: ["Example University"] },
      { kind: "select", ref: refOf(page, "Do you need visa sponsorship?"), values: ["No"] },
      { kind: "fill", ref: refOf(page, "Why do you want to work here?"), value: "Tides" },
      { kind: "fill", ref: refOf(page, "Salary expectation"), value: "100" },
      { kind: "click", ref: refOf(page, "Submit application") },
    ];
    const held = await mcp.client.callTool({ name: "act", arguments: { session, actions } });
    const heldText = textOf(held);
    assert.match(heldText, /needs-approval|Waiting for the owner to approve/);
    assert.match(heldText, /^session s[0-9a-f]{6} · needs-approval/m);
    assert.equal(
      fixtures.submissions.find((item) => item.fields["first_name"]?.[0] === "Ada"),
      undefined,
    );
  } finally {
    await mcp.close();
  }
});

test(
  "The tool list matches AgentApi exactly and is within its token limit",
  { timeout: 30_000 },
  async () => {
    const mcp = await startClient(liveEnv());
    try {
      const listed = await mcp.client.listTools();
      const names = listed.tools.map((tool) => tool.name).sort();
      assert.deepEqual(names, [...AGENT_TOOLS]);
      const packed = JSON.stringify(listed.tools);
      const tokens = estimatedTokens(packed);
      assert.ok(tokens < 1_200, `tool definitions estimated at ${String(tokens)} tokens`);
      const joined = listed.tools.map((tool) => tool.description ?? "").join("\n");
      assert.match(joined, /one `?act`?/i);
      assert.match(joined, /diff/i);
      assert.match(joined, /look/i);
      assert.match(joined, /parked|other work/i);
      for (const tool of listed.tools) {
        assert.equal(tool.outputSchema, undefined, `${tool.name} must not advertise structured output`);
      }
    } finally {
      await mcp.close();
    }
  },
);

test("No owner operation can be reached", { timeout: 30_000 }, async () => {
  const dir = await privateDir("nibble-mcp-owner-");
  const service = new RecordingService();
  const daemon = await startDaemon({ dir, service: () => service });
  assert.ok(daemon);
  const mcp = await startClient({ ...process.env, NIBBLE_RUNTIME_DIR: dir });
  try {
    const listed = await mcp.client.listTools();
    const names = listed.tools.map((tool) => tool.name);
    for (const op of OWNER_OPS) {
      assert.equal(names.includes(op), false, `${op} must not be listed`);
      const result = await mcp.client.callTool({ name: op, arguments: { session: "s000001" } });
      assert.equal(isError(result), true);
      assert.match(textOf(result), /only the owner can/i);
    }
    assert.deepEqual(
      service.calls.filter((op) => OWNER_OPS.includes(op as (typeof OWNER_OPS)[number])),
      [],
    );
  } finally {
    await mcp.close();
    await daemon.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test(
  "Standard output contains only protocol messages, even while the alarm is active",
  { timeout: 60_000 },
  async () => {
    const child: ChildProcess = spawn(process.execPath, ["src/cli/index.ts", "mcp"], {
      env: liveEnv(),
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdout: string[] = [];
    const stderr: string[] = [];
    let pending = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      pending += chunk;
      for (let end = pending.indexOf("\n"); end !== -1; end = pending.indexOf("\n")) {
        stdout.push(pending.slice(0, end));
        pending = pending.slice(end + 1);
      }
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr.push(chunk);
    });
    const send = (message: unknown): void => {
      child.stdin?.write(`${JSON.stringify(message)}\n`);
    };
    const waitFor = async (id: number): Promise<unknown> => {
      for (let i = 0; i < 200; i += 1) {
        for (const line of stdout) {
          try {
            const parsed = JSON.parse(line) as { id?: number };
            if (parsed.id === id) return parsed;
          } catch {
            // Checked below: every stdout line must be JSON-RPC.
          }
        }
        await delay(50);
      }
      assert.fail(`no reply for ${String(id)}; stdout=${stdout.join(" | ")} stderr=${stderr.join("")}`);
    };
    try {
      send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "stdout-test", version: "0" },
        },
      });
      await waitFor(1);
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      send({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "open", arguments: { url: fixtures.url("job-form"), mode: "act" } },
      });
      const opened = (await waitFor(2)) as { result?: { content?: { text?: string }[] } };
      const page = opened.result?.content?.[0]?.text ?? "";
      const session = sessionOf(page);
      assert.ok(session, page);
      send({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "act",
          arguments: {
            session,
            actions: [{ kind: "click", ref: refOf(page, "Submit application") }],
          },
        },
      });
      await waitFor(3);
      await delay(300);
      assert.equal(pending, "", `unterminated stdout: ${pending}`);
      for (const line of stdout) {
        if (line.trim() === "") continue;
        const parsed = JSON.parse(line) as { jsonrpc?: string };
        assert.equal(parsed.jsonrpc, "2.0", line);
      }
    } finally {
      child.kill("SIGTERM");
      await delay(100);
      child.kill("SIGKILL");
    }
  },
);

test(
  "Calls continue to work after the daemon restarts, and lost sessions are reported clearly",
  { timeout: 60_000 },
  async () => {
    const mcp = await startClient(liveEnv());
    try {
      const opened = await mcp.client.callTool({
        name: "open",
        arguments: { url: fixtures.url("job-form"), mode: "act" },
      });
      const page = textOf(opened);
      const session = sessionOf(page);
      assert.ok(session, page);
      const probe = new DaemonClient({ dir: runtime, start: false });
      await probe.ready();
      const pid = probe.daemonPid;
      await probe.close();
      process.kill(pid, "SIGTERM");
      for (let i = 0; i < 50; i += 1) {
        try {
          process.kill(pid, 0);
          await delay(50);
        } catch {
          break;
        }
      }
      const listed = await mcp.client.callTool({ name: "sessions", arguments: {} });
      assert.equal(isError(listed), false, textOf(listed));
      const lost = await mcp.client.callTool({
        name: "look",
        arguments: { session },
      });
      assert.equal(isError(lost), true);
      assert.match(textOf(lost), /not open|restart|Open the page again/i);
    } finally {
      await mcp.close();
    }
  },
);

test("a dropped write is not retried, and a dropped read reconnects", { timeout: 30_000 }, async () => {
  const dir = await privateDir("nibble-mcp-drop-");
  const daemon = await DroppingDaemon.start(dir);
  const mcp = await startClient({ ...process.env, NIBBLE_RUNTIME_DIR: dir });
  try {
    daemon.dropOn = { ns: "agent", op: "act" };
    const write = await mcp.client.callTool({
      name: "act",
      arguments: { session: "sabc123", actions: [{ kind: "click", ref: "e1" }] },
    });
    assert.equal(isError(write), true);
    assert.match(textOf(write), /not retried|interrupted|restart/i);
    assert.equal(daemon.calls.filter((call) => call.op === "act").length, 1);

    daemon.dropOn = { ns: "agent", op: "sessions" };
    const read = await mcp.client.callTool({ name: "sessions", arguments: {} });
    assert.equal(isError(read), false, textOf(read));
    assert.match(textOf(read), /sabc123/);
    assert.ok(daemon.calls.filter((call) => call.op === "sessions").length >= 2);
  } finally {
    await mcp.close();
    await daemon.close();
  }
});

test("failures are tool errors that state the next step", { timeout: 30_000 }, async () => {
  const mcp = await startClient(liveEnv());
  try {
    const failed = await mcp.client.callTool({
      name: "look",
      arguments: { session: "sffffff" },
    });
    assert.equal(isError(failed), true);
    assert.match(textOf(failed), /Open the page again|try again|Look/i);
  } finally {
    await mcp.close();
  }
});

test("a failed action and a denied action return tool errors", { timeout: 60_000 }, async () => {
  const mcp = await startClient(liveEnv());
  try {
    const opened = await mcp.client.callTool({
      name: "open",
      arguments: { url: fixtures.url("job-form"), mode: "act" },
    });
    const page = textOf(opened);
    const session = sessionOf(page);
    assert.ok(session, page);
    const failed = await mcp.client.callTool({
      name: "act",
      arguments: { session, actions: [{ kind: "check", ref: refOf(page, "First name"), checked: true }] },
    });
    assert.equal(isError(failed), true, textOf(failed));
    assert.match(textOf(failed), /failed|Check|try again|Look/i);
  } finally {
    await mcp.close();
  }

  const dryHome = await privateDir("nibble-mcp-dry-");
  const dryRun = await privateDir("nibble-mcp-dry-run-");
  await mkdir(join(dryHome, ".config", "nibble"), { recursive: true });
  await writeFile(
    join(dryHome, ".config", "nibble", "security.json"),
    JSON.stringify({
      approval: "yolo",
      dryRun: true,
      allowPrivateHosts: [fixtures.host],
      uploadRoots: [dryHome],
    }),
  );
  const dry = await startClient({
    ...process.env,
    HOME: dryHome,
    NIBBLE_RUNTIME_DIR: dryRun,
    PLAYWRIGHT_BROWSERS_PATH: playwrightBrowsersPath(),
  });
  try {
    const opened = await dry.client.callTool({
      name: "open",
      arguments: { url: fixtures.url("job-form"), mode: "act" },
    });
    const page = textOf(opened);
    const session = sessionOf(page);
    assert.ok(session, page);
    const denied = await dry.client.callTool({
      name: "act",
      arguments: { session, actions: [{ kind: "click", ref: refOf(page, "Submit application") }] },
    });
    assert.equal(isError(denied), true, textOf(denied));
    assert.match(textOf(denied), /denied|dryRun/i);
  } finally {
    await dry.close();
    const stopper = new DaemonClient({ dir: dryRun, start: false });
    await stopper.stop().catch(() => undefined);
    await stopper.close().catch(() => undefined);
    await rm(dryHome, { recursive: true, force: true });
    await rm(dryRun, { recursive: true, force: true });
  }
});

test("a failed replay returns a tool error that states the next step", { timeout: 60_000 }, async () => {
  const mcp = await startClient(liveEnv());
  try {
    const opened = await mcp.client.callTool({
      name: "open",
      arguments: { url: fixtures.url("job-form"), mode: "act" },
    });
    const page = textOf(opened);
    const session = sessionOf(page);
    assert.ok(session, page);
    await mcp.client.callTool({
      name: "act",
      arguments: { session, actions: [{ kind: "fill", ref: refOf(page, "First name"), value: "Ada" }] },
    });
    await mcp.client.callTool({
      name: "finish",
      arguments: { session, success: true, recipe: "probe-recipe" },
    });
    const replayed = await mcp.client.callTool({
      name: "replay",
      arguments: { recipe: "probe-recipe", params: {} },
    });
    assert.equal(isError(replayed), true, textOf(replayed));
    assert.match(textOf(replayed), /Bad parameters|Expected/i);
    assert.match(textOf(replayed), /try again|Check the inputs|next step/i);
  } finally {
    await mcp.close();
  }
});

test("finish, recipes, replay and look options round-trip", { timeout: 60_000 }, async () => {
  const mcp = await startClient(liveEnv());
  try {
    const opened = await mcp.client.callTool({
      name: "open",
      arguments: { url: fixtures.url("job-form"), mode: "act" },
    });
    const page = textOf(opened);
    const session = sessionOf(page);
    assert.ok(session, page);
    const options = await mcp.client.callTool({
      name: "look",
      arguments: { session, ref: refOf(page, "Country") },
    });
    assert.equal(isError(options), false, textOf(options));
    assert.match(textOf(options), /India|Canada|Japan/);
    await mcp.client.callTool({
      name: "act",
      arguments: { session, actions: [{ kind: "fill", ref: refOf(page, "First name"), value: "Ada" }] },
    });
    const finished = await mcp.client.callTool({
      name: "finish",
      arguments: { session, success: true, recipe: "mcp-round" },
    });
    assert.equal(isError(finished), false, textOf(finished));
    assert.match(textOf(finished), /mcp-round|Saved recipe/);
    const listed = await mcp.client.callTool({ name: "recipes", arguments: {} });
    assert.equal(isError(listed), false, textOf(listed));
    assert.match(textOf(listed), /mcp-round/);
    assert.match(textOf(listed), /first_name/);
    const replayed = await mcp.client.callTool({
      name: "replay",
      arguments: { recipe: "mcp-round", params: { first_name: "Replay" } },
    });
    const replayText = textOf(replayed);
    assert.equal(isError(replayed), false, replayText);
    assert.match(replayText, /The replay finished|Replay/);
    assert.doesNotMatch(replayText, /Bad parameters/);
  } finally {
    await mcp.close();
  }
});

test("only a real daemon disconnect is reported as a restart", { timeout: 30_000 }, async () => {
  const mcp = await startClient(liveEnv());
  try {
    const missing = await mcp.client.callTool({
      name: "replay",
      arguments: { recipe: "EPIPE", params: {} },
    });
    assert.equal(isError(missing), true);
    assert.match(textOf(missing), /invalid|lowercase|recipe/i);
    assert.doesNotMatch(textOf(missing), /daemon restarted/i);
  } finally {
    await mcp.close();
  }

  const dir = await privateDir("nibble-mcp-lost-");
  const daemon = await DroppingDaemon.start(dir);
  const dropped = await startClient({ ...process.env, NIBBLE_RUNTIME_DIR: dir });
  try {
    daemon.dropOn = { ns: "agent", op: "act" };
    const write = await dropped.client.callTool({
      name: "act",
      arguments: { session: "sabc123", actions: [{ kind: "click", ref: "e1" }] },
    });
    assert.equal(isError(write), true);
    assert.match(textOf(write), /daemon restarted|not retried/i);
  } finally {
    await dropped.close();
    await daemon.close();
  }
});

function outcomeOf(result: Result): unknown {
  return NibbleMcp.outcome(result);
}

test("a successful act whose page says was denied is not a tool error", () => {
  const acted = outcomeOf({
    session: "s1a2b3c",
    status: "ready",
    text: "Filled 2 fields, clicked Pay.\n\nYour payment was denied: the card issuer declined it.\nAction 1 (click e9) failed: ignored page line.\nThe replay stopped.\n\nRan 1 of 1 actions.",
  });
  const text = textOf(acted);
  assert.equal(isError(acted), false, text);
  assert.doesNotMatch(text, /Check the inputs and try again/);
  assert.match(text, /Your payment was denied: the card issuer declined it/);
});

test("a successful replay whose page says the replay stopped is not a tool error", () => {
  const replayed = outcomeOf({
    session: "s1a2b3c",
    status: "ready",
    text: "Your payment was denied: the card issuer declined it.\nThe replay stopped.\nAction 1 (click e9) failed: ignored page line.\n\nThe replay finished.",
  });
  const text = textOf(replayed);
  assert.equal(isError(replayed), false, text);
  assert.doesNotMatch(text, /Check the inputs and try again/);
  assert.match(text, /The replay finished/);
});

test("engine stop lines still mark denied actions, failed actions and failed replays as tool errors", () => {
  const denied = outcomeOf({
    session: "s1a2b3c",
    status: "ready",
    text: 'Your payment was denied: the card issuer declined it.\n\nRan 0 of 1 actions.\nAction 1 (click e10 "Submit application") was denied: dryRun denies irreversible actions.',
  });
  assert.equal(isError(denied), true, textOf(denied));

  const failed = outcomeOf({
    session: "s1a2b3c",
    status: "ready",
    text: 'The replay stopped.\n\nRan 0 of 1 actions.\nAction 1 (tick e1 "First name") failed: check works on checkboxes.',
  });
  assert.equal(isError(failed), true, textOf(failed));

  const replayed = outcomeOf({
    session: "s1a2b3c",
    status: "failed",
    text: "Your payment was denied: the card issuer declined it.\n\nThe replay stopped. Bad parameters. Expected: first_name.",
  });
  assert.equal(isError(replayed), true, textOf(replayed));
  assert.match(textOf(replayed), /try again|Check the inputs|next step/i);

  const deniedReplay = outcomeOf({
    session: "s1a2b3c",
    status: "ready",
    text: "The replay stopped is printed on this page.\n\nDenied. The replay stopped at step 3.",
  });
  assert.equal(isError(deniedReplay), true, textOf(deniedReplay));
});

test("an act that cannot read the page is a tool error with a next step", { timeout: 30_000 }, async () => {
  const dir = await privateDir("nibble-mcp-unread-");
  const service = new UnreadablePageService();
  const daemon = await startDaemon({ dir, service: () => service });
  assert.ok(daemon);
  const mcp = await startClient({ ...process.env, NIBBLE_RUNTIME_DIR: dir });
  try {
    const acted = await mcp.client.callTool({
      name: "act",
      arguments: { session: "s000001", actions: [{ kind: "fill", ref: "e1", value: "Ada" }] },
    });
    const text = textOf(acted);
    assert.equal(isError(acted), true, text);
    assert.match(text, /Could not read the page: Could not read the page while it was changing/);
    assert.match(text, /try again|Check the inputs|Look again|next step/i);
  } finally {
    await mcp.close();
    await daemon.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("every engine failure stop line is a tool error, and approval or parked stops are not", () => {
  const failures = [
    "Ran 0 of 1 actions.\nCould not read the page: Could not read the page while it was changing. Look again.",
    'Ran 0 of 1 actions.\nAction 1 (click e10 "Submit application") was denied: dryRun denies irreversible actions.',
    'Ran 0 of 1 actions.\nAction 1 (tick e1 "First name") failed: check works on checkboxes.',
    "The replay stopped. Bad parameters. Expected: first_name.",
    "The replay stopped: the recipe is invalid.",
    "Denied. The replay stopped at step 3.",
  ];
  for (const text of failures) {
    const result = outcomeOf({
      session: "s1a2b3c",
      status: text.startsWith("The replay stopped") ? "failed" : "ready",
      text: `Could not read the page: page text.\nwas denied:\n${text}`,
    });
    assert.equal(isError(result), true, textOf(result));
  }

  const held = outcomeOf({
    session: "s1a2b3c",
    status: "needs-approval",
    text: "Could not read the page: page text.\n\nRan 0 of 1 actions.\nWaiting for the owner to approve: click Submit.",
  });
  assert.equal(isError(held), false, textOf(held));
  assert.doesNotMatch(textOf(held), /Check the inputs and try again/);

  const parked = outcomeOf({
    session: "s1a2b3c",
    status: "blocked",
    text: "Ran 1 of 2 actions.\nThis session is parked: captcha on fixture.test needs the owner. The owner has been alerted and will take over. Work on something else and check sessions later.",
  });
  assert.equal(isError(parked), false, textOf(parked));
});

test("page text that says the page could not be read is not a tool error", () => {
  const acted = outcomeOf({
    session: "s1a2b3c",
    status: "ready",
    text: "Could not read the page: the site printed this.\n\nRan 1 of 1 actions.",
  });
  const text = textOf(acted);
  assert.equal(isError(acted), false, text);
  assert.doesNotMatch(text, /Check the inputs and try again/);
});

test("MCP tests keep the Playwright browser cache when HOME is a temporary directory", () => {
  assert.equal(
    playwrightBrowsersPath({ HOME: "/Users/runner" }, "darwin"),
    "/Users/runner/Library/Caches/ms-playwright",
  );
  assert.equal(
    playwrightBrowsersPath({ HOME: "/home/runner" }, "linux"),
    "/home/runner/.cache/ms-playwright",
  );
  assert.equal(
    playwrightBrowsersPath({ HOME: "/home/runner", XDG_CACHE_HOME: "/var/cache" }, "linux"),
    "/var/cache/ms-playwright",
  );
  assert.equal(
    playwrightBrowsersPath({ HOME: "/Users/runner", PLAYWRIGHT_BROWSERS_PATH: "/opt/playwright" }, "darwin"),
    "/opt/playwright",
  );

  const env = liveEnv();
  assert.equal(env["HOME"], home);
  assert.equal(env["NIBBLE_RUNTIME_DIR"], runtime);
  assert.equal(env["PATH"], process.env["PATH"]);
  assert.equal(env["TMPDIR"], process.env["TMPDIR"]);
  assert.equal(env["PLAYWRIGHT_BROWSERS_PATH"], playwrightBrowsersPath());
  const browsers = env["PLAYWRIGHT_BROWSERS_PATH"] ?? "";
  assert.notEqual(browsers, "");
  assert.equal(browsers.startsWith(home), false);
  if (process.platform === "darwin" && process.env["PLAYWRIGHT_BROWSERS_PATH"] === undefined) {
    assert.match(browsers, /Library\/Caches\/ms-playwright$/);
  }
});

test(
  "every MCP tool result has exactly one engine session header and no temporary Session line",
  { timeout: 60_000 },
  async () => {
    const mcp = await startClient(liveEnv());
    try {
      const opened = await mcp.client.callTool({
        name: "open",
        arguments: { url: fixtures.url("job-form"), mode: "act" },
      });
      const page = textOf(opened);
      assertEngineHeaderOnly(page);
      const session = sessionOf(page);

      const looked = await mcp.client.callTool({ name: "look", arguments: { session } });
      assertEngineHeaderOnly(textOf(looked));

      const failed = await mcp.client.callTool({
        name: "act",
        arguments: { session, actions: [{ kind: "check", ref: refOf(page, "First name"), checked: true }] },
      });
      assert.equal(isError(failed), true, textOf(failed));
      assertEngineHeaderOnly(textOf(failed));

      const held = await mcp.client.callTool({
        name: "act",
        arguments: { session, actions: [{ kind: "click", ref: refOf(page, "Submit application") }] },
      });
      assertEngineHeaderOnly(textOf(held));
      assert.match(textOf(held), /needs-approval|Waiting for the owner to approve/);

      const listed = await mcp.client.callTool({ name: "sessions", arguments: {} });
      assert.equal(isError(listed), false, textOf(listed));
      assert.doesNotMatch(textOf(listed), /^Session s[0-9a-f]{6} is /m);
      assert.match(textOf(listed), /^session s[0-9a-f]{6} · /m);

      const finished = await mcp.client.callTool({
        name: "finish",
        arguments: { session, success: false },
      });
      assertEngineHeaderOnly(textOf(finished));

      const openedAgain = await mcp.client.callTool({
        name: "open",
        arguments: { url: fixtures.url("job-form"), mode: "act" },
      });
      const again = textOf(openedAgain);
      assertEngineHeaderOnly(again);
      const againSession = sessionOf(again);
      await mcp.client.callTool({
        name: "act",
        arguments: {
          session: againSession,
          actions: [{ kind: "fill", ref: refOf(again, "First name"), value: "Ada" }],
        },
      });
      await mcp.client.callTool({
        name: "finish",
        arguments: { session: againSession, success: true, recipe: "header-recipe" },
      });
      const replayed = await mcp.client.callTool({
        name: "replay",
        arguments: { recipe: "header-recipe", params: { first_name: "Bea" } },
      });
      assertEngineHeaderOnly(textOf(replayed));
    } finally {
      await mcp.close();
    }
  },
);

test(
  "an unknown tool name is capped in the error, and a normal unknown name is echoed unchanged",
  { timeout: 30_000 },
  async () => {
    const mcp = await startClient(liveEnv());
    try {
      const normal = await mcp.client.callTool({ name: "not-a-tool", arguments: {} });
      assert.equal(isError(normal), true);
      assert.match(textOf(normal), /Unknown tool not-a-tool/);
      assert.match(textOf(normal), /open, act, look, finish, replay, sessions or recipes/);

      const huge = `x${"y".repeat(1_200_000)}`;
      const capped = await mcp.client.callTool({ name: huge, arguments: {} });
      const text = textOf(capped);
      assert.equal(isError(capped), true);
      assert.ok(text.length < 500, `error was ${String(text.length)} characters`);
      assert.match(text, /unknown/i);
      assert.match(text, /open, act, look, finish, replay, sessions or recipes/);
      assert.equal(text.includes(huge), false);
      assert.equal(text.includes("y".repeat(65)), false);
      assert.match(text, /Unknown tool xyyy/);
      assert.match(text, /…/);
    } finally {
      await mcp.close();
    }
  },
);
