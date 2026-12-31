import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type {
  Action,
  BrowserPool,
  BrowserSession,
  ElementKey,
  PageElement,
  PageState,
  ParamValue,
  PerformedStep,
  Recipe,
  Verdict,
} from "../contracts.ts";
import { startBrowser } from "../browser/index.ts";
import { startEgress } from "../egress/index.ts";
import { createRecipes } from "./index.ts";

const START = "https://jobs.example.test/apply";
const MARK_FILL = "MARKER_FILL_7f3a9c";
const MARK_SELECT = "MARKER_SELECT_7f3a9c";
const MARK_UPLOAD = "MARKER_UPLOAD_7f3a9c";
const MARK_QUERY = "MARKER_QUERY_7f3a9c";
const MARK_LABEL = "MARKER_LABEL_7f3a9c";
const MARK_FIRST = "MARKER_FIRST_7f3a9c";
const MARK_LAST = "MARKER_LAST_7f3a9c";

function key(role: string, label: string, nth = 0, group?: string, frames: string[] = []): ElementKey {
  const result: ElementKey = { role, label, nth, frames };
  if (group !== undefined) result.group = group;
  return result;
}

function element(ref: string, elementKey: ElementKey): PageElement {
  return { ref, key: elementKey };
}

function page(url: string, elements: PageElement[]): PageState {
  return {
    documentId: "doc-1",
    url,
    title: "Apply",
    content: "",
    elements,
    messages: [],
  };
}

async function tempRecipes(): Promise<{
  dir: string;
  recipes: ReturnType<typeof createRecipes>;
}> {
  const dir = await mkdtemp(join(tmpdir(), "nibble-recipes-"));
  return { dir, recipes: createRecipes(dir) };
}

function recordedForm(): PerformedStep[] {
  return [
    {
      action: { kind: "fill", ref: "e1", value: MARK_FILL },
      target: key("textbox", "First name"),
    },
    {
      action: { kind: "select", ref: "e2", values: [MARK_SELECT] },
      target: key("combobox", "Country"),
    },
    {
      action: { kind: "check", ref: "e3", checked: true },
      target: key("checkbox", "I accept the terms"),
    },
    {
      action: { kind: "upload", ref: "e4", path: `/tmp/${MARK_UPLOAD}.pdf` },
      target: key("button", "Resume"),
    },
    {
      action: { kind: "click", ref: "e5" },
      target: key("button", "Submit application"),
    },
  ];
}

function liveForm(url = START): PageState {
  return page(url, [
    element("r1", key("textbox", "First name")),
    element("r2", key("combobox", "Country")),
    element("r3", key("checkbox", "I accept the terms")),
    element("r4", key("button", "Resume")),
    element("r5", key("button", "Submit application")),
  ]);
}

function replayParams(): Record<string, ParamValue> {
  return {
    first_name: "Ada",
    country: ["Canada"],
    i_accept_the_terms: true,
    resume: "/tmp/ada.pdf",
  };
}

test("After recording with unique marker values, no marker appears in the file.", async () => {
  const { dir, recipes } = await tempRecipes();
  const startUrl = `${START}?token=${MARK_QUERY}`;
  const steps: PerformedStep[] = [
    {
      action: { kind: "fill", ref: "e0", value: MARK_LABEL },
      target: key("textbox", "Email"),
    },
    ...recordedForm(),
    { action: { kind: "goto", url: `https://jobs.example.test/next?session=${MARK_QUERY}` } },
  ];
  const saved = await recipes.save("job-apply", startUrl, steps);
  const body = await readFile(join(dir, `${saved.name}.json`), "utf8");
  for (const marker of [MARK_FILL, MARK_SELECT, MARK_UPLOAD, MARK_QUERY, MARK_LABEL]) {
    assert.equal(body.includes(marker), false, marker);
  }
  assert.equal(saved.startUrl.includes("?"), false);
  assert.equal(
    saved.steps.some((step) => step.kind === "goto" && step.url.includes("?")),
    false,
  );
});

test("Replay with new values sends the expected actions in order.", async () => {
  const { recipes } = await tempRecipes();
  const saved = await recipes.save("job-apply", START, recordedForm());
  const sent: Action[] = [];
  const result = await recipes.replay(
    saved,
    replayParams(),
    () => liveForm(),
    (action) => {
      sent.push(action);
      return Promise.resolve();
    },
  );
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(sent, [
    { kind: "fill", ref: "r1", value: "Ada" },
    { kind: "select", ref: "r2", values: ["Canada"] },
    { kind: "check", ref: "r3", checked: true },
    { kind: "upload", ref: "r4", path: "/tmp/ada.pdf" },
    { kind: "click", ref: "r5" },
  ]);
});

test("A renamed, missing or duplicated target stops at the right step, and no later step runs.", async () => {
  const { recipes } = await tempRecipes();
  const saved = await recipes.save("job-apply", START, recordedForm());

  const renamed = liveForm();
  renamed.elements[0] = element("r1", key("textbox", "Given name"));
  await assertStopsAt(recipes, saved, renamed, 1);

  const missing = liveForm();
  missing.elements = missing.elements.filter((item) => item.key.label !== "Country");
  await assertStopsAt(recipes, saved, missing, 2);

  const duplicated = liveForm();
  duplicated.elements.push(element("r9", key("checkbox", "I accept the terms")));
  await assertStopsAt(recipes, saved, duplicated, 3);

  const fuzzy = liveForm();
  fuzzy.elements[0] = element("r1", key("textbox", "First names"));
  await assertStopsAt(recipes, saved, fuzzy, 1);
});

async function assertStopsAt(
  recipes: ReturnType<typeof createRecipes>,
  recipe: Recipe,
  state: PageState,
  step: number,
): Promise<void> {
  const sent: Action[] = [];
  const result = await recipes.replay(
    recipe,
    replayParams(),
    () => state,
    (action) => {
      sent.push(action);
      return Promise.resolve();
    },
  );
  assert.equal(result.ok, false);
  assert.ok(!result.ok);
  assert.equal(result.step, step);
  assert.match(result.reason, /target|match|found|several|missing|renamed/i);
  assert.equal(sent.length, step - 1);
}

test("Bad parameters fail before the first step.", async () => {
  const { recipes } = await tempRecipes();
  const saved = await recipes.save("job-apply", START, recordedForm());
  const cases: Record<string, ParamValue>[] = [
    { country: ["Canada"], i_accept_the_terms: true, resume: "/tmp/ada.pdf" },
    { ...replayParams(), extra: "nope" },
    { ...replayParams(), first_name: true },
  ];
  for (const params of cases) {
    const sent: Action[] = [];
    const result = await recipes.replay(
      saved,
      params,
      () => liveForm(),
      (action) => {
        sent.push(action);
        return Promise.resolve();
      },
    );
    assert.equal(result.ok, false);
    assert.ok(!result.ok);
    assert.equal(result.step, 0);
    assert.match(result.reason, /first_name|country|i_accept_the_terms|resume|parameter/i);
    assert.equal(sent.length, 0);
  }
});

test("replay keeps the recipe's scheme", async () => {
  const { recipes } = await tempRecipes();
  const saved = await recipes.save("job-apply", START, recordedForm());
  const sent: Action[] = [];
  const result = await recipes.replay(
    saved,
    replayParams(),
    () => liveForm("http://jobs.example.test/apply"),
    (action) => {
      sent.push(action);
      return Promise.resolve();
    },
  );
  assert.equal(result.ok, false);
  assert.ok(!result.ok);
  assert.match(result.reason, /scheme|http|origin/i);
  assert.equal(sent.length, 0);
});

test("A different host is refused.", async () => {
  const { recipes } = await tempRecipes();
  const saved = await recipes.save("job-apply", START, recordedForm());
  const sent: Action[] = [];
  const result = await recipes.replay(
    saved,
    replayParams(),
    () => liveForm("https://other.example.test/apply"),
    (action) => {
      sent.push(action);
      return Promise.resolve();
    },
  );
  assert.equal(result.ok, false);
  assert.ok(!result.ok);
  assert.match(result.reason, /host/i);
  assert.equal(sent.length, 0);
});

test("An error thrown by run stops the replay and is reported.", async () => {
  const { recipes } = await tempRecipes();
  const saved = await recipes.save("job-apply", START, recordedForm());
  const sent: Action[] = [];
  const result = await recipes.replay(
    saved,
    replayParams(),
    () => liveForm(),
    (action) => {
      sent.push(action);
      if (action.kind === "select") return Promise.reject(new Error("policy denied select"));
      return Promise.resolve();
    },
  );
  assert.equal(result.ok, false);
  assert.ok(!result.ok);
  assert.equal(result.step, 2);
  assert.match(result.reason, /^Step 2 failed\. Target combobox\. the action failed or was refused\.$/);
  assert.equal(sent.length, 2);
  assert.equal(
    sent.some((action) => action.kind === "check"),
    false,
  );
});

test("A malformed recipe file is refused.", async () => {
  const { dir, recipes } = await tempRecipes();
  await writeFile(join(dir, "broken.json"), "{not json", "utf8");
  await assert.rejects(() => recipes.load("broken"), /malformed|invalid|recipe/i);

  await writeFile(
    join(dir, "partial.json"),
    JSON.stringify({ version: 1, name: "partial", startUrl: START }),
    "utf8",
  );
  await assert.rejects(() => recipes.load("partial"), /malformed|invalid|recipe/i);

  await writeFile(
    join(dir, "valued.json"),
    JSON.stringify({
      version: 1,
      name: "valued",
      startUrl: START,
      params: { first_name: "First name" },
      steps: [{ kind: "fill", target: key("textbox", "First name"), value: MARK_FILL }],
    }),
    "utf8",
  );
  await assert.rejects(() => recipes.load("valued"), /malformed|invalid|recipe/i);
});

test("recipe names follow the vault rule and a second save adds a number", async () => {
  const { dir, recipes } = await tempRecipes();
  await assert.rejects(() => recipes.save("../x", START, recordedForm()), /name/i);
  const first = await recipes.save("job-apply", START, recordedForm());
  const second = await recipes.save("job-apply", START, recordedForm());
  assert.equal(first.name, "job-apply");
  assert.equal(second.name, "job-apply-2");
  const firstBody = await readFile(join(dir, "job-apply.json"), "utf8");
  assert.equal(firstBody.includes(MARK_FILL), false);
  const listed = await recipes.list();
  assert.deepEqual(listed.map((item) => item.name).sort(), ["job-apply", "job-apply-2"]);
});

test("duplicate labels get numbered parameters, including choices, checkboxes and uploads", async () => {
  const { recipes } = await tempRecipes();
  const steps: PerformedStep[] = [
    { action: { kind: "fill", ref: "e1", value: "one" }, target: key("textbox", "Name", 0) },
    { action: { kind: "fill", ref: "e2", value: "two" }, target: key("textbox", "Name", 1) },
    { action: { kind: "select", ref: "e3", values: ["yes"] }, target: key("radio", "Name") },
    { action: { kind: "check", ref: "e4", checked: false }, target: key("checkbox", "Name") },
    { action: { kind: "upload", ref: "e5", path: "/tmp/a.pdf" }, target: key("button", "Name") },
  ];
  const saved = await recipes.save("dups", START, steps);
  assert.deepEqual(Object.keys(saved.params), ["name", "name_2", "name_3", "name_4", "name_5"]);
});

test("only the last set of a field is kept when no click or navigation came between", async () => {
  const { recipes } = await tempRecipes();
  const first = key("textbox", "First name");
  const last = key("textbox", "Last name");
  const steps: PerformedStep[] = [
    { action: { kind: "fill", ref: "e1", value: MARK_FIRST }, target: first },
    { action: { kind: "fill", ref: "e2", value: "Lovelace" }, target: last },
    { action: { kind: "fill", ref: "e1", value: MARK_LAST }, target: first },
    { action: { kind: "click", ref: "e3" }, target: key("button", "Next") },
    { action: { kind: "fill", ref: "e1", value: "Again" }, target: first },
  ];
  const saved = await recipes.save("collapse", START, steps);
  assert.equal(saved.steps.length, 4);
  assert.deepEqual(
    saved.steps.map((step) => step.kind),
    ["fill", "fill", "click", "fill"],
  );
  const fillFirst = saved.steps[1];
  assert.ok(fillFirst !== undefined && fillFirst.kind === "fill");
  assert.equal(saved.params[fillFirst.param], "First name");
});

test("a key press keeps both sets of the same field", async () => {
  const { recipes } = await tempRecipes();
  const skills = key("textbox", "Skills");
  const steps: PerformedStep[] = [
    { action: { kind: "fill", ref: "e1", value: "TypeScript" }, target: skills },
    { action: { kind: "press", ref: "e1", key: "Enter" }, target: skills },
    { action: { kind: "fill", ref: "e1", value: "React" }, target: skills },
    { action: { kind: "press", ref: "e1", key: "Enter" }, target: skills },
  ];
  const saved = await recipes.save("tags", START, steps);
  assert.deepEqual(
    saved.steps.map((step) => step.kind),
    ["fill", "press", "fill", "press"],
  );
  const sent: Action[] = [];
  const result = await recipes.replay(
    saved,
    { skills: "Go", skills_2: "Rust" },
    () => page(START, [element("r1", skills)]),
    (action) => {
      sent.push(action);
      return Promise.resolve();
    },
  );
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(sent, [
    { kind: "fill", ref: "r1", value: "Go" },
    { kind: "press", ref: "r1", key: "Enter" },
    { kind: "fill", ref: "r1", value: "Rust" },
    { kind: "press", ref: "r1", key: "Enter" },
  ]);
});

test("save fails when the page needs its query string to load", async () => {
  const { recipes } = await tempRecipes();
  await assert.rejects(
    () => recipes.save("needed", `https://jobs.example.test/?job=${MARK_QUERY}`, recordedForm()),
    /query/i,
  );
});

const MARK_SECRET = "MARKER_SECRET_7f3a9c";

async function errorMessage(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    assert.ok(error instanceof Error);
    return error.message;
  }
  throw new Error("expected the call to fail");
}

test("an invalid start URL error omits the marker value", async () => {
  const { recipes } = await tempRecipes();
  const message = await errorMessage(() => recipes.save("bad", `/apply?token=${MARK_SECRET}`, []));
  assert.equal(message.includes(MARK_SECRET), false);
  assert.equal(message, "URL is invalid. Use an absolute http or https URL.");
});

test("an invalid goto URL error omits the marker value", async () => {
  const { recipes } = await tempRecipes();
  const message = await errorMessage(() =>
    recipes.save("bad-goto", START, [{ action: { kind: "goto", url: `next?token=${MARK_SECRET}` } }]),
  );
  assert.equal(message.includes(MARK_SECRET), false);
  assert.equal(message, "URL is invalid. Use an absolute http or https URL.");
});

test("loading a recipe with an invalid start URL omits the marker value", async () => {
  const { dir, recipes } = await tempRecipes();
  await writeFile(
    join(dir, "leaky.json"),
    JSON.stringify({
      version: 1,
      name: "leaky",
      startUrl: `/apply?token=${MARK_SECRET}`,
      params: {},
      steps: [],
    }),
    "utf8",
  );
  const message = await errorMessage(() => recipes.load("leaky"));
  assert.equal(message.includes(MARK_SECRET), false);
  assert.match(message, /URL is invalid\. Use an absolute http or https URL\./);
});

test("the loader refuses a non-http recipe URL", async () => {
  const { dir, recipes } = await tempRecipes();
  await writeFile(
    join(dir, "scripted.json"),
    JSON.stringify({
      version: 1,
      name: "scripted",
      startUrl: "javascript:alert(1)",
      params: {},
      steps: [],
    }),
    "utf8",
  );
  await assert.rejects(() => recipes.load("scripted"), /malformed|invalid|http/i);
});

test("the loader refuses a parameter name that is only an inherited object property", async () => {
  const { dir, recipes } = await tempRecipes();
  await writeFile(
    join(dir, "inherited.json"),
    JSON.stringify({
      version: 1,
      name: "inherited",
      startUrl: START,
      params: {},
      steps: [{ kind: "fill", target: key("textbox", "First name"), param: "toString" }],
    }),
    "utf8",
  );
  await assert.rejects(() => recipes.load("inherited"), /malformed|invalid|parameter/i);
});

test("save fails when a handler path needs its query string", async () => {
  const { recipes } = await tempRecipes();
  await assert.rejects(
    () => recipes.save("handler", `https://jobs.example.test/index.php?job=${MARK_QUERY}`, recordedForm()),
    /query/i,
  );
});

test("a saved recipe is written privately and a failed write leaves no partial file", async () => {
  const { dir, recipes } = await tempRecipes();
  const saved = await recipes.save("job-apply", START, recordedForm());
  const info = await stat(join(dir, `${saved.name}.json`));
  assert.equal(info.mode & 0o777, 0o600);
  const names = await readdir(dir);
  assert.deepEqual(
    names.filter((name) => name.endsWith(".tmp") || name.startsWith(".")),
    [],
  );
});

test("list skips a malformed recipe file and still returns valid recipes", async () => {
  const { dir, recipes } = await tempRecipes();
  await recipes.save("job-apply", START, recordedForm());
  await writeFile(join(dir, "broken.json"), "{not json", "utf8");
  const listed = await recipes.list();
  assert.deepEqual(
    listed.map((item) => item.name),
    ["job-apply"],
  );
});

test("save fails for a typed character key and the error omits it", async () => {
  const { dir, recipes } = await tempRecipes();
  const code = key("textbox", "Code");
  const steps: PerformedStep[] = [
    { action: { kind: "press", ref: "e1", key: "Shift+Q" }, target: code },
    { action: { kind: "press", ref: "e1", key: "7" }, target: code },
  ];
  await assert.rejects(recipes.save("code", START, steps), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /step 1/);
    assert.doesNotMatch(error.message, /Shift\+Q|"7"/);
    return true;
  });
  assert.deepEqual(await readdir(dir), []);
});

test("named keys with modifiers can still be recorded", async () => {
  const { recipes } = await tempRecipes();
  const field = key("textbox", "Skills");
  const saved = await recipes.save("keys", START, [
    { action: { kind: "press", ref: "e1", key: "Shift+Tab" }, target: field },
    { action: { kind: "press", ref: "e1", key: "Enter" }, target: field },
  ]);
  assert.deepEqual(
    saved.steps.map((step) => (step.kind === "press" ? step.key : "")),
    ["Shift+Tab", "Enter"],
  );
});

test("the loader refuses a press step with a typed character key", async () => {
  const { dir, recipes } = await tempRecipes();
  const recipe = {
    version: 1,
    name: "typed",
    startUrl: START,
    params: {},
    steps: [{ kind: "press", target: key("textbox", "Code"), key: "4" }],
  };
  await writeFile(join(dir, "typed.json"), JSON.stringify(recipe));
  await assert.rejects(recipes.load("typed"));
});

test("save records a click that chooses an option without storing the marker", async () => {
  const { dir, recipes } = await tempRecipes();
  const steps: PerformedStep[] = [
    { action: { kind: "click", ref: "e1" }, target: key("button", "Preferred shift") },
    { action: { kind: "click", ref: "e2" }, target: key("option", MARK_SELECT) },
  ];
  const saved = await recipes.save("choice", START, steps);
  const body = await readFile(join(dir, `${saved.name}.json`), "utf8");
  assert.equal(body.includes(MARK_SELECT), false);
  const first = saved.steps[0];
  const choice = saved.steps[1];
  assert.ok(first !== undefined && first.kind === "click");
  assert.equal(first.param, undefined);
  assert.ok(choice !== undefined && choice.kind === "click");
  assert.equal(typeof choice.param, "string");
});

test("save fails when a target's name contains a value entered in the same run", async () => {
  const { dir, recipes } = await tempRecipes();
  const steps: PerformedStep[] = [
    { action: { kind: "fill", ref: "e1", value: MARK_FILL }, target: key("combobox", "City") },
    { action: { kind: "click", ref: "e2" }, target: key("button", `Use ${MARK_FILL}, KA`) },
  ];
  await assert.rejects(recipes.save("city", START, steps), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.ok(!error.message.includes(MARK_FILL));
    return true;
  });
  const upload: PerformedStep[] = [
    {
      action: { kind: "upload", ref: "e1", path: `/tmp/${MARK_UPLOAD}.pdf` },
      target: key("button", "Resume"),
    },
    { action: { kind: "click", ref: "e2" }, target: key("button", `Remove ${MARK_UPLOAD}.pdf`) },
  ];
  await assert.rejects(recipes.save("upload", START, upload));
  assert.deepEqual(await readdir(dir), []);
});

test("save fails when an address or frame holds a value entered in the same run", async () => {
  const { dir, recipes } = await tempRecipes();
  const fill: PerformedStep = {
    action: { kind: "fill", ref: "e1", value: MARK_FILL },
    target: key("textbox", "User name"),
  };
  const cases: { start: string; steps: PerformedStep[] }[] = [
    {
      start: START,
      steps: [fill, { action: { kind: "goto", url: `https://jobs.example.test/u/${MARK_FILL}/profile` } }],
    },
    { start: `https://jobs.example.test/u/${MARK_FILL}`, steps: [fill] },
    {
      start: START,
      steps: [
        fill,
        {
          action: { kind: "click", ref: "e2" },
          target: key("button", "Next", 0, undefined, [`https://jobs.example.test/frame/${MARK_FILL}`]),
        },
      ],
    },
  ];
  for (const { start, steps } of cases) {
    await assert.rejects(recipes.save("address", start, steps), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.ok(!error.message.includes(MARK_FILL));
      return true;
    });
  }
  assert.deepEqual(await readdir(dir), []);
});

test("save fails when a click picks a date cell", async () => {
  const { recipes } = await tempRecipes();
  await assert.rejects(
    recipes.save("date", START, [
      { action: { kind: "click", ref: "e1" }, target: key("gridcell", "15 March", 0, "Start date") },
    ]),
  );
});

test("an encoded value is caught even when the address has a malformed escape", async () => {
  const { dir, recipes } = await tempRecipes();
  const steps: PerformedStep[] = [
    { action: { kind: "fill", ref: "e1", value: "Zqx Marker" }, target: key("textbox", "Full name") },
    { action: { kind: "goto", url: "https://jobs.example.test/%zz/%ff%5A%71x%20Marker" } },
  ];
  await assert.rejects(recipes.save("encoded", START, steps), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.ok(!error.message.toLowerCase().includes("zqx"));
    return true;
  });
  assert.deepEqual(await readdir(dir), []);
});

test("key moves that pick an answer in a slider or list are refused", async () => {
  const { dir, recipes } = await tempRecipes();
  for (const [role, pressed] of [
    ["slider", "ArrowRight"],
    ["combobox", "ArrowDown"],
    ["listbox", "End"],
    ["spinbutton", "Shift+PageUp"],
    ["select", "ArrowDown"],
    ["select", "Space"],
  ] as const) {
    await assert.rejects(
      recipes.save("picker", START, [
        { action: { kind: "press", ref: "e1", key: pressed }, target: key(role, "Years of experience") },
      ]),
    );
  }
  assert.deepEqual(await readdir(dir), []);
  const saved = await recipes.save("tab-out", START, [
    { action: { kind: "press", ref: "e1", key: "Tab" }, target: key("combobox", "Country") },
  ]);
  assert.equal(saved.steps.length, 1);
});

test("save fails when the recipe name contains a value entered in the same run", async () => {
  const { dir, recipes } = await tempRecipes();
  const steps: PerformedStep[] = [
    { action: { kind: "fill", ref: "e1", value: "Zqxa Marker" }, target: key("textbox", "Full name") },
  ];
  await assert.rejects(recipes.save("apply-zqxa-marker", START, steps), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.ok(!error.message.includes("zqxa"));
    return true;
  });
  assert.deepEqual(await readdir(dir), []);
});

test("a replay or refill reason never copies the error text from run or the target's name", async () => {
  const { recipes } = await tempRecipes();
  const saved = await recipes.save("job-apply", START, recordedForm());
  const echo = (action: Action): Promise<void> =>
    action.kind === "fill"
      ? Promise.reject(new Error(`could not type ${action.value} near ΣΟΦΟΣ and HAUPTSTRASSE`))
      : Promise.resolve();
  const replayed = await recipes.replay(
    saved,
    { ...replayParams(), first_name: MARK_FIRST },
    () => liveForm(),
    echo,
  );
  assert.ok(!replayed.ok);
  assert.equal(replayed.reason, "Step 1 failed. Target textbox. the action failed or was refused.");

  const button = key("button", `Continue as ${MARK_LAST}`);
  const refilled = await recipes.refill(
    [{ action: { kind: "click", ref: "e2" }, target: button }],
    () => page(START, [element("r2", button)]),
    () => Promise.reject(new Error(`blocked ${MARK_LAST}`)),
  );
  assert.ok(!refilled.ok);
  assert.equal(refilled.reason, "Step 1 failed. Target button. the action failed or was refused.");
});

test("a missing target is reported without the target's name", async () => {
  const { recipes } = await tempRecipes();
  const button = key("button", `Continue as ${MARK_LAST}`);
  const result = await recipes.refill(
    [{ action: { kind: "click", ref: "e2" }, target: button }],
    () => page(START, []),
    () => Promise.resolve(),
  );
  assert.ok(!result.ok);
  assert.ok(!result.reason.includes(MARK_LAST));
  assert.match(result.reason, /no exact target match/);
});

test("an accented value next to an invalid escape in an address is caught", async () => {
  const { dir, recipes } = await tempRecipes();
  const steps: PerformedStep[] = [
    { action: { kind: "fill", ref: "e1", value: "Zqxé" }, target: key("textbox", "Full name") },
    { action: { kind: "goto", url: "https://jobs.example.test/p/Zqx%C3%A9%ff" } },
  ];
  await assert.rejects(recipes.save("accent", START, steps));
  await assert.rejects(
    recipes.save("accent", "https://jobs.example.test/u/%ff%5Aqx%C3%A9/apply", steps.slice(0, 1)),
  );
  assert.deepEqual(await readdir(dir), []);
});

const MARK_RADIO = "MARKER_RADIO_7f3a9c";
const MARK_CHECK = "MARKER_CHECK_7f3a9c";
const MARK_SELECT_OPTION = "MARKER_SELECT_OPT_7f3a9c";
const MARK_LIST_OPTION = "MARKER_LIST_OPT_7f3a9c";
const MARK_COMBO_OPTION = "MARKER_COMBO_OPT_7f3a9c";

async function assertChoiceClickIsAskedAgain(
  recipes: ReturnType<typeof createRecipes>,
  dir: string,
  name: string,
  recorded: ElementKey,
  replayLabel: string,
  marker: string,
): Promise<void> {
  const saved = await recipes.save(name, START, [{ action: { kind: "click", ref: "e1" }, target: recorded }]);
  const body = await readFile(join(dir, `${saved.name}.json`), "utf8");
  assert.equal(body.includes(marker), false, marker);
  assert.equal(JSON.stringify(saved).includes(marker), false, marker);
  const names = Object.keys(saved.params);
  assert.equal(names.length, 1);
  const param = names[0];
  assert.ok(param !== undefined);
  const click = saved.steps[0];
  assert.ok(click !== undefined && click.kind === "click");
  assert.equal(click.param, param);
  assert.equal(click.target.label.includes(marker), false);

  const asked = await recipes.replay(
    saved,
    {},
    () => page(START, [element("r1", { ...recorded, label: replayLabel })]),
    () => Promise.resolve(),
  );
  assert.equal(asked.ok, false);
  assert.ok(!asked.ok);
  assert.equal(asked.step, 0);
  assert.match(asked.reason, /parameter|Expected/i);
  assert.equal(asked.reason.includes(marker), false);

  const sent: Action[] = [];
  const replayed = await recipes.replay(
    saved,
    { [param]: replayLabel },
    () => page(START, [element("r1", { ...recorded, label: replayLabel })]),
    (action) => {
      sent.push(action);
      return Promise.resolve();
    },
  );
  assert.deepEqual(replayed, { ok: true });
  assert.deepEqual(sent, [{ kind: "click", ref: "r1" }]);
}

test("a radio click is recorded without the chosen label and replay asks for the value", async () => {
  const { dir, recipes } = await tempRecipes();
  await assertChoiceClickIsAskedAgain(
    recipes,
    dir,
    "radio-choice",
    key("radio", MARK_RADIO, 0, "Visa sponsorship"),
    "No",
    MARK_RADIO,
  );
});

test("a checkbox click is recorded without the chosen label and replay asks for the value", async () => {
  const { dir, recipes } = await tempRecipes();
  await assertChoiceClickIsAskedAgain(
    recipes,
    dir,
    "checkbox-choice",
    key("checkbox", MARK_CHECK, 0, "Work arrangement"),
    "Remote",
    MARK_CHECK,
  );
});

test("a select option click is recorded without the chosen label and replay asks for the value", async () => {
  const { dir, recipes } = await tempRecipes();
  await assertChoiceClickIsAskedAgain(
    recipes,
    dir,
    "select-choice",
    key("option", MARK_SELECT_OPTION, 0, "Province"),
    "Ontario",
    MARK_SELECT_OPTION,
  );
});

test("a listbox option click is recorded without the chosen label and replay asks for the value", async () => {
  const { dir, recipes } = await tempRecipes();
  await assertChoiceClickIsAskedAgain(
    recipes,
    dir,
    "listbox-choice",
    key("option", MARK_LIST_OPTION, 0, "Colours"),
    "Green",
    MARK_LIST_OPTION,
  );
});

test("a combobox option click is recorded without the chosen label and replay asks for the value", async () => {
  const { dir, recipes } = await tempRecipes();
  await assertChoiceClickIsAskedAgain(
    recipes,
    dir,
    "combobox-choice",
    key("option", MARK_COMBO_OPTION, 0, "Country"),
    "Canada",
    MARK_COMBO_OPTION,
  );
});

test("a plain button click is still recorded as before", async () => {
  const { dir, recipes } = await tempRecipes();
  const button = key("button", "Submit application");
  const saved = await recipes.save("button-click", START, [
    { action: { kind: "click", ref: "e1" }, target: button },
  ]);
  assert.deepEqual(Object.keys(saved.params), []);
  assert.deepEqual(saved.steps, [{ kind: "click", target: button }]);
  const body = await readFile(join(dir, `${saved.name}.json`), "utf8");
  assert.equal(body.includes("Submit application"), true);
  const sent: Action[] = [];
  const result = await recipes.replay(
    saved,
    {},
    () => page(START, [element("r1", button)]),
    (action) => {
      sent.push(action);
      return Promise.resolve();
    },
  );
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(sent, [{ kind: "click", ref: "r1" }]);
});

test("an older recipe file that stored a chosen click loads with that choice as a parameter", async () => {
  const { dir, recipes } = await tempRecipes();
  const stored = MARK_SELECT;
  await writeFile(
    join(dir, "legacy-choice.json"),
    JSON.stringify({
      version: 1,
      name: "legacy-choice",
      startUrl: START,
      params: {},
      steps: [{ kind: "click", target: key("option", stored, 0, "Country") }],
    }),
    "utf8",
  );
  const loaded = await recipes.load("legacy-choice");
  assert.equal(JSON.stringify(loaded).includes(stored), false);
  const names = Object.keys(loaded.params);
  assert.equal(names.length, 1);
  const param = names[0];
  assert.ok(param !== undefined);
  const click = loaded.steps[0];
  assert.ok(click !== undefined && click.kind === "click");
  assert.equal(click.param, param);
  assert.equal(click.target.label.includes(stored), false);

  const asked = await recipes.replay(
    loaded,
    {},
    () => page(START, [element("r1", key("option", "Canada", 0, "Country"))]),
    () => Promise.resolve(),
  );
  assert.equal(asked.ok, false);
  assert.ok(!asked.ok);
  assert.equal(asked.step, 0);
  assert.match(asked.reason, /parameter|Expected/i);

  const sent: Action[] = [];
  const replayed = await recipes.replay(
    loaded,
    { [param]: "Canada" },
    () => page(START, [element("r1", key("option", "Canada", 0, "Country"))]),
    (action) => {
      sent.push(action);
      return Promise.resolve();
    },
  );
  assert.deepEqual(replayed, { ok: true });
  assert.deepEqual(sent, [{ kind: "click", ref: "r1" }]);
});

test("the loader refuses a click that carries a parameter on a button or link", async () => {
  const { dir, recipes } = await tempRecipes();
  for (const [name, role, label] of [
    ["button-param", "button", "Submit"],
    ["link-param", "link", "Home"],
  ] as const) {
    await writeFile(
      join(dir, `${name}.json`),
      JSON.stringify({
        version: 1,
        name,
        startUrl: START,
        params: { x: label },
        steps: [{ kind: "click", target: key(role, label), param: "x" }],
      }),
      "utf8",
    );
    await assert.rejects(
      () => recipes.load(name),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /malformed|invalid|parameter|click/i);
        assert.match(error.message, role === "button" ? /button/i : /link/i);
        return true;
      },
    );
  }
});

test("two radio clicks in the same group keep only the last choice", async () => {
  const { recipes } = await tempRecipes();
  const saved = await recipes.save("relocate", START, [
    { action: { kind: "click", ref: "e1" }, target: key("radio", "Yes", 0, "Relocate") },
    { action: { kind: "click", ref: "e2" }, target: key("radio", "No", 0, "Relocate") },
  ]);
  assert.equal(saved.steps.length, 1);
  assert.deepEqual(Object.keys(saved.params), ["relocate"]);
  const step = saved.steps[0];
  assert.ok(step !== undefined && step.kind === "click");
  assert.equal(step.param, "relocate");
  assert.equal(step.target.label, "");
  assert.equal(JSON.stringify(saved).includes("Yes"), false);
  assert.equal(JSON.stringify(saved).includes("No"), false);

  const sent: Action[] = [];
  const result = await recipes.replay(
    saved,
    { relocate: "Yes" },
    () => page(START, [element("r1", key("radio", "Yes", 0, "Relocate"))]),
    (action) => {
      sent.push(action);
      return Promise.resolve();
    },
  );
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(sent, [{ kind: "click", ref: "r1" }]);
});

test("two checkbox clicks stay as two recorded steps", async () => {
  const { recipes } = await tempRecipes();
  const saved = await recipes.save("boxes", START, [
    { action: { kind: "click", ref: "e1" }, target: key("checkbox", "Morning", 0, "Weekdays") },
    { action: { kind: "click", ref: "e2" }, target: key("checkbox", "Evening", 0, "Weekdays") },
  ]);
  assert.equal(saved.steps.length, 2);
  assert.equal(
    saved.steps.every((step) => step.kind === "click"),
    true,
  );
});

test("two ungrouped radio questions both survive and both replay", async () => {
  const { recipes } = await tempRecipes();
  const relocate = key("radio", "Relocate");
  const sponsor = key("radio", "Sponsor");
  const saved = await recipes.save("ungrouped-radios", START, [
    { action: { kind: "click", ref: "e1" }, target: relocate },
    { action: { kind: "click", ref: "e2" }, target: sponsor },
  ]);
  assert.equal(saved.steps.length, 2);
  const names = Object.keys(saved.params);
  assert.equal(names.length, 2);
  const first = names[0];
  const second = names[1];
  assert.ok(first !== undefined && second !== undefined);

  const sent: Action[] = [];
  const result = await recipes.replay(
    saved,
    { [first]: "Relocate", [second]: "Sponsor" },
    () => page(START, [element("r1", relocate), element("r2", sponsor)]),
    (action) => {
      sent.push(action);
      return Promise.resolve();
    },
  );
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(sent, [
    { kind: "click", ref: "r1" },
    { kind: "click", ref: "r2" },
  ]);
});

test("two named radio groups inside one fieldset both survive", async () => {
  const { recipes } = await tempRecipes();
  const relocate = key("radio", "Personal details", 0, "Personal details");
  const sponsor = key("radio", "Personal details", 1, "Personal details");
  const saved = await recipes.save("fieldset-radios", START, [
    { action: { kind: "click", ref: "e1" }, target: relocate },
    { action: { kind: "click", ref: "e2" }, target: sponsor },
  ]);
  assert.equal(saved.steps.length, 2);
  assert.equal(Object.keys(saved.params).length, 2);
  assert.equal(saved.steps[0]?.kind, "click");
  assert.equal(saved.steps[1]?.kind, "click");
});

test("replay clicks both answers when Submit follows two radio questions", async () => {
  const { recipes } = await tempRecipes();
  const relocate = key("radio", "Personal details", 0, "Personal details");
  const sponsor = key("radio", "Personal details", 1, "Personal details");
  const submit = key("button", "Submit");
  const saved = await recipes.save("two-questions", START, [
    { action: { kind: "click", ref: "e1" }, target: relocate },
    { action: { kind: "click", ref: "e2" }, target: sponsor },
    { action: { kind: "click", ref: "e3" }, target: submit },
  ]);
  assert.equal(saved.steps.length, 3);
  const names = Object.keys(saved.params);
  assert.equal(names.length, 2);
  const first = names[0];
  const second = names[1];
  assert.ok(first !== undefined && second !== undefined);

  const sent: Action[] = [];
  const result = await recipes.replay(
    saved,
    { [first]: "Personal details", [second]: "Personal details" },
    () => page(START, [element("r1", relocate), element("r2", sponsor), element("r3", submit)]),
    (action) => {
      sent.push(action);
      return Promise.resolve();
    },
  );
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(sent, [
    { kind: "click", ref: "r1" },
    { kind: "click", ref: "r2" },
    { kind: "click", ref: "r3" },
  ]);
});

const RADIO_A = "A";
const RADIO_B = "B";

/** Same shape the engine records: the snapshot key, plus the radio options. */
function recordedRadio(element: PageElement): ElementKey {
  return Object.assign({}, element.key, { options: element.options ?? [] });
}

function radioForm(body: string): string {
  return `<!doctype html><html><body><form>${body}<button type="submit">Submit</button></form></body></html>`;
}

function allowLocal(url: string): Verdict {
  const parsed = new URL(url);
  if (parsed.hostname === "127.0.0.1") {
    return { effect: "allow", class: "navigate", reason: "Test rules allow this URL." };
  }
  return { effect: "deny", class: "navigate", reason: "Test rules deny this URL." };
}

async function serveHtml(
  html: string,
): Promise<{ origin: string; host: string; close: () => Promise<void> }> {
  const server: Server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const host = `127.0.0.1:${String(address.port)}`;
  return {
    origin: `http://${host}`,
    host,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
  };
}

async function checkedRadios(session: BrowserSession): Promise<string[]> {
  return session.page.evaluate(() =>
    [...document.querySelectorAll('input[type="radio"]')]
      .filter((input) => input instanceof HTMLInputElement && input.checked)
      .map((input) => (input.parentElement?.textContent ?? "").replace(/\s+/g, " ").trim()),
  );
}

async function withSnapshotRadioPage(
  html: string,
  run: (
    session: BrowserSession,
    recipes: ReturnType<typeof createRecipes>,
    startUrl: string,
    dir: string,
  ) => Promise<void>,
): Promise<void> {
  const site = await serveHtml(html);
  const egress = await startEgress({ denyDomains: [], allowPrivateHosts: [site.host] });
  let pool: BrowserPool | undefined;
  try {
    pool = await startBrowser(egress, allowLocal);
    const session = await pool.open({ url: site.origin });
    const { dir, recipes } = await tempRecipes();
    await run(session, recipes, site.origin, dir);
    await session.close();
  } finally {
    await pool?.close();
    await egress.close();
    await site.close();
  }
}

async function assertGroupedRadioReplay(html: string, groupLabel: string, recipeName: string): Promise<void> {
  await withSnapshotRadioPage(html, async (session, recipes, startUrl) => {
    const radio = session.state().elements.find((element) => element.key.role === "radio");
    assert.ok(radio);
    assert.equal(radio.key.label, groupLabel);
    assert.deepEqual(radio.options, [RADIO_A, RADIO_B]);
    assert.equal(
      session
        .state()
        .elements.some((element) => element.key.label === RADIO_A || element.key.label === RADIO_B),
      false,
    );

    const saved = await recipes.save(recipeName, startUrl, [
      { action: { kind: "click", ref: radio.ref }, target: recordedRadio(radio) },
    ]);
    const names = Object.keys(saved.params);
    assert.equal(names.length, 1);
    const param = names[0];
    assert.ok(param !== undefined);
    const step = saved.steps[0];
    assert.ok(step !== undefined && step.kind === "click");
    assert.equal(step.target.label, groupLabel);

    for (const answer of [RADIO_A, RADIO_B]) {
      await session.perform({ kind: "goto", url: startUrl });
      const sent: Action[] = [];
      const result = await recipes.replay(
        saved,
        { [param]: answer },
        () => session.state(),
        async (action) => {
          sent.push(action);
          await session.perform(action);
        },
      );
      assert.deepEqual(result, { ok: true });
      assert.equal(sent.length, 1);
      assert.deepEqual(await checkedRadios(session), [answer]);
    }

    for (const bad of ["unknown-option", groupLabel]) {
      await session.perform({ kind: "goto", url: startUrl });
      const before = await checkedRadios(session);
      const sent: Action[] = [];
      const result = await recipes.replay(
        saved,
        { [param]: bad },
        () => session.state(),
        async (action) => {
          sent.push(action);
          await session.perform(action);
        },
      );
      assert.equal(result.ok, false);
      assert.ok(!result.ok);
      assert.equal(result.step, 1);
      assert.match(result.reason, /option|match|answer/i);
      assert.equal(result.reason.includes(bad), false);
      assert.deepEqual(sent, []);
      assert.deepEqual(await checkedRadios(session), before);
    }
  });
}

test("replay selects A or B on a fieldset radio group from a real snapshot", async () => {
  await assertGroupedRadioReplay(
    radioForm(`<fieldset><legend>Personal details</legend>
      <label><input type="radio" name="reloc" value="a" /> A</label>
      <label><input type="radio" name="reloc" value="b" /> B</label>
    </fieldset>`),
    "Personal details",
    "fieldset-radio",
  );
});

test("replay selects A or B when the radio name is the snapshot label", async () => {
  await assertGroupedRadioReplay(
    radioForm(`<label><input type="radio" name="reloc" value="a" /> A</label>
      <label><input type="radio" name="reloc" value="b" /> B</label>`),
    "reloc",
    "named-radio",
  );
});

test("replay selects A or B on a radiogroup from a real snapshot", async () => {
  await assertGroupedRadioReplay(
    radioForm(`<div role="radiogroup" aria-label="Personal details">
      <label><input type="radio" name="reloc" value="a" /> A</label>
      <label><input type="radio" name="reloc" value="b" /> B</label>
    </div>`),
    "Personal details",
    "radiogroup-radio",
  );
});

test("two named radio groups with no fieldset replay both answers", async () => {
  const html = radioForm(`<label><input type="radio" name="reloc" value="ry" /> RelocYes</label>
    <label><input type="radio" name="reloc" value="rn" /> RelocNo</label>
    <label><input type="radio" name="visa" value="vy" /> VisaYes</label>
    <label><input type="radio" name="visa" value="vn" /> VisaNo</label>`);
  await withSnapshotRadioPage(html, async (session, recipes, startUrl, dir) => {
    const radios = session.state().elements.filter((element) => element.key.role === "radio");
    assert.equal(radios.length, 2);
    const reloc = radios.find((element) => element.key.label === "reloc");
    const visa = radios.find((element) => element.key.label === "visa");
    assert.ok(reloc);
    assert.ok(visa);
    assert.equal(reloc.key.group, undefined);
    assert.equal(visa.key.group, undefined);
    assert.deepEqual(reloc.options, ["RelocYes", "RelocNo"]);
    assert.deepEqual(visa.options, ["VisaYes", "VisaNo"]);

    const saved = await recipes.save("named-groups", startUrl, [
      { action: { kind: "click", ref: reloc.ref }, target: recordedRadio(reloc) },
      { action: { kind: "click", ref: visa.ref }, target: recordedRadio(visa) },
    ]);
    assert.deepEqual(Object.keys(saved.params).sort(), ["reloc", "visa"]);
    assert.equal(saved.steps.length, 2);
    const first = saved.steps[0];
    const second = saved.steps[1];
    assert.ok(first !== undefined && first.kind === "click");
    assert.ok(second !== undefined && second.kind === "click");
    assert.equal(first.target.label, "reloc");
    assert.equal(second.target.label, "visa");

    const body = await readFile(join(dir, `${saved.name}.json`), "utf8");
    for (const answer of ["RelocYes", "RelocNo", "VisaYes", "VisaNo"]) {
      assert.equal(JSON.stringify(saved).includes(answer), false, answer);
      assert.equal(body.includes(answer), false, answer);
    }

    await session.perform({ kind: "goto", url: startUrl });
    const result = await recipes.replay(
      saved,
      { reloc: "RelocNo", visa: "VisaYes" },
      () => session.state(),
      async (action) => {
        await session.perform(action);
      },
    );
    assert.deepEqual(result, { ok: true });
    assert.deepEqual((await checkedRadios(session)).sort(), ["RelocNo", "VisaYes"]);
  });
});

test("an unnamed radio click does not store the option label", async () => {
  const html = radioForm(`<label><input type="radio" value="yes" /> MARKER_UNNAMED_YES</label>
    <label><input type="radio" value="no" /> MARKER_UNNAMED_NO</label>`);
  await withSnapshotRadioPage(html, async (session, recipes, startUrl, dir) => {
    const radio = session.state().elements.find((element) => element.key.label === "MARKER_UNNAMED_YES");
    assert.ok(radio);
    assert.deepEqual(radio.options, ["MARKER_UNNAMED_YES"]);
    const saved = await recipes.save("unnamed-radio", startUrl, [
      { action: { kind: "click", ref: radio.ref }, target: recordedRadio(radio) },
    ]);
    const body = await readFile(join(dir, `${saved.name}.json`), "utf8");
    assert.equal(JSON.stringify(saved).includes("MARKER_UNNAMED_YES"), false);
    assert.equal(body.includes("MARKER_UNNAMED_YES"), false);
    assert.equal(body.includes("MARKER_UNNAMED_NO"), false);
  });
});

test("unnamed radio clicks replay from a real snapshot", async () => {
  await withSnapshotRadioPage(
    radioForm(`<label><input type="radio" value="a" /> Alpha</label>`),
    async (session, recipes, startUrl) => {
      const radio = session.state().elements.find((element) => element.key.role === "radio");
      assert.ok(radio);
      assert.equal(radio.key.label, "Alpha");
      assert.deepEqual(radio.options, ["Alpha"]);
      const saved = await recipes.save("one-unnamed-radio", startUrl, [
        { action: { kind: "click", ref: radio.ref }, target: recordedRadio(radio) },
      ]);
      const param = Object.keys(saved.params)[0];
      assert.ok(param !== undefined);
      await session.perform({ kind: "goto", url: startUrl });
      const result = await recipes.replay(
        saved,
        { [param]: "Alpha" },
        () => session.state(),
        async (action) => {
          await session.perform(action);
        },
      );
      assert.deepEqual(result, { ok: true });
      assert.deepEqual(await checkedRadios(session), ["Alpha"]);
    },
  );

  await withSnapshotRadioPage(
    radioForm(`<label><input type="radio" value="a" /> Alpha</label>
      <label><input type="radio" value="b" /> Beta</label>`),
    async (session, recipes, startUrl, dir) => {
      const radios = session.state().elements.filter((element) => element.key.role === "radio");
      assert.equal(radios.length, 2);
      const alpha = radios.find((element) => element.key.label === "Alpha");
      const beta = radios.find((element) => element.key.label === "Beta");
      assert.ok(alpha);
      assert.ok(beta);
      assert.deepEqual(alpha.options, ["Alpha"]);
      assert.deepEqual(beta.options, ["Beta"]);
      const saved = await recipes.save("two-unnamed-radios", startUrl, [
        { action: { kind: "click", ref: alpha.ref }, target: recordedRadio(alpha) },
        { action: { kind: "click", ref: beta.ref }, target: recordedRadio(beta) },
      ]);
      assert.equal(saved.steps.length, 2);
      const names = Object.keys(saved.params);
      assert.equal(names.length, 2);
      const first = names[0];
      const second = names[1];
      assert.ok(first !== undefined && second !== undefined);
      const body = await readFile(join(dir, `${saved.name}.json`), "utf8");
      assert.equal(body.includes("Alpha"), false);
      assert.equal(body.includes("Beta"), false);

      await session.perform({ kind: "goto", url: startUrl });
      const result = await recipes.replay(
        saved,
        { [first]: "Alpha", [second]: "Beta" },
        () => session.state(),
        async (action) => {
          await session.perform(action);
        },
      );
      assert.deepEqual(result, { ok: true });
      assert.deepEqual((await checkedRadios(session)).sort(), ["Alpha", "Beta"]);

      await session.perform({ kind: "goto", url: startUrl });
      const switched = await recipes.replay(
        saved,
        { [first]: "Beta", [second]: "Alpha" },
        () => session.state(),
        async (action) => {
          await session.perform(action);
        },
      );
      assert.deepEqual(switched, { ok: true });
      assert.deepEqual((await checkedRadios(session)).sort(), ["Alpha", "Beta"]);
    },
  );
});

test("a radio click saved without options does not store the answer", async () => {
  const { dir, recipes } = await tempRecipes();
  const answer = "MARKER_RADIO_NO_OPTIONS";
  const saved = await recipes.save("radio-no-options", START, [
    { action: { kind: "click", ref: "e1" }, target: key("radio", answer) },
  ]);
  const body = await readFile(join(dir, `${saved.name}.json`), "utf8");
  assert.equal(body.includes(answer), false);
  assert.equal(JSON.stringify(saved).includes(answer), false);
  const click = saved.steps[0];
  assert.ok(click !== undefined && click.kind === "click");
  assert.equal(click.target.label, "");
  for (const label of Object.values(saved.params)) {
    assert.equal(label.includes(answer), false);
  }
  for (const name of Object.keys(saved.params)) {
    assert.equal(name.includes("marker"), false);
  }
});

test("loading an older choice click blanks the stored answer", async () => {
  const { dir, recipes } = await tempRecipes();
  const cases = [
    ["legacy-radio", "radio", "MARKER_LEGACY_RADIO"],
    ["legacy-checkbox", "checkbox", "MARKER_LEGACY_CHECK"],
    ["legacy-switch", "switch", "MARKER_LEGACY_SWITCH"],
  ] as const;
  for (const [name, role, answer] of cases) {
    await writeFile(
      join(dir, `${name}.json`),
      JSON.stringify({
        version: 1,
        name,
        startUrl: START,
        params: {},
        steps: [{ kind: "click", target: key(role, answer) }],
      }),
      "utf8",
    );
    const loaded = await recipes.load(name);
    assert.equal(JSON.stringify(loaded).includes(answer), false, answer);
    const click = loaded.steps[0];
    assert.ok(click !== undefined && click.kind === "click");
    assert.equal(click.target.label, "");
    assert.equal(typeof click.param, "string");
    for (const label of Object.values(loaded.params)) {
      assert.equal(label.includes(answer), false, answer);
    }
  }
});
