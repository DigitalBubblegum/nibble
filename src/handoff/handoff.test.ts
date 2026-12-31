import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type {
  Action,
  BrowserPool,
  BrowserSession,
  Egress,
  PageState,
  PerformedStep,
  Recipes,
  Verdict,
} from "../contracts.ts";
import { startBrowser } from "../browser/index.ts";
import { startEgress } from "../egress/index.ts";
import { createRecipes } from "../recipes/index.ts";
import { pages, startFixtureServer, type FixtureServer } from "../../test/support/fixture-server.ts";
import { Alarm } from "./alarm.ts";
import { DETECT_MS } from "./detect.ts";
import { FROZEN_PAGE, HandoffService, REOPEN_LIMIT } from "./handoff.ts";
import { createHandoff } from "./index.ts";

let server: FixtureServer;
/** A second site, for redirects away from the blocked page. */
let otherServer: FixtureServer;
let egress: Egress;
let pool: BrowserPool;
let files: string;
let resume: string;
let recipes: Pick<Recipes, "refill">;
/** Every open request, so a test can see that a visible window was asked for. */
const opened: { url: string; visible?: boolean; hasLogin: boolean }[] = [];

/**
 * CI has no display, so the visible window is stood in for by a headless one.
 * The request itself is recorded and checked.
 */
let headlessForVisible: BrowserPool;

function checkUrl(): Verdict {
  return { effect: "allow", class: "navigate", reason: "Test rules allow every fixture." };
}

before(async () => {
  [server, otherServer] = await Promise.all([startFixtureServer(), startFixtureServer()]);
  egress = await startEgress({ denyDomains: [], allowPrivateHosts: [server.host, otherServer.host] });
  pool = await startBrowser(egress, checkUrl);
  headlessForVisible = {
    open: (options) => {
      opened.push({
        url: options.url,
        ...(options.visible === undefined ? {} : { visible: options.visible }),
        hasLogin: options.login !== undefined,
      });
      return pool.open({ ...options, visible: false });
    },
    close: () => pool.close(),
  };
  files = await mkdtemp(join(tmpdir(), "nibble-handoff-"));
  resume = join(files, "resume.pdf");
  await writeFile(resume, "%PDF-1.4 fake resume\n");
  recipes = createRecipes(join(files, "recipes"));
});

after(async () => {
  await pool.close();
  await Promise.all([
    egress.close(),
    server.close(),
    otherServer.close(),
    rm(files, { recursive: true, force: true }),
  ]);
});

beforeEach(() => {
  opened.length = 0;
  server.submissions.length = 0;
  otherServer.submissions.length = 0;
});

/** A handoff whose alarm can never make a sound in a test. */
function quietAlarm(): Alarm {
  return new Alarm({
    clock: { now: () => 0, every: () => () => undefined },
    platform: "linux",
    sound: () => Promise.resolve("/nonexistent/alarm.wav"),
    run: () => Promise.resolve(true),
    bell: () => undefined,
  });
}

function quietHandoff(browser: BrowserPool = headlessForVisible): HandoffService {
  return new HandoffService(browser, recipes, quietAlarm());
}

async function withSession(url: string, use: (session: BrowserSession) => Promise<void>): Promise<void> {
  const session = await pool.open({ url });
  try {
    await use(session);
  } finally {
    await session.close();
  }
}

function element(state: PageState, label: string, role?: string) {
  const found = state.elements.find(
    (item) => item.key.label === label && (role === undefined || item.key.role === role),
  );
  assert.ok(found, `no element "${label}" in ${state.elements.map((item) => item.key.label).join(", ")}`);
  return found;
}

/** Performs an action and remembers it with its element key, as the engine does. */
async function perform(session: BrowserSession, steps: PerformedStep[], action: Action): Promise<PageState> {
  const target =
    "ref" in action ? session.state().elements.find((item) => item.ref === action.ref)?.key : undefined;
  const state = await session.perform(action);
  steps.push(target === undefined ? { action } : { action, target });
  return state;
}

async function formValues(session: BrowserSession): Promise<Record<string, string[]>> {
  return session.page.evaluate(() => {
    const form = document.querySelector("form");
    const values: Record<string, string[]> = {};
    if (!form) return values;
    for (const [name, value] of new FormData(form)) {
      (values[name] ??= []).push(typeof value === "string" ? value : value.name);
    }
    return values;
  });
}

const expectedBlocks: Partial<Record<(typeof pages)[number], string>> = {
  "blocked-captcha": "captcha",
  "blocked-login": "login",
  "blocked-bot-wall": "bot-wall",
};

test("each blocked fixture is detected and no other fixture triggers detection", async () => {
  const handoff = quietHandoff();
  for (const name of pages) {
    await withSession(server.url(name), async (session) => {
      assert.equal(await handoff.detect(session), expectedBlocks[name] ?? null, name);
    });
  }
});

test("a form with a password field among many other fields is not a login wall", async () => {
  await withSession(server.url("simple-form"), async (session) => {
    assert.ok(session.state().elements.some((item) => item.inputType === "password"));
    assert.equal(await quietHandoff().detect(session), null);
  });
});

test("the invisible CAPTCHA on job-form is not a block", async () => {
  await withSession(server.url("job-form"), async (session) => {
    assert.ok(session.page.frames().some((frame) => frame.url().includes("size=invisible")));
    assert.equal(await quietHandoff().detect(session), null);
  });
});

/** Adds a frame to the page and waits for it to load. */
async function addFrame(session: BrowserSession, src: string, style: string): Promise<void> {
  await session.page.evaluate(
    ([source, css]) =>
      new Promise<void>((resolve) => {
        const frame = document.createElement("iframe");
        frame.setAttribute("style", css ?? "");
        frame.addEventListener("load", () => {
          resolve();
        });
        frame.src = source ?? "";
        document.body.append(frame);
      }),
    [src, style],
  );
}

test("a visible invisible-reCAPTCHA badge is not a block, but a visible checkbox frame is", async () => {
  const handoff = quietHandoff();
  await withSession(server.url("article"), async (session) => {
    await addFrame(
      session,
      `${server.origin}/recaptcha/api2/anchor?size=invisible`,
      "width: 256px; height: 60px",
    );
    assert.equal(await handoff.detect(session), null, "the badge of an invisible CAPTCHA challenges nobody");
    await addFrame(
      session,
      `${server.origin}/recaptcha/api2/anchor?size=normal`,
      "width: 304px; height: 78px",
    );
    assert.equal(await handoff.detect(session), "captcha");
  });
});

test("a shown Turnstile widget is a block until it is passed, and a hidden one never is", async () => {
  const handoff = quietHandoff();
  await withSession(server.url("article"), async (session) => {
    // Stands in for Cloudflare, so the test never reaches the internet.
    await session.page.route("https://challenges.cloudflare.com/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: "<p>Mock widget</p>" }),
    );
    const widget =
      "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv0/0/test/normal/auto/";
    await session.page.evaluate(() => {
      const answer = document.createElement("input");
      answer.type = "hidden";
      answer.name = "cf-turnstile-response";
      document.body.append(answer);
    });
    await addFrame(session, widget, "width: 0; height: 0; border: 0");
    assert.equal(await handoff.detect(session), null, "an invisible widget challenges nobody");

    await addFrame(session, widget, "width: 300px; height: 65px");
    assert.equal(await handoff.detect(session), "captcha");

    await session.page.evaluate(() => {
      for (const answer of document.querySelectorAll('input[name="cf-turnstile-response"]')) {
        if (answer instanceof HTMLInputElement) answer.value = "passed";
      }
    });
    assert.equal(await handoff.detect(session), null, "a passed widget is not a block");
  });
});

test("a Turnstile-looking frame from another host is not a block", async () => {
  await withSession(server.url("article"), async (session) => {
    await addFrame(
      session,
      `${server.origin}/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/`,
      "width: 300px; height: 65px",
    );
    assert.equal(await quietHandoff().detect(session), null);
  });
});

test("detection gives up and reports no block when the page never gives control back", async () => {
  const handoff = quietHandoff();
  const session = await pool.open({ url: server.url("simple-form") });
  try {
    await session.page.evaluate(() => {
      setTimeout(() => {
        for (;;) {
          // A hostile page that never yields.
        }
      }, 0);
    });
    const started = Date.now();
    assert.equal(await handoff.detect(session), null);
    const elapsed = Date.now() - started;
    assert.ok(elapsed < DETECT_MS + 2_000, `took ${String(elapsed)} ms`);
  } finally {
    await Promise.race([session.close(), delay(5_000)]);
  }
});

test("taking over job-form restores every field and makes no submission", async () => {
  const handoff = quietHandoff();
  await withSession(server.url("job-form"), async (session) => {
    const steps: PerformedStep[] = [];
    let state = session.state();
    state = await perform(session, steps, {
      kind: "fill",
      ref: element(state, "First name").ref,
      value: "Ada",
    });
    state = await perform(session, steps, {
      kind: "fill",
      ref: element(state, "Last name").ref,
      value: "Example",
    });
    state = await perform(session, steps, {
      kind: "press",
      ref: element(state, "Last name").ref,
      key: "Tab",
    });
    state = await perform(session, steps, {
      kind: "fill",
      ref: element(state, "Email").ref,
      value: "ada@example.test",
    });
    state = await perform(session, steps, {
      kind: "upload",
      ref: element(state, "Resume").ref,
      path: resume,
    });
    state = await perform(session, steps, {
      kind: "select",
      ref: element(state, "Country").ref,
      values: ["Canada"],
    });
    state = await perform(session, steps, {
      kind: "select",
      ref: element(state, "Province", "select").ref,
      values: ["Ontario"],
    });
    state = await perform(session, steps, {
      kind: "select",
      ref: element(state, "School").ref,
      values: ["Example University"],
    });
    state = await perform(session, steps, {
      kind: "select",
      ref: element(state, "Do you need visa sponsorship?").ref,
      values: ["No"],
    });
    state = await perform(session, steps, {
      kind: "fill",
      ref: element(state, "Why do you want to work here?").ref,
      value: "Tides",
    });
    state = await perform(session, steps, {
      kind: "fill",
      ref: element(state, "Salary expectation").ref,
      value: "100",
    });
    const filled = await formValues(session);

    // Irreversible steps held in memory but never performed here: refilling must leave them out.
    const submit = element(state, "Submit application");
    steps.push({ action: { kind: "click", ref: submit.ref }, target: submit.key });
    const salary = element(state, "Salary expectation");
    steps.push({ action: { kind: "press", ref: salary.ref, key: "Enter" }, target: salary.key });
    steps.push({ action: { kind: "goto", url: `${server.origin}/submit/job-form` } });

    const { visible, refill } = await handoff.takeOver(session, steps);
    try {
      assert.deepEqual(refill, { ok: true });
      assert.deepEqual(opened, [{ url: server.url("job-form"), visible: true, hasLogin: true }]);
      assert.equal(visible.state().url, server.url("job-form"), "still on the form");
      assert.deepEqual(await formValues(visible), filled, "every field is restored");
      assert.deepEqual(filled["resume"], ["resume.pdf"]);
      assert.deepEqual(filled["province"], ["Ontario"]);
      await delay(500);
      assert.deepEqual(server.submissions, [], "nothing was submitted");
    } finally {
      await visible.close();
    }
  });
});

test("a page that sends its form when a field changes cannot send it while fields are refilled", async () => {
  // The reopened page's own scripts send the form on every change, now and a moment later.
  const sendsOnChange: BrowserPool = {
    open: async (options) => {
      const session = await headlessForVisible.open(options);
      await session.page.evaluate(() => {
        const form = document.querySelector("form");
        if (!form) return;
        // Saved before refilling starts, as a page could.
        const send = HTMLFormElement.prototype.submit.bind(form);
        const sendNow = (): void => {
          send();
        };
        const post = (): void => {
          void fetch(form.action, { method: "POST", body: new FormData(form) }).catch(() => undefined);
        };
        for (const field of form.querySelectorAll("input")) {
          field.addEventListener("input", sendNow);
          field.addEventListener("change", () => {
            post();
            setTimeout(sendNow, 200);
          });
        }
      });
      return session;
    },
    close: () => headlessForVisible.close(),
  };
  const handoff = quietHandoff(sendsOnChange);
  await withSession(server.url("simple-form"), async (session) => {
    const steps: PerformedStep[] = [];
    let state = session.state();
    state = await perform(session, steps, {
      kind: "fill",
      ref: element(state, "Full name").ref,
      value: "Ada",
    });
    await perform(session, steps, {
      kind: "fill",
      ref: element(state, "Email").ref,
      value: "ada@example.test",
    });
    server.submissions.length = 0;

    const { visible, refill } = await handoff.takeOver(session, steps);
    try {
      assert.deepEqual(refill, { ok: true });
      await delay(700);
      assert.deepEqual(server.submissions, [], "nothing was sent while refilling");
      assert.equal(visible.page.url(), server.url("simple-form"), "still on the filled form");
      const values = await formValues(visible);
      assert.deepEqual(values["name"], ["Ada"]);
      assert.deepEqual(values["email"], ["ada@example.test"]);

      // Once refilling is over the page can post again and the person can send the form.
      const posted = await visible.page.evaluate(async () => {
        const response = await fetch("/submit/after-refill", { method: "POST", body: new FormData() });
        return response.status;
      });
      assert.equal(posted, 200, "the hold is released after refilling");
      server.submissions.length = 0;
      await visible.page.evaluate(() => {
        document.querySelector("form")?.requestSubmit();
      });
      await visible.page.waitForURL(/\/submit\/simple-form$/);
      assert.equal(server.submissions.length, 1);
    } finally {
      await visible.close();
    }
  });
});

test("taking over keeps the login state", async () => {
  const handoff = quietHandoff();
  await withSession(server.url("simple-form"), async (session) => {
    await session.page.context().addCookies([{ name: "nibble_test", value: "kept", url: server.origin }]);
    const { visible } = await handoff.takeOver(session, []);
    try {
      const cookies = await visible.page.context().cookies(server.origin);
      assert.ok(cookies.some((cookie) => cookie.name === "nibble_test" && cookie.value === "kept"));
    } finally {
      await visible.close();
    }
  });
});

test("taking over a page that never gives control back ends in time instead of hanging", async () => {
  const limitMs = 2_000;
  const handoff = new HandoffService(headlessForVisible, recipes, quietAlarm(), limitMs);
  const session = await pool.open({ url: server.url("simple-form") });
  try {
    await session.page.evaluate(() => {
      localStorage.setItem("nibble_test", "kept");
      setTimeout(() => {
        for (;;) {
          // A hostile page that never yields.
        }
      }, 0);
    });
    const started = Date.now();
    const outcome = await handoff.takeOver(session, []).then(
      (result) => ({ result }),
      (error: unknown) => ({ error }),
    );
    const elapsed = Date.now() - started;
    assert.ok(elapsed < limitMs + 3_000, `took ${String(elapsed)} ms`);
    if ("result" in outcome) {
      // The browser copied the login without waiting on the page: the window opened normally.
      await outcome.result.visible.close();
    } else {
      assert.ok(outcome.error instanceof Error);
      assert.equal(outcome.error.message, FROZEN_PAGE);
    }
  } finally {
    await Promise.race([session.close(), delay(5_000)]);
  }
});

test("a failed refill leaves the window open, names the step and states the known limit", async () => {
  const handoff = quietHandoff();
  await withSession(server.url("job-form"), async (session) => {
    const steps: PerformedStep[] = [];
    const state = session.state();
    const first = element(state, "First name");
    steps.push({ action: { kind: "goto", url: server.url("job-form") } });
    await perform(session, steps, { kind: "fill", ref: first.ref, value: "Ada" });
    steps.push({
      action: { kind: "fill", ref: "e999", value: "secret-typed-value" },
      target: { role: "textbox", label: "No such field", nth: 0, frames: [] },
    });
    steps.push({ action: { kind: "fill", ref: first.ref, value: "Later" }, target: first.key });

    const { visible, refill } = await handoff.takeOver(session, steps);
    try {
      assert.equal(refill.ok, false);
      assert.ok(!refill.ok);
      assert.equal(refill.step, 3, "the step number in the caller's own list");
      assert.match(refill.reason, /^Step 3 failed\./);
      assert.ok(refill.reason.includes(REOPEN_LIMIT));
      assert.doesNotMatch(refill.reason, /secret-typed-value/);
      const values = await formValues(visible);
      assert.deepEqual(values["first_name"], ["Ada"], "stopped where it failed, with earlier steps done");
      assert.equal(visible.state().url, server.url("job-form"), "the window is still open");
    } finally {
      await visible.close();
    }
  });
});

test("a window that opens on another site gets no typed values or files", async () => {
  // Stands in for a redirect, such as a login bounce, to another site while reopening.
  const redirecting: BrowserPool = {
    open: (options) =>
      pool.open({ ...options, visible: false, url: options.url.replace(server.origin, otherServer.origin) }),
    close: () => pool.close(),
  };
  const handoff = quietHandoff(redirecting);
  await withSession(server.url("job-form"), async (session) => {
    const steps: PerformedStep[] = [];
    let state = session.state();
    steps.push({ action: { kind: "goto", url: server.url("job-form") } });
    state = await perform(session, steps, {
      kind: "fill",
      ref: element(state, "First name").ref,
      value: "Ada",
    });
    state = await perform(session, steps, {
      kind: "fill",
      ref: element(state, "Email").ref,
      value: "ada@example.test",
    });
    await perform(session, steps, { kind: "upload", ref: element(state, "Resume").ref, path: resume });

    const { visible, refill } = await handoff.takeOver(session, steps);
    try {
      assert.ok(visible.page.url().startsWith(otherServer.origin), "the stand-in redirect happened");
      assert.equal(refill.ok, false);
      assert.ok(!refill.ok);
      assert.equal(refill.step, 2, "the first field step in the caller's list");
      assert.match(refill.reason, /different site/);
      assert.doesNotMatch(refill.reason, /ada@example\.test|Ada/);
      const values = await formValues(visible);
      assert.deepEqual(values["first_name"], [""]);
      assert.deepEqual(values["email"], [""]);
      assert.deepEqual(values["resume"], [""], "no file was attached");
      await delay(300);
      assert.deepEqual(otherServer.submissions, []);
      assert.deepEqual(server.submissions, []);
    } finally {
      await visible.close();
    }
  });
});

test("refilling never types a password into the window", async () => {
  const handoff = quietHandoff();
  await withSession(server.url("blocked-login"), async (session) => {
    const state = session.state();
    const email = element(state, "Email");
    const password = element(state, "Password");
    const steps: PerformedStep[] = [
      { action: { kind: "fill", ref: email.ref, value: "ada@example.test" }, target: email.key },
      { action: { kind: "fill", ref: password.ref, value: "not-a-real-password" }, target: password.key },
    ];
    const { visible, refill } = await handoff.takeOver(session, steps);
    try {
      assert.deepEqual(refill, { ok: true });
      const values = await formValues(visible);
      assert.deepEqual(values["email"], ["ada@example.test"]);
      assert.deepEqual(values["password"], [""]);
    } finally {
      await visible.close();
    }
  });
});

test("createHandoff builds a handoff from the contract", () => {
  const handoff = createHandoff(headlessForVisible, recipes);
  assert.equal(typeof handoff.detect, "function");
  assert.equal(typeof handoff.alert, "function");
  assert.equal(typeof handoff.takeOver, "function");
});
