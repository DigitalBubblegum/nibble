import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright";
import type { Action, BrowserPool, BrowserSession, ElementKey, PageState } from "../contracts.ts";
import { createRecipes } from "../recipes/index.ts";
import { Alarm } from "./alarm.ts";
import { HandoffService } from "./handoff.ts";

const first: ElementKey = { role: "textbox", label: "First name", nth: 0, frames: [] };
const last: ElementKey = { role: "textbox", label: "Last name", nth: 0, frames: [] };

/** A session with only what take-over uses. Its address can change, as after a redirect. */
function fakeSession(address: { url: string }, performed: Action[]): BrowserSession {
  const state: PageState = {
    documentId: "d1",
    url: address.url,
    title: "Apply",
    content: "",
    elements: [
      { ref: "e1", key: first },
      { ref: "e2", key: last },
    ],
    messages: [],
  };
  const context = { route: () => Promise.resolve(), unroute: () => Promise.resolve() };
  const page = { url: () => address.url, context: () => context } as unknown as Page;
  return {
    page,
    state: () => state,
    refresh: () => Promise.resolve(state),
    perform: (action) => {
      performed.push(action);
      // The first fill sends the window to another site.
      address.url = "https://elsewhere.test/login";
      return Promise.resolve(state);
    },
    options: () => Promise.resolve([]),
    exportLogin: () => Promise.resolve({}),
    close: () => Promise.resolve(),
  };
}

test("refilling stops at once if the window moves to another site during the refill", async () => {
  const directory = await mkdtemp(join(tmpdir(), "nibble-handoff-"));
  try {
    const performed: Action[] = [];
    const original = fakeSession({ url: "https://jobs.example.test/apply" }, []);
    const browser: BrowserPool = {
      open: (options) => Promise.resolve(fakeSession({ url: options.url }, performed)),
      close: () => Promise.resolve(),
    };
    const alarm = new Alarm({
      clock: { now: () => 0, every: () => () => undefined },
      platform: "linux",
      sound: () => Promise.resolve("/nonexistent/alarm.wav"),
      run: () => Promise.resolve(true),
      bell: () => undefined,
    });
    const handoff = new HandoffService(browser, createRecipes(directory), alarm);
    const { refill } = await handoff.takeOver(original, [
      { action: { kind: "fill", ref: "e1", value: "Ada" }, target: first },
      { action: { kind: "fill", ref: "e2", value: "secret-last-name" }, target: last },
    ]);
    assert.equal(performed.length, 1, "nothing is typed after the window left the site");
    assert.ok(!refill.ok);
    assert.equal(refill.step, 2);
    assert.match(refill.reason, /different site/);
    assert.doesNotMatch(refill.reason, /secret-last-name/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("nothing is refilled when the window cannot be kept from sending the form", async () => {
  const directory = await mkdtemp(join(tmpdir(), "nibble-handoff-"));
  try {
    const performed: Action[] = [];
    const original = fakeSession({ url: "https://jobs.example.test/apply" }, []);
    const browser: BrowserPool = {
      open: (options) => {
        const session = fakeSession({ url: options.url }, performed);
        const failing = {
          url: () => options.url,
          context: () => ({ route: () => Promise.reject(new Error("closed")) }),
        } as unknown as Page;
        return Promise.resolve({ ...session, page: failing });
      },
      close: () => Promise.resolve(),
    };
    const alarm = new Alarm({
      clock: { now: () => 0, every: () => () => undefined },
      platform: "linux",
      sound: () => Promise.resolve("/nonexistent/alarm.wav"),
      run: () => Promise.resolve(true),
      bell: () => undefined,
    });
    const handoff = new HandoffService(browser, createRecipes(directory), alarm);
    const { refill } = await handoff.takeOver(original, [
      { action: { kind: "fill", ref: "e1", value: "Ada" }, target: first },
    ]);
    assert.deepEqual(performed, [], "no field was typed");
    assert.ok(!refill.ok);
    assert.equal(refill.step, 1);
    assert.match(refill.reason, /could not be kept from sending/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
