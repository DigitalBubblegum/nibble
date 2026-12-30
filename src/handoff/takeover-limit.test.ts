import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Page } from "playwright";
import type { BrowserPool, BrowserSession, LoginState, PageState, Recipes } from "../contracts.ts";
import { Alarm } from "./alarm.ts";
import { FROZEN_PAGE, HandoffService } from "./handoff.ts";

const LIMIT_MS = 50;

/** A session with only what take-over uses, whose login comes from `exportLogin`. */
function fakeSession(exportLogin: () => Promise<LoginState>): BrowserSession {
  const state: PageState = {
    documentId: "d1",
    url: "https://jobs.example.test/apply",
    title: "Apply",
    content: "",
    elements: [],
    messages: [],
  };
  const page = { url: () => state.url } as unknown as Page;
  return {
    page,
    state: () => state,
    refresh: () => Promise.resolve(state),
    perform: () => Promise.resolve(state),
    options: () => Promise.resolve([]),
    exportLogin,
    close: () => Promise.resolve(),
  };
}

/** A browser that records every window it is asked to open. */
function recordingBrowser(opened: { url: string; login?: LoginState }[]): BrowserPool {
  return {
    open: (options) => {
      opened.push({ url: options.url, ...(options.login === undefined ? {} : { login: options.login }) });
      return Promise.resolve(fakeSession(() => Promise.resolve({})));
    },
    close: () => Promise.resolve(),
  };
}

const noRefill: Pick<Recipes, "refill"> = { refill: () => Promise.resolve({ ok: true }) };

function quietAlarm(): Alarm {
  return new Alarm({
    clock: { now: () => 0, every: () => () => undefined },
    platform: "linux",
    sound: () => Promise.resolve("/nonexistent/alarm.wav"),
    run: () => Promise.resolve(true),
    bell: () => undefined,
  });
}

test("taking over a frozen page gives up after the time limit, says why and opens no window", async () => {
  const opened: { url: string }[] = [];
  const handoff = new HandoffService(recordingBrowser(opened), noRefill, quietAlarm(), LIMIT_MS);
  const frozen = fakeSession(() => new Promise<LoginState>(() => undefined));
  const started = Date.now();
  await assert.rejects(handoff.takeOver(frozen, []), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, FROZEN_PAGE);
    return true;
  });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < LIMIT_MS + 1_000, `took ${String(elapsed)} ms`);
  assert.equal(opened.length, 0, "no window is opened without the login");
});

test("a login that arrives after the time limit opens no window later", async () => {
  const opened: { url: string }[] = [];
  const handoff = new HandoffService(recordingBrowser(opened), noRefill, quietAlarm(), LIMIT_MS);
  const slow = fakeSession(() => delay(LIMIT_MS * 3, { cookies: [], origins: [] }));
  await assert.rejects(handoff.takeOver(slow, []), { message: FROZEN_PAGE });
  await delay(LIMIT_MS * 4);
  assert.equal(opened.length, 0);
});

test("a login that fails after the time limit causes no unhandled rejection", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown): void => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    const handoff = new HandoffService(recordingBrowser([]), noRefill, quietAlarm(), LIMIT_MS);
    const failing = fakeSession(async () => {
      await delay(LIMIT_MS * 2);
      throw new Error("late failure");
    });
    await assert.rejects(handoff.takeOver(failing, []), { message: FROZEN_PAGE });
    await delay(LIMIT_MS * 4);
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("a login copied in time opens the window with that login", async () => {
  const opened: { url: string; login?: LoginState }[] = [];
  const handoff = new HandoffService(recordingBrowser(opened), noRefill, quietAlarm(), LIMIT_MS);
  const login: LoginState = { cookies: [{ name: "kept" }], origins: [] };
  const { refill } = await handoff.takeOver(
    fakeSession(() => Promise.resolve(login)),
    [],
  );
  assert.deepEqual(refill, { ok: true });
  assert.equal(opened.length, 1);
  assert.deepEqual(opened[0], { url: "https://jobs.example.test/apply", login });
});
