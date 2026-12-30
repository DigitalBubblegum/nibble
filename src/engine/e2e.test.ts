/** The engine end to end, with the real modules and Chromium, against the local fixtures. */
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Action, ParamValue, Result } from "../contracts.ts";
import { startFixtureServer, type FixtureServer } from "../../test/support/fixture-server.ts";
import { createEngine, type Engine } from "./index.ts";

const MARKER = "MARKER-e2e-51c8";

let server: FixtureServer;
let dir: string;
let resume: string;
const alerts: string[] = [];
const engines: Engine[] = [];

before(async () => {
  server = await startFixtureServer();
  dir = await mkdtemp(join(tmpdir(), "nibble-e2e-"));
  resume = join(dir, "resume.pdf");
  await writeFile(resume, "%PDF-1.4 fake resume\n");
});

after(async () => {
  await Promise.allSettled(engines.map((engine) => engine.close()));
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

/** An engine with its own rules, sharing the recipe directory and the action log. */
async function engineWith(name: string, rules: Record<string, unknown>): Promise<Engine> {
  const securityFile = join(dir, `${name}.json`);
  await writeFile(
    securityFile,
    JSON.stringify({ allowPrivateHosts: [server.host], uploadRoots: [dir], ...rules }),
  );
  const engine = createEngine({
    paths: {
      securityFile,
      logFile: join(dir, "actions.jsonl"),
      recipes: join(dir, "recipes"),
      profiles: join(dir, "profiles"),
    },
    alert: (message) => {
      alerts.push(message);
      return () => undefined;
    },
  });
  engines.push(engine);
  return engine;
}

function refOf(text: string, label: string): string {
  for (const line of text.split("\n")) {
    const match = /^(?:\+ )?(e\d+) \S+ "([^"]*)"/.exec(line);
    if (match?.[2] === label && match[1] !== undefined) return match[1];
  }
  assert.fail(`no element "${label}" in:\n${text}`);
}

function fillForm(text: string, first: string, why = "Tides"): Action[] {
  return [
    { kind: "fill", ref: refOf(text, "First name"), value: first },
    { kind: "fill", ref: refOf(text, "Last name"), value: "Example" },
    { kind: "fill", ref: refOf(text, "Email"), value: "ada@example.test" },
    { kind: "upload", ref: refOf(text, "Resume"), path: resume },
    { kind: "select", ref: refOf(text, "Country"), values: ["India"] },
    { kind: "select", ref: refOf(text, "School"), values: ["Example University"] },
    { kind: "select", ref: refOf(text, "Do you need visa sponsorship?"), values: ["No"] },
    { kind: "fill", ref: refOf(text, "Why do you want to work here?"), value: why },
    { kind: "fill", ref: refOf(text, "Salary expectation"), value: "100" },
  ];
}

function submit(text: string): Action {
  return { kind: "click", ref: refOf(text, "Submit application") };
}

async function submitted(first: string, wait = 3_000): Promise<Record<string, string[]> | undefined> {
  for (let waited = 0; waited <= wait; waited += 100) {
    const found = server.submissions.find(
      (item) => item.form === "job-form" && item.fields["first_name"]?.[0] === first,
    );
    if (found) return found.fields;
    await delay(100);
  }
  return undefined;
}

async function openForm(engine: Engine): Promise<Result> {
  const opened = await engine.open({ url: server.url("job-form"), mode: "act" });
  assert.equal(opened.status, "ready", opened.text);
  return opened;
}

test("job-form end to end: fill in one call, hold at submit, approve, and the server records the data", async () => {
  const engine = await engineWith("final", { approval: "final" });
  const opened = await openForm(engine);
  const held = await engine.act({
    session: opened.session,
    actions: [...fillForm(opened.text, "Ada"), submit(opened.text)],
  });
  assert.equal(held.status, "needs-approval", held.text);
  assert.match(held.text, /Ran 9 of 10 actions\./);
  assert.equal(await submitted("Ada", 0), undefined);

  const approved = await engine.decide({ session: opened.session, approve: true });
  assert.equal(approved.status, "ready", approved.text);
  const fields = await submitted("Ada");
  assert.ok(fields, "the fixture server received the application");
  assert.deepEqual(fields["last_name"], ["Example"]);
  assert.deepEqual(fields["email"], ["ada@example.test"]);
  assert.deepEqual(fields["resume"], ["resume.pdf (21 bytes)"]);
  assert.deepEqual(fields["country"], ["India"]);
  assert.deepEqual(fields["school"], ["Example University"]);
  assert.deepEqual(fields["sponsorship"], ["no"]);
  assert.deepEqual(fields["why"], ["Tides"]);
  assert.deepEqual(fields["salary"], ["100"]);

  const finished = await engine.finish({ session: opened.session, success: true, recipe: "job-form" });
  assert.match(finished.text, /Saved recipe job-form/);
});

test("job-form end to end: denying leaves the form unsubmitted", async () => {
  const engine = await engineWith("final-deny", { approval: "final" });
  const opened = await openForm(engine);
  await engine.act({
    session: opened.session,
    actions: [...fillForm(opened.text, "Denied"), submit(opened.text)],
  });
  const denied = await engine.decide({ session: opened.session, approve: false });
  assert.equal(denied.status, "ready");
  assert.equal(await submitted("Denied", 1_000), undefined);
  await engine.finish({ session: opened.session, success: false });
});

test("job-form end to end: with everything, filling needs one approval and submitting another", async () => {
  const engine = await engineWith("everything", { approval: "everything" });
  const opening = await engine.open({ url: server.url("job-form"), mode: "act" });
  assert.equal(opening.status, "needs-approval");
  const opened = await engine.decide({ session: opening.session, approve: true });
  const id = opened.session;

  const first = await engine.act({
    session: id,
    actions: [...fillForm(opened.text, "Everything"), submit(opened.text)],
  });
  assert.equal(first.status, "needs-approval", first.text);
  const filled = await engine.decide({ session: id, approve: true });
  assert.equal(filled.status, "ready", filled.text);
  assert.match(filled.text, /Ran 9 of 9 actions\./);
  assert.equal(await submitted("Everything", 0), undefined);

  const second = await engine.act({ session: id, actions: [submit(opened.text)] });
  assert.equal(second.status, "needs-approval", second.text);
  await engine.decide({ session: id, approve: true });
  assert.ok(await submitted("Everything"));
  await engine.finish({ session: id, success: false });
});

test("job-form end to end: with yolo, the form submits with no approval", async () => {
  const engine = await engineWith("yolo", { approval: "yolo" });
  const opened = await openForm(engine);
  const done = await engine.act({
    session: opened.session,
    actions: [...fillForm(opened.text, "Yolo"), submit(opened.text)],
  });
  assert.equal(done.status, "ready", done.text);
  assert.match(done.text, /Ran 10 of 10 actions\./);
  assert.ok(await submitted("Yolo"));
  await engine.finish({ session: opened.session, success: false });
});

test("end to end: while one session is parked at a CAPTCHA, another completes", async () => {
  const engine = await engineWith("yolo-parked", { approval: "yolo" });
  const parked = await engine.open({ url: server.url("blocked-captcha"), mode: "act" });
  assert.equal(parked.status, "blocked", parked.text);
  assert.ok(alerts.some((message) => message.includes(parked.session) && message.includes("CAPTCHA")));

  const opened = await openForm(engine);
  const done = await engine.act({
    session: opened.session,
    actions: [...fillForm(opened.text, "Parallel"), submit(opened.text)],
  });
  assert.equal(done.status, "ready", done.text);
  assert.ok(await submitted("Parallel"));
  assert.deepEqual((await engine.sessions()).map((item) => item.status).sort(), ["blocked", "ready"]);
  await engine.finish({ session: opened.session, success: false });
  await engine.finish({ session: parked.session, success: false });
});

/** Parameters for the recorded job-form recipe, chosen by the label each was recorded from. */
async function paramsFor(engine: Engine, first: string): Promise<Record<string, ParamValue>> {
  const recipe = (await engine.recipes()).find((item) => item.name === "job-form");
  assert.ok(recipe, "the first test saved a recipe");
  const byLabel: Record<string, ParamValue> = {
    "First name": first,
    "Last name": "Replay",
    Email: "replay@example.test",
    Resume: resume,
    Country: ["Japan"],
    School: ["Sample College"],
    "Do you need visa sponsorship?": ["Yes"],
    "Why do you want to work here?": "Replayed",
    "Salary expectation": "200",
  };
  const params: Record<string, ParamValue> = {};
  for (const [name, label] of Object.entries(recipe.params)) {
    const value = byLabel[label];
    assert.ok(value !== undefined, `no value for ${label}`);
    params[name] = value;
  }
  return params;
}

test("end to end: a finished run replays with different values and submits after approval", async () => {
  const engine = await engineWith("final-replay", { approval: "final" });
  const replay = await engine.replay({ recipe: "job-form", params: await paramsFor(engine, "Replayed") });
  assert.equal(replay.status, "needs-approval", replay.text);
  assert.equal(await submitted("Replayed", 0), undefined);
  const outcome = await engine.decide({ session: replay.session, approve: true });
  assert.equal(outcome.status, "ready", outcome.text);
  assert.match(outcome.text, /The replay finished\./);
  const fields = await submitted("Replayed");
  assert.ok(fields);
  assert.deepEqual(fields["country"], ["Japan"]);
  assert.deepEqual(fields["school"], ["Sample College"]);
  assert.deepEqual(fields["sponsorship"], ["yes"]);
  assert.deepEqual(fields["salary"], ["200"]);
  await engine.finish({ session: replay.session, success: true });
});

test("end to end: dryRun never submits, by click, Enter or replay", async () => {
  const engine = await engineWith("dry", { approval: "yolo", dryRun: true });
  const opened = await openForm(engine);
  const clicked = await engine.act({
    session: opened.session,
    actions: [...fillForm(opened.text, "Dry"), submit(opened.text)],
  });
  assert.match(clicked.text, /dryRun denies irreversible actions/);
  const pressed = await engine.act({
    session: opened.session,
    actions: [{ kind: "press", ref: refOf(opened.text, "Email"), key: "Enter" }],
  });
  assert.match(pressed.text, /dryRun denies irreversible actions/);
  await engine.finish({ session: opened.session, success: false });

  const replayed = await engine.replay({ recipe: "job-form", params: await paramsFor(engine, "DryReplay") });
  assert.equal(replayed.status, "failed", replayed.text);
  await engine.finish({ session: replayed.session, success: false });
  assert.equal(await submitted("Dry", 1_000), undefined);
  assert.equal(await submitted("DryReplay", 0), undefined);
});

test("end to end: no marker value appears in the log, a recipe or any error", async () => {
  const engine = await engineWith("marker", { approval: "final" });
  const messages: string[] = [];
  const opened = await openForm(engine);
  const id = opened.session;
  const fill = fillForm(opened.text, MARKER, `${MARKER} reasons`);
  const done = await engine.act({ session: id, actions: [...fill, submit(opened.text)] });
  messages.push(
    done.text
      .split("\n")
      .filter((line) => !/^[~+]? ?e\d+ /.test(line))
      .join("\n"),
  );
  const tries: Action[][] = [
    [{ kind: "fill", ref: "e999", value: MARKER }],
    [{ kind: "upload", ref: refOf(opened.text, "Resume"), path: `/nowhere/${MARKER}.pdf` }],
    [{ kind: "select", ref: refOf(opened.text, "Country"), values: [MARKER] }],
  ];
  await engine.decide({ session: id, approve: false });
  for (const actions of tries) {
    try {
      const result = await engine.act({ session: id, actions });
      messages.push(
        result.text
          .split("\n")
          .filter((line) => !/^[~+]? ?e\d+ /.test(line))
          .join("\n"),
      );
    } catch (error) {
      messages.push(error instanceof Error ? error.message : String(error));
    }
  }
  await engine.finish({ session: id, success: true, recipe: "marker" });

  for (const message of messages) assert.doesNotMatch(message, new RegExp(MARKER), message);
  assert.doesNotMatch(await readFile(join(dir, "actions.jsonl"), "utf8"), new RegExp(MARKER));
  for (const file of await readdir(join(dir, "recipes"))) {
    assert.doesNotMatch(await readFile(join(dir, "recipes", file), "utf8"), new RegExp(MARKER), file);
  }
});
