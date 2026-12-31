import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { text } from "node:stream/consumers";
import { setImmediate as flush } from "node:timers/promises";
import {
  Alarm,
  escapeMarkup,
  LIMIT_MS,
  noticeText,
  NOTICE_MAX,
  REPEAT_MS,
  runCommand,
  type Clock,
} from "./alarm.ts";
import { alarmWav, soundFile } from "./sound.ts";

interface Timer {
  at: number;
  ms: number;
  callback: () => void;
}

class FakeClock implements Clock {
  time = 0;
  #timers: Timer[] = [];

  now(): number {
    return this.time;
  }

  every(ms: number, callback: () => void): () => void {
    const timer: Timer = { at: this.time + ms, ms, callback };
    this.#timers.push(timer);
    return () => {
      this.#timers = this.#timers.filter((item) => item !== timer);
    };
  }

  get pending(): number {
    return this.#timers.length;
  }

  async tick(ms: number): Promise<void> {
    const end = this.time + ms;
    for (;;) {
      const next = this.#timers.reduce<Timer | undefined>(
        (soonest, timer) => (soonest === undefined || timer.at < soonest.at ? timer : soonest),
        undefined,
      );
      if (next === undefined || next.at > end) break;
      this.time = next.at;
      next.at += next.ms;
      next.callback();
      await flush();
    }
    this.time = end;
    await flush();
  }
}

interface Call {
  command: string;
  args: readonly string[];
}

function setup(options: { platform?: NodeJS.Platform; works?: (command: string) => boolean } = {}) {
  const clock = new FakeClock();
  const calls: Call[] = [];
  let bells = 0;
  const alarm = new Alarm({
    clock,
    platform: options.platform ?? "linux",
    sound: () => Promise.resolve("/tmp/nibble-test/alarm.wav"),
    run: (command, args) => {
      calls.push({ command, args });
      return Promise.resolve(options.works ? options.works(command) : true);
    },
    bell: () => {
      bells++;
    },
  });
  const plays = (): Call[] => calls.filter((call) => call.args.includes("/tmp/nibble-test/alarm.wav"));
  return { clock, calls, plays, alarm, bells: () => bells };
}

test("the alarm sounds at once, repeats every 10 seconds and stops after 5 minutes", async () => {
  assert.equal(REPEAT_MS, 10_000);
  assert.equal(LIMIT_MS, 5 * 60_000);
  const { clock, plays, alarm } = setup();
  alarm.start("example.test needs you");
  await clock.tick(0);
  assert.equal(plays().length, 1, "sounds at once");
  await clock.tick(REPEAT_MS - 1);
  assert.equal(plays().length, 1, "not before 10 seconds");
  await clock.tick(1);
  assert.equal(plays().length, 2, "again at 10 seconds");
  await clock.tick(LIMIT_MS);
  assert.equal(plays().length, LIMIT_MS / REPEAT_MS, "every 10 seconds for 5 minutes, then silence");
  assert.equal(clock.pending, 0, "no timer is left running");
  await clock.tick(LIMIT_MS);
  assert.equal(plays().length, LIMIT_MS / REPEAT_MS);
});

test("the alarm stops when told", async () => {
  const { clock, plays, alarm } = setup();
  const stop = alarm.start("example.test needs you");
  await clock.tick(0);
  await clock.tick(25_000);
  assert.equal(plays().length, 3);
  stop();
  assert.equal(clock.pending, 0);
  await clock.tick(60_000);
  assert.equal(plays().length, 3);
  stop();
});

test("several blocked sessions share one alarm", async () => {
  const { clock, plays, calls, alarm } = setup();
  const first = alarm.start("first.test needs you");
  await clock.tick(5_000);
  const second = alarm.start("second.test needs you");
  await clock.tick(0);
  assert.equal(plays().length, 1, "a second alert does not start a second sound");
  assert.equal(calls.filter((call) => call.command === "notify-send").length, 2, "each alert notifies");
  await clock.tick(5_000);
  assert.equal(plays().length, 2);
  first();
  await clock.tick(10_000);
  assert.equal(plays().length, 3, "keeps sounding while one session is still blocked");
  second();
  await clock.tick(60_000);
  assert.equal(plays().length, 3);
  assert.equal(clock.pending, 0);
});

test("the second alert keeps the alarm going until its own limit", async () => {
  const { clock, plays, alarm } = setup();
  alarm.start("first.test needs you");
  await clock.tick(0);
  await clock.tick(2 * 60_000);
  alarm.start("second.test needs you");
  await clock.tick(LIMIT_MS);
  assert.equal(clock.pending, 0);
  const total = plays().length;
  assert.ok(total > LIMIT_MS / REPEAT_MS, `${String(total)} plays`);
});

test("players are tried in order and the first that works is kept", async () => {
  const { clock, plays, alarm } = setup({ works: (command) => command === "pw-play" });
  alarm.start("example.test needs you");
  await clock.tick(0);
  await clock.tick(10_000);
  assert.deepEqual(
    plays().map((call) => call.command),
    ["paplay", "pw-play", "pw-play"],
  );
});

test("macOS uses afplay and osascript", async () => {
  const { clock, calls, alarm } = setup({ platform: "darwin" });
  alarm.start("example.test needs you");
  await clock.tick(0);
  assert.deepEqual(
    calls.map((call) => call.command),
    ["osascript", "afplay"],
  );
});

test("a sound still playing is not started again on top of itself", async () => {
  const clock = new FakeClock();
  let started = 0;
  const alarm = new Alarm({
    clock,
    platform: "linux",
    sound: () => Promise.resolve("/tmp/nibble-test/alarm.wav"),
    run: (command) => {
      if (command === "notify-send") return Promise.resolve(true);
      started++;
      return new Promise<boolean>(() => undefined);
    },
    bell: () => undefined,
  });
  alarm.start("example.test needs you");
  await clock.tick(30_000);
  assert.equal(started, 1);
});

test("with no working player the terminal bell rings on standard error", async () => {
  const { clock, bells, alarm } = setup({ works: () => false });
  alarm.start("example.test needs you");
  await clock.tick(0);
  await clock.tick(20_000);
  assert.equal(bells(), 3);
});

test("a message with shell characters is passed through unchanged as one argument", async () => {
  const message = "evil.test $(touch pwned) `id` ; rm -rf ~ | cat & \"quote\" 'single' <in >out \\ *";
  for (const platform of ["linux", "darwin"] as const) {
    const { clock, calls, alarm } = setup({ platform });
    alarm.start(message);
    await clock.tick(0);
    const notice = calls.find((call) => call.command === "notify-send" || call.command === "osascript");
    assert.ok(notice, platform);
    // On Linux the notification server may read markup, so only &, < and > are shown as entities.
    assert.equal(notice.args.at(-1), platform === "darwin" ? message : escapeMarkup(message), platform);
    assert.ok(notice.args.indexOf("--") >= 0, `${platform}: the message can never be read as an option`);
    assert.ok(!notice.args.slice(0, -1).some((arg) => arg.includes("touch")), platform);
  }
});

test("site text cannot put a link or formatting into a Linux notification", async () => {
  const message = 'evil.test <a href="https://evil.test/login">Sign in again</a> <b>now</b> & <img src=x>';
  const { clock, calls, alarm } = setup();
  alarm.start(message);
  await clock.tick(0);
  const notice = calls.find((call) => call.command === "notify-send");
  assert.equal(
    notice?.args.at(-1),
    'evil.test &lt;a href="https://evil.test/login"&gt;Sign in again&lt;/a&gt; &lt;b&gt;now&lt;/b&gt; &amp; &lt;img src=x&gt;',
  );
});

test("notification text has control characters replaced and invisible formatting removed", async () => {
  const message =
    "evil.test\nSecond line\r\u0007\u001b[31mred\u0085 \u202eolleh\u2066x\u2069\u200b\u2028end\u0000";
  const expected = "evil.test Second line [31mred ollehx end";
  assert.equal(noticeText(message), expected);
  for (const platform of ["linux", "darwin"] as const) {
    const { clock, calls, alarm } = setup({ platform });
    alarm.start(message);
    await clock.tick(0);
    const notice = calls.find((call) => call.command === "notify-send" || call.command === "osascript");
    assert.equal(notice?.args.at(-1), expected, platform);
  }
});

test("notification text is cut to a fixed length without splitting a character", async () => {
  assert.equal(noticeText("short.test"), "short.test");
  const exact = "a".repeat(NOTICE_MAX);
  assert.equal(noticeText(exact), exact, "text at the limit is kept whole");
  const long = `${"\u{1F600}".repeat(NOTICE_MAX)}tail`;
  const cut = noticeText(long);
  const characters = Array.from(cut);
  assert.equal(characters.length, NOTICE_MAX);
  assert.equal(characters.at(-1), "\u2026");
  assert.ok(
    characters.slice(0, -1).every((character) => character === "\u{1F600}"),
    "no half characters",
  );
  const { clock, calls, alarm } = setup();
  alarm.start("<".repeat(NOTICE_MAX * 5));
  await clock.tick(0);
  const notice = calls.find((call) => call.command === "notify-send");
  // Cut first, then escaped, so an entity is never split.
  assert.equal(notice?.args.at(-1), `${"&lt;".repeat(NOTICE_MAX - 1)}\u2026`);
});

test("a message that is not text shows nothing from it", () => {
  assert.equal(noticeText(undefined), "");
  assert.equal(noticeText({ toString: () => "evil.test" }), "");
});

test("a player that stops working rings the bell, and players are looked for again", async () => {
  let paplayWorks = true;
  const { clock, plays, bells, alarm } = setup({
    works: (command) => command === "notify-send" || (command === "paplay" && paplayWorks),
  });
  alarm.start("example.test needs you");
  await clock.tick(0);
  paplayWorks = false;
  await clock.tick(10_000);
  assert.equal(bells(), 1, "the bell rings while the device is busy");
  paplayWorks = true;
  await clock.tick(10_000);
  assert.deepEqual(
    plays().map((call) => call.command),
    ["paplay", "paplay", "paplay"],
  );
  assert.equal(bells(), 1, "the sound is back");
});

test("commands run without a shell, so shell characters run nothing", async () => {
  const directory = await mkdtemp(join(tmpdir(), "nibble-handoff-"));
  try {
    const out = join(directory, "argv.json");
    const message = `x $(touch ${join(directory, "pwned1")}) \`touch ${join(directory, "pwned2")}\`; touch ${join(directory, "pwned3")}`;
    const script = "require('node:fs').writeFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)))";
    assert.equal(await runCommand(process.execPath, ["-e", script, out, message]), true);
    assert.deepEqual(JSON.parse(await readFile(out, "utf8")), [message]);
    assert.deepEqual((await readdir(directory)).sort(), ["argv.json"], "nothing else was created");
    assert.equal(await runCommand(join(directory, "missing-player"), []), false);
    assert.equal(await runCommand(process.execPath, ["-e", "process.exit(3)"]), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("the project's own sound is a short WAV file", async () => {
  const wav = alarmWav();
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  const rate = wav.readUInt32LE(24);
  const seconds = wav.readUInt32LE(40) / 2 / rate;
  assert.ok(seconds > 0.3 && seconds < 1, `${String(seconds)} s`);
  const file = await soundFile()();
  try {
    assert.deepEqual(await readFile(file), wav);
  } finally {
    await rm(join(file, ".."), { recursive: true, force: true });
  }
});

test("nothing is written to standard output, and the bell goes to standard error", async () => {
  // A child process, because the test runner itself reports on standard output.
  const script = `
    import { systemAlarm } from ${JSON.stringify(new URL("./alarm.ts", import.meta.url).href)};
    const stop = systemAlarm().start("example.test needs you $(echo pwned)");
    await new Promise((resolve) => setTimeout(resolve, 1500));
    stop();
  `;
  const empty = await mkdtemp(join(tmpdir(), "nibble-nopath-"));
  try {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      // No player or notifier can be found, so the bell is the only sound. The sound file goes in TMPDIR.
      env: { PATH: empty, TMPDIR: empty },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const [stdout, stderr, code] = await Promise.all([
      text(child.stdout),
      text(child.stderr),
      new Promise((resolve) => child.once("exit", resolve)),
    ]);
    assert.equal(code, 0, stderr);
    assert.equal(stdout, "");
    assert.ok(stderr.includes("\u0007"), "the terminal bell rang on standard error");
  } finally {
    await rm(empty, { recursive: true, force: true });
  }
});

test("the handoff module has no way to write to standard output", async () => {
  const directory = new URL("./", import.meta.url);
  for (const name of await readdir(directory)) {
    if (!name.endsWith(".ts") || name.endsWith(".test.ts")) continue;
    const source = await readFile(new URL(name, directory), "utf8");
    assert.doesNotMatch(source, /console\.|process\.stdout|stdio: "inherit"|stdio: \["inherit"/, name);
  }
});
