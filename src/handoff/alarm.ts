import { spawn } from "node:child_process";
import { soundFile } from "./sound.ts";

/** Runs a program with an argument list, never through a shell. Resolves true when it exits with 0. */
export type Runner = (command: string, args: readonly string[]) => Promise<boolean>;

export interface Clock {
  now(): number;
  every(ms: number, callback: () => void): () => void;
}

export interface AlarmOptions {
  run: Runner;
  clock: Clock;
  platform: NodeJS.Platform;
  /** Path of the sound to play. */
  sound: () => Promise<string>;
  /** Fallback when no player works. Must not write to standard output. */
  bell: () => void;
}

export const REPEAT_MS = 10_000;
export const LIMIT_MS = 5 * 60_000;
const TITLE = "Nibble needs you";
/** Longest notification text, in characters. Site names are untrusted and can be any length. */
export const NOTICE_MAX = 200;

/** Players in the order they are tried, with the arguments that come before the file. */
const PLAYERS: Partial<Record<NodeJS.Platform, { command: string; args: string[] }[]>> = {
  darwin: [{ command: "afplay", args: [] }],
  linux: [
    { command: "paplay", args: [] },
    { command: "pw-play", args: [] },
    { command: "aplay", args: ["-q"] },
  ],
};

/**
 * One alarm shared by every blocked session. It sounds at once, then every 10 seconds,
 * while at least one alert is still running. Each alert stops when told or after 5 minutes.
 */
export class Alarm {
  readonly #options: AlarmOptions;
  readonly #active = new Map<symbol, number>();
  #cancel: (() => void) | undefined;
  /** Index of the player that worked last. Unknown again after a failure, so a busy device can recover. */
  #player: number | undefined;
  #playing = false;

  constructor(options: AlarmOptions) {
    this.#options = options;
  }

  start(message: string): () => void {
    const text = noticeText(message);
    const id = Symbol("alert");
    this.#active.set(id, this.#options.clock.now() + LIMIT_MS);
    this.#notify(text);
    if (this.#cancel === undefined) {
      this.#cancel = this.#options.clock.every(REPEAT_MS, () => {
        this.#tick();
      });
      this.#ring();
    }
    return () => {
      this.#active.delete(id);
      if (this.#active.size === 0) this.#stopTimer();
    };
  }

  #tick(): void {
    const now = this.#options.clock.now();
    for (const [id, deadline] of this.#active) {
      if (now >= deadline) this.#active.delete(id);
    }
    if (this.#active.size === 0) {
      this.#stopTimer();
      return;
    }
    this.#ring();
  }

  #stopTimer(): void {
    const cancel = this.#cancel;
    this.#cancel = undefined;
    cancel?.();
  }

  #ring(): void {
    // A slow or stuck player is never stacked: the next ring waits for it to end.
    if (this.#playing) return;
    this.#playing = true;
    void this.#play()
      .catch(() => {
        this.#safeBell();
      })
      .finally(() => {
        this.#playing = false;
      });
  }

  async #play(): Promise<void> {
    const players = PLAYERS[this.#options.platform] ?? [];
    if (players.length === 0) {
      this.#safeBell();
      return;
    }
    const file = await this.#options.sound();
    if (this.#player !== undefined) {
      const known = players[this.#player];
      if (known && (await this.#options.run(known.command, [...known.args, file]))) return;
      // It worked before: ring the bell now and look for a player again next time.
      this.#player = undefined;
      this.#safeBell();
      return;
    }
    for (const [index, player] of players.entries()) {
      if (await this.#options.run(player.command, [...player.args, file])) {
        this.#player = index;
        return;
      }
    }
    this.#safeBell();
  }

  #notify(message: string): void {
    const notice =
      this.#options.platform === "darwin"
        ? {
            command: "osascript",
            // The message arrives as a script argument, so AppleScript never parses it.
            args: [
              "-e",
              "on run argv",
              "-e",
              `display notification (item 1 of argv) with title "${TITLE}"`,
              "-e",
              "end run",
              "--",
              message,
            ],
          }
        : {
            command: "notify-send",
            // Notification servers may read the body as markup, so a site's text could show a link.
            args: ["--app-name=Nibble", "--urgency=critical", "--", TITLE, escapeMarkup(message)],
          };
    void this.#options.run(notice.command, notice.args).catch(() => false);
  }

  #safeBell(): void {
    try {
      this.#options.bell();
    } catch {
      // Nothing else can be done; standard output stays untouched.
    }
  }
}

/**
 * Makes untrusted text safe to show as one line: control and line-break characters become
 * spaces, invisible formatting characters are removed, and long text is cut to `NOTICE_MAX`.
 */
export function noticeText(message: unknown): string {
  if (typeof message !== "string") return "";
  const plain = message
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\p{Cf}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  // Count whole characters, so an emoji or other pair is never cut in half.
  const characters = Array.from(plain);
  if (characters.length <= NOTICE_MAX) return plain;
  return `${characters
    .slice(0, NOTICE_MAX - 1)
    .join("")
    .trimEnd()}\u2026`;
}

/** Shows `&`, `<` and `>` as themselves where a notification server reads markup. */
export function escapeMarkup(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export const runCommand: Runner = (command, args) =>
  new Promise((resolve) => {
    try {
      const child = spawn(command, [...args], {
        shell: false,
        stdio: "ignore",
        windowsHide: true,
        timeout: REPEAT_MS - 1_000,
        // A player that ignores SIGTERM must not hold the alarm silent.
        killSignal: "SIGKILL",
      });
      child.once("error", () => {
        resolve(false);
      });
      child.once("exit", (code) => {
        resolve(code === 0);
      });
    } catch {
      resolve(false);
    }
  });

export const systemClock: Clock = {
  now: () => Date.now(),
  every: (ms, callback) => {
    const timer = setInterval(callback, ms);
    timer.unref();
    return () => {
      clearInterval(timer);
    };
  },
};

let shared: Alarm | undefined;

/** The one alarm for this process, so several blocked sessions never sound over each other. */
export function systemAlarm(): Alarm {
  shared ??= new Alarm({
    run: runCommand,
    clock: systemClock,
    platform: process.platform,
    sound: soundFile(),
    bell: () => process.stderr.write("\u0007"),
  });
  return shared;
}
