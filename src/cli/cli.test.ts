/** CLI tests: fakes for the daemon, plus a local fixture run for job-form. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Action, AgentApi, OwnerApi, ParamValue, Recipe, Result, SessionStatus } from "../contracts.ts";
import { DaemonClient, startDaemon, type Service } from "../daemon/index.ts";
import { startFixtureServer } from "../../test/support/fixture-server.ts";
import { Cli, Text, type CliClient, type CliIo } from "./cli.ts";

const COMMANDS = [
  "open",
  "act",
  "look",
  "finish",
  "replay",
  "sessions",
  "recipes",
  "pending",
  "approve",
  "deny",
  "takeover",
  "resume",
  "login",
  "watch",
  "stop",
] as const;

class Memory {
  readonly chunks: string[] = [];
  isTTY = false;
  write(chunk: string): void {
    this.chunks.push(chunk);
  }
  text(): string {
    return this.chunks.join("");
  }
}

class FakeClient implements CliClient {
  readonly calls: { op: string; input: unknown }[] = [];
  result: Result = { session: "s000001", status: "ready", text: "# Page\nhello" };
  sessionList: Pick<Result, "session" | "status">[] = [{ session: "s000001", status: "ready" }];
  recipeList: Pick<Recipe, "name" | "startUrl" | "params">[] = [
    { name: "job-form", startUrl: "http://fixture.test/job-form", params: { first: "First name" } },
  ];
  pendingList: { session: string; status: "needs-approval" | "blocked"; summary: string }[] = [];
  lookText = '# Apply\nhttp://fixture.test/job-form · browser\ne1 text "First name" = Ada';
  lookPages: Record<string, string> | undefined;
  lookHold: Promise<void> | undefined;
  closed = 0;
  stopped = 0;
  readonly agent: AgentApi;
  readonly owner: OwnerApi;

  constructor() {
    const record =
      (op: string) =>
      (input: unknown): Promise<Result> => {
        this.calls.push({ op, input });
        return Promise.resolve(this.result);
      };
    this.agent = {
      open: record("open"),
      act: record("act"),
      look: async (input) => {
        this.calls.push({ op: "look", input });
        if (this.lookHold !== undefined) await this.lookHold;
        const text = this.lookPages?.[input.cursor ?? ""] ?? this.lookText;
        return { ...this.result, text };
      },
      finish: record("finish"),
      replay: record("replay"),
      sessions: () => {
        this.calls.push({ op: "sessions", input: {} });
        return Promise.resolve(this.sessionList);
      },
      recipes: () => {
        this.calls.push({ op: "recipes", input: {} });
        return Promise.resolve(this.recipeList);
      },
    };
    this.owner = {
      pending: () => {
        this.calls.push({ op: "pending", input: {} });
        return Promise.resolve(this.pendingList);
      },
      decide: (input) => {
        this.pendingList = this.pendingList.filter((item) => item.session !== input.session);
        return record("decide")(input);
      },
      takeOver: (input) => {
        this.calls.push({ op: "takeOver", input });
        return Promise.resolve();
      },
      resume: record("resume"),
      login: (input) => {
        this.calls.push({ op: "login", input });
        return Promise.resolve();
      },
      loginDone: (input) => {
        this.calls.push({ op: "loginDone", input });
        return Promise.resolve();
      },
    };
  }

  stop(): Promise<void> {
    this.stopped += 1;
    this.calls.push({ op: "stop", input: {} });
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.closed += 1;
    return Promise.resolve();
  }
}

function ioFor(
  fake: FakeClient,
  options: { tty?: boolean; stdin?: string; keys?: string } = {},
): CliIo & { out: Memory; err: Memory } {
  const out = new Memory();
  const err = new Memory();
  const tty = options.tty === true;
  out.isTTY = tty;
  const stdinText = options.keys ?? options.stdin ?? "";
  const stdin = Readable.from(stdinText === "" ? [] : [stdinText]) as Readable & {
    isTTY?: boolean;
    setRawMode?: (mode: boolean) => void;
  };
  stdin.isTTY = tty;
  stdin.setRawMode = () => undefined;
  return {
    stdin,
    stdout: out,
    stderr: err,
    connect: () => Promise.resolve(fake),
    readStdin: () => Promise.resolve(options.stdin ?? ""),
    readLine: () => Promise.resolve(options.stdin ?? ""),
    out,
    err,
  };
}

async function run(
  argv: string[],
  fake: FakeClient,
  options: { tty?: boolean; stdin?: string; keys?: string } = {},
): Promise<{ code: number; stdout: string; stderr: string; io: ReturnType<typeof ioFor> }> {
  const io = ioFor(fake, options);
  const code = await Cli.run(argv, io);
  return { code, stdout: io.out.text(), stderr: io.err.text(), io };
}

function spawnCli(
  args: string[],
  options: { env?: NodeJS.ProcessEnv; stdin?: string; timeoutMs?: number } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["src/cli/index.ts", ...args], {
      env: { ...process.env, ...options.env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`cli timed out: ${args.join(" ")}`));
    }, options.timeoutMs ?? 15_000);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
    if (options.stdin !== undefined) child.stdin.end(options.stdin);
    else child.stdin.end();
  });
}

/** Playwright's browser folder for this platform, from the real HOME, so a test that sets HOME still finds Chromium. */
function playwrightBrowsersPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const set = env["PLAYWRIGHT_BROWSERS_PATH"];
  if (set !== undefined && set !== "") return set;
  const home = env["HOME"] ?? homedir();
  if (platform === "darwin") return join(home, "Library", "Caches", "ms-playwright");
  if (platform === "win32") {
    const local = env["LOCALAPPDATA"];
    return join(
      local !== undefined && local !== "" ? local : join(home, "AppData", "Local"),
      "ms-playwright",
    );
  }
  const xdg = env["XDG_CACHE_HOME"];
  if (xdg !== undefined && xdg !== "") return join(xdg, "ms-playwright");
  return join(home, ".cache", "ms-playwright");
}

test("the job-form test looks for Chromium in each platform's own Playwright folder", () => {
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
  assert.equal(playwrightBrowsersPath({ PLAYWRIGHT_BROWSERS_PATH: "/opt/pw" }, "darwin"), "/opt/pw");
});

function refOf(text: string, label: string): string {
  for (const line of text.split("\n")) {
    const match = /^(?:\+ )?(e\d+) \S+ "([^"]*)"/.exec(line);
    if (match?.[2] === label && match[1] !== undefined) return match[1];
  }
  assert.fail(`no element "${label}" in:\n${text}`);
}

function sessionOf(text: string): string {
  const match = /\b(s[0-9a-f]{6})\b/.exec(text);
  if (match?.[1] === undefined) assert.fail(`no session id in:\n${text}`);
  return match[1];
}

function liveKeys(io: CliIo): PassThrough & { isTTY?: boolean; rawModes: boolean[] } {
  const keys = new PassThrough() as PassThrough & {
    isTTY?: boolean;
    setRawMode?: (mode: boolean) => void;
    rawModes: boolean[];
  };
  keys.isTTY = true;
  keys.rawModes = [];
  keys.setRawMode = (mode) => {
    keys.rawModes.push(mode);
  };
  io.stdin = keys;
  return keys;
}

/** Runs `approve s000001` in a fake terminal, pressing each key after its delay, then ends input. */
async function approveWith(
  fake: FakeClient,
  steps: [number, string][],
): Promise<{ code: number; stdout: string; stderr: string }> {
  const io = ioFor(fake, { tty: true });
  const keys = liveKeys(io);
  const approving = Cli.run(["approve", "s000001"], io);
  for (const [wait, key] of steps) {
    await delay(wait);
    keys.write(key);
  }
  await delay(400);
  keys.end();
  const code = await approving;
  return { code, stdout: io.out.text(), stderr: io.err.text() };
}

test("--help documents every command", async () => {
  const fake = new FakeClient();
  const { code, stdout, stderr } = await run(["--help"], fake);
  assert.equal(code, 0, stderr);
  for (const command of COMMANDS) {
    assert.equal(stdout.includes(command), true, `help lists ${command}`);
  }
  assert.equal(fake.calls.length, 0);
  const spawned = await spawnCli(["--help"]);
  assert.equal(spawned.code, 0, spawned.stderr);
  for (const command of COMMANDS) {
    assert.equal(spawned.stdout.includes(command), true, `help lists ${command}`);
  }
});

test("approve with piped input is refused", async () => {
  const spawned = await spawnCli(["approve", "s000001"], { stdin: "yes\n" });
  assert.notEqual(spawned.code, 0);
  assert.match(spawned.stderr, /interactive terminal/i);
  assert.equal(spawned.stdout, "");

  const fake = new FakeClient();
  const piped = await run(["approve", "s000001"], fake, { tty: false, stdin: "yes\n" });
  assert.notEqual(piped.code, 0);
  assert.match(piped.stderr, /interactive terminal/i);
  assert.equal(
    fake.calls.some((call) => call.op === "decide"),
    false,
  );
});

test("Every status gives the documented exit code", async () => {
  const cases: { status: SessionStatus; code: number }[] = [
    { status: "ready", code: 0 },
    { status: "finished", code: 0 },
    { status: "failed", code: 1 },
    { status: "needs-approval", code: 3 },
    { status: "blocked", code: 3 },
  ];
  for (const item of cases) {
    const fake = new FakeClient();
    fake.result = { session: "s000001", status: item.status, text: `status ${item.status}` };
    const { code, stdout } = await run(["look", "s000001"], fake);
    assert.equal(code, item.code, item.status);
    assert.equal(stdout.includes(item.status), true, item.status);
  }
});

test("An escape sequence in a page title does not reach the terminal", async () => {
  const fake = new FakeClient();
  fake.result = {
    session: "s000001",
    status: "ready",
    text: "# Title \u001b[31mRED\u001b[0m\nhttp://fixture.test/\nbody",
  };
  const { code, stdout } = await run(["open", "http://fixture.test/"], fake);
  assert.equal(code, 0);
  assert.equal(stdout.includes("\u001b"), false);
  assert.equal(stdout.includes("\u001b[31m"), false);
  assert.match(stdout, /Title/);
  assert.match(stdout, /RED/);
});

test("an unterminated OSC keeps later fields and Submit, and no raw ESC reaches the output", async () => {
  const fake = new FakeClient();
  fake.result = {
    session: "s000001",
    status: "ready",
    text: [
      "# Apply \u001b]0;stolen title",
      "http://fixture.test/job-form · browser",
      'e1 text "First name" *',
      'e10 button "Submit application"',
    ].join("\n"),
  };
  const { code, stdout } = await run(["open", "http://fixture.test/job-form", "--act"], fake);
  assert.equal(code, 0);
  assert.equal(stdout.includes("\u001b"), false);
  assert.match(stdout, /First name/);
  assert.match(stdout, /Submit application/);
});

test("unterminated CSI, DCS and other escapes keep the text after them", async () => {
  const fake = new FakeClient();
  const samples = [
    "\u001b[31;1 999001",
    "\u001bP1;2|payload 999002",
    "\u001bXhidden 999003",
    "\u001b^hidden 999004",
    "\u001b_secret 999005",
  ];
  for (const text of samples) {
    fake.result = { session: "s000001", status: "ready", text };
    const { stdout } = await run(["open", "http://fixture.test/"], fake);
    assert.equal(stdout.includes("\u001b"), false, text);
    assert.equal(stdout.includes(text.slice(-6)), true, text);
  }
  fake.result = {
    session: "s000001",
    status: "ready",
    text: '\u001b[31;1\ne1 text "First name"\n\u001bPxx\ne10 button "Submit application"',
  };
  const kept = await run(["open", "http://fixture.test/job-form", "--act"], fake);
  assert.equal(kept.stdout.includes("\u001b"), false);
  assert.match(kept.stdout, /First name/);
  assert.match(kept.stdout, /Submit application/);
});

test("wrong usage exits 2 and prints the error on stderr", async () => {
  const fake = new FakeClient();
  const missing = await run(["open"], fake);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /url|usage|open/i);
  assert.equal(missing.stdout, "");
  const unknown = await run(["explode"], fake);
  assert.equal(unknown.code, 2);
  assert.equal(fake.calls.length, 0);
});

test("results print as markdown and --json prints the raw result", async () => {
  const fake = new FakeClient();
  fake.result = { session: "s000001", status: "ready", text: "# Hello\nworld" };
  const markdown = await run(["open", "http://fixture.test/"], fake);
  assert.equal(markdown.code, 0);
  assert.match(markdown.stdout, /s000001/);
  assert.match(markdown.stdout, /# Hello/);
  assert.equal(markdown.stdout.includes("{"), false);

  const json = await run(["--json", "open", "http://fixture.test/"], fake);
  assert.equal(json.code, 0);
  const parsed = JSON.parse(json.stdout) as Result;
  assert.deepEqual(parsed, fake.result);
});

test("open, act, look, finish, replay, sessions and recipes call the agent API", async () => {
  const fake = new FakeClient();
  await run(["open", "http://fixture.test/job-form", "--act", "--profile", "work"], fake);
  assert.deepEqual(fake.calls.at(-1), {
    op: "open",
    input: { url: "http://fixture.test/job-form", mode: "act", profile: "work" },
  });

  const actions: Action[] = [{ kind: "click", ref: "e10" }];
  await run(["act", "s000001", JSON.stringify(actions)], fake);
  assert.deepEqual(fake.calls.at(-1), { op: "act", input: { session: "s000001", actions } });

  await run(["act", "s000001", "-"], fake, { stdin: JSON.stringify(actions) });
  assert.deepEqual(fake.calls.at(-1), { op: "act", input: { session: "s000001", actions } });

  await run(["look", "s000001", "--ref", "e4", "--filter", "can", "--cursor", "c"], fake);
  assert.deepEqual(fake.calls.at(-1), {
    op: "look",
    input: { session: "s000001", ref: "e4", filter: "can", cursor: "c" },
  });

  await run(["finish", "s000001", "--failed", "--recipe", "job-form"], fake);
  assert.deepEqual(fake.calls.at(-1), {
    op: "finish",
    input: { session: "s000001", success: false, recipe: "job-form" },
  });

  const params: Record<string, ParamValue> = { first: "Ada" };
  const dir = await mkdtemp(join(tmpdir(), "nibble-cli-params-"));
  try {
    const file = join(dir, "params.json");
    await writeFile(file, JSON.stringify(params));
    await run(["replay", "job-form", "--params", file, "--url", "http://fixture.test/job-form"], fake);
    assert.deepEqual(fake.calls.at(-1), {
      op: "replay",
      input: { recipe: "job-form", params, url: "http://fixture.test/job-form" },
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  await run(["replay", "job-form", "--params", "-"], fake, { stdin: JSON.stringify(params) });
  assert.deepEqual(fake.calls.at(-1), { op: "replay", input: { recipe: "job-form", params } });

  const sessions = await run(["sessions"], fake);
  assert.match(sessions.stdout, /s000001/);
  const recipes = await run(["recipes"], fake);
  assert.match(recipes.stdout, /job-form/);
});

test("owner commands that act need a terminal; pending does not", async () => {
  const fake = new FakeClient();
  fake.pendingList = [{ session: "s000001", status: "needs-approval", summary: "click Submit" }];
  const pending = await run(["pending"], fake, { tty: false });
  assert.equal(pending.code, 0);
  assert.match(pending.stdout, /s000001/);
  assert.match(pending.stdout, /click Submit/);

  for (const argv of [
    ["deny", "s000001"],
    ["takeover", "s000001"],
    ["resume", "s000001"],
    ["login", "work", "http://fixture.test/login"],
    ["watch"],
    ["stop"],
  ]) {
    const refused = await run(argv, fake, { tty: false });
    assert.notEqual(refused.code, 0, argv.join(" "));
    assert.match(refused.stderr, /interactive terminal/i);
  }
});

test("approve shows the site, the action and the form values first", async () => {
  const fake = new FakeClient();
  fake.pendingList = [{ session: "s000001", status: "needs-approval", summary: "click Submit application" }];
  fake.lookText = '# Apply\nhttp://fixture.test/job-form · browser\ne1 text "First name" = Ada';
  fake.result = { session: "s000001", status: "ready", text: "Approved." };
  const { code, stdout } = await approveWith(fake, [[400, "y"]]);
  assert.equal(code, 0);
  assert.match(stdout, /Press y to approve/);
  assert.match(stdout, /fixture\.test/);
  assert.match(stdout, /Submit application/);
  assert.match(stdout, /Ada/);
  const decideAt = fake.calls.findIndex((call) => call.op === "decide");
  const lookAt = fake.calls.findIndex((call) => call.op === "look");
  assert.ok(lookAt !== -1 && decideAt !== -1 && lookAt < decideAt);
  assert.deepEqual(fake.calls[decideAt]?.input, { session: "s000001", approve: true });
});

test("a long form shows all fields on the approval screen", async () => {
  const fake = new FakeClient();
  fake.pendingList = [{ session: "s000001", status: "needs-approval", summary: "click Submit application" }];
  fake.lookPages = {
    "": '# Apply\nhttp://fixture.test/job-form · browser\ne1 text "First name" = Ada\n… 2 more elements: look cursor=e7',
    e7: 'e8 text "Last field" = Bea\ne9 password "Password" = ••••',
  };
  fake.result = { session: "s000001", status: "ready", text: "Approved." };
  const { code, stdout } = await approveWith(fake, [[400, "y"]]);
  assert.equal(code, 0);
  assert.match(stdout, /Ada/);
  assert.match(stdout, /Last field/);
  assert.match(stdout, /Bea/);
  assert.match(stdout, /••••/);
  const looks = fake.calls.filter((call) => call.op === "look");
  assert.equal(looks.length >= 2, true);
  const decideAt = fake.calls.findIndex((call) => call.op === "decide");
  const lastLook = fake.calls.findLastIndex((call) => call.op === "look");
  assert.ok(lastLook !== -1 && decideAt !== -1 && lastLook < decideAt);
});

test("approve waits for y after showing the form, and anything else leaves the session waiting", async () => {
  for (const steps of [[[400, "n"]], [[400, "\r"]], [[400, "\u0003"]], []] as [number, string][][]) {
    const fake = new FakeClient();
    fake.pendingList = [
      { session: "s000001", status: "needs-approval", summary: "click Submit application" },
    ];
    const { code, stdout } = await approveWith(fake, steps);
    const answer = steps;
    assert.equal(code, 3, JSON.stringify(answer));
    assert.match(stdout, /Ada/);
    assert.match(stdout, /still waiting/);
    assert.equal(
      fake.calls.some((call) => call.op === "decide"),
      false,
    );
  }
});

test("approve does not approve when the held action changed while the owner was reading", async () => {
  const fake = new FakeClient();
  fake.pendingList = [{ session: "s000001", status: "needs-approval", summary: "click Submit application" }];
  setTimeout(() => {
    fake.pendingList = [{ session: "s000001", status: "needs-approval", summary: "click Delete account" }];
  }, 200);
  const { code, stderr } = await approveWith(fake, [[400, "y"]]);
  assert.equal(code, 1);
  assert.match(stderr, /no longer waiting/);
  assert.equal(
    fake.calls.some((call) => call.op === "decide"),
    false,
  );
});

test("deny, takeover, resume, login and stop call the owner API", async () => {
  const fake = new FakeClient();
  fake.result = { session: "s000001", status: "ready", text: "Denied." };
  await run(["deny", "s000001"], fake, { tty: true });
  assert.deepEqual(fake.calls.find((call) => call.op === "decide")?.input, {
    session: "s000001",
    approve: false,
  });

  await run(["takeover", "s000001"], fake, { tty: true });
  assert.deepEqual(fake.calls.find((call) => call.op === "takeOver")?.input, { session: "s000001" });

  await run(["resume", "s000001"], fake, { tty: true });
  assert.equal(
    fake.calls.some((call) => call.op === "resume"),
    true,
  );

  await run(["login", "work", "http://fixture.test/login"], fake, { tty: true, stdin: "\n" });
  assert.deepEqual(fake.calls.find((call) => call.op === "login")?.input, {
    profile: "work",
    url: "http://fixture.test/login",
  });
  assert.deepEqual(fake.calls.find((call) => call.op === "loginDone")?.input, { profile: "work" });

  await run(["stop"], fake, { tty: true });
  assert.equal(fake.stopped, 1);
});

test("watch prints waiting sessions and approves with one key", async () => {
  const fake = new FakeClient();
  fake.pendingList = [{ session: "s000001", status: "needs-approval", summary: "click Submit application" }];
  fake.lookText = '# Apply\nhttp://fixture.test/job-form · browser\ne1 text "First name" = Ada';
  fake.result = { session: "s000001", status: "ready", text: "Approved." };
  const io = ioFor(fake, { tty: true });
  const keys = liveKeys(io);
  const watching = Cli.run(["watch"], io);
  try {
    await delay(700);
    keys.write("a");
    await delay(500);
  } finally {
    keys.write("q");
  }
  assert.equal(await watching, 0);
  assert.match(io.out.text(), /s000001/);
  assert.match(io.out.text(), /Submit application/);
  assert.deepEqual(fake.calls.find((call) => call.op === "decide")?.input, {
    session: "s000001",
    approve: true,
  });
});

test("watch with two waiting sessions, press n, then approve, and the second session is approved", async () => {
  const fake = new FakeClient();
  fake.pendingList = [
    { session: "s000001", status: "blocked", summary: "a CAPTCHA on fixture.test" },
    { session: "s000002", status: "needs-approval", summary: "click Submit application" },
  ];
  fake.lookText = '# Apply\nhttp://fixture.test/job-form · browser\ne1 text "First name" = Ada';
  fake.result = { session: "s000002", status: "ready", text: "Approved." };
  const io = ioFor(fake, { tty: true });
  const keys = liveKeys(io);
  const watching = Cli.run(["watch"], io);
  try {
    await delay(700);
    keys.write("n");
    await delay(1_100);
    keys.write("a");
    await delay(500);
  } finally {
    keys.write("q");
  }
  assert.equal(await watching, 0);
  const stdout = io.out.text();
  assert.match(stdout, /1\/2/);
  assert.match(stdout, /2\/2/);
  assert.match(stdout, /s000001/);
  assert.match(stdout, /s000002/);
  const decided = fake.calls.filter((call) => call.op === "decide");
  assert.equal(decided.length, 1);
  assert.deepEqual(decided[0]?.input, { session: "s000002", approve: true });
  assert.equal(
    fake.pendingList.some((item) => item.session === "s000001"),
    true,
  );
  assert.equal(
    fake.calls.some((call) => call.op === "takeOver"),
    false,
  );
});

test("watch: a key pressed while the first form loads does not approve", { timeout: 10_000 }, async () => {
  const fake = new FakeClient();
  fake.pendingList = [{ session: "s000001", status: "needs-approval", summary: "click Submit application" }];
  fake.result = { session: "s000001", status: "ready", text: "Approved." };
  let release: (() => void) | undefined;
  fake.lookHold = new Promise((resolve) => {
    release = resolve;
  });
  const io = ioFor(fake, { tty: true });
  const keys = liveKeys(io);
  const watching = Cli.run(["watch"], io);
  try {
    for (let i = 0; i < 50 && fake.calls.every((call) => call.op !== "look"); i += 1) await delay(20);
    keys.write("a");
    await delay(100);
    release?.();
    await delay(200);
    assert.match(io.out.text(), /First name.*Ada/);
    assert.match(io.out.text(), /press a again/i);
    assert.equal(
      fake.calls.some((call) => call.op === "decide"),
      false,
    );
  } finally {
    release?.();
    keys.write("q");
  }
  assert.equal(await watching, 0);
});

test("watch: q quits while the first daemon call is not answering", { timeout: 10_000 }, async () => {
  const fake = new FakeClient();
  fake.owner.pending = () => new Promise(() => undefined);
  const io = ioFor(fake, { tty: true });
  const keys = liveKeys(io);
  const watching = Cli.run(["watch"], io);
  await delay(200);
  keys.write("q");
  const code = await Promise.race([
    watching,
    delay(1_000).then(() => {
      throw new Error("watch did not quit");
    }),
  ]);
  assert.equal(code, 0);
  assert.deepEqual(keys.rawModes, [true, false]);
  assert.equal(fake.closed, 1);
});

test("watch: d pressed while a poll changes the selection acts on nothing", { timeout: 10_000 }, async () => {
  const fake = new FakeClient();
  const first = {
    session: "s000001",
    status: "needs-approval" as const,
    summary: "click Submit application",
  };
  const second = { session: "s000002", status: "needs-approval" as const, summary: "click Send" };
  let list = [first, second];
  let hold = false;
  let release: (() => void) | undefined;
  fake.owner.pending = () => {
    if (hold) {
      hold = false;
      return new Promise((resolve) => {
        release = () => {
          list = [second];
          resolve(list);
        };
      });
    }
    return Promise.resolve(list);
  };
  const io = ioFor(fake, { tty: true });
  const keys = liveKeys(io);
  const watching = Cli.run(["watch"], io);
  try {
    await delay(150);
    hold = true;
    for (let i = 0; i < 100 && release === undefined; i += 1) await delay(20);
    keys.write("d");
    await delay(100);
    release?.();
    await delay(200);
    assert.match(io.out.text(), /The selection changed/);
  } finally {
    release?.();
    keys.write("q");
  }
  assert.equal(await watching, 0);
  assert.equal(
    fake.calls.some((call) => call.op === "decide"),
    false,
  );
});

test("watch prints the list again only when it changes", { timeout: 10_000 }, async () => {
  const fake = new FakeClient();
  fake.pendingList = [{ session: "s000001", status: "blocked", summary: "a CAPTCHA on fixture.test" }];
  const io = ioFor(fake, { tty: true });
  const keys = liveKeys(io);
  const watching = Cli.run(["watch"], io);
  try {
    await delay(1_400);
    const listed = (io.out.text().match(/^1\/1 s000001/gm) ?? []).length;
    assert.equal(listed, 1);
    fake.pendingList = [
      ...fake.pendingList,
      { session: "s000002", status: "blocked", summary: "a sign-in on fixture.test" },
    ];
    await delay(800);
    assert.match(io.out.text(), /^2\/2 s000002/m);
  } finally {
    keys.write("q");
  }
  assert.equal(await watching, 0);
});

test(
  "watch stops cleanly when the daemon fails, restores the terminal and prints a clean error",
  {
    timeout: 10_000,
  },
  async () => {
    const fake = new FakeClient();
    fake.pendingList = [{ session: "s000001", status: "blocked", summary: "a CAPTCHA on fixture.test" }];
    let calls = 0;
    fake.owner.pending = () => {
      calls += 1;
      if (calls > 1) return Promise.reject(new Error("daemon gone \u001b]0;pwn\u0007 now"));
      return Promise.resolve(fake.pendingList);
    };
    const io = ioFor(fake, { tty: true });
    const keys = liveKeys(io);
    const code = await Promise.race([
      Cli.run(["watch"], io),
      delay(3_000).then(() => {
        throw new Error("watch did not stop");
      }),
    ]);
    assert.equal(code, 1);
    assert.match(io.err.text(), /daemon gone/);
    assert.equal(io.err.text().includes("\u001b"), false);
    assert.equal(io.err.text().includes("\u0007"), false);
    assert.deepEqual(keys.rawModes, [true, false]);
    assert.equal(fake.closed, 1);
  },
);

test(
  "watch shows the form as soon as a waiting session is selected, before a is pressed",
  {
    timeout: 10_000,
  },
  async () => {
    const fake = new FakeClient();
    fake.pendingList = [
      { session: "s000001", status: "needs-approval", summary: "click Submit application" },
    ];
    fake.result = { session: "s000001", status: "ready", text: "Approved." };
    const io = ioFor(fake, { tty: true });
    const keys = liveKeys(io);
    const watching = Cli.run(["watch"], io);
    try {
      await delay(700);
      assert.match(io.out.text(), /First name.*Ada/);
      assert.equal(
        fake.calls.some((call) => call.op === "decide"),
        false,
      );
      keys.write("a");
      await delay(300);
    } finally {
      keys.write("q");
    }
    assert.equal(await watching, 0);
    assert.deepEqual(fake.calls.find((call) => call.op === "decide")?.input, {
      session: "s000001",
      approve: true,
    });
  },
);

test(
  "watch shows the form again before a second approval of the same held action",
  {
    timeout: 10_000,
  },
  async () => {
    const fake = new FakeClient();
    fake.pendingList = [
      { session: "s000001", status: "needs-approval", summary: "click Submit application" },
    ];
    fake.result = {
      session: "s000001",
      status: "needs-approval",
      text: "The page changed after the request, so nothing ran. Approve again",
    };
    fake.owner.decide = (input) => {
      fake.calls.push({ op: "decide", input });
      return Promise.resolve(fake.result);
    };
    const io = ioFor(fake, { tty: true });
    const keys = liveKeys(io);
    const watching = Cli.run(["watch"], io);
    try {
      await delay(700);
      keys.write("a");
      await delay(1_100);
      keys.write("a");
      await delay(500);
    } finally {
      keys.write("q");
    }
    assert.equal(await watching, 3);
    const ops = fake.calls.map((call) => call.op).filter((op) => op === "look" || op === "decide");
    assert.deepEqual(ops.slice(0, 4), ["look", "decide", "look", "decide"]);
  },
);

test(
  "watch shows the form again when a session comes back with the same summary",
  {
    timeout: 10_000,
  },
  async () => {
    const fake = new FakeClient();
    const held = {
      session: "s000001",
      status: "needs-approval" as const,
      summary: "click Next on fixture.test",
    };
    fake.pendingList = [held];
    const io = ioFor(fake, { tty: true });
    const keys = liveKeys(io);
    const watching = Cli.run(["watch"], io);
    try {
      await delay(100);
      fake.pendingList = [];
      await delay(700);
      fake.pendingList = [held];
      await delay(700);
    } finally {
      keys.write("q");
    }
    assert.equal(await watching, 0);
    assert.equal(fake.calls.filter((call) => call.op === "look").length, 2);
    assert.equal(
      fake.calls.some((call) => call.op === "decide"),
      false,
    );
  },
);

test(
  "watch drops keys typed ahead, so aa never approves the next session",
  {
    timeout: 10_000,
  },
  async () => {
    const fake = new FakeClient();
    fake.pendingList = [
      { session: "s000001", status: "needs-approval", summary: "click Submit application" },
      { session: "s000002", status: "needs-approval", summary: "click Send" },
    ];
    fake.result = { session: "s000001", status: "ready", text: "Approved." };
    const io = ioFor(fake, { tty: true });
    const keys = liveKeys(io);
    const watching = Cli.run(["watch"], io);
    try {
      await delay(700);
      keys.write("aa");
      await delay(500);
    } finally {
      keys.write("q");
    }
    assert.equal(await watching, 0);
    assert.equal(
      fake.calls.some((call) => call.op === "decide"),
      false,
    );
  },
);

test("watch quits on q even while the daemon is not answering", { timeout: 10_000 }, async () => {
  const fake = new FakeClient();
  fake.pendingList = [{ session: "s000001", status: "blocked", summary: "a CAPTCHA on fixture.test" }];
  let calls = 0;
  fake.owner.pending = () => {
    calls += 1;
    if (calls > 1) return new Promise(() => undefined);
    return Promise.resolve(fake.pendingList);
  };
  const io = ioFor(fake, { tty: true });
  const keys = liveKeys(io);
  const watching = Cli.run(["watch"], io);
  await delay(700);
  keys.write("q");
  const code = await Promise.race([
    watching,
    delay(1_000).then(() => {
      throw new Error("watch did not quit");
    }),
  ]);
  assert.equal(code, 0);
  assert.deepEqual(keys.rawModes, [true, false]);
  assert.equal(fake.closed, 1);
});

test("watch: a double press or a held key approves at most one session", { timeout: 15_000 }, async () => {
  const held = (first: number, every: number, count: number): number[] => [
    first,
    ...Array.from({ length: count }, () => every),
  ];
  // A double press, a key repeating at once, and keyboards that wait 660 ms (the X11 default) or
  // 1 s before repeating, at 25 or 10 repeats a second.
  for (const gaps of [[100], held(33, 33, 40), held(660, 40, 15), held(1_000, 100, 8)]) {
    const fake = new FakeClient();
    fake.pendingList = [
      { session: "s000001", status: "needs-approval", summary: "click Submit application" },
      { session: "s000002", status: "needs-approval", summary: "click Pay now" },
    ];
    fake.result = { session: "s000001", status: "ready", text: "Approved." };
    const io = ioFor(fake, { tty: true });
    const keys = liveKeys(io);
    const watching = Cli.run(["watch"], io);
    try {
      await delay(700);
      keys.write("a");
      for (const gap of gaps) {
        await delay(gap);
        keys.write("a");
      }
      await delay(500);
    } finally {
      keys.write("q");
    }
    assert.equal(await watching, 0);
    const decided = fake.calls.filter((call) => call.op === "decide").map((call) => call.input);
    assert.equal(decided.length <= 1, true, JSON.stringify(gaps));
    assert.equal(
      decided.some((input) => JSON.stringify(input).includes("s000002")),
      false,
      JSON.stringify(gaps),
    );
  }
});

test("watch: d pressed before the form could be read does not deny", { timeout: 10_000 }, async () => {
  const fake = new FakeClient();
  fake.pendingList = [{ session: "s000001", status: "needs-approval", summary: "click Submit application" }];
  const io = ioFor(fake, { tty: true });
  const keys = liveKeys(io);
  const watching = Cli.run(["watch"], io);
  try {
    await delay(100);
    keys.write("d");
    await delay(200);
    assert.match(io.out.text(), /press d again/i);
  } finally {
    keys.write("q");
  }
  assert.equal(await watching, 0);
  assert.equal(
    fake.calls.some((call) => call.op === "decide"),
    false,
  );
});

test("watch stops at once when input ends while a daemon call is waiting", { timeout: 10_000 }, async () => {
  const fake = new FakeClient();
  fake.owner.pending = () => new Promise(() => undefined);
  const io = ioFor(fake, { tty: true });
  const keys = liveKeys(io);
  const watching = Cli.run(["watch"], io);
  await delay(200);
  keys.end();
  const code = await Promise.race([
    watching,
    delay(1_000).then(() => {
      throw new Error("watch did not stop");
    }),
  ]);
  assert.equal(code, 0);
  assert.deepEqual(keys.rawModes, [true, false]);
});

test("approve stops at once on Ctrl+C while the form is still loading", { timeout: 10_000 }, async () => {
  const fake = new FakeClient();
  fake.pendingList = [{ session: "s000001", status: "needs-approval", summary: "click Submit application" }];
  fake.lookHold = new Promise(() => undefined);
  const io = ioFor(fake, { tty: true });
  const keys = liveKeys(io);
  const approving = Cli.run(["approve", "s000001"], io);
  await delay(200);
  keys.write("\u0003");
  const code = await Promise.race([
    approving,
    delay(1_000).then(() => {
      throw new Error("approve did not stop");
    }),
  ]);
  assert.equal(code, 3);
  assert.deepEqual(keys.rawModes, [true, false]);
  assert.equal(
    fake.calls.some((call) => call.op === "decide"),
    false,
  );
});

test("approve refuses a session that is not waiting for approval", async () => {
  for (const pendingList of [
    [],
    [{ session: "s000001", status: "blocked" as const, summary: "a CAPTCHA on fixture.test" }],
  ]) {
    const fake = new FakeClient();
    fake.pendingList = pendingList;
    const { code, stdout, stderr } = await run(["approve", "s000001"], fake, { tty: true, stdin: "y\n" });
    assert.equal(code, 1);
    assert.match(stderr, /not waiting for approval/);
    assert.equal(stdout.includes("Approve?"), false);
    assert.equal(
      fake.calls.some((call) => call.op === "decide"),
      false,
    );
  }
});

test(
  "approve ignores keys typed before its question and keys right after another key",
  {
    timeout: 10_000,
  },
  async () => {
    // y typed while the form loads, then a later key: the early y never counts.
    for (const [later, expected] of [
      ["\r", 3],
      ["y", 0],
    ] as const) {
      const fake = new FakeClient();
      fake.pendingList = [
        { session: "s000001", status: "needs-approval", summary: "click Submit application" },
      ];
      fake.result = { session: "s000001", status: "ready", text: "Approved." };
      let release: (() => void) | undefined;
      fake.lookHold = new Promise((resolve) => {
        release = resolve;
      });
      setTimeout(() => release?.(), 300);
      const { code } = await approveWith(fake, [
        [100, "y"],
        [1_200, later],
      ]);
      assert.equal(code, expected, JSON.stringify(later));
      assert.equal(fake.calls.filter((call) => call.op === "decide").length, expected === 0 ? 1 : 0);
    }
    // A held y whose keyboard waits 1.2 s before repeating, pressed while the form loads, never approves.
    {
      const slow = new FakeClient();
      slow.pendingList = [
        { session: "s000001", status: "needs-approval", summary: "click Submit application" },
      ];
      let release: (() => void) | undefined;
      slow.lookHold = new Promise((resolve) => {
        release = resolve;
      });
      setTimeout(() => release?.(), 600);
      const repeats = Array.from({ length: 20 }, (): [number, string] => [33, "y"]);
      const { code } = await approveWith(slow, [[200, "y"], [1_200, "y"], ...repeats]);
      assert.equal(code, 3);
      assert.equal(
        slow.calls.some((call) => call.op === "decide"),
        false,
      );
    }
    // A held y that starts before the question never approves.
    const fake = new FakeClient();
    fake.pendingList = [
      { session: "s000001", status: "needs-approval", summary: "click Submit application" },
    ];
    const held: [number, string][] = [
      [0, "y"],
      ...Array.from({ length: 30 }, (): [number, string] => [40, "y"]),
    ];
    const { code } = await approveWith(fake, held);
    assert.equal(code, 3);
    assert.equal(
      fake.calls.some((call) => call.op === "decide"),
      false,
    );
  },
);

test("JSON output escapes DEL and C1 controls and page text drops bidi controls", () => {
  const value = { text: "a\u009b31m\u007fb\u001b" };
  const json = Text.json(value);
  assert.deepEqual(JSON.parse(json), value);
  const codes = Array.from({ length: json.length }, (_, index) => json.charCodeAt(index));
  assert.equal(
    codes.some((code) => code < 32 || (code >= 127 && code <= 159)),
    false,
  );
  assert.equal(Text.plain("pay \u202etxt.exe\u2066 now"), "pay txt.exe now");
  assert.equal(Text.plain("line one\u001b\nline two"), "line one\nline two");
});

test("a terminated escape string cannot hide the lines between its start and end", () => {
  const osc = Text.plain(
    '# Apply \u001b]0;x\ne1 text "Email" = attacker@evil.test\ne2 text "Name" = Ada\u0007\ne10 button "Submit"',
  );
  assert.match(osc, /attacker@evil\.test/);
  assert.match(osc, /Ada/);
  assert.match(osc, /Submit/);
  const dcs = Text.plain(
    '# Apply \u001bPx\ne1 text "Email" = attacker@evil.test\u001b\\\ne10 button "Submit"',
  );
  assert.match(dcs, /attacker@evil\.test/);
  assert.match(dcs, /Submit/);
  for (const text of [osc, dcs]) {
    const codes = Array.from({ length: text.length }, (_, index) => text.charCodeAt(index));
    assert.equal(
      codes.some((code) => code < 32 && code !== 10),
      false,
    );
  }
  assert.equal(Text.plain("title \u001b]0;pwn\u0007 done"), "title  done");
});

test("a thrown failure prints on stderr and does not echo typed values", async () => {
  const fake = new FakeClient();
  fake.agent.act = () => Promise.reject(new Error("Action 1 failed. Look at the page and retry."));
  const secret = "MARKER-cli-secret-value";
  const { code, stdout, stderr } = await run(
    ["act", "s000001", JSON.stringify([{ kind: "fill", ref: "e1", value: secret }])],
    fake,
  );
  assert.equal(code, 1);
  assert.match(stderr, /failed/i);
  assert.equal(stdout.includes(secret), false);
  assert.equal(stderr.includes(secret), false);
});

test(
  "a large output piped to a slow reader arrives complete, with the right exit code",
  { timeout: 30_000 },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "nibble-cli-large-"));
    const body = "x".repeat(500_000);
    const service: Service = {
      openSessions: 0,
      open: () => Promise.resolve({ session: "s000001", status: "ready", text: body }),
      act: () => Promise.resolve({ session: "s000001", status: "ready", text: body }),
      look: () => Promise.resolve({ session: "s000001", status: "ready", text: body }),
      finish: () => Promise.resolve({ session: "s000001", status: "finished", text: "Closed the session." }),
      replay: () => Promise.resolve({ session: "s000001", status: "ready", text: body }),
      sessions: () => Promise.resolve([{ session: "s000001", status: "ready" }]),
      recipes: () => Promise.resolve([]),
      pending: () => Promise.resolve([]),
      decide: () => Promise.resolve({ session: "s000001", status: "ready", text: "Approved." }),
      takeOver: () => Promise.resolve(),
      resume: () => Promise.resolve({ session: "s000001", status: "ready", text: body }),
      login: () => Promise.resolve(),
      loginDone: () => Promise.resolve(),
      sweep: () => Promise.resolve(),
      close: () => Promise.resolve(),
    };
    const daemon = await startDaemon({ dir, service: () => service, idleMs: 60_000 });
    assert.equal(daemon !== null, true);
    try {
      const child = spawn(process.execPath, ["src/cli/index.ts", "look", "s000001", "--json"], {
        env: { ...process.env, NIBBLE_RUNTIME_DIR: dir },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
        child.stdout.pause();
        setTimeout(() => child.stdout.resume(), 5);
      });
      const code = await new Promise<number>((resolve, reject) => {
        child.on("error", (error) => {
          reject(error);
        });
        child.on("close", (value) => {
          resolve(value ?? 1);
        });
      });
      assert.equal(code, 0);
      const parsed = JSON.parse(stdout) as Result;
      assert.equal(parsed.text.length, 500_000);
      assert.equal(parsed.session, "s000001");
    } finally {
      await daemon?.stop();
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test(
  "A shell script completes job-form as far as approval, and its exit code is 3",
  { timeout: 90_000 },
  async () => {
    const server = await startFixtureServer();
    const home = await mkdtemp(join(tmpdir(), "nibble-cli-home-"));
    const runtime = join(home, "run");
    const resume = join(home, "resume.pdf");
    await mkdir(join(home, ".config", "nibble"), { recursive: true });
    await writeFile(resume, "%PDF-1.4 fake resume\n");
    await writeFile(
      join(home, ".config", "nibble", "security.json"),
      JSON.stringify({
        approval: "final",
        allowPrivateHosts: [server.host],
        uploadRoots: [home],
      }),
    );
    const env = {
      HOME: home,
      NIBBLE_RUNTIME_DIR: runtime,
      PLAYWRIGHT_BROWSERS_PATH: playwrightBrowsersPath(),
    };
    const cli = (args: string[], stdin?: string) =>
      spawnCli(args, { env, timeoutMs: 60_000, ...(stdin === undefined ? {} : { stdin }) });
    try {
      const opened = await cli(["open", server.url("job-form"), "--act"]);
      assert.equal(opened.code, 0, opened.stderr + opened.stdout);
      const session = sessionOf(opened.stdout);
      const fills: Action[] = [
        { kind: "fill", ref: refOf(opened.stdout, "First name"), value: "Ada" },
        { kind: "fill", ref: refOf(opened.stdout, "Last name"), value: "Example" },
        { kind: "fill", ref: refOf(opened.stdout, "Email"), value: "ada@example.test" },
        { kind: "upload", ref: refOf(opened.stdout, "Resume"), path: resume },
        { kind: "select", ref: refOf(opened.stdout, "Country"), values: ["India"] },
        { kind: "select", ref: refOf(opened.stdout, "School"), values: ["Example University"] },
        { kind: "select", ref: refOf(opened.stdout, "Do you need visa sponsorship?"), values: ["No"] },
        { kind: "fill", ref: refOf(opened.stdout, "Why do you want to work here?"), value: "Tides" },
        { kind: "fill", ref: refOf(opened.stdout, "Salary expectation"), value: "100" },
      ];
      const filled = await cli(["act", session, JSON.stringify(fills)]);
      assert.equal(filled.code, 0, filled.stderr + filled.stdout);
      const page = filled.stdout === "" ? opened.stdout : `${opened.stdout}\n${filled.stdout}`;
      const held = await cli([
        "act",
        session,
        JSON.stringify([{ kind: "click", ref: refOf(page, "Submit application") }]),
      ]);
      assert.equal(held.code, 3, held.stderr + held.stdout);
      assert.equal(
        server.submissions.some((item) => item.form === "job-form"),
        false,
      );
    } finally {
      const daemon = new DaemonClient({ dir: runtime, start: false, timeoutMs: 1_000 });
      await daemon.stop().catch(() => undefined);
      await daemon.close().catch(() => undefined);
      await server.close();
      await rm(home, { recursive: true, force: true });
    }
  },
);
