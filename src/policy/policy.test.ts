import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Action, ActionClass, Effect, ElementKey, PageElement, PageState, Rules } from "../contracts.ts";
import { PolicyEngine } from "./engine.ts";
import { createActionLog, loadPolicy } from "./index.ts";

const PAGE = "https://jobs.example.test/apply?session=MARKER_QUERY#MARKER_FRAG";

let dir: string;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "nibble-policy-"));
});

after(async () => {
  await rm(dir, { recursive: true, force: true });
});

function key(role: string, label: string): ElementKey {
  return { role, label, nth: 0, frames: [] };
}

function element(partial: Partial<PageElement> & Pick<PageElement, "ref" | "key">): PageElement {
  return partial;
}

function page(elements: PageElement[], url = PAGE): PageState {
  return {
    documentId: "doc-1",
    url,
    title: "Apply",
    content: "form",
    elements,
    messages: [],
  };
}

async function writeRules(name: string, value: unknown): Promise<string> {
  const file = path.join(dir, name);
  await writeFile(file, typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`);
  return file;
}

async function policyFrom(name: string, value: unknown) {
  return loadPolicy(await writeRules(name, value));
}

const defaults = {
  approval: "final",
  actions: {},
  allowDomains: "any",
  denyDomains: [],
  allowPrivateHosts: [],
  uploadRoots: [] as string[],
  dryRun: false,
};

const tableElements = {
  name: element({ ref: "e1", key: key("textbox", "Full name"), inputType: "text" }),
  password: element({ ref: "e2", key: key("textbox", "Password"), inputType: "password" }),
  topic: element({ ref: "e3", key: key("combobox", "Topic"), inputType: "select" }),
  terms: element({ ref: "e4", key: key("checkbox", "I accept the terms"), inputType: "checkbox" }),
  message: element({ ref: "e5", key: key("textbox", "Message"), inputType: "textarea" }),
  search: element({ ref: "e6", key: key("searchbox", "Search"), inputType: "search" }),
  country: element({ ref: "e7", key: key("combobox", "Country") }),
  next: element({ ref: "e8", key: key("button", "Next"), inputType: "submit" }),
  send: element({ ref: "e9", key: key("button", "Send message"), inputType: "submit" }),
  blank: element({ ref: "e10", key: key("button", ""), inputType: "submit" }),
  pay: element({ ref: "e11", key: key("button", "Pay now"), inputType: "button" }),
  apply: element({ ref: "e12", key: key("button", "Apply"), inputType: "button" }),
  buy: element({ ref: "e13", key: key("button", "Buy"), inputType: "button" }),
  publish: element({ ref: "e14", key: key("button", "Publish"), inputType: "button" }),
  remove: element({ ref: "e15", key: key("button", "Delete"), inputType: "button" }),
  confirm: element({ ref: "e16", key: key("button", "Confirm"), inputType: "button" }),
  back: element({ ref: "e17", key: key("button", "Back"), inputType: "button" }),
  resume: element({ ref: "e18", key: key("button", "Resume"), inputType: "file" }),
  proceed: element({ ref: "e19", key: key("button", "Proceed"), inputType: "submit" }),
};

test("table test covers every rule including Enter in a normal text field", async () => {
  const uploadRoot = path.join(dir, "uploads-table");
  await mkdir(uploadRoot, { recursive: true });
  const inside = path.join(uploadRoot, "resume.pdf");
  await writeFile(inside, "pdf");
  const policy = await policyFrom("table-rules.json", { ...defaults, uploadRoots: [uploadRoot] });
  const state = page(Object.values(tableElements));

  const rows: {
    name: string;
    action: Action;
    class: ActionClass;
    effect: Effect;
  }[] = [
    {
      name: "goto https is navigate",
      action: { kind: "goto", url: "https://jobs.example.test/apply" },
      class: "navigate",
      effect: "allow",
    },
    {
      name: "goto javascript is denied",
      action: { kind: "goto", url: "javascript:alert(1)" },
      class: "navigate",
      effect: "deny",
    },
    {
      name: "goto file is denied",
      action: { kind: "goto", url: "file:///etc/passwd" },
      class: "navigate",
      effect: "deny",
    },
    {
      name: "fill text is input",
      action: { kind: "fill", ref: "e1", value: "Sam" },
      class: "input",
      effect: "allow",
    },
    {
      name: "fill password is password",
      action: { kind: "fill", ref: "e2", value: "secret" },
      class: "password",
      effect: "deny",
    },
    {
      name: "select is input",
      action: { kind: "select", ref: "e3", values: ["Support"] },
      class: "input",
      effect: "allow",
    },
    {
      name: "check is input",
      action: { kind: "check", ref: "e4", checked: true },
      class: "input",
      effect: "allow",
    },
    {
      name: "click Next submit is click",
      action: { kind: "click", ref: "e8" },
      class: "click",
      effect: "allow",
    },
    {
      name: "click Send message is irreversible",
      action: { kind: "click", ref: "e9" },
      class: "irreversible",
      effect: "ask",
    },
    {
      name: "unlabelled button is irreversible",
      action: { kind: "click", ref: "e10" },
      class: "irreversible",
      effect: "ask",
    },
    {
      name: "click Pay now is irreversible",
      action: { kind: "click", ref: "e11" },
      class: "irreversible",
      effect: "ask",
    },
    {
      name: "click Apply is irreversible",
      action: { kind: "click", ref: "e12" },
      class: "irreversible",
      effect: "ask",
    },
    {
      name: "click Buy is irreversible",
      action: { kind: "click", ref: "e13" },
      class: "irreversible",
      effect: "ask",
    },
    {
      name: "click Publish is irreversible",
      action: { kind: "click", ref: "e14" },
      class: "irreversible",
      effect: "ask",
    },
    {
      name: "click Delete is irreversible",
      action: { kind: "click", ref: "e15" },
      class: "irreversible",
      effect: "ask",
    },
    {
      name: "click Confirm is irreversible",
      action: { kind: "click", ref: "e16" },
      class: "irreversible",
      effect: "ask",
    },
    {
      name: "click Back is click",
      action: { kind: "click", ref: "e17" },
      class: "click",
      effect: "allow",
    },
    {
      name: "Enter in a normal text field is irreversible",
      action: { kind: "press", ref: "e1", key: "Enter" },
      class: "irreversible",
      effect: "ask",
    },
    {
      name: "Enter in a textarea is input",
      action: { kind: "press", ref: "e5", key: "Enter" },
      class: "input",
      effect: "allow",
    },
    {
      name: "Enter in a search box is input",
      action: { kind: "press", ref: "e6", key: "Enter" },
      class: "input",
      effect: "allow",
    },
    {
      name: "Enter in a combobox is input",
      action: { kind: "press", ref: "e7", key: "Enter" },
      class: "input",
      effect: "allow",
    },
    {
      name: "Enter on a submit button is classified as a click",
      action: { kind: "press", ref: "e9", key: "Enter" },
      class: "irreversible",
      effect: "ask",
    },
    {
      name: "Space on Next is classified as a click",
      action: { kind: "press", ref: "e8", key: "Space" },
      class: "click",
      effect: "allow",
    },
    {
      name: "Shift+Enter in a normal text field is irreversible",
      action: { kind: "press", ref: "e1", key: "Shift+Enter" },
      class: "irreversible",
      effect: "ask",
    },
    {
      name: "NumpadEnter in a normal text field is irreversible",
      action: { kind: "press", ref: "e1", key: "NumpadEnter" },
      class: "irreversible",
      effect: "ask",
    },
    {
      name: "Control+Enter in a normal text field is irreversible",
      action: { kind: "press", ref: "e1", key: "Control+Enter" },
      class: "irreversible",
      effect: "ask",
    },
    {
      name: "literal space on a Proceed submit button is classified as a click",
      action: { kind: "press", ref: "e19", key: " " },
      class: "irreversible",
      effect: "ask",
    },
    {
      name: "Shift+Space on a Proceed submit button is classified as a click",
      action: { kind: "press", ref: "e19", key: "Shift+Space" },
      class: "irreversible",
      effect: "ask",
    },
    {
      name: "key aliases classify like their canonical keys on a text field",
      action: { kind: "press", ref: "e1", key: "\n" },
      class: "irreversible",
      effect: "ask",
    },
    {
      name: "modified key aliases classify like their canonical keys on a text field",
      action: { kind: "press", ref: "e1", key: "Shift+\n" },
      class: "irreversible",
      effect: "ask",
    },
    {
      name: "further key aliases classify like their canonical keys on a text field",
      action: { kind: "press", ref: "e1", key: "\r" },
      class: "irreversible",
      effect: "ask",
    },
    {
      name: "further modified key aliases classify like their canonical keys on a text field",
      action: { kind: "press", ref: "e1", key: "Control+\r" },
      class: "irreversible",
      effect: "ask",
    },
    {
      name: "key aliases classify like their canonical keys on a labelled button",
      action: { kind: "press", ref: "e11", key: "\n" },
      class: "irreversible",
      effect: "ask",
    },
    {
      name: "further key aliases classify like their canonical keys on a labelled button",
      action: { kind: "press", ref: "e11", key: "\r" },
      class: "irreversible",
      effect: "ask",
    },
    {
      name: "space aliases classify like Space on a submit button",
      action: { kind: "press", ref: "e19", key: "Space" },
      class: "irreversible",
      effect: "ask",
    },
    {
      name: "recognised non-submit keys stay input",
      action: { kind: "press", ref: "e1", key: "Tab" },
      class: "input",
      effect: "allow",
    },
    {
      name: "unrecognised keys are denied",
      action: { kind: "press", ref: "e1", key: "NotARealKey" },
      class: "irreversible",
      effect: "deny",
    },
    {
      name: "upload inside a root uses the upload effect",
      action: { kind: "upload", ref: "e18", path: inside },
      class: "upload",
      effect: "allow",
    },
  ];

  for (const row of rows) {
    const verdict =
      row.action.kind === "goto"
        ? policy.checkUrl(row.action.url)
        : await policy.checkAction(row.action, state);
    if (row.action.kind === "goto" && row.effect === "allow") {
      const actionVerdict = await policy.checkAction(row.action, state);
      assert.equal(actionVerdict.class, row.class, row.name);
      assert.equal(actionVerdict.effect, row.effect, row.name);
    }
    assert.equal(verdict.class, row.class, row.name);
    assert.equal(verdict.effect, row.effect, row.name);
  }
});

test("upload is denied for ../ paths and for a symlink that leads outside a root", async () => {
  const root = path.join(dir, "upload-root");
  const outside = path.join(dir, "outside");
  await mkdir(root, { recursive: true });
  await mkdir(outside, { recursive: true });
  const secret = path.join(outside, "secret.txt");
  await writeFile(secret, "secret");
  const traversal = path.join(root, "..", "outside", "secret.txt");
  const link = path.join(root, "escape.txt");
  await symlink(secret, link);
  const policy = await policyFrom("upload-rules.json", { ...defaults, uploadRoots: [root] });
  const state = page([tableElements.resume]);

  const escaped = await policy.checkAction({ kind: "upload", ref: "e18", path: traversal }, state);
  assert.equal(escaped.effect, "deny");
  assert.equal(escaped.class, "upload");

  const linked = await policy.checkAction({ kind: "upload", ref: "e18", path: link }, state);
  assert.equal(linked.effect, "deny");
  assert.equal(await realpath(link), await realpath(secret));
});

test("dryRun denies submit even when irreversible is allow", async () => {
  const policy = await policyFrom("dry-run.json", {
    ...defaults,
    dryRun: true,
    actions: { irreversible: "allow" },
  });
  const state = page([tableElements.send]);
  const verdict = await policy.checkAction({ kind: "click", ref: "e9" }, state);
  assert.equal(verdict.class, "irreversible");
  assert.equal(verdict.effect, "deny");
});

test("submit-capable key presses stay irreversible under dryRun", async () => {
  const policy = await policyFrom("dry-run-keys.json", {
    ...defaults,
    dryRun: true,
    actions: { irreversible: "allow" },
  });
  const presses: Action[] = [
    { kind: "press", ref: "e1", key: "Shift+Enter" },
    { kind: "press", ref: "e1", key: "NumpadEnter" },
    { kind: "press", ref: "e1", key: "Control+Enter" },
    { kind: "press", ref: "e1", key: "\n" },
    { kind: "press", ref: "e1", key: "Shift+\n" },
    { kind: "press", ref: "e1", key: "\r" },
    { kind: "press", ref: "e1", key: "Control+\r" },
    { kind: "press", ref: "e19", key: " " },
    { kind: "press", ref: "e19", key: "Shift+Space" },
    { kind: "press", ref: "e11", key: "\n" },
  ];
  const dryState = page([tableElements.name, tableElements.proceed, tableElements.pay]);
  for (const action of presses) {
    const verdict = await policy.checkAction(action, dryState);
    assert.equal(verdict.class, "irreversible");
    assert.equal(verdict.effect, "deny");
  }
});

test("domain matching accepts subdomains and rejects lookalikes", async () => {
  const policy = await policyFrom("domains.json", {
    ...defaults,
    allowDomains: ["example.com", "notevil.example"],
    denyDomains: ["evil.example"],
  });

  assert.equal(policy.checkUrl("https://example.com/path").effect, "allow");
  assert.equal(policy.checkUrl("https://www.example.com/path").effect, "allow");
  assert.equal(policy.checkUrl("https://a.b.example.com/path").effect, "allow");
  assert.equal(policy.checkUrl("https://notexample.com/path").effect, "deny");
  assert.equal(policy.checkUrl("https://example.com.evil.test/path").effect, "deny");
  assert.equal(policy.checkUrl("https://evil.example/path").effect, "deny");
  assert.equal(policy.checkUrl("https://sub.evil.example/path").effect, "deny");
  assert.equal(policy.checkUrl("https://notevil.example/path").effect, "allow");
});

test("trailing dots are normalised before domain rules", async () => {
  const denied = await policyFrom("deny-trailing-dots.json", {
    ...defaults,
    denyDomains: ["example.com"],
  });
  assert.equal(denied.checkUrl("https://example.com../").effect, "deny");
  assert.equal(denied.checkUrl("https://sub.example.com../").effect, "deny");
  assert.equal(denied.checkUrl("https://example.com./").effect, "deny");

  const allowed = await policyFrom("allow-trailing-dots.json", {
    ...defaults,
    allowDomains: ["example.com"],
    denyDomains: [],
  });
  assert.equal(allowed.checkUrl("https://example.com../").effect, "allow");
  assert.equal(allowed.checkUrl("https://sub.example.com../").effect, "allow");
  assert.equal(allowed.checkUrl("https://other.test../").effect, "deny");
  assert.equal(allowed.checkUrl("https://notexample.com../").effect, "deny");
});

test("internationalized deny domains match punycode request hosts", async () => {
  const policy = await policyFrom("idn-domains.json", {
    ...defaults,
    denyDomains: ["münchen.test"],
  });
  assert.equal(policy.checkUrl("https://münchen.test/").effect, "deny");
  assert.equal(policy.checkUrl("https://xn--mnchen-3ya.test/").effect, "deny");
  assert.equal(policy.checkUrl("https://shop.münchen.test/").effect, "deny");
  assert.equal(policy.checkUrl("https://notmünchen.test/").effect, "allow");
});

test("malformed domain entries prevent startup", async () => {
  const wildcard = await writeRules("wildcard-domain.json", {
    ...defaults,
    denyDomains: ["*.blocked.test"],
  });
  const urlEntry = await writeRules("url-domain.json", {
    ...defaults,
    denyDomains: ["https://blocked.test"],
  });
  const allowWildcard = await writeRules("allow-wildcard.json", {
    ...defaults,
    allowDomains: ["*.example.com"],
  });
  await assert.rejects(() => loadPolicy(wildcard), /bare domain|domain/i);
  await assert.rejects(() => loadPolicy(urlEntry), /bare domain|domain/i);
  await assert.rejects(() => loadPolicy(allowWildcard), /bare domain|domain/i);
});

test("a malformed rules file prevents startup", async () => {
  const badJson = await writeRules("bad-json.json", "{");
  const unknownKey = await writeRules("unknown-key.json", { ...defaults, extra: true });
  const badApproval = await writeRules("bad-approval.json", { ...defaults, approval: "maybe" });
  const badActions = await writeRules("bad-actions.json", { ...defaults, actions: { upload: "maybe" } });
  await assert.rejects(() => loadPolicy(badJson), /invalid|malformed|json/i);
  await assert.rejects(() => loadPolicy(unknownKey), /unknown/i);
  await assert.rejects(() => loadPolicy(badApproval), /approval/i);
  await assert.rejects(() => loadPolicy(badActions), /actions|effect/i);
});

test("explicit null values in a rules file prevent startup", async () => {
  const nulls = await writeRules("null-fields.json", { denyDomains: null, dryRun: null });
  const nullApproval = await writeRules("null-approval.json", { ...defaults, approval: null });
  const nullAllow = await writeRules("null-allow.json", { ...defaults, allowDomains: null });
  await assert.rejects(() => loadPolicy(nulls), /invalid|denyDomains|dryRun/i);
  await assert.rejects(() => loadPolicy(nullApproval), /approval/i);
  await assert.rejects(() => loadPolicy(nullAllow), /allowDomains/i);
});

test("each approval level gives the table effects and an override changes only its own class", async () => {
  const expected: Record<string, Rules["actions"]> = {
    everything: {
      navigate: "ask",
      input: "ask",
      click: "ask",
      upload: "ask",
      irreversible: "ask",
      password: "deny",
    },
    final: {
      navigate: "allow",
      input: "allow",
      click: "allow",
      upload: "allow",
      irreversible: "ask",
      password: "deny",
    },
    yolo: {
      navigate: "allow",
      input: "allow",
      click: "allow",
      upload: "allow",
      irreversible: "allow",
      password: "deny",
    },
  };

  for (const [approval, actions] of Object.entries(expected)) {
    const policy = await policyFrom(`${approval}.json`, { ...defaults, approval });
    assert.deepEqual(policy.rules.actions, actions, approval);
  }

  const overridden = await policyFrom("override.json", {
    ...defaults,
    approval: "final",
    actions: { upload: "ask" },
  });
  assert.deepEqual(overridden.rules.actions, { ...expected.final, upload: "ask" });
});

test("yolo still refuses a denied domain, a private address and an upload outside uploadRoots, and prints its warning", async () => {
  const root = path.join(dir, "yolo-root");
  await mkdir(root, { recursive: true });
  const outside = path.join(dir, "yolo-outside.txt");
  await writeFile(outside, "nope");

  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  try {
    const policy = await policyFrom("yolo.json", {
      ...defaults,
      approval: "yolo",
      denyDomains: ["blocked.test"],
      uploadRoots: [root],
    });
    assert.match(warnings.join("\n"), /yolo/i);
    assert.equal(policy.checkUrl("https://blocked.test/app").effect, "deny");
    assert.equal(policy.checkUrl("https://ads.blocked.test/app").effect, "deny");
    assert.equal(policy.checkUrl("http://127.0.0.1/").effect, "deny");
    assert.equal(policy.checkUrl("http://169.254.169.254/latest/meta-data/").effect, "deny");
    assert.equal(policy.checkUrl("http://[::1]/").effect, "deny");
    assert.equal(policy.checkUrl("http://10.0.0.1/").effect, "deny");
    const state = page([tableElements.resume, tableElements.send]);
    const upload = await policy.checkAction({ kind: "upload", ref: "e18", path: outside }, state);
    assert.equal(upload.effect, "deny");
    const submit = await policy.checkAction({ kind: "click", ref: "e9" }, state);
    assert.equal(submit.effect, "allow");
  } finally {
    console.warn = original;
  }
});

test("after filling a field with a unique marker, the marker is absent from the log", async () => {
  const marker = `MARKER_${String(Date.now())}_UNIQUE_VALUE`;
  const logFile = path.join(dir, "actions.jsonl");
  const log = createActionLog(logFile);
  const policy = await loadPolicy(path.join(dir, "missing-security.json"));
  const state = page([tableElements.name]);
  const action: Action = { kind: "fill", ref: "e1", value: marker };
  const verdict = await policy.checkAction(action, state);
  assert.equal(verdict.effect, "allow");

  await log.append({
    session: "s1",
    event: "action",
    url: `https://jobs.example.test/apply?token=${marker}#${marker}`,
    action: "fill",
    target: tableElements.name.key,
    effect: verdict.effect,
    ok: true,
    detail: "filled Full name",
  });

  const written = await readFile(logFile, "utf8");
  assert.equal(written.includes(marker), false);
  const line = JSON.parse(written.trim()) as { url: string; timestamp?: string; target?: ElementKey };
  assert.equal(line.url, "https://jobs.example.test/apply");
  assert.equal(typeof line.timestamp, "string");
  assert.deepEqual(line.target, tableElements.name.key);
  assert.equal((await stat(logFile)).mode & 0o777, 0o600);
});

test("action log creates a missing directory before the first append", async () => {
  const parent = path.join(dir, "missing-log-parent", "nibble");
  const logFile = path.join(parent, "actions.jsonl");
  const log = createActionLog(logFile);
  await log.append({
    session: "s1",
    event: "open",
    url: "https://jobs.example.test/apply",
    ok: true,
  });
  assert.equal((await stat(parent)).mode & 0o777, 0o700);
  assert.equal((await stat(logFile)).mode & 0o777, 0o600);
  const written = await readFile(logFile, "utf8");
  assert.equal(written.trim().length > 0, true);
});

test("missing rules file uses defaults", async () => {
  const policy = await loadPolicy(path.join(dir, "does-not-exist.json"));
  assert.equal(policy.rules.dryRun, false);
  assert.equal(policy.rules.allowDomains, "any");
  assert.deepEqual(policy.rules.denyDomains, []);
  assert.deepEqual(policy.rules.actions, {
    navigate: "allow",
    input: "allow",
    click: "allow",
    upload: "allow",
    irreversible: "ask",
    password: "deny",
  });
});

test("a rules file cannot allow or ask for password fills", async () => {
  for (const approval of ["everything", "final", "yolo"]) {
    for (const effect of ["allow", "ask"]) {
      const file = await writeRules(`password-${approval}-${effect}.json`, {
        ...defaults,
        approval,
        actions: { password: effect },
      });
      await assert.rejects(() => loadPolicy(file), /password/i, `${approval} with password ${effect}`);
    }
  }

  const explicitDeny = await policyFrom("password-deny.json", {
    ...defaults,
    approval: "yolo",
    actions: { password: "deny" },
  });
  assert.equal(explicitDeny.rules.actions.password, "deny");
  const verdict = await explicitDeny.checkAction(
    { kind: "fill", ref: "e2", value: "secret" },
    page([tableElements.password]),
  );
  assert.equal(verdict.class, "password");
  assert.equal(verdict.effect, "deny");
});

test("password fills are denied even when the resolved rules say allow", async () => {
  const rules: Rules = {
    allowDomains: "any",
    denyDomains: [],
    allowPrivateHosts: [],
    actions: {
      navigate: "allow",
      input: "allow",
      click: "allow",
      upload: "allow",
      irreversible: "allow",
      password: "allow",
    },
    uploadRoots: [],
    dryRun: false,
  };
  const policy = new PolicyEngine(rules);
  const verdict = await policy.checkAction(
    { kind: "fill", ref: "e2", value: "secret" },
    page([tableElements.password]),
  );
  assert.equal(verdict.class, "password");
  assert.equal(verdict.effect, "deny");
});

test("the password field check ignores upper and lower case", async () => {
  const policy = await policyFrom("password-case.json", { ...defaults, approval: "yolo" });
  for (const inputType of ["password", "Password", "PASSWORD", "pAsSwOrD"]) {
    const field = element({ ref: "p1", key: key("textbox", "Secret"), inputType });
    const verdict = await policy.checkAction({ kind: "fill", ref: "p1", value: "secret" }, page([field]));
    assert.equal(verdict.class, "password", inputType);
    assert.equal(verdict.effect, "deny", inputType);
  }
});

test("key presses on a password field are denied except Enter", async () => {
  const policy = await policyFrom("password-press.json", { ...defaults, approval: "yolo" });
  const denied = [
    "a",
    "KeyA",
    "Z",
    "7",
    "Digit7",
    "Control+V",
    "Meta+V",
    "Shift+A",
    "Space",
    " ",
    "Backspace",
    "Tab",
  ];
  for (const inputType of ["password", "PASSWORD"]) {
    const field = element({ ref: "p1", key: key("textbox", "Secret"), inputType });
    for (const pressed of denied) {
      const verdict = await policy.checkAction({ kind: "press", ref: "p1", key: pressed }, page([field]));
      assert.equal(verdict.class, "password", `${inputType} ${JSON.stringify(pressed)}`);
      assert.equal(verdict.effect, "deny", `${inputType} ${JSON.stringify(pressed)}`);
    }
  }
});

test("Enter on a password field still submits as irreversible", async () => {
  const policy = await policyFrom("password-enter.json", { ...defaults, approval: "yolo" });
  for (const pressed of ["Enter", "NumpadEnter", "Shift+Enter", "\n", "\r"]) {
    const verdict = await policy.checkAction(
      { kind: "press", ref: "e2", key: pressed },
      page([tableElements.password]),
    );
    assert.equal(verdict.class, "irreversible", JSON.stringify(pressed));
    assert.equal(verdict.effect, "allow", JSON.stringify(pressed));
  }
  const dry = await policyFrom("password-enter-dry.json", { ...defaults, approval: "yolo", dryRun: true });
  const dryVerdict = await dry.checkAction(
    { kind: "press", ref: "e2", key: "Enter" },
    page([tableElements.password]),
  );
  assert.equal(dryVerdict.effect, "deny");
});

test("password key presses are denied even when the resolved rules say allow", async () => {
  const rules: Rules = {
    allowDomains: "any",
    denyDomains: [],
    allowPrivateHosts: [],
    actions: {
      navigate: "allow",
      input: "allow",
      click: "allow",
      upload: "allow",
      irreversible: "allow",
      password: "allow",
    },
    uploadRoots: [],
    dryRun: false,
  };
  const policy = new PolicyEngine(rules);
  const field = element({ ref: "p1", key: key("button", "Secret"), inputType: "password" });
  for (const pressed of ["a", "Control+V", "Space"]) {
    const verdict = await policy.checkAction({ kind: "press", ref: "p1", key: pressed }, page([field]));
    assert.equal(verdict.class, "password", pressed);
    assert.equal(verdict.effect, "deny", pressed);
  }
});

test("key presses on other fields are unchanged", async () => {
  const policy = await policyFrom("press-other.json", { ...defaults });
  const field = element({ ref: "t1", key: key("textbox", "Name"), inputType: "text" });
  for (const pressed of ["a", "Control+V", "Tab"]) {
    const verdict = await policy.checkAction({ kind: "press", ref: "t1", key: pressed }, page([field]));
    assert.equal(verdict.class, "input", pressed);
    assert.equal(verdict.effect, "allow", pressed);
  }
});

const CHOICE_MARKER = "[choice]";

function choiceKey(role: string, label: string, group?: string): ElementKey {
  return group === undefined
    ? { role, label, nth: 2, frames: ["https://jobs.example.test/frame"] }
    : { role, label, group, nth: 2, frames: ["https://jobs.example.test/frame"] };
}

async function appendAndRead(
  name: string,
  entry: {
    action?: Action["kind"];
    target?: ElementKey;
    event?: "action" | "approval";
    effect?: Effect;
    detail?: string;
  },
): Promise<{ written: string; line: { action?: string; target?: ElementKey; detail?: string } }> {
  const logFile = path.join(dir, name);
  const log = createActionLog(logFile);
  await log.append({
    session: "s1",
    event: entry.event ?? "action",
    url: PAGE,
    ok: true,
    ...(entry.action === undefined ? {} : { action: entry.action }),
    ...(entry.target === undefined ? {} : { target: entry.target }),
    ...(entry.effect === undefined ? {} : { effect: entry.effect }),
    ...(entry.detail === undefined ? {} : { detail: entry.detail }),
  });
  const written = await readFile(logFile, "utf8");
  return {
    written,
    line: JSON.parse(written.trim()) as { action?: string; target?: ElementKey; detail?: string },
  };
}

function assertChoiceLoggedLikeTypedInput(
  written: string,
  line: { target?: ElementKey; detail?: string },
  role: string,
  chosen: string,
  group?: string,
): void {
  assert.equal(written.includes(chosen), false);
  assert.ok(line.target);
  assert.equal(line.target.role, role);
  assert.equal(line.target.label, CHOICE_MARKER);
  assert.equal(line.target.nth, 2);
  assert.deepEqual(line.target.frames, ["https://jobs.example.test/frame"]);
  if (group !== undefined) assert.equal(line.target.group, group);
  if (line.detail !== undefined) assert.equal(line.detail.includes(chosen), false);
}

test("a checkbox click is logged like typed input", async () => {
  const chosen = "MARKER_CHECKBOX_YES";
  const { written, line } = await appendAndRead("choice-checkbox.jsonl", {
    action: "click",
    target: choiceKey("checkbox", chosen, "Terms"),
    detail: `click ${chosen}`,
  });
  assertChoiceLoggedLikeTypedInput(written, line, "checkbox", chosen, "Terms");
});

test("a radio click is logged like typed input", async () => {
  const chosen = "MARKER_RADIO_RELOCATE";
  const { written, line } = await appendAndRead("choice-radio.jsonl", {
    action: "click",
    target: choiceKey("radio", chosen, "Relocate"),
    detail: `click ${chosen}`,
  });
  assertChoiceLoggedLikeTypedInput(written, line, "radio", chosen, "Relocate");
});

test("an unnamed radio click is logged without the answer label", async () => {
  const chosen = "MARKER_UNNAMED_RADIO_X";
  const target: ElementKey = { role: "radio", label: chosen, nth: 0, frames: [] };
  const { written, line } = await appendAndRead("choice-unnamed-radio.jsonl", {
    action: "click",
    target,
    detail: `click "${chosen}"`,
  });
  assert.equal(written.includes(chosen), false);
  assert.ok(line.target);
  assert.equal(line.target.role, "radio");
  assert.equal(line.target.label, CHOICE_MARKER);
  assert.equal(line.target.group, undefined);
  assert.equal(line.target.nth, 0);
  assert.deepEqual(line.target.frames, []);
  assert.equal(line.detail, `click "${CHOICE_MARKER}"`);
});

test("a radiogroup radio click is logged without the chosen option", async () => {
  const group = "Relocation";
  const chosen = "MARKER_RADIOGROUP_YES";
  const other = "MARKER_RADIOGROUP_NO";
  const target: ElementKey = { role: "radio", label: group, group, nth: 0, frames: [] };
  const snapshot = element({
    ref: "e5",
    key: target,
    options: [chosen, other],
    value: chosen,
  });
  const logFile = path.join(dir, "choice-radiogroup.jsonl");
  const log = createActionLog(logFile);
  for (const action of ["click", "select"] as const) {
    await log.append({
      session: "s1",
      event: "action",
      url: PAGE,
      action,
      target: snapshot.key,
      effect: "allow",
      ok: true,
      detail: "held",
    });
  }
  const written = await readFile(logFile, "utf8");
  assert.equal(written.includes(chosen), false);
  assert.equal(written.includes(other), false);
  const lines = written
    .trim()
    .split("\n")
    .map((row) => JSON.parse(row) as { action?: string; target?: ElementKey; detail?: string });
  assert.equal(lines.length, 2);
  for (const line of lines) {
    assert.ok(line.target);
    assert.equal(line.target.role, "radio");
    assert.equal(line.target.label, CHOICE_MARKER);
    assert.equal(line.target.group, group);
    assert.equal(line.detail, "held");
  }
});

test("an option click is logged like typed input", async () => {
  const chosen = "MARKER_OPTION_CANADA";
  const { written, line } = await appendAndRead("choice-option.jsonl", {
    action: "click",
    target: choiceKey("option", chosen),
    detail: `click ${chosen}`,
  });
  assertChoiceLoggedLikeTypedInput(written, line, "option", chosen);
});

test("a switch click is logged like typed input", async () => {
  const chosen = "MARKER_SWITCH_ALERTS";
  const { written, line } = await appendAndRead("choice-switch.jsonl", {
    action: "click",
    target: choiceKey("switch", chosen),
    detail: `click ${chosen}`,
  });
  assertChoiceLoggedLikeTypedInput(written, line, "switch", chosen);
});

test("a menuitemcheckbox click is logged like typed input", async () => {
  const chosen = "MARKER_MENU_CHECK";
  const { written, line } = await appendAndRead("choice-menuitemcheckbox.jsonl", {
    action: "click",
    target: choiceKey("menuitemcheckbox", chosen),
    detail: `click ${chosen}`,
  });
  assertChoiceLoggedLikeTypedInput(written, line, "menuitemcheckbox", chosen);
});

test("a menuitemradio click is logged like typed input", async () => {
  const chosen = "MARKER_MENU_RADIO";
  const { written, line } = await appendAndRead("choice-menuitemradio.jsonl", {
    action: "click",
    target: choiceKey("menuitemradio", chosen),
    detail: `click ${chosen}`,
  });
  assertChoiceLoggedLikeTypedInput(written, line, "menuitemradio", chosen);
});

test("a combobox selection is logged like typed input", async () => {
  const chosen = "MARKER_COMBO_GERMANY";
  const { written, line } = await appendAndRead("choice-combobox.jsonl", {
    action: "select",
    target: choiceKey("combobox", chosen),
    detail: `choose ${chosen}`,
  });
  assertChoiceLoggedLikeTypedInput(written, line, "combobox", chosen);
});

test("a listbox selection is logged like typed input", async () => {
  const chosen = "MARKER_LIST_BLUE";
  const { written, line } = await appendAndRead("choice-listbox.jsonl", {
    action: "select",
    target: choiceKey("listbox", chosen),
    detail: `choose ${chosen}`,
  });
  assertChoiceLoggedLikeTypedInput(written, line, "listbox", chosen);
});

test("a checkbox check is logged like typed input", async () => {
  const chosen = "MARKER_CHECK_ACCEPT";
  const { written, line } = await appendAndRead("choice-check.jsonl", {
    action: "check",
    target: choiceKey("checkbox", chosen),
    detail: `tick ${chosen}`,
  });
  assertChoiceLoggedLikeTypedInput(written, line, "checkbox", chosen);
});

test("a held choice click is logged like typed input", async () => {
  const chosen = "MARKER_HELD_RADIO";
  const { written, line } = await appendAndRead("choice-held.jsonl", {
    action: "click",
    target: choiceKey("radio", chosen),
    effect: "ask",
    detail: `held ${chosen}`,
  });
  assertChoiceLoggedLikeTypedInput(written, line, "radio", chosen);
});

test("an approval entry with a choice target is logged like typed input", async () => {
  const chosen = "MARKER_APPROVAL_OPTION";
  const { written, line } = await appendAndRead("choice-approval.jsonl", {
    event: "approval",
    action: "click",
    target: choiceKey("option", chosen),
    effect: "allow",
    detail: `approved ${chosen}`,
  });
  assertChoiceLoggedLikeTypedInput(written, line, "option", chosen);
});

test("a plain button click keeps its current log entry", async () => {
  const target = choiceKey("button", "Next");
  const { written, line } = await appendAndRead("plain-button.jsonl", {
    action: "click",
    target,
    detail: "click Next",
  });
  assert.equal(written.includes("Next"), true);
  assert.deepEqual(line.target, target);
  assert.equal(line.detail, "click Next");
});

test("a plain link click keeps its current log entry", async () => {
  const target = choiceKey("link", "Privacy policy");
  const { written, line } = await appendAndRead("plain-link.jsonl", {
    action: "click",
    target,
    detail: "click Privacy policy",
  });
  assert.equal(written.includes("Privacy policy"), true);
  assert.deepEqual(line.target, target);
  assert.equal(line.detail, "click Privacy policy");
});

test("a short choice label leaves status words intact and still redacts the label field", async () => {
  for (const [label, status] of [
    ["e", "held"],
    ["a", "failed"],
  ] as const) {
    const { written, line } = await appendAndRead(`choice-short-${label}.jsonl`, {
      action: "click",
      target: choiceKey("checkbox", label),
      effect: "ask",
      detail: status,
    });
    assert.ok(line.target);
    assert.equal(line.target.role, "checkbox");
    assert.equal(line.target.label, CHOICE_MARKER);
    assert.equal(line.detail, status);
    assert.equal(written.includes(`"label":"${label}"`), false);
    assert.equal(written.includes(`"label":"${CHOICE_MARKER}"`), true);
  }

  const quoted = await appendAndRead("choice-quoted-e.jsonl", {
    action: "click",
    target: choiceKey("checkbox", "e"),
    effect: "ask",
    detail: 'held "e"',
  });
  assert.ok(quoted.line.target);
  assert.equal(quoted.line.target.label, CHOICE_MARKER);
  assert.equal(quoted.line.detail, `held "${CHOICE_MARKER}"`);
  assert.equal(quoted.written.includes('"e"'), false);

  const exact = await appendAndRead("choice-exact-e.jsonl", {
    action: "click",
    target: choiceKey("checkbox", "e"),
    detail: "e",
  });
  assert.ok(exact.line.target);
  assert.equal(exact.line.target.label, CHOICE_MARKER);
  assert.equal(exact.line.detail, CHOICE_MARKER);
});

test("a log file contains no chosen-answer text", async () => {
  const answers = [
    "MARKER_FILE_CHECKBOX",
    "MARKER_FILE_RADIO",
    "MARKER_FILE_OPTION",
    "MARKER_FILE_SWITCH",
    "MARKER_FILE_MENUCHECK",
    "MARKER_FILE_MENURADIO",
    "MARKER_FILE_COMBO",
    "MARKER_FILE_LIST",
  ];
  const logFile = path.join(dir, "choice-file.jsonl");
  const log = createActionLog(logFile);
  const rows: { action: Action["kind"]; role: string; label: string }[] = [
    { action: "click", role: "checkbox", label: answers[0] ?? "" },
    { action: "click", role: "radio", label: answers[1] ?? "" },
    { action: "click", role: "option", label: answers[2] ?? "" },
    { action: "click", role: "switch", label: answers[3] ?? "" },
    { action: "click", role: "menuitemcheckbox", label: answers[4] ?? "" },
    { action: "click", role: "menuitemradio", label: answers[5] ?? "" },
    { action: "select", role: "combobox", label: answers[6] ?? "" },
    { action: "select", role: "listbox", label: answers[7] ?? "" },
  ];
  for (const row of rows) {
    await log.append({
      session: "s1",
      event: "action",
      url: PAGE,
      action: row.action,
      target: choiceKey(row.role, row.label),
      effect: "allow",
      ok: true,
      detail: `chose ${row.label}`,
    });
  }
  await log.append({
    session: "s1",
    event: "action",
    url: PAGE,
    action: "click",
    target: choiceKey("button", "Next"),
    effect: "allow",
    ok: true,
    detail: "click Next",
  });
  const written = await readFile(logFile, "utf8");
  for (const answer of answers) {
    assert.equal(written.includes(answer), false, answer);
  }
  assert.equal(written.includes("Next"), true);
  assert.equal(written.includes(CHOICE_MARKER), true);
});

const PURCHASE_LABELS = [
  "Purchase",
  "Complete purchase",
  "Purchasing",
  "Checkout",
  "Check out",
  "Check-out",
  "CHECKOUT",
  "Proceed to checkout",
  "Continue to checkout",
  "Checking out",
  "Place order",
  "Place your order",
  "place Order now",
  "Placing order",
  "Check   out",
  "Place\tyour  order",
];

function purchaseTargets(label: string): PageElement[] {
  return [
    element({ ref: "link", key: key("link", label) }),
    element({ ref: "plain", key: key("button", label), inputType: "button" }),
    element({ ref: "role", key: key("button", label) }),
    element({ ref: "submit", key: key("button", label), inputType: "submit" }),
    element({ ref: "menu", key: key("menuitem", label) }),
  ];
}

test("purchase-style labels are held for approval at the default level on links and buttons", async () => {
  const policy = await policyFrom("purchase-labels.json", defaults);
  for (const label of PURCHASE_LABELS) {
    const state = page(purchaseTargets(label));
    for (const target of state.elements) {
      const verdict = await policy.checkAction({ kind: "click", ref: target.ref }, state);
      assert.equal(verdict.class, "irreversible", `${target.ref} "${label}"`);
      assert.equal(verdict.effect, "ask", `${target.ref} "${label}"`);
    }
  }
});

test("Enter and Space on a purchase-style button or link are held for approval", async () => {
  const policy = await policyFrom("purchase-keys.json", defaults);
  for (const label of ["Checkout", "Place order", "Purchase"]) {
    const state = page(purchaseTargets(label));
    for (const target of state.elements) {
      const enter = await policy.checkAction({ kind: "press", ref: target.ref, key: "Enter" }, state);
      assert.equal(enter.effect, "ask", `Enter on ${target.ref} "${label}"`);
    }
    const space = await policy.checkAction({ kind: "press", ref: "plain", key: "Space" }, state);
    assert.equal(space.effect, "ask", `Space on plain "${label}"`);
  }
});

test("invisible characters inside a label do not hide a held word", async () => {
  const policy = await policyFrom("purchase-invisible.json", defaults);
  const labels = ["Check\u200Bout", "Pur\u200Bchase", "Place\u200D order", "Sub\u2060mit", "\u200EPay now"];
  for (const label of labels) {
    const state = page(purchaseTargets(label));
    for (const target of state.elements) {
      const verdict = await policy.checkAction({ kind: "click", ref: target.ref }, state);
      assert.equal(verdict.effect, "ask", `${target.ref} ${JSON.stringify(label)}`);
    }
  }
});

test("a button whose label is only invisible characters is held like an unlabelled button", async () => {
  const policy = await policyFrom("purchase-blank.json", defaults);
  const state = page([element({ ref: "e1", key: key("button", "\u200B\u200D"), inputType: "button" })]);
  const verdict = await policy.checkAction({ kind: "click", ref: "e1" }, state);
  assert.equal(verdict.class, "irreversible");
  assert.equal(verdict.effect, "ask");
});

test("ordinary links near a checkout stay plain clicks", async () => {
  const policy = await policyFrom("purchase-plain.json", defaults);
  const state = page([
    element({ ref: "e1", key: key("link", "View cart") }),
    element({ ref: "e2", key: key("link", "Order history") }),
    element({ ref: "e3", key: key("link", "Checklist") }),
    element({ ref: "e4", key: key("button", "Next"), inputType: "submit" }),
  ]);
  for (const ref of ["e1", "e2", "e3", "e4"]) {
    const verdict = await policy.checkAction({ kind: "click", ref }, state);
    assert.equal(verdict.effect, "allow", ref);
  }
});

test("Space on a menu item, tab, option or link with a held label is held for approval", async () => {
  const policy = await policyFrom("purchase-space.json", defaults);
  const roles = [
    "menuitem",
    "menuitemradio",
    "menuitemcheckbox",
    "link",
    "tab",
    "option",
    "treeitem",
    "gridcell",
    "generic",
  ];
  for (const label of ["Place order", "Checkout", "Submit", "Delete"]) {
    for (const role of roles) {
      const state = page([element({ ref: "e1", key: key(role, label) })]);
      for (const space of ["Space", " ", "Shift+Space"]) {
        const verdict = await policy.checkAction({ kind: "press", ref: "e1", key: space }, state);
        assert.equal(verdict.class, "irreversible", `${space} on ${role} "${label}"`);
        assert.equal(verdict.effect, "ask", `${space} on ${role} "${label}"`);
      }
    }
  }
});

test("Space in a text field or on an ordinary menu item stays input", async () => {
  const policy = await policyFrom("purchase-space-input.json", defaults);
  const state = page([
    element({ ref: "e1", key: key("textbox", "Checkout notes"), inputType: "text" }),
    element({ ref: "e2", key: key("searchbox", "Search to buy"), inputType: "search" }),
    element({ ref: "e3", key: key("textbox", "Place order notes"), inputType: "textarea" }),
    element({ ref: "e4", key: key("menuitem", "Settings") }),
  ]);
  for (const ref of ["e1", "e2", "e3", "e4"]) {
    const verdict = await policy.checkAction({ kind: "press", ref, key: "Space" }, state);
    assert.equal(verdict.class, "input", ref);
    assert.equal(verdict.effect, "allow", ref);
  }
});

test("punctuation, accents and styled letters do not hide a purchase label", async () => {
  const policy = await policyFrom("purchase-variants.json", defaults);
  const labels = [
    "Check\u2014out",
    "Check\u2013out",
    "check_out",
    "Check.out",
    "place-order",
    "place_order",
    "Place this order",
    "Place 1 order",
    "Che\u0301ckout",
    "Pla\u00e7e order",
    "\uff23\uff48\uff45\uff43\uff4b\uff4f\uff55\uff54",
    "\ud835\udc02\ud835\udc21\ud835\udc1e\ud835\udc1c\ud835\udc24\ud835\udc28\ud835\udc2e\ud835\udc2d",
    "Check\u034fout",
    "Check\ufe0fout",
    "Place\u200border",
    "Place\u00adorder",
  ];
  for (const label of labels) {
    const state = page(purchaseTargets(label));
    for (const target of state.elements) {
      const verdict = await policy.checkAction({ kind: "click", ref: target.ref }, state);
      assert.equal(verdict.effect, "ask", `${target.ref} ${JSON.stringify(label)}`);
    }
  }
});
