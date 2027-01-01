import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import type { Action, Client, Mode, ParamValue, Recipe, Result, SessionStatus } from "../contracts.ts";
import { DaemonClient } from "../daemon/index.ts";

/** Daemon client plus the stop control the CLI needs. */
export interface CliClient extends Client {
  stop(): Promise<void>;
}

export interface CliIo {
  stdin: NodeJS.ReadableStream & {
    isTTY?: boolean;
    setRawMode?: (mode: boolean) => void;
  };
  stdout: { write(chunk: string): unknown; isTTY?: boolean };
  stderr: { write(chunk: string): unknown };
  connect: () => Promise<CliClient>;
  readStdin: () => Promise<string>;
  readLine: () => Promise<string>;
}

class UsageError extends Error {}

/** In watch, an action key counts only this long after the screen it acts on appeared. */
const SETTLE_MS = 500;
/** A key this soon after the previous one is a repeat or a double press: it never acts, and it cancels the key before it. */
const REPEAT_MS = 250;
/** An action key counts only after this long with no other key, so a held key acts at most once. */
const QUIET_MS = 1000;

/** A session waiting for the owner, as `pending` lists it. */
type Waiting = { session: string; status: "needs-approval" | "blocked"; summary: string };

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

type Command = (typeof COMMANDS)[number];

const OWNER_ACTS = new Set<Command>(["approve", "deny", "takeover", "resume", "login", "watch", "stop"]);

const HELP = `Usage: nibble <command> [options]

Agent commands:
  open <url> [--act] [--profile p]     Open a page. Default mode is read.
  act <session> '<json actions>'      Run actions. Use - to read JSON from stdin.
  look <session> [--ref e4] [--filter can] [--cursor c]
  finish <session> [--failed] [--recipe name]
  replay <recipe> --params <file|-> [--url u] [--profile p]
  sessions                            List open sessions.
  recipes                             List saved recipes.

Owner commands:
  pending                             List sessions waiting for the owner.
  approve <session>                   Approve a held action.
  deny <session>                      Deny a held action.
  takeover <session>                  Open a visible window for a blocked session.
  resume <session>                    Return a blocked session to the agent.
  login <profile> <url>               Open a login window, then save it.
  watch                               Show waiting sessions; n next, a approve, d deny, t take over, q quit.
  stop                                Stop the local daemon.

Options:
  --json                              Print the raw result.
  --help                              Show this help.

Exit codes: 0 ready or finished, 1 failed, 2 wrong usage, 3 waiting for the owner.
`;

/** Plain command-line client. */
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- CLI entry groups static command methods
export class Cli {
  static async main(argv: string[]): Promise<number> {
    return Cli.run(argv, Cli.defaultIo());
  }

  static async run(argv: string[], io: CliIo): Promise<number> {
    try {
      return await Cli.dispatch(argv, io);
    } catch (error) {
      const message = error instanceof Error ? error.message : "The command failed.";
      io.stderr.write(`${Text.plain(message)}\n`);
      return error instanceof UsageError ? 2 : 1;
    }
  }

  static defaultIo(): CliIo {
    return {
      stdin: process.stdin,
      stdout: process.stdout,
      stderr: process.stderr,
      connect: async () => {
        const client = new DaemonClient();
        await client.ready();
        return client;
      },
      readStdin: () => Cli.readAll(process.stdin),
      readLine: () => Cli.readOneLine(process.stdin),
    };
  }

  private static async dispatch(argv: string[], io: CliIo): Promise<number> {
    const parsed = Cli.parse(argv);
    if (parsed.help || parsed.command === undefined) {
      if (parsed.help) {
        io.stdout.write(HELP);
        return 0;
      }
      throw new UsageError("Pass a command. Run nibble --help.");
    }
    const command = parsed.command;
    if (OWNER_ACTS.has(command) && !Cli.interactive(io)) {
      throw new UsageError("This owner command needs an interactive terminal.");
    }
    if (command === "watch") return Cli.watch(io, parsed.json);
    const client = await io.connect();
    try {
      return await Cli.command(command, parsed, io, client);
    } finally {
      await client.close();
    }
  }

  private static parse(argv: string[]): {
    help: boolean;
    json: boolean;
    command: Command | undefined;
    positionals: string[];
    values: {
      act?: boolean;
      profile?: string;
      ref?: string;
      filter?: string;
      cursor?: string;
      failed?: boolean;
      recipe?: string;
      params?: string;
      url?: string;
    };
  } {
    let parsed;
    try {
      parsed = parseArgs({
        args: argv,
        options: {
          help: { type: "boolean", short: "h" },
          json: { type: "boolean" },
          act: { type: "boolean" },
          profile: { type: "string" },
          ref: { type: "string" },
          filter: { type: "string" },
          cursor: { type: "string" },
          failed: { type: "boolean" },
          recipe: { type: "string" },
          params: { type: "string" },
          url: { type: "string" },
        },
        allowPositionals: true,
        strict: true,
      });
    } catch (error) {
      throw new UsageError(error instanceof Error ? error.message : "Wrong usage. Run nibble --help.");
    }
    const [head, ...rest] = parsed.positionals;
    if (head === undefined) {
      return {
        help: parsed.values.help === true,
        json: parsed.values.json === true,
        command: undefined,
        positionals: [],
        values: parsed.values,
      };
    }
    if (!Cli.isCommand(head)) throw new UsageError(`Unknown command ${head}. Run nibble --help.`);
    return {
      help: parsed.values.help === true,
      json: parsed.values.json === true,
      command: head,
      positionals: rest,
      values: parsed.values,
    };
  }

  private static async command(
    command: Command,
    parsed: ReturnType<typeof Cli.parse>,
    io: CliIo,
    client: CliClient,
  ): Promise<number> {
    switch (command) {
      case "open":
        return Cli.printResult(io, parsed.json, await client.agent.open(Cli.openInput(parsed)));
      case "act":
        return Cli.printResult(io, parsed.json, await client.agent.act(await Cli.actInput(parsed, io)));
      case "look":
        return Cli.printResult(io, parsed.json, await client.agent.look(Cli.lookInput(parsed)));
      case "finish":
        return Cli.printResult(io, parsed.json, await client.agent.finish(Cli.finishInput(parsed)));
      case "replay":
        return Cli.printResult(io, parsed.json, await client.agent.replay(await Cli.replayInput(parsed, io)));
      case "sessions":
        return Cli.printList(
          io,
          parsed.json,
          await client.agent.sessions(),
          (item) => `${item.session} ${item.status}`,
        );
      case "recipes":
        return Cli.printList(
          io,
          parsed.json,
          await client.agent.recipes(),
          (item) => `${item.name} ${item.startUrl}${Cli.paramNames(item)}`,
        );
      case "pending":
        return Cli.printList(
          io,
          parsed.json,
          await client.owner.pending(),
          (item) => `${item.session} ${item.status} ${item.summary}`,
        );
      case "approve":
        return Cli.decide(io, parsed, client, true);
      case "deny":
        return Cli.decide(io, parsed, client, false);
      case "takeover": {
        const session = Cli.need(parsed.positionals[0], "Pass the session to take over.");
        await client.owner.takeOver({ session });
        return Cli.printVoid(io, parsed.json, `Took over ${session}.`);
      }
      case "resume": {
        const session = Cli.need(parsed.positionals[0], "Pass the session to resume.");
        return Cli.printResult(io, parsed.json, await client.owner.resume({ session }));
      }
      case "login":
        return Cli.login(io, parsed, client);
      case "stop":
        await client.stop();
        return Cli.printVoid(io, parsed.json, "Stopped.");
      case "watch":
        return 0;
    }
  }

  private static openInput(parsed: ReturnType<typeof Cli.parse>): {
    url: string;
    mode: Mode;
    profile?: string;
  } {
    const url = Cli.need(parsed.positionals[0], "Pass the URL to open.");
    const input: { url: string; mode: Mode; profile?: string } = {
      url,
      mode: parsed.values.act === true ? "act" : "read",
    };
    if (parsed.values.profile !== undefined) input.profile = parsed.values.profile;
    return input;
  }

  private static async actInput(
    parsed: ReturnType<typeof Cli.parse>,
    io: CliIo,
  ): Promise<{ session: string; actions: Action[] }> {
    const session = Cli.need(parsed.positionals[0], "Pass the session to act on.");
    const raw = Cli.need(parsed.positionals[1], "Pass the JSON actions, or - for stdin.");
    const text = raw === "-" ? await io.readStdin() : raw;
    return { session, actions: Cli.actions(text) };
  }

  private static lookInput(parsed: ReturnType<typeof Cli.parse>): {
    session: string;
    cursor?: string;
    ref?: string;
    filter?: string;
  } {
    const session = Cli.need(parsed.positionals[0], "Pass the session to look at.");
    const input: { session: string; cursor?: string; ref?: string; filter?: string } = { session };
    if (parsed.values.cursor !== undefined) input.cursor = parsed.values.cursor;
    if (parsed.values.ref !== undefined) input.ref = parsed.values.ref;
    if (parsed.values.filter !== undefined) input.filter = parsed.values.filter;
    return input;
  }

  private static finishInput(parsed: ReturnType<typeof Cli.parse>): {
    session: string;
    success: boolean;
    recipe?: string;
  } {
    const session = Cli.need(parsed.positionals[0], "Pass the session to finish.");
    const input: { session: string; success: boolean; recipe?: string } = {
      session,
      success: parsed.values.failed !== true,
    };
    if (parsed.values.recipe !== undefined) input.recipe = parsed.values.recipe;
    return input;
  }

  private static async replayInput(
    parsed: ReturnType<typeof Cli.parse>,
    io: CliIo,
  ): Promise<{ recipe: string; params: Record<string, ParamValue>; url?: string; profile?: string }> {
    const recipe = Cli.need(parsed.positionals[0], "Pass the recipe to replay.");
    const source = Cli.need(parsed.values.params, "Pass --params <file|->.");
    const text = source === "-" ? await io.readStdin() : await Cli.readParamsFile(source);
    const input: { recipe: string; params: Record<string, ParamValue>; url?: string; profile?: string } = {
      recipe,
      params: Cli.params(text),
    };
    if (parsed.values.url !== undefined) input.url = parsed.values.url;
    if (parsed.values.profile !== undefined) input.profile = parsed.values.profile;
    return input;
  }

  private static async decide(
    io: CliIo,
    parsed: ReturnType<typeof Cli.parse>,
    client: CliClient,
    approve: boolean,
  ): Promise<number> {
    const session = Cli.need(parsed.positionals[0], "Pass the session to decide.");
    if (approve) {
      const waiting = (await client.owner.pending()).find((entry) => entry.session === session);
      if (waiting?.status !== "needs-approval") {
        io.stderr.write("That session is not waiting for approval.\n");
        return 1;
      }
      // Keys are read from now on, so anything typed before the question is seen and dropped.
      const keys = Cli.keyAnswer(io);
      let answer: string;
      let item: Waiting | undefined;
      try {
        const shown = await Promise.race([Cli.showApproval(io, client, session), keys.interrupted]);
        if (shown === "interrupted") {
          io.stdout.write("\nNot approved. The session is still waiting.\n");
          return 3;
        }
        item = shown;
        answer = await keys.ask("Approve? Press y to approve, any other key to stop. ");
      } finally {
        keys.close();
      }
      io.stdout.write(`${answer === "y" || answer === "Y" ? "y" : ""}\n`);
      if (answer !== "y" && answer !== "Y") {
        io.stdout.write("Not approved. The session is still waiting.\n");
        return 3;
      }
      if (item === undefined || !(await Cli.stillWaiting(client, session, item.status, item.summary))) {
        io.stderr.write("That session is no longer waiting.\n");
        return 1;
      }
    }
    const result = await client.owner.decide({ session, approve });
    return Cli.printResult(io, parsed.json, result);
  }

  private static async showApproval(
    io: CliIo,
    client: CliClient,
    session: string,
  ): Promise<Waiting | undefined> {
    const pending = await client.owner.pending();
    const item = pending.find((entry) => entry.session === session);
    const parts: string[] = [];
    const queue: (string | undefined)[] = [undefined];
    const seen = new Set<string>();
    while (queue.length > 0) {
      const cursor = queue.shift();
      const page =
        cursor === undefined
          ? await client.agent.look({ session })
          : await client.agent.look({ session, cursor });
      parts.push(page.text);
      for (const match of page.text.matchAll(/look cursor=([ec]\d+)/g)) {
        const next = match[1];
        if (next === undefined || seen.has(next)) continue;
        seen.add(next);
        queue.push(next);
      }
    }
    const action = item?.summary ?? "a held action";
    io.stdout.write(Text.plain(`Site and form for ${session}:\n${parts.join("\n")}\nAction: ${action}\n`));
    return item;
  }

  private static async login(
    io: CliIo,
    parsed: ReturnType<typeof Cli.parse>,
    client: CliClient,
  ): Promise<number> {
    const profile = Cli.need(parsed.positionals[0], "Pass the profile name.");
    const url = Cli.need(parsed.positionals[1], "Pass the login URL.");
    await client.owner.login({ profile, url });
    io.stdout.write("Sign in, then press Enter to save the login.\n");
    await io.readLine();
    await client.owner.loginDone({ profile });
    return Cli.printVoid(io, parsed.json, `Saved login ${profile}.`);
  }

  private static async watch(io: CliIo, json: boolean): Promise<number> {
    const client = await io.connect();
    io.stdin.setRawMode?.(true);
    io.stdout.write("Watching. n next, a approve, d deny, t take over, q quit.\n");
    let current: Waiting | undefined;
    let selected = 0;
    let waiting: Waiting[] = [];
    let code = 0;
    let shownKey = "";
    // The form shown last, and when; `a` approves only that form, with a key pressed after it appeared.
    let detailsKey = "";
    let detailsAt = 0;
    // Keys that arrived before the last action finished are dropped, so typed-ahead keys never act.
    let actedAt = 0;
    // When the selected session or its held action last changed; older keys never act on it.
    let selectedAt = 0;
    const keyOf = (item: Waiting): string => JSON.stringify([item.session, item.status, item.summary]);
    const choose = (list: Waiting[]): void => {
      const before = current === undefined ? "" : keyOf(current);
      waiting = list;
      if (!list.some((item) => keyOf(item) === detailsKey)) detailsKey = "";
      if (list.length === 0) {
        current = undefined;
        selected = 0;
      } else {
        const kept = current === undefined ? -1 : list.findIndex((item) => item.session === current?.session);
        selected = kept === -1 ? Math.min(selected, list.length - 1) : kept;
        current = list[selected];
      }
      if ((current === undefined ? "" : keyOf(current)) !== before) selectedAt = performance.now();
    };
    const details = async (item: Waiting): Promise<void> => {
      try {
        await Cli.showApproval(io, client, item.session);
      } catch (error) {
        const message = error instanceof Error ? error.message : "it did not answer";
        io.stdout.write(Text.plain(`Could not read the form for ${item.session}: ${message}\n`));
        return;
      }
      detailsKey = keyOf(item);
      detailsAt = performance.now();
    };
    /** Prints the list only when it or the selection changed, unless forced. */
    const show = async (force = false): Promise<void> => {
      choose(await client.owner.pending());
      const key = JSON.stringify([waiting, selected]);
      if (!force && key === shownKey) return;
      shownKey = key;
      if (json) io.stdout.write(`${Text.json(waiting)}\n`);
      else if (waiting.length === 0) io.stdout.write("No sessions waiting.\n");
      else {
        for (const [index, item] of waiting.entries()) {
          io.stdout.write(
            Text.plain(
              `${String(index + 1)}/${String(waiting.length)} ${item.session} ${item.status} ${item.summary}\n`,
            ),
          );
        }
        if (current !== undefined) {
          io.stdout.write(
            Text.plain(`selected ${String(selected + 1)}/${String(waiting.length)} ${current.session}\n`),
          );
        }
      }
      // Show the form as soon as a session waiting for approval is selected, so `a` stays one key.
      if (current?.status === "needs-approval" && keyOf(current) !== detailsKey) await details(current);
    };
    /** After an action the form must be shown again before the next approval. */
    const acted = async (): Promise<void> => {
      detailsKey = "";
      await show(true);
      actedAt = performance.now();
    };
    // Polls and key presses run one at a time, so the screen and the selection stay consistent.
    let lock: Promise<unknown> = Promise.resolve();
    const serial = <T>(work: () => Promise<T>): Promise<T> => {
      const next = lock.then(work);
      lock = next.catch(() => undefined);
      return next;
    };
    let failure: Error | undefined;
    // An object, so the checks below see changes made by the key and poll callbacks.
    const state = { done: false };
    const isDone = (): boolean => state.done;
    let stop: () => void = () => undefined;
    const stopped = new Promise<"stop">((resolve) => {
      stop = () => {
        state.done = true;
        resolve("stop");
      };
    });
    let lastKeyAt = -Infinity;
    /** `gap` is the time since the key before; `followed` means another key came in the same read. */
    const handle = async (key: string, at: number, gap: number, followed: boolean): Promise<void> => {
      if (at < actedAt) return;
      if (key === "n" && waiting.length > 0) {
        selected = (selected + 1) % waiting.length;
        current = waiting[selected];
        selectedAt = performance.now();
        await show(true);
        return;
      }
      if (current === undefined) return;
      const item = current;
      const session = item.session;
      const wanted =
        (key === "a" && item.status === "needs-approval") ||
        (key === "d" && item.status === "needs-approval") ||
        (key === "t" && item.status === "blocked");
      if (!wanted) return;
      if (gap < QUIET_MS) {
        // A repeat of a held key stays silent; a deliberate press too soon after another key gets a hint.
        if (gap >= REPEAT_MS)
          io.stdout.write(`Wait a second without pressing keys, then press ${key} again.\n`);
        return;
      }
      if (at < selectedAt) {
        io.stdout.write("The selection changed. Press the key again.\n");
        return;
      }
      const decides = key === "a" || key === "d";
      if (decides && keyOf(item) !== detailsKey) {
        await details(item);
        io.stdout.write(`Press ${key} again to ${key === "a" ? "approve" : "deny"}.\n`);
        return;
      }
      // The owner needs a moment to read what changed before a key can act on it.
      const shownAt = Math.max(actedAt, selectedAt, decides ? detailsAt : 0);
      if (at < shownAt + SETTLE_MS) {
        io.stdout.write(`Read the screen, then press ${key} again.\n`);
        return;
      }
      // A key followed at once by another is the start of a held key or a double press: it never acts.
      if (followed) return;
      const wait = at + REPEAT_MS - performance.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      if (isDone() || lastKeyAt > at) return;
      if (!(await Cli.stillWaiting(client, session, item.status, item.summary))) {
        io.stdout.write("That session is no longer waiting.\n");
        await acted();
        return;
      }
      if (key === "t") {
        await client.owner.takeOver({ session });
        io.stdout.write(Text.plain(`Took over ${session}.\n`));
      } else {
        const result = await client.owner.decide({ session, approve: key === "a" });
        code = Cli.printResult(io, json, result);
      }
      await acted();
    };
    // Keys are stamped when they arrive. q and Ctrl+C stop at once, even while a call is waiting.
    const chunks: { text: string; at: number; gap: number }[] = [];
    let wake: (() => void) | undefined;
    const onData = (chunk: string | Buffer): void => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      if (text.includes("q") || text.includes("\u0003")) {
        stop();
        return;
      }
      const at = performance.now();
      chunks.push({ text, at, gap: at - lastKeyAt });
      lastKeyAt = at;
      wake?.();
    };
    // When input ends, watch stops at once, even while a daemon call is waiting.
    const onEnd = (): void => {
      stop();
    };
    let timer: NodeJS.Timeout | undefined;
    let polling = false;
    try {
      // Read keys from the start, so keys typed while the first list loads are stamped early and q works.
      io.stdin.on("data", onData);
      io.stdin.on("end", onEnd);
      io.stdin.resume();
      const first = serial(() => show(true));
      first.catch(() => undefined);
      await Promise.race([first, stopped]);
      timer = setInterval(() => {
        if (state.done || polling) return;
        polling = true;
        serial(() => show())
          .catch((error: unknown) => {
            failure =
              error instanceof Error ? error : new Error("Watching stopped: the daemon did not answer.");
            stop();
          })
          .finally(() => {
            polling = false;
          });
      }, 500);
      while (!isDone()) {
        const next = chunks.shift();
        if (next === undefined) {
          await Promise.race([
            new Promise<void>((resolve) => {
              wake = resolve;
            }),
            stopped,
          ]);
          wake = undefined;
          continue;
        }
        // Keys after the first in one read come with no gap, so "aa" never acts.
        const keysRead = Array.from(next.text);
        for (const [index, key] of keysRead.entries()) {
          if (isDone()) break;
          const gap = index === 0 ? next.gap : 0;
          const followed = index < keysRead.length - 1;
          await Promise.race([serial(() => handle(key, next.at, gap, followed)), stopped]);
        }
      }
      if (failure !== undefined) throw failure;
      return code;
    } finally {
      if (timer !== undefined) clearInterval(timer);
      io.stdin.removeListener("data", onData);
      io.stdin.removeListener("end", onEnd);
      io.stdin.pause();
      Cli.cookedMode(io);
      await client.close();
    }
  }

  /** Turns raw mode off; a terminal that has hung up can throw here, and cleanup must still finish. */
  private static cookedMode(io: CliIo): void {
    try {
      io.stdin.setRawMode?.(false);
    } catch {
      // The terminal is gone, so there is nothing to restore.
    }
  }

  /**
   * Starts reading single keys in raw mode at once, so keys typed early are seen and dropped.
   * `ask` writes the question and resolves with the first key pressed at least REPEAT_MS after it,
   * with no other key in the QUIET_MS before it and none in the REPEAT_MS after it, so a held key
   * never answers; "" when input ends. Ctrl+C stops at once, also while the form loads (`interrupted`).
   */
  private static keyAnswer(io: CliIo): {
    ask: (question: string) => Promise<string>;
    interrupted: Promise<"interrupted">;
    close: () => void;
  } {
    const stdin = io.stdin;
    stdin.setRawMode?.(true);
    let askedAt = Infinity;
    let lastKeyAt = -Infinity;
    let ended = false;
    let answer: ((key: string) => void) | undefined;
    let pending: NodeJS.Timeout | undefined;
    let interrupt: () => void = () => undefined;
    const interrupted = new Promise<"interrupted">((resolve) => {
      interrupt = () => {
        resolve("interrupted");
      };
    });
    const onData = (chunk: string | Buffer): void => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      const at = performance.now();
      const gap = at - lastKeyAt;
      lastKeyAt = at;
      // Any key cancels a key still waiting to be confirmed: together they are a held key.
      if (pending !== undefined) {
        clearTimeout(pending);
        pending = undefined;
      }
      if (text.includes("\u0003")) {
        interrupt();
        answer?.("\u0003");
        return;
      }
      const respond = answer;
      if (respond === undefined || at < askedAt + REPEAT_MS || gap < QUIET_MS || text.length !== 1) return;
      pending = setTimeout(() => {
        pending = undefined;
        respond(text);
      }, REPEAT_MS);
    };
    const onEnd = (): void => {
      ended = true;
      answer?.("");
    };
    stdin.on("data", onData);
    stdin.on("end", onEnd);
    stdin.resume();
    return {
      ask: (question) =>
        new Promise((resolve) => {
          io.stdout.write(question);
          askedAt = performance.now();
          answer = resolve;
          if (ended) resolve("");
        }),
      interrupted,
      close: () => {
        if (pending !== undefined) clearTimeout(pending);
        stdin.removeListener("data", onData);
        stdin.removeListener("end", onEnd);
        stdin.pause();
        Cli.cookedMode(io);
      },
    };
  }

  private static async stillWaiting(
    client: CliClient,
    session: string,
    status: "needs-approval" | "blocked",
    summary: string,
  ): Promise<boolean> {
    const list = await client.owner.pending();
    return list.some(
      (item) => item.session === session && item.status === status && item.summary === summary,
    );
  }

  private static printResult(io: CliIo, json: boolean, result: Result): number {
    if (json) io.stdout.write(`${Text.json(result)}\n`);
    else io.stdout.write(Text.plain(`session ${result.session} ${result.status}\n${result.text}\n`));
    return Cli.exitFor(result.status);
  }

  private static printList<T>(io: CliIo, json: boolean, list: T[], line: (item: T) => string): number {
    if (json) io.stdout.write(`${Text.json(list)}\n`);
    else if (list.length === 0) io.stdout.write("None.\n");
    else io.stdout.write(Text.plain(`${list.map(line).join("\n")}\n`));
    return 0;
  }

  private static printVoid(io: CliIo, json: boolean, text: string): number {
    if (json) io.stdout.write("null\n");
    else io.stdout.write(`${text}\n`);
    return 0;
  }

  private static exitFor(status: SessionStatus): number {
    if (status === "ready" || status === "finished") return 0;
    if (status === "failed") return 1;
    return 3;
  }

  private static interactive(io: CliIo): boolean {
    return io.stdin.isTTY === true && io.stdout.isTTY === true;
  }

  private static isCommand(value: string): value is Command {
    return (COMMANDS as readonly string[]).includes(value);
  }

  private static need(value: string | undefined, message: string): string {
    if (value === undefined || value === "") throw new UsageError(message);
    return value;
  }

  private static actions(text: string): Action[] {
    let value: unknown;
    try {
      value = JSON.parse(text) as unknown;
    } catch {
      throw new UsageError("Pass a JSON list of actions.");
    }
    if (!Array.isArray(value) || value.length === 0) throw new UsageError("Pass a JSON list of actions.");
    const actions: Action[] = [];
    for (const item of value) {
      if (!Cli.isAction(item)) throw new UsageError("Each action needs a kind.");
      actions.push(item);
    }
    return actions;
  }

  private static isAction(value: unknown): value is Action {
    return typeof value === "object" && value !== null && "kind" in value && typeof value.kind === "string";
  }

  private static params(text: string): Record<string, ParamValue> {
    let value: unknown;
    try {
      value = JSON.parse(text) as unknown;
    } catch {
      throw new UsageError("Pass a JSON object of recipe parameters.");
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new UsageError("Pass a JSON object of recipe parameters.");
    }
    const params: Record<string, ParamValue> = {};
    for (const [name, item] of Object.entries(value)) {
      if (!Cli.isParam(item))
        throw new UsageError("Each parameter must be a string, a list of strings, or a boolean.");
      params[name] = item;
    }
    return params;
  }

  private static isParam(value: unknown): value is ParamValue {
    return (
      typeof value === "string" ||
      typeof value === "boolean" ||
      (Array.isArray(value) && value.every((item) => typeof item === "string"))
    );
  }

  private static async readParamsFile(path: string): Promise<string> {
    try {
      return await readFile(path, "utf8");
    } catch {
      throw new UsageError("Cannot read the params file. Check the path and try again.");
    }
  }

  private static paramNames(item: Pick<Recipe, "params">): string {
    const names = Object.keys(item.params);
    return names.length === 0 ? "" : ` ${names.join(",")}`;
  }

  private static async readAll(stream: NodeJS.ReadableStream): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk));
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  private static async readOneLine(stream: NodeJS.ReadableStream): Promise<string> {
    const reader = createInterface({ input: stream });
    try {
      for await (const line of reader) return line;
      return "";
    } finally {
      reader.close();
    }
  }
}

/** Terminal-safe page text. */
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- sanitizer grouped as a static helper
export class Text {
  /** JSON that decodes to the same value, with DEL and C1 controls escaped so no terminal acts on them. */
  static json(value: unknown): string {
    return JSON.stringify(value).replace(
      /[\u007f-\u009f]/g,
      (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
  }

  static plain(text: string): string {
    let result = "";
    let index = 0;
    while (index < text.length) {
      const code = text.charCodeAt(index);
      if (code === 27) {
        index = Text.skipEscape(text, index);
        continue;
      }
      const bidi = (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069);
      if (
        !bidi &&
        (code === 9 || code === 10 || (code >= 32 && code !== 127 && (code < 127 || code > 159)))
      ) {
        result += text.charAt(index);
      }
      index += 1;
    }
    return result;
  }

  private static skipEscape(text: string, start: number): number {
    if (start + 1 >= text.length) return start + 1;
    const next = text.charCodeAt(start + 1);
    // A lone ESC before a newline or another control drops only the ESC, so lines stay apart.
    if (next < 32) return start + 1;
    if (next === 91) {
      const end = Text.csiEnd(text, start + 2);
      return end === -1 ? start + 2 : end;
    }
    if (next === 93) {
      const end = Text.stringEnd(text, start + 2, true);
      return end === -1 ? start + 2 : end;
    }
    if (next === 80 || next === 88 || next === 94 || next === 95) {
      const end = Text.stringEnd(text, start + 2, false);
      return end === -1 ? start + 2 : end;
    }
    return start + 2;
  }

  /** End of a CSI sequence, or -1 when it never reaches a final byte. */
  private static csiEnd(text: string, start: number): number {
    let index = start;
    while (index < text.length) {
      const code = text.charCodeAt(index);
      if (code >= 64 && code <= 126) return index + 1;
      if (!((code >= 48 && code <= 63) || (code >= 32 && code <= 47))) return -1;
      index += 1;
    }
    return -1;
  }

  /** End of OSC/DCS/SOS/PM/APC on the same line, or -1 when BEL or ESC \ never arrives first. */
  private static stringEnd(text: string, start: number, bel: boolean): number {
    let index = start;
    while (index < text.length) {
      const code = text.charCodeAt(index);
      if (bel && code === 7) return index + 1;
      if (code === 27 && text.charCodeAt(index + 1) === 92) return index + 2;
      // A newline or any other control ends the search, so a string can never swallow later lines.
      if (code < 32) return -1;
      index += 1;
    }
    return -1;
  }
}
