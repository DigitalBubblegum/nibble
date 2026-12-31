import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright";
import type {
  Action,
  BlockKind,
  BrowserPool,
  BrowserSession,
  Egress,
  ElementKey,
  Handoff,
  LoginState,
  PageElement,
  PageState,
  PerformedStep,
  Read,
  ReplayResult,
} from "../contracts.ts";
import { createActionLog, loadPolicy } from "../policy/index.ts";
import { createRecipes } from "../recipes/index.ts";
import { render, renderDiff } from "../snapshot/index.ts";
import { Engine, EngineError, type EngineDeps, type EngineOptions } from "./engine.ts";

// ---------- Fakes: a small web, browser and handoff ----------

interface Submission {
  url: string;
  fields: Record<string, string>;
}

interface FieldSpec {
  name: string;
  role: string;
  label: string;
  inputType?: string;
}

const FORM: FieldSpec[] = [
  { name: "name", role: "text", label: "Name" },
  { name: "email", role: "text", label: "Email" },
  { name: "submit", role: "button", label: "Submit application", inputType: "submit" },
];
const WIZARD: FieldSpec[] = [
  { name: "name", role: "text", label: "Name" },
  { name: "next", role: "button", label: "Next" },
];
const STEP_TWO: FieldSpec[] = [{ name: "city", role: "text", label: "City" }];
const RELABEL: FieldSpec[] = [
  { name: "rename", role: "button", label: "Rename", inputType: "button" },
  { name: "name", role: "text", label: "Name" },
];

/** Pages by path: /form, /wizard, /step2, /blocked, /received. */
function fieldsOf(path: string): FieldSpec[] {
  if (path === "/form") return FORM;
  if (path === "/wizard") return WIZARD;
  if (path === "/step2") return STEP_TWO;
  if (path === "/relabel") return RELABEL;
  return [];
}

/** A value typed into the fake page that makes the next action throw, echoing the value as a careless browser might. */
const FAILING_VALUE = "please-fail";

class FakeWeb {
  readonly submissions: Submission[] = [];
  readonly opened: { url: string; visible: boolean; login: boolean }[] = [];
  readonly sessions: FakeSession[] = [];
  documents = 0;
}

class FakeSession implements BrowserSession {
  readonly #web: FakeWeb;
  readonly #refs = new Map<string, string>();
  #url = "";
  #documentId = "";
  #values = new Map<string, string>();
  #renamed = false;
  #state: PageState | undefined;
  closed = false;

  constructor(web: FakeWeb, url: string) {
    this.#web = web;
    web.sessions.push(this);
    this.#load(url);
    this.#capture();
  }

  get page(): Page {
    const url = (): string => this.#url;
    return { url } as unknown as Page;
  }

  state(): PageState {
    if (this.#state === undefined) throw new Error("not captured");
    return this.#state;
  }

  refresh(): Promise<PageState> {
    return Promise.resolve(this.#capture());
  }

  /** Changes a field as the page itself might, without an action. */
  change(label: string, value: string): void {
    const spec = fieldsOf(new URL(this.#url).pathname).find((item) => item.label === label);
    if (spec) this.#values.set(spec.name, value);
  }

  perform(action: Action): Promise<PageState> {
    if (action.kind === "goto") {
      this.#load(action.url);
      return Promise.resolve(this.#capture());
    }
    const spec = this.#spec(action.ref);
    if (spec === undefined) return Promise.reject(new Error(`No element ${action.ref}. Look again.`));
    switch (action.kind) {
      case "fill":
        if (action.value === FAILING_VALUE) {
          return Promise.reject(new Error(`Could not type "${action.value}" into ${action.ref}.`));
        }
        this.#values.set(spec.name, action.value);
        break;
      case "select":
        this.#values.set(spec.name, action.values.join(","));
        break;
      case "check":
        this.#values.set(spec.name, String(action.checked));
        break;
      case "upload":
        this.#values.set(spec.name, action.path);
        break;
      case "click":
        if (spec.name === "submit") this.#submit();
        if (spec.name === "next") this.#load(new URL("/step2", this.#url).href);
        if (spec.name === "rename") this.#renamed = true;
        break;
      case "press":
        if (action.key === "Enter" && spec.role === "text") this.#submit();
        break;
    }
    return Promise.resolve(this.#capture());
  }

  options(): Promise<string[]> {
    return Promise.resolve(["One", "Two"]);
  }

  exportLogin(): Promise<LoginState> {
    return Promise.resolve({ cookies: [], origins: [] });
  }

  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }

  #submit(): void {
    const fields: Record<string, string> = {};
    for (const [name, value] of this.#values) fields[name] = value;
    this.#web.submissions.push({ url: this.#url, fields });
    this.#load(new URL("/received", this.#url).href);
  }

  #load(url: string): void {
    this.#url = url;
    this.#web.documents += 1;
    this.#documentId = `doc${String(this.#web.documents)}`;
    this.#values = new Map();
    this.#renamed = false;
  }

  #spec(ref: string): FieldSpec | undefined {
    return fieldsOf(new URL(this.#url).pathname).find((item) => this.#refOf(item) === ref);
  }

  #refOf(spec: FieldSpec): string {
    const id = `${new URL(this.#url).pathname}|${spec.name}`;
    let ref = this.#refs.get(id);
    if (ref === undefined) {
      ref = `e${String(this.#refs.size + 1)}`;
      this.#refs.set(id, ref);
    }
    return ref;
  }

  #capture(): PageState {
    const path = new URL(this.#url).pathname;
    const elements: PageElement[] = fieldsOf(path).map((spec) => {
      const label = this.#renamed && spec.name === "name" ? "Full name" : spec.label;
      const key: ElementKey = { role: spec.role, label, nth: 0, frames: [] };
      const value = this.#values.get(spec.name);
      return {
        ref: this.#refOf(spec),
        key,
        ...(spec.inputType === undefined ? {} : { inputType: spec.inputType }),
        ...(value === undefined || spec.role === "button" ? {} : { value }),
      };
    });
    this.#state = {
      documentId: this.#documentId,
      url: this.#url,
      title: path === "/received" ? "Received" : `Page ${path}`,
      content: path === "/blocked" ? "Prove you are human." : "",
      elements,
      messages: [],
    };
    return this.#state;
  }
}

class FakePool implements BrowserPool {
  readonly #web: FakeWeb;

  constructor(web: FakeWeb) {
    this.#web = web;
  }

  open(options: { url: string; visible?: boolean; login?: LoginState }): Promise<BrowserSession> {
    this.#web.opened.push({
      url: options.url,
      visible: options.visible === true,
      login: options.login !== undefined,
    });
    return Promise.resolve(new FakeSession(this.#web, options.url));
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

class FakeHandoff implements Handoff {
  readonly #web: FakeWeb;
  readonly alerts: string[] = [];
  stops = 0;
  readonly takeOvers: PerformedStep[][] = [];
  /** When set, the next refill stops with this reason. */
  refillReason: string | undefined;

  constructor(web: FakeWeb) {
    this.#web = web;
  }

  detect(session: BrowserSession): Promise<BlockKind | null> {
    return Promise.resolve(new URL(session.page.url()).pathname === "/blocked" ? "captcha" : null);
  }

  alert(message: string): () => void {
    this.alerts.push(message);
    return () => {
      this.stops += 1;
    };
  }

  takeOver(
    session: BrowserSession,
    steps: PerformedStep[],
  ): Promise<{ visible: BrowserSession; refill: ReplayResult }> {
    this.takeOvers.push(steps);
    const refill: ReplayResult =
      this.refillReason === undefined ? { ok: true } : { ok: false, step: 1, reason: this.refillReason };
    return Promise.resolve({ visible: new FakeSession(this.#web, session.page.url()), refill });
  }
}

/** Reads /article without a browser; everything else needs the browser. */
const fakeRead: Read = (url) => {
  if (["/article", "/blocked"].includes(new URL(url).pathname)) {
    return Promise.resolve({ ok: true, tier: "http", url, title: "Article", content: "Some text." });
  }
  return Promise.resolve({ ok: false, reason: "Needs a browser." });
};

// ---------- Tests ----------

const MARKER = "MARKER-7f3a9c";

interface Setup {
  engine: Engine;
  web: FakeWeb;
  handoff: FakeHandoff;
  dir: string;
  logFile: string;
  recipesDir: string;
  clock: { now: number };
}

const site = "http://shop.test";
const other = "http://other.test";
/** Same host as `site`, but another site: a different port, and a different scheme. */
const otherPort = "http://shop.test:8080";
const otherScheme = "https://shop.test";

async function setup(rules: Record<string, unknown> = {}, options: EngineOptions = {}): Promise<Setup> {
  const dir = await mkdtemp(join(tmpdir(), "nibble-engine-"));
  const securityFile = join(dir, "security.json");
  await writeFile(
    securityFile,
    JSON.stringify({
      approval: "final",
      actions: {},
      allowDomains: "any",
      denyDomains: [],
      allowPrivateHosts: [],
      uploadRoots: [dir],
      dryRun: false,
      ...rules,
    }),
  );
  const web = new FakeWeb();
  const handoff = new FakeHandoff(web);
  const logFile = join(dir, "actions.jsonl");
  const recipesDir = join(dir, "recipes");
  const clock = { now: 1_000_000 };
  const policy = loadPolicy(securityFile);
  const deps: EngineDeps = {
    policy: () => policy,
    log: createActionLog(logFile),
    egress: () => Promise.resolve({} as Egress),
    read: (url) =>
      fakeRead(url, undefined as unknown as Egress, () => ({
        effect: "allow",
        class: "navigate",
        reason: "",
      })),
    browser: new FakePool(web),
    handoff,
    vault: { load: () => Promise.resolve({ cookies: [], origins: [] }), save: () => Promise.resolve() },
    recipes: createRecipes(recipesDir),
    render,
    renderDiff,
    close: () => Promise.resolve(),
  };
  const engine = new Engine(deps, { now: () => clock.now, ...options });
  return { engine, web, handoff, dir, logFile, recipesDir, clock };
}

async function cleanup(setupResult: Setup): Promise<void> {
  await setupResult.engine.close();
  await rm(setupResult.dir, { recursive: true, force: true });
}

/** Finds a ref in a rendered page by its label, as an agent would. */
function refOf(text: string, label: string): string {
  for (const line of text.split("\n")) {
    const match = /^(?:\+ )?(e\d+) \S+ "([^"]*)"/.exec(line);
    if (match?.[2] === label && match[1] !== undefined) return match[1];
  }
  assert.fail(`no element "${label}" in:\n${text}`);
}

async function openForm(s: Setup, url = `${site}/form`): Promise<{ id: string; text: string }> {
  const opened = await s.engine.open({ url, mode: "act" });
  assert.equal(opened.status, "ready");
  return { id: opened.session, text: opened.text };
}

function fills(text: string, name = "Ada", email = "ada@example.test"): Action[] {
  return [
    { kind: "fill", ref: refOf(text, "Name"), value: name },
    { kind: "fill", ref: refOf(text, "Email"), value: email },
  ];
}

function submit(text: string): Action {
  return { kind: "click", ref: refOf(text, "Submit application") };
}

test("job form: one call fills the form and holds at submit; approving submits the data", async () => {
  const s = await setup();
  try {
    const { id, text } = await openForm(s);
    const held = await s.engine.act({ session: id, actions: [...fills(text), submit(text)] });
    assert.equal(held.status, "needs-approval");
    assert.match(held.text, /Ran 2 of 3 actions\./);
    assert.match(held.text, /click e3 "Submit application" on shop\.test/);
    assert.equal(s.web.submissions.length, 0);
    assert.deepEqual(await s.engine.pending(), [
      { session: id, status: "needs-approval", summary: 'click e3 "Submit application" on shop.test' },
    ]);
    assert.equal(s.handoff.alerts.length, 1);
    assert.doesNotMatch(s.handoff.alerts[0] ?? "", /http/);

    const approved = await s.engine.decide({ session: id, approve: true });
    assert.equal(approved.status, "ready");
    assert.match(approved.text, /# Received/);
    assert.deepEqual(s.web.submissions, [
      { url: `${site}/form`, fields: { name: "Ada", email: "ada@example.test" } },
    ]);
    assert.equal(s.handoff.stops, 1);
    assert.deepEqual(await s.engine.pending(), []);
  } finally {
    await cleanup(s);
  }
});

test("denying leaves the form unsubmitted", async () => {
  const s = await setup();
  try {
    const { id, text } = await openForm(s);
    await s.engine.act({ session: id, actions: [...fills(text), submit(text)] });
    const denied = await s.engine.decide({ session: id, approve: false });
    assert.equal(denied.status, "ready");
    assert.match(denied.text, /^session .+ · ready\nDenied\. Nothing ran/);
    assert.equal(s.web.submissions.length, 0);
    await assert.rejects(s.engine.decide({ session: id, approve: true }), /not waiting for approval/);
    assert.equal(s.web.submissions.length, 0);
  } finally {
    await cleanup(s);
  }
});

test("everything: filling in one call needs one approval and submitting another", async () => {
  const s = await setup({ approval: "everything" });
  try {
    const opened = await s.engine.open({ url: `${site}/form`, mode: "act" });
    // Opening is a navigation, which `everything` also asks about.
    assert.equal(opened.status, "needs-approval");
    const shown = await s.engine.decide({ session: opened.session, approve: true });
    assert.equal(shown.status, "ready");
    const id = shown.session;
    let approvals = 0;

    const first = await s.engine.act({ session: id, actions: [...fills(shown.text), submit(shown.text)] });
    assert.equal(first.status, "needs-approval");
    assert.match(first.text, /Ran 0 of 3 actions\./);
    assert.match(first.text, /fill e1 "Name", fill e2 "Email" on shop\.test/);
    assert.doesNotMatch(first.text, /Submit application/);
    const filled = await s.engine.decide({ session: id, approve: true });
    approvals += 1;
    assert.equal(filled.status, "ready");
    assert.match(filled.text, /Ran 2 of 2 actions\./);
    assert.equal(s.web.submissions.length, 0);

    const second = await s.engine.act({ session: id, actions: [submit(shown.text)] });
    assert.equal(second.status, "needs-approval");
    await s.engine.decide({ session: id, approve: true });
    approvals += 1;
    assert.equal(approvals, 2);
    assert.equal(s.web.submissions.length, 1);
  } finally {
    await cleanup(s);
  }
});

test("an irreversible action is always held on its own", async () => {
  const s = await setup({ approval: "everything" });
  try {
    const opened = await s.engine.open({ url: `${site}/form`, mode: "act" });
    const { text, session: id } = await s.engine.decide({ session: opened.session, approve: true });
    const [name, email] = fills(text);
    assert.ok(name && email);
    const held = await s.engine.act({ session: id, actions: [submit(text), name, email] });
    assert.match(
      held.text,
      /Waiting for the owner to approve: click e3 "Submit application" on shop\.test\. The 2 actions after these will not run; send them again once the owner decides\./,
    );
  } finally {
    await cleanup(s);
  }
});

test("yolo: the form submits with no approval", async () => {
  const s = await setup({ approval: "yolo" });
  try {
    const { id, text } = await openForm(s);
    const done = await s.engine.act({ session: id, actions: [...fills(text), submit(text)] });
    assert.equal(done.status, "ready");
    assert.match(done.text, /Ran 3 of 3 actions\./);
    assert.equal(s.web.submissions.length, 1);
    assert.equal(s.handoff.alerts.length, 0);
  } finally {
    await cleanup(s);
  }
});

test("a page changed after the request requires a new approval", async () => {
  const s = await setup();
  try {
    const { id, text } = await openForm(s);
    await s.engine.act({ session: id, actions: [...fills(text), submit(text)] });
    const page = s.web.sessions.at(-1);
    assert.ok(page);
    page.change("Email", "someone-else@example.test");

    const again = await s.engine.decide({ session: id, approve: true });
    assert.equal(again.status, "needs-approval");
    assert.match(again.text, /The page changed after the request, so nothing ran/);
    assert.equal(s.web.submissions.length, 0);
    assert.equal(s.handoff.alerts.length, 2);

    await s.engine.decide({ session: id, approve: true });
    assert.equal(s.web.submissions.length, 1);
    assert.equal(s.web.submissions[0]?.fields["email"], "someone-else@example.test");
  } finally {
    await cleanup(s);
  }
});

test("an approved list asks again when a later target changed", async () => {
  const s = await setup({ approval: "everything" });
  try {
    const opened = await s.engine.open({ url: `${site}/wizard`, mode: "act" });
    const { text, session: id } = await s.engine.decide({ session: opened.session, approve: true });
    const next: Action = { kind: "click", ref: refOf(text, "Next") };
    const fill: Action = { kind: "fill", ref: refOf(text, "Name"), value: "Ada" };
    // Both ask; Next is an ordinary click, so they are held together.
    const held = await s.engine.act({ session: id, actions: [next, fill] });
    assert.match(held.text, /click e2 "Next", fill e1 "Name"/);
    const result = await s.engine.decide({ session: id, approve: true });
    // After Next the Name field is gone: policy, checked against the new page, refuses the fill.
    assert.match(result.text, /Ran 1 of 2 actions\./);
    assert.match(result.text, /was denied: The target is not on the current page/);
  } finally {
    await cleanup(s);
  }
});

test("an approved list asks again when a later target's key changed but it is still on the page", async () => {
  const s = await setup({ approval: "everything" });
  try {
    const opened = await s.engine.open({ url: `${site}/relabel`, mode: "act" });
    const { text, session: id } = await s.engine.decide({ session: opened.session, approve: true });
    const held = await s.engine.act({
      session: id,
      actions: [
        { kind: "click", ref: refOf(text, "Rename") },
        { kind: "fill", ref: refOf(text, "Name"), value: "Ada" },
      ],
    });
    assert.match(held.text, /click e1 "Rename", fill e2 "Name"/);
    const result = await s.engine.decide({ session: id, approve: true });
    assert.equal(result.status, "needs-approval");
    assert.match(result.text, /Ran 1 of 2 actions\./);
    assert.match(result.text, /The page changed, so the owner must approve again: fill e2 "Full name"/);
    const page = s.web.sessions.at(-1);
    assert.equal(page?.state().elements.find((item) => item.ref === "e2")?.value, undefined);
  } finally {
    await cleanup(s);
  }
});

test("a session waiting for approval accepts no other actions until it is decided", async () => {
  const s = await setup();
  try {
    const { id, text } = await openForm(s);
    await s.engine.act({ session: id, actions: [submit(text)] });
    await assert.rejects(
      s.engine.act({ session: id, actions: fills(text) }),
      /is waiting for the owner to approve: click e3 "Submit application"/,
    );
    assert.equal(
      s.web.sessions
        .at(-1)
        ?.state()
        .elements.find((item) => item.ref === "e1")?.value,
      undefined,
    );
    await s.engine.decide({ session: id, approve: false });
    const after = await s.engine.act({ session: id, actions: fills(text) });
    assert.equal(after.status, "ready");
  } finally {
    await cleanup(s);
  }
});

test("an act on a read page that turns out to be blocked parks the session", async () => {
  const s = await setup();
  try {
    const read = await s.engine.open({ url: `${site}/blocked`, mode: "read" });
    assert.equal(read.status, "ready");
    const moved = await s.engine.act({ session: read.session, actions: [{ kind: "click", ref: "e1" }] });
    assert.equal(moved.status, "blocked");
    assert.match(moved.text, /No actions ran\. This session is parked/);
  } finally {
    await cleanup(s);
  }
});

test("policy is checked against the latest page before each action, not once for the list", async () => {
  const s = await setup();
  try {
    const { id, text } = await openForm(s, `${site}/wizard`);
    const result = await s.engine.act({
      session: id,
      actions: [
        { kind: "click", ref: refOf(text, "Next") },
        { kind: "fill", ref: refOf(text, "Name"), value: "Ada" },
      ],
    });
    assert.match(result.text, /Ran 1 of 2 actions\./);
    assert.match(result.text, /Action 2 \(fill e1\) was denied: The target is not on the current page/);
  } finally {
    await cleanup(s);
  }
});

test("while one session is parked, another completes", async () => {
  const s = await setup({ approval: "yolo" });
  try {
    const parked = await s.engine.open({ url: `${site}/blocked`, mode: "act" });
    assert.equal(parked.status, "blocked");
    assert.match(parked.text, /This session is parked: a CAPTCHA on shop\.test needs the owner/);
    assert.equal(s.handoff.alerts.length, 1);
    assert.match(s.handoff.alerts[0] ?? "", /a CAPTCHA on shop\.test/);
    await assert.rejects(
      s.engine.act({ session: parked.session, actions: [{ kind: "goto", url: `${site}/form` }] }),
      /parked/,
    );

    const { id, text } = await openForm(s);
    const done = await s.engine.act({ session: id, actions: [...fills(text), submit(text)] });
    assert.equal(done.status, "ready");
    assert.equal(s.web.submissions.length, 1);
    assert.deepEqual(await s.engine.sessions(), [
      { session: parked.session, status: "blocked" },
      { session: id, status: "ready" },
    ]);
  } finally {
    await cleanup(s);
  }
});

test("a block after an action parks the session and returns at once", async () => {
  const s = await setup();
  try {
    const { id } = await openForm(s);
    const result = await s.engine.act({
      session: id,
      actions: [
        { kind: "goto", url: `${site}/blocked` },
        { kind: "goto", url: `${site}/form` },
      ],
    });
    assert.equal(result.status, "blocked");
    assert.match(result.text, /Ran 1 of 2 actions\./);
    assert.deepEqual(await s.engine.pending(), [
      { session: id, status: "blocked", summary: "a CAPTCHA on shop.test" },
    ]);
  } finally {
    await cleanup(s);
  }
});

test("take-over gets only the steps from the blocked page's site", async () => {
  const s = await setup();
  try {
    const opened = await s.engine.open({ url: `${other}/form`, mode: "act" });
    const id = opened.session;
    const otherFill = fills(opened.text, "Other site name", "other@example.test");
    await s.engine.act({ session: id, actions: [...otherFill, { kind: "goto", url: `${otherPort}/form` }] });
    const portPage = await s.engine.look({ session: id });
    await s.engine.act({
      session: id,
      actions: [
        ...fills(portPage.text, "Port name", "port@example.test"),
        { kind: "goto", url: `${otherScheme}/form` },
      ],
    });
    const schemePage = await s.engine.look({ session: id });
    await s.engine.act({
      session: id,
      actions: [
        ...fills(schemePage.text, "Scheme name", "scheme@example.test"),
        { kind: "goto", url: `${site}/form` },
      ],
    });
    const here = await s.engine.look({ session: id });
    const blocked = await s.engine.act({
      session: id,
      actions: [
        { kind: "fill", ref: refOf(here.text, "Name"), value: "Ada" },
        { kind: "goto", url: `${site}/blocked` },
      ],
    });
    assert.equal(blocked.status, "blocked");

    await s.engine.takeOver({ session: id });
    assert.equal(s.handoff.stops, 1);
    const [given] = s.handoff.takeOvers;
    assert.ok(given);
    const passed = JSON.stringify(given);
    assert.doesNotMatch(passed, /Other site name|other@example\.test|other\.test/);
    assert.doesNotMatch(passed, /Port name|port@example\.test|Scheme name|scheme@example\.test/);
    assert.deepEqual(
      given.map((step) => step.action.kind),
      ["fill", "goto"],
    );
    assert.match(passed, /"value":"Ada"/);

    const resumed = await s.engine.resume({ session: id });
    assert.equal(resumed.status, "ready");
    assert.match(resumed.text, /reopened in a new window/);
    // The agent hears it too, once.
    const look = await s.engine.look({ session: id });
    assert.match(look.text, /reopened in a new window/);
    const lookAgain = await s.engine.look({ session: id });
    assert.doesNotMatch(lookAgain.text, /reopened in a new window/);

    const finished = await s.engine.finish({ session: id, success: true });
    assert.match(finished.text, /No recipe was saved, because the owner took over/);
    assert.deepEqual(await s.engine.recipes(), []);
  } finally {
    await cleanup(s);
  }
});

test("open in read mode uses the reader; an act on it opens the browser and returns refs", async () => {
  const s = await setup();
  try {
    const read = await s.engine.open({ url: `${site}/article`, mode: "read" });
    assert.match(read.text, /· http/);
    assert.equal(s.web.opened.length, 0);
    const moved = await s.engine.act({ session: read.session, actions: [{ kind: "click", ref: "e1" }] });
    assert.match(moved.text, /No actions ran\./);
    assert.match(moved.text, /· browser/);
    assert.equal(s.web.opened.length, 1);

    const fallback = await s.engine.open({ url: `${site}/form`, mode: "read" });
    assert.match(fallback.text, /· browser/);
    const withProfile = await s.engine.open({ url: `${site}/article`, mode: "read", profile: "work" });
    assert.match(withProfile.text, /· browser/);
    assert.equal(s.web.opened.at(-1)?.login, true);
  } finally {
    await cleanup(s);
  }
});

test("look returns the page, a later part or one element's options", async () => {
  const s = await setup();
  try {
    const { id, text } = await openForm(s);
    const page = await s.engine.look({ session: id });
    assert.match(page.text, /# Page \/form/);
    const options = await s.engine.look({ session: id, ref: refOf(text, "Name") });
    assert.match(options.text, /- One\n- Two/);
  } finally {
    await cleanup(s);
  }
});

test("a denied URL is refused before anything opens", async () => {
  const s = await setup({ denyDomains: ["shop.test"] });
  try {
    await assert.rejects(s.engine.open({ url: `${site}/form`, mode: "act" }), /Cannot open this URL/);
    assert.equal(s.web.opened.length, 0);
    assert.deepEqual(await s.engine.sessions(), []);
  } finally {
    await cleanup(s);
  }
});

test("five sessions may be open at once, and the limit can be changed", async () => {
  const s = await setup();
  try {
    for (let index = 0; index < 5; index += 1) await openForm(s);
    await assert.rejects(openForm(s), /5 sessions are already open/);
  } finally {
    await cleanup(s);
  }
  const small = await setup({}, { maxSessions: 1 });
  try {
    await openForm(small);
    await assert.rejects(openForm(small), /1 sessions are already open/);
  } finally {
    await cleanup(small);
  }
});

test("idle sessions close after 30 minutes; parked ones, blocked or waiting for approval, last 24 hours", async () => {
  const s = await setup();
  try {
    const idle = await openForm(s);
    const parked = await s.engine.open({ url: `${site}/blocked`, mode: "act" });
    const waiting = await openForm(s);
    await s.engine.act({ session: waiting.id, actions: [submit(waiting.text)] });
    s.clock.now += 30 * 60_000;
    await s.engine.sweep();
    const left = await s.engine.sessions();
    assert.deepEqual(left, [
      { session: parked.session, status: "blocked" },
      { session: waiting.id, status: "needs-approval" },
    ]);
    await assert.rejects(s.engine.look({ session: idle.id }), /is not open/);
    assert.equal(s.engine.openSessions, 2);
    // One millisecond before 24 hours since they were last used, both are still open.
    s.clock.now += 24 * 60 * 60_000 - 30 * 60_000 - 1;
    await s.engine.sweep();
    assert.deepEqual(await s.engine.sessions(), [
      { session: parked.session, status: "blocked" },
      { session: waiting.id, status: "needs-approval" },
    ]);
    s.clock.now += 1;
    await s.engine.sweep();
    assert.deepEqual(await s.engine.sessions(), []);
    assert.ok(s.handoff.stops >= 1);
  } finally {
    await cleanup(s);
  }
});

test("operations on one session run one at a time, and sessions are independent", async () => {
  const s = await setup({ approval: "yolo" });
  try {
    const a = await openForm(s);
    const b = await openForm(s);
    const order: string[] = [];
    await Promise.all([
      s.engine.act({ session: a.id, actions: fills(a.text) }).then(() => order.push("a-fill")),
      s.engine.act({ session: a.id, actions: [submit(a.text)] }).then(() => order.push("a-submit")),
      s.engine
        .act({ session: b.id, actions: [...fills(b.text, "Bea"), submit(b.text)] })
        .then(() => order.push("b")),
    ]);
    assert.ok(order.indexOf("a-fill") < order.indexOf("a-submit"));
    assert.deepEqual(s.web.submissions.map((item) => item.fields["name"]).sort(), ["Ada", "Bea"]);
  } finally {
    await cleanup(s);
  }
});

test("a finished run replays with different values and submits after approval", async () => {
  const s = await setup();
  try {
    const { id, text } = await openForm(s);
    await s.engine.act({ session: id, actions: [...fills(text), submit(text)] });
    await s.engine.decide({ session: id, approve: true });
    const finished = await s.engine.finish({ session: id, success: true, recipe: "apply" });
    assert.match(finished.text, /Saved recipe apply with parameters name, email/);
    assert.equal(finished.status, "finished");

    const replay = await s.engine.replay({
      recipe: "apply",
      params: { name: "Bea", email: "bea@example.test" },
    });
    assert.equal(replay.status, "needs-approval");
    assert.match(replay.text, /click e3 "Submit application" on shop\.test/);
    await assert.rejects(
      s.engine.act({ session: replay.session, actions: [submit(text)] }),
      /replay is running/,
    );
    assert.equal(s.web.submissions.length, 1);

    const outcome = await s.engine.decide({ session: replay.session, approve: true });
    assert.equal(outcome.status, "ready");
    assert.match(outcome.text, /The replay finished\./);
    assert.deepEqual(s.web.submissions[1], {
      url: `${site}/form`,
      fields: { name: "Bea", email: "bea@example.test" },
    });
    // A replayed run is not saved again as a new recipe.
    await s.engine.finish({ session: replay.session, success: true });
    assert.deepEqual(
      (await s.engine.recipes()).map((item) => item.name),
      ["apply"],
    );
  } finally {
    await cleanup(s);
  }
});

test("denying a replay step stops the replay", async () => {
  const s = await setup();
  try {
    const { id, text } = await openForm(s);
    await s.engine.act({ session: id, actions: [...fills(text), submit(text)] });
    await s.engine.decide({ session: id, approve: true });
    await s.engine.finish({ session: id, success: true, recipe: "apply" });
    const replay = await s.engine.replay({
      recipe: "apply",
      params: { name: "Bea", email: "bea@example.test" },
    });
    const outcome = await s.engine.decide({ session: replay.session, approve: false });
    assert.equal(outcome.status, "ready");
    assert.match(outcome.text, /Denied\. The replay stopped at step 3\./);
    assert.equal(s.web.submissions.length, 1);
  } finally {
    await cleanup(s);
  }
});

test("dryRun never submits, by click, Enter or replay", async () => {
  const s = await setup({ approval: "yolo" });
  try {
    const { id, text } = await openForm(s);
    await s.engine.act({ session: id, actions: fills(text) });
    await s.engine.finish({ session: id, success: true, recipe: "apply" });
    const recipe = JSON.parse(await readFile(join(s.recipesDir, "apply.json"), "utf8")) as {
      steps: unknown[];
    };
    // Add the submit click to the saved recipe, as a run that submitted would have.
    recipe.steps.push({
      kind: "click",
      target: { role: "button", label: "Submit application", nth: 0, frames: [] },
    });
    await writeFile(join(s.recipesDir, "apply.json"), JSON.stringify(recipe));
  } finally {
    await s.engine.close();
  }
  const dry = await setup({ approval: "yolo", dryRun: true });
  try {
    await mkdir(dry.recipesDir, { recursive: true });
    await writeFile(join(dry.recipesDir, "apply.json"), await readFile(join(s.recipesDir, "apply.json")));
    const { id, text } = await openForm(dry);
    const clicked = await dry.engine.act({ session: id, actions: [...fills(text), submit(text)] });
    assert.match(clicked.text, /was denied: dryRun denies irreversible actions/);
    const pressed = await dry.engine.act({
      session: id,
      actions: [{ kind: "press", ref: refOf(text, "Email"), key: "Enter" }],
    });
    assert.match(pressed.text, /was denied: dryRun denies irreversible actions/);
    const replayed = await dry.engine.replay({
      recipe: "apply",
      params: { name: "Bea", email: "bea@example.test" },
    });
    assert.equal(replayed.status, "failed");
    assert.match(replayed.text, /The replay stopped\. Step 3 failed/);
    assert.equal(dry.web.submissions.length, 0);
  } finally {
    await cleanup(dry);
    await rm(s.dir, { recursive: true, force: true });
  }
});

test("no marker value appears in the log, the recipe or any error", async () => {
  const s = await setup();
  const errors: string[] = [];
  const collect = async (work: Promise<unknown>): Promise<void> => {
    try {
      const result = await work;
      if (
        typeof result === "object" &&
        result !== null &&
        "text" in result &&
        typeof result.text === "string"
      ) {
        // Only messages count here: a snapshot may show a field's current value.
        errors.push(
          result.text
            .split("\n")
            .filter((line) => !/^[~+]? ?e\d+ /.test(line))
            .join("\n"),
        );
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  };
  try {
    const { id, text } = await openForm(s);
    const [name, email] = [refOf(text, "Name"), refOf(text, "Email")];
    await collect(s.engine.act({ session: id, actions: [{ kind: "fill", ref: name, value: MARKER }] }));
    // A browser error that quotes the value it was given must not pass the value on.
    await collect(
      s.engine.act({
        session: id,
        actions: [
          { kind: "fill", ref: email, value: `${MARKER}@example.test` },
          { kind: "fill", ref: email, value: FAILING_VALUE },
        ],
      }),
    );
    await collect(s.engine.act({ session: id, actions: [{ kind: "fill", ref: "e99", value: MARKER }] }));
    await collect(
      s.engine.act({
        session: id,
        actions: [{ kind: "upload", ref: name, path: `/elsewhere/${MARKER}.pdf` }],
      }),
    );
    await collect(s.engine.act({ session: id, actions: [submit(text)] }));
    await collect(s.engine.decide({ session: id, approve: true }));
    await collect(s.engine.finish({ session: id, success: true, recipe: "marker" }));
    await collect(s.engine.replay({ recipe: "marker", params: { name: MARKER } }));
    await collect(s.engine.look({ session: MARKER }));

    assert.ok(errors.length >= 8);
    for (const message of errors) assert.doesNotMatch(message, new RegExp(MARKER), message);
    assert.ok(errors.some((message) => message.includes("••••")));
    const log = await readFile(s.logFile, "utf8");
    assert.match(log, /"event":"action"/);
    assert.doesNotMatch(log, new RegExp(MARKER));
    const recipe = await readFile(join(s.recipesDir, "marker.json"), "utf8");
    assert.doesNotMatch(recipe, new RegExp(MARKER));
  } finally {
    await cleanup(s);
  }
});

test("finish with success saves nothing when no action ran, and always closes the session", async () => {
  const s = await setup();
  try {
    const { id } = await openForm(s);
    const finished = await s.engine.finish({ session: id, success: true });
    assert.equal(finished.text, `session ${id} · finished\nClosed the session.`);
    assert.equal(s.web.sessions.at(-1)?.closed, true);
    await assert.rejects(s.engine.look({ session: id }), /is not open/);
  } finally {
    await cleanup(s);
  }
});

test("a generated recipe name comes from the page address", async () => {
  const s = await setup({ approval: "yolo" });
  try {
    const { id, text } = await openForm(s);
    await s.engine.act({ session: id, actions: fills(text) });
    const finished = await s.engine.finish({ session: id, success: true });
    assert.match(finished.text, /Saved recipe shop-test-form /);
  } finally {
    await cleanup(s);
  }
});

test("login opens a visible window and loginDone saves the login and closes it", async () => {
  const s = await setup();
  const saved: string[] = [];
  try {
    const engine = new Engine({
      policy: () => loadPolicy(join(s.dir, "security.json")),
      log: createActionLog(s.logFile),
      egress: () => Promise.reject(new Error("unused")),
      read: () => Promise.resolve({ ok: false, reason: "unused" }),
      browser: new FakePool(s.web),
      handoff: s.handoff,
      vault: {
        load: () => Promise.reject(new Error("unused")),
        save: (profile) => {
          saved.push(profile);
          return Promise.resolve();
        },
      },
      recipes: createRecipes(s.recipesDir),
      render,
      renderDiff,
      close: () => Promise.resolve(),
    });
    await engine.login({ profile: "work", url: `${site}/login` });
    assert.equal(s.web.opened.at(-1)?.visible, true);
    await engine.loginDone({ profile: "work" });
    assert.deepEqual(saved, ["work"]);
    assert.equal(s.web.sessions.at(-1)?.closed, true);
    await assert.rejects(engine.login({ profile: "Bad Name", url: `${site}/login` }), /profile name/);
    await engine.close();
  } finally {
    await cleanup(s);
  }
});

test("a stopped refill's own reopened-page note is said once", async () => {
  const s = await setup();
  try {
    const blocked = await s.engine.open({ url: `${site}/blocked`, mode: "act" });
    s.handoff.refillReason =
      "Step 1 failed. The page was reopened in a new window, so anything the site kept on its server may need doing again.";
    await s.engine.takeOver({ session: blocked.session });
    const resumed = await s.engine.resume({ session: blocked.session });
    assert.equal(resumed.text.match(/reopened in a new window/g)?.length, 1);
    assert.match(resumed.text, /Step 1 failed/);
  } finally {
    await cleanup(s);
  }
});

test("resume without a take-over checks the page again and stays parked if still blocked", async () => {
  const s = await setup();
  try {
    const blocked = await s.engine.open({ url: `${site}/blocked`, mode: "act" });
    const alerts = s.handoff.alerts.length;
    const resumed = await s.engine.resume({ session: blocked.session });
    assert.equal(resumed.status, "blocked");
    assert.match(resumed.text, /This session is parked/);
    assert.equal(s.handoff.alerts.length, alerts + 1);
  } finally {
    await cleanup(s);
  }
});

test("finish logs and closes the session even when saving the recipe fails", async () => {
  const s = await setup({ approval: "yolo" });
  try {
    const engine = new Engine({
      policy: () => loadPolicy(join(s.dir, "security.json")),
      log: createActionLog(s.logFile),
      egress: () => Promise.resolve({} as Egress),
      read: () => Promise.resolve({ ok: false, reason: "unused" }),
      browser: new FakePool(s.web),
      handoff: s.handoff,
      vault: { load: () => Promise.reject(new Error("unused")), save: () => Promise.resolve() },
      recipes: {
        ...createRecipes(s.recipesDir),
        save: () => Promise.reject(new Error(`Disk full while writing ${MARKER}.`)),
      },
      render,
      renderDiff,
      close: () => Promise.resolve(),
    });
    const opened = await engine.open({ url: `${site}/form`, mode: "act" });
    await engine.act({ session: opened.session, actions: fills(opened.text, MARKER) });
    await assert.rejects(engine.finish({ session: opened.session, success: true }), (error: Error) => {
      assert.doesNotMatch(error.message, new RegExp(MARKER));
      return /Disk full/.test(error.message);
    });
    assert.match(await readFile(s.logFile, "utf8"), /"event":"finish"/);
    assert.equal(s.web.sessions.at(-1)?.closed, true);
    await assert.rejects(engine.look({ session: opened.session }), /is not open/);
    await engine.close();
  } finally {
    await cleanup(s);
  }
});

function firstLine(text: string): string {
  return text.split("\n")[0] ?? "";
}

function assertHeader(result: { session: string; status: string; text: string }): void {
  assert.equal(firstLine(result.text), `session ${result.session} · ${result.status}`);
  assert.equal(result.text.split("\n").filter((line) => line.startsWith("session ")).length, 1);
}

test("open, act, held and finish results each carry the session header with the right status", async () => {
  const s = await setup();
  try {
    const opened = await s.engine.open({ url: `${site}/form`, mode: "act" });
    assert.equal(opened.status, "ready");
    assertHeader(opened);

    const acted = await s.engine.act({ session: opened.session, actions: fills(opened.text) });
    assert.equal(acted.status, "ready");
    assertHeader(acted);

    const held = await s.engine.act({ session: opened.session, actions: [submit(opened.text)] });
    assert.equal(held.status, "needs-approval");
    assertHeader(held);

    const finished = await s.engine.finish({ session: opened.session, success: false });
    assert.equal(finished.status, "finished");
    assertHeader(finished);
  } finally {
    await cleanup(s);
  }
});

test("a blocked or parked session shows its status in the header", async () => {
  const s = await setup();
  try {
    const blocked = await s.engine.open({ url: `${site}/blocked`, mode: "act" });
    assert.equal(blocked.status, "blocked");
    assertHeader(blocked);

    const { id, text } = await openForm(s);
    const held = await s.engine.act({ session: id, actions: [submit(text)] });
    assert.equal(held.status, "needs-approval");
    assertHeader(held);
    const looked = await s.engine.look({ session: id });
    assert.equal(looked.status, "needs-approval");
    assertHeader(looked);
  } finally {
    await cleanup(s);
  }
});

test("errors keep the header when a session exists", async () => {
  const s = await setup();
  try {
    const { id, text } = await openForm(s);
    await s.engine.act({ session: id, actions: [submit(text)] });
    await assert.rejects(s.engine.act({ session: id, actions: fills(text) }), (error: Error) => {
      assert.equal(firstLine(error.message), `session ${id} · needs-approval`);
      assert.match(error.message, /waiting for the owner to approve/);
      return true;
    });
    await s.engine.decide({ session: id, approve: false });

    const blocked = await s.engine.open({ url: `${site}/blocked`, mode: "act" });
    await assert.rejects(
      s.engine.act({ session: blocked.session, actions: [{ kind: "goto", url: `${site}/form` }] }),
      (error: Error) => {
        assert.equal(firstLine(error.message), `session ${blocked.session} · blocked`);
        assert.match(error.message, /parked/);
        return true;
      },
    );

    const { id: readyId } = await openForm(s);
    await assert.rejects(s.engine.act({ session: readyId, actions: [] }), (error: Error) => {
      assert.equal(firstLine(error.message), `session ${readyId} · ready`);
      assert.match(error.message, /Pass a list of one or more actions/);
      return true;
    });
    await assert.rejects(
      s.engine.decide({ session: readyId, approve: "yes" as unknown as boolean }),
      (error: Error) => {
        assert.equal(firstLine(error.message), `session ${readyId} · ready`);
        assert.match(error.message, /approve must be true or false/);
        return true;
      },
    );
  } finally {
    await cleanup(s);
  }
});

test("errors with no session leave out the header", async () => {
  const s = await setup({ denyDomains: ["shop.test"] });
  try {
    await assert.rejects(s.engine.open({ url: `${site}/form`, mode: "act" }), (error: Error) => {
      assert.doesNotMatch(error.message, /^session /);
      assert.match(error.message, /Cannot open this URL/);
      return true;
    });
    await assert.rejects(s.engine.look({ session: "sffffff" }), (error: Error) => {
      assert.doesNotMatch(error.message, /^session /);
      assert.match(error.message, /is not open/);
      return true;
    });
  } finally {
    await cleanup(s);
  }
});

test("the header has no typed or secret values", async () => {
  const s = await setup();
  try {
    const opened = await s.engine.open({
      url: `${site}/form?token=${MARKER}`,
      mode: "act",
    });
    assertHeader(opened);
    assert.doesNotMatch(firstLine(opened.text), new RegExp(MARKER));
    assert.doesNotMatch(firstLine(opened.text), /https?:\/\//);
    assert.doesNotMatch(firstLine(opened.text), /\?/);

    const acted = await s.engine.act({
      session: opened.session,
      actions: fills(opened.text, MARKER, `${MARKER}@example.test`),
    });
    assertHeader(acted);
    assert.doesNotMatch(firstLine(acted.text), new RegExp(MARKER));

    const held = await s.engine.act({
      session: opened.session,
      actions: [submit(opened.text)],
    });
    assertHeader(held);
    assert.doesNotMatch(firstLine(held.text), new RegExp(MARKER));

    await assert.rejects(
      s.engine.act({
        session: opened.session,
        actions: [{ kind: "fill", ref: refOf(opened.text, "Name"), value: MARKER }],
      }),
      (error: Error) => {
        assert.equal(firstLine(error.message), `session ${opened.session} · needs-approval`);
        assert.doesNotMatch(firstLine(error.message), new RegExp(MARKER));
        return true;
      },
    );
  } finally {
    await cleanup(s);
  }
});

test("an error after close reports the session's real status, not ready", async () => {
  const s = await setup();
  try {
    const engine = new Engine({
      policy: () => loadPolicy(join(s.dir, "security.json")),
      log: createActionLog(s.logFile),
      egress: () => Promise.resolve({} as Egress),
      read: () => Promise.resolve({ ok: false, reason: "unused" }),
      browser: {
        open: () => Promise.reject(new Error("Browser unavailable.")),
        close: () => Promise.resolve(),
      },
      handoff: s.handoff,
      vault: { load: () => Promise.resolve({ cookies: [], origins: [] }), save: () => Promise.resolve() },
      recipes: createRecipes(s.recipesDir),
      render,
      renderDiff,
      close: () => Promise.resolve(),
    });
    await assert.rejects(engine.open({ url: `${site}/form`, mode: "act" }), (error: Error) => {
      assert.match(firstLine(error.message), /^session s[0-9a-f]{6} · failed$/);
      assert.doesNotMatch(firstLine(error.message), /· ready/);
      assert.match(error.message, /Browser unavailable/);
      return true;
    });
    assert.deepEqual(await engine.sessions(), []);
    await engine.close();
  } finally {
    await cleanup(s);
  }

  const save = await setup({ approval: "yolo" });
  try {
    const engine = new Engine({
      policy: () => loadPolicy(join(save.dir, "security.json")),
      log: createActionLog(save.logFile),
      egress: () => Promise.resolve({} as Egress),
      read: () => Promise.resolve({ ok: false, reason: "unused" }),
      browser: new FakePool(save.web),
      handoff: save.handoff,
      vault: { load: () => Promise.reject(new Error("unused")), save: () => Promise.resolve() },
      recipes: {
        ...createRecipes(save.recipesDir),
        save: () => Promise.reject(new Error("Disk full.")),
      },
      render,
      renderDiff,
      close: () => Promise.resolve(),
    });
    const opened = await engine.open({ url: `${site}/form`, mode: "act" });
    await engine.act({ session: opened.session, actions: fills(opened.text) });
    await assert.rejects(engine.finish({ session: opened.session, success: true }), (error: Error) => {
      assert.equal(firstLine(error.message), `session ${opened.session} · finished`);
      assert.doesNotMatch(firstLine(error.message), /· ready/);
      assert.match(error.message, /Disk full/);
      return true;
    });
    assert.deepEqual(await engine.sessions(), []);
    await engine.close();
  } finally {
    await cleanup(save);
  }

  const held = await setup({ approval: "everything" });
  try {
    const engine = new Engine({
      policy: () => loadPolicy(join(held.dir, "security.json")),
      log: createActionLog(held.logFile),
      egress: () => Promise.resolve({} as Egress),
      read: () => Promise.resolve({ ok: false, reason: "unused" }),
      browser: {
        open: () => Promise.reject(new Error("Browser unavailable.")),
        close: () => Promise.resolve(),
      },
      handoff: held.handoff,
      vault: { load: () => Promise.resolve({ cookies: [], origins: [] }), save: () => Promise.resolve() },
      recipes: createRecipes(held.recipesDir),
      render,
      renderDiff,
      close: () => Promise.resolve(),
    });
    const opening = await engine.open({ url: `${site}/form`, mode: "act" });
    assert.equal(opening.status, "needs-approval");
    await assert.rejects(engine.decide({ session: opening.session, approve: true }), (error: Error) => {
      assert.equal(firstLine(error.message), `session ${opening.session} · failed`);
      assert.doesNotMatch(firstLine(error.message), /· ready|· needs-approval/);
      assert.match(error.message, /Browser unavailable/);
      return true;
    });
    assert.deepEqual(await engine.sessions(), []);
    await engine.close();
  } finally {
    await cleanup(held);
  }
});

test("an error after a mid-call status change reports the status at throw time", async () => {
  const s = await setup();
  try {
    const { id, text } = await openForm(s);
    await s.engine.act({ session: id, actions: [submit(text)] });
    const page = s.web.sessions.at(-1);
    assert.ok(page);
    page.refresh = () => Promise.reject(new Error("Could not read the page again."));
    await assert.rejects(s.engine.decide({ session: id, approve: true }), (error: Error) => {
      assert.equal(firstLine(error.message), `session ${id} · ready`);
      assert.doesNotMatch(firstLine(error.message), /· needs-approval/);
      assert.match(error.message, /Could not read the page again/);
      return true;
    });
  } finally {
    await cleanup(s);
  }
});

test("resume results carry the session header on both return paths", async () => {
  const s = await setup();
  try {
    const blocked = await s.engine.open({ url: `${site}/blocked`, mode: "act" });
    await s.engine.takeOver({ session: blocked.session });
    const resumed = await s.engine.resume({ session: blocked.session });
    assert.equal(resumed.status, "ready");
    assertHeader(resumed);

    const still = await s.engine.open({ url: `${site}/blocked`, mode: "act" });
    const parked = await s.engine.resume({ session: still.session });
    assert.equal(parked.status, "blocked");
    assertHeader(parked);
  } finally {
    await cleanup(s);
  }
});

/** Engine dependencies over the setup's fakes, with some replaced. */
function depsFor(s: Setup, replaced: Partial<EngineDeps>): EngineDeps {
  return {
    policy: () => loadPolicy(join(s.dir, "security.json")),
    log: createActionLog(s.logFile),
    egress: () => Promise.resolve({} as Egress),
    read: () => Promise.resolve({ ok: false, reason: "unused" }),
    browser: new FakePool(s.web),
    handoff: s.handoff,
    vault: { load: () => Promise.reject(new Error("unused")), save: () => Promise.resolve() },
    recipes: createRecipes(s.recipesDir),
    render,
    renderDiff,
    close: () => Promise.resolve(),
    ...replaced,
  };
}

/** Passes when the error is an engine error whose message matches. */
function engineError(pattern: RegExp): (error: unknown) => boolean {
  return (error) => {
    assert.ok(error instanceof EngineError, `not an engine error: ${String(error)}`);
    assert.match(error.message, pattern);
    return true;
  };
}

test("a rules load failure is reported like other errors", async () => {
  const s = await setup();
  try {
    const empty = new Engine(depsFor(s, { policy: () => Promise.reject(new Error("")) }));
    await assert.rejects(
      empty.open({ url: `${site}/form`, mode: "act" }),
      engineError(/^Could not load the security rules/),
    );
    await assert.rejects(
      empty.login({ profile: "work", url: `${site}/login` }),
      engineError(/^Could not load the security rules/),
    );
    await assert.rejects(
      empty.replay({ recipe: "missing", params: {} }),
      engineError(/^Recipe missing was not found/),
    );
    await empty.close();
    const malformed = new Engine(
      depsFor(s, { policy: () => Promise.reject(new Error("Security rules are malformed JSON.")) }),
    );
    await assert.rejects(
      malformed.open({ url: `${site}/form`, mode: "act" }),
      engineError(/^Security rules are malformed JSON\.$/),
    );
    await malformed.close();
    assert.equal(s.web.opened.length, 0);
  } finally {
    await cleanup(s);
  }
});

test("a recipe load failure is reported like other errors, with typed values hidden", async () => {
  const s = await setup();
  try {
    const recipes = createRecipes(s.recipesDir);
    const reasons = [new Error(`Could not read the file near ${MARKER}.`), new Error("")];
    for (const reason of reasons) {
      const engine = new Engine(depsFor(s, { recipes: { ...recipes, load: () => Promise.reject(reason) } }));
      await assert.rejects(
        engine.replay({ recipe: "form", params: { name: MARKER, tags: [MARKER], agree: true } }),
        (error: unknown) => {
          assert.ok(error instanceof EngineError);
          assert.doesNotMatch(error.message, new RegExp(MARKER));
          assert.match(
            error.message,
            reason.message !== "" ? /Could not read the file near ••••\./ : /^Could not load the recipe/,
          );
          return true;
        },
      );
      await engine.close();
    }
  } finally {
    await cleanup(s);
  }
});

test("a login save failure is reported like other errors and the window still closes", async () => {
  const s = await setup();
  try {
    const reasons = [new Error(""), new Error("The vault is locked.")];
    for (const reason of reasons) {
      const engine = new Engine(
        depsFor(s, {
          vault: { load: () => Promise.reject(new Error("unused")), save: () => Promise.reject(reason) },
        }),
      );
      await engine.login({ profile: "work", url: `${site}/login` });
      await assert.rejects(
        engine.loginDone({ profile: "work" }),
        engineError(reason.message === "" ? /^Could not save the login for work/ : /^The vault is locked\.$/),
      );
      assert.equal(s.web.sessions.at(-1)?.closed, true);
      assert.equal(engine.openSessions, 0);
      await engine.close();
    }
  } finally {
    await cleanup(s);
  }
});
