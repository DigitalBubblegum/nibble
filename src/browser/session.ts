import { basename, isAbsolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { BrowserContext, ElementHandle, JSHandle, Page, Request, Route } from "playwright";
import type {
  Action,
  BrowserSession,
  LoginState,
  PageElement,
  PageState,
  Policy,
  Ref,
  Verdict,
} from "../contracts.ts";
import { createSnapshotter } from "../snapshot/index.ts";
import * as dom from "./dom.ts";
import { blockedResource } from "./launch.ts";
import { choose, collapse, describeCandidates } from "./match.ts";

const QUIET_MS = 200;
const SETTLE_MS = 5_000;
const POLL_MS = 50;
const EVALUATE_MS = 500;
const ACTION_MS = 5_000;
const GOTO_MS = 30_000;
const DIALOG_LIMIT = 300;
/** Long-lived requests that never finish while a page is open. */
const UNTRACKED = new Set(["websocket", "eventsource", "ping", "manifest"]);
const KINDS = new Set(["goto", "click", "fill", "select", "check", "upload", "press"]);

type Verify = () => Promise<string | undefined>;
type CheckUrl = Policy["checkUrl"];

/** Origin and path only: query strings can carry tokens. */
function where(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:")
      return `${parsed.origin}${parsed.pathname}`;
    return `a ${parsed.protocol} URL`;
  } catch {
    return "an invalid URL";
  }
}

function exemptFrame(url: string): boolean {
  return url === "" || url === "about:blank" || url === "about:srcdoc" || url.startsWith("chrome-error:");
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function optionList(value: unknown): { index: number; label: string }[] {
  if (!Array.isArray(value)) return [];
  const options: { index: number; label: string }[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const { index, label } = item as Record<string, unknown>;
    if (typeof index === "number" && Number.isInteger(index) && typeof label === "string") {
      options.push({ index, label });
    }
  }
  return options;
}

function noMatch(ref: Ref, candidates: string[]): Error {
  return new Error(
    `No single option of ${ref} matches exactly. Closest options: ${describeCandidates(candidates)}. Choose one of them exactly.`,
  );
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([promise, delay(ms, fallback)]);
}

/** Checks an action from an agent before using it. */
function validAction(action: unknown): Action {
  if (typeof action !== "object" || action === null) throw new Error("Pass an action object.");
  const record = action as Record<string, unknown>;
  const kind = record["kind"];
  if (typeof kind !== "string" || !KINDS.has(kind)) {
    throw new Error("Unknown action kind. Use goto, click, fill, select, check, upload or press.");
  }
  if (kind === "goto") {
    if (typeof record["url"] !== "string") throw new Error("goto needs a url.");
    return { kind, url: record["url"] };
  }
  const ref = record["ref"];
  if (typeof ref !== "string" || !/^e\d{1,9}$/.test(ref)) {
    throw new Error(`${kind} needs a ref such as e7. Look at the page to get current refs.`);
  }
  switch (kind) {
    case "click":
      return { kind, ref };
    case "fill": {
      const value = record["value"];
      if (typeof value !== "string") throw new Error("fill needs a text value.");
      return { kind, ref, value };
    }
    case "select": {
      const values = record["values"];
      if (
        !Array.isArray(values) ||
        values.length === 0 ||
        !values.every((item) => typeof item === "string")
      ) {
        throw new Error("select needs a list of one or more option texts.");
      }
      return { kind, ref, values };
    }
    case "check": {
      const checked = record["checked"];
      if (typeof checked !== "boolean") throw new Error("check needs checked: true or false.");
      return { kind, ref, checked };
    }
    case "upload": {
      const path = record["path"];
      if (typeof path !== "string" || !isAbsolute(path))
        throw new Error("upload needs an absolute file path.");
      return { kind, ref, path };
    }
    default: {
      const key = record["key"];
      if (typeof key !== "string" || key.length === 0 || key.length > 40) {
        throw new Error("press needs a key name such as Enter or Tab.");
      }
      return { kind: "press", ref, key };
    }
  }
}

export class Session implements BrowserSession {
  readonly #context: BrowserContext;
  readonly #checkUrl: CheckUrl;
  readonly #visible: boolean;
  readonly #onClose: () => void;
  readonly #snapshotter = createSnapshotter();
  readonly #adopted = new WeakSet<Page>();
  readonly #inflight = new Set<Request>();
  #page: Page | undefined;
  #state: PageState | undefined;
  #handles = new Map<Ref, ElementHandle>();
  #networkAt = Date.now();
  #denied: string[] = [];
  #dialogs: string[] = [];
  #closed = false;

  private constructor(context: BrowserContext, checkUrl: CheckUrl, visible: boolean, onClose: () => void) {
    this.#context = context;
    this.#checkUrl = checkUrl;
    this.#visible = visible;
    this.#onClose = onClose;
    context.on("page", (page) => {
      this.#adopt(page);
    });
    context.on("request", (request) => {
      if (UNTRACKED.has(request.resourceType())) return;
      const from = request.redirectedFrom();
      if (from) this.#inflight.delete(from);
      this.#inflight.add(request);
      this.#networkAt = Date.now();
    });
    const done = (request: Request): void => {
      this.#inflight.delete(request);
      this.#networkAt = Date.now();
    };
    context.on("requestfinished", done);
    context.on("requestfailed", done);
  }

  static async open(
    context: BrowserContext,
    checkUrl: CheckUrl,
    visible: boolean,
    url: string,
    onClose: () => void,
  ): Promise<Session> {
    const session = new Session(context, checkUrl, visible, onClose);
    await context.addInitScript(dom.watchMutations);
    await context.route("**/*", (route) => session.#route(route));
    session.#adopt(await context.newPage());
    const loadError = await session.#navigate(url);
    await session.#finish(undefined, loadError);
    return session;
  }

  get page(): Page {
    return this.#current();
  }

  state(): PageState {
    if (this.#state === undefined) throw new Error("The page has not been captured yet. Look again.");
    return this.#state;
  }

  async refresh(): Promise<PageState> {
    this.#assertOpen();
    await this.#settle();
    await this.#guard();
    return this.#capture();
  }

  async perform(input: Action): Promise<PageState> {
    this.#assertOpen();
    const action = validAction(input);
    switch (action.kind) {
      case "goto":
        return this.#finish(undefined, await this.#navigate(action.url));
      case "click": {
        const { handle } = await this.#target(action.ref);
        await this.#attempt(() => handle.click({ timeout: ACTION_MS }), `Could not click ${action.ref}.`);
        return this.#finish();
      }
      case "fill":
        return this.#finish(await this.#fill(action.ref, action.value));
      case "select":
        return this.#finish(await this.#select(action.ref, action.values));
      case "check":
        return this.#finish(await this.#check(action.ref, action.checked));
      case "upload":
        return this.#finish(await this.#upload(action.ref, action.path));
      case "press": {
        const { handle } = await this.#target(action.ref);
        await this.#attempt(
          () => handle.press(action.key, { timeout: ACTION_MS }),
          `Could not press that key on ${action.ref}. Use a key name such as Enter or Tab.`,
        );
        return this.#finish();
      }
    }
  }

  async options(ref: Ref, filter?: string): Promise<string[]> {
    this.#assertOpen();
    const { handle, element } = await this.#target(ref);
    const matches = (text: string): boolean =>
      filter === undefined || text.toLowerCase().includes(collapse(filter).toLowerCase());
    switch (element.key.role) {
      case "select": {
        const options = optionList(await handle.evaluate(dom.selectOptions));
        return options.map((option) => option.label).filter(matches);
      }
      case "radio": {
        const radios = await this.#elements(handle, dom.radioGroup);
        const texts = await this.#texts(radios);
        await Promise.all(radios.map((radio) => radio.dispose()));
        return texts.filter(matches);
      }
      case "combobox":
      case "listbox": {
        const found = await this.#openOptions(handle, filter);
        await Promise.all(found.elements.map((option) => option.dispose()));
        await this.#closeOptions(handle);
        await this.#settle();
        await this.#capture().catch(() => undefined);
        return found.texts;
      }
      default:
        throw new Error(`${ref} has no options. Look at the page to find a select or combobox.`);
    }
  }

  async exportLogin(): Promise<LoginState> {
    this.#assertOpen();
    const state = await this.#context.storageState();
    return { cookies: state.cookies, origins: state.origins };
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#handles.clear();
    await this.#context.close().catch(() => undefined);
    this.#onClose();
  }

  // ---------- actions ----------

  async #fill(ref: Ref, value: string): Promise<Verify> {
    const { handle, element } = await this.#target(ref);
    const role = element.key.role;
    if (role === "select" || role === "radio") throw new Error(`Use select for ${ref}.`);
    if (role === "checkbox" || role === "switch") throw new Error(`Use check for ${ref}.`);
    if (role === "file") throw new Error(`Use upload for ${ref}.`);
    await this.#attempt(
      () => handle.fill(value, { timeout: ACTION_MS }),
      `The page did not accept that value in ${ref}. Check the field type and fill it again.`,
    );
    return async () => {
      const current: unknown = await handle.evaluate(dom.fieldValue).catch(() => undefined);
      if (typeof current !== "string") return `${ref} left the page after the fill. Look again.`;
      if (current !== value) {
        return `The page changed or rejected the value filled in ${ref}. Look at the field and fill it again.`;
      }
      return undefined;
    };
  }

  async #check(ref: Ref, checked: boolean): Promise<Verify> {
    const { handle, element } = await this.#target(ref);
    const role = element.key.role;
    if (role === "radio") throw new Error(`Use select to choose an option of ${ref}.`);
    if (role !== "checkbox" && role !== "switch")
      throw new Error(`check works on checkboxes. ${ref} is a ${role}.`);
    await this.#toggle(handle, checked, `Could not set ${ref}.`);
    const state = checked ? "checked" : "unchecked";
    return async () => {
      const now = await handle.isChecked().catch(() => undefined);
      return now === checked ? undefined : `The page did not keep ${ref} ${state}. Look again.`;
    };
  }

  async #upload(ref: Ref, path: string): Promise<Verify> {
    const { handle, element } = await this.#target(ref);
    if (element.key.role !== "file") throw new Error(`upload works on file inputs. ${ref} is not one.`);
    await this.#attempt(
      () => handle.setInputFiles(path, { timeout: ACTION_MS }),
      `Could not upload to ${ref}. Check that the file exists and can be read.`,
    );
    const name = basename(path);
    return async () => {
      const names = stringList(await handle.evaluate(dom.fileNames).catch(() => undefined));
      return names.length === 1 && names[0] === name
        ? undefined
        : `The page did not keep the file uploaded to ${ref}. Look again.`;
    };
  }

  async #select(ref: Ref, values: string[]): Promise<Verify> {
    const { handle, element } = await this.#target(ref);
    switch (element.key.role) {
      case "select":
        return this.#selectNative(ref, handle, values);
      case "radio":
        return this.#selectRadio(ref, handle, values);
      case "combobox":
      case "listbox":
        return this.#selectCustom(ref, handle, values);
      default:
        throw new Error(
          `select works on selects, radio groups and comboboxes. ${ref} is a ${element.key.role}.`,
        );
    }
  }

  async #selectNative(ref: Ref, handle: ElementHandle, values: string[]): Promise<Verify> {
    const multiple = await handle.evaluate(dom.isMultiple);
    if (!multiple && values.length !== 1) throw new Error(`${ref} takes exactly one option.`);
    const options = optionList(await handle.evaluate(dom.selectOptions));
    const labels = options.map((option) => option.label);
    const picked: { index: number; label: string }[] = [];
    for (const value of values) {
      const choice = choose(labels, value);
      if (!choice.ok) throw noMatch(ref, choice.candidates);
      const option = options[choice.index];
      if (option) picked.push(option);
    }
    await this.#attempt(
      () =>
        handle.selectOption(
          picked.map((option) => ({ index: option.index })),
          { timeout: ACTION_MS },
        ),
      `Could not choose that option in ${ref}. Look again.`,
    );
    const expected = picked.map((option) => option.label).sort();
    return async () => {
      const selected = stringList(await handle.evaluate(dom.selectedLabels).catch(() => undefined)).sort();
      const same =
        selected.length === expected.length && selected.every((label, index) => label === expected[index]);
      return same ? undefined : `The page changed the option chosen in ${ref}. Look again.`;
    };
  }

  async #selectRadio(ref: Ref, handle: ElementHandle, values: string[]): Promise<Verify> {
    const [value] = values;
    if (value === undefined || values.length !== 1) throw new Error(`${ref} takes exactly one option.`);
    const radios = await this.#elements(handle, dom.radioGroup);
    const choice = choose(await this.#texts(radios), value);
    const radio = choice.ok ? radios[choice.index] : undefined;
    await Promise.all(radios.filter((item) => item !== radio).map((item) => item.dispose()));
    if (!choice.ok) throw noMatch(ref, choice.candidates);
    if (radio === undefined) throw new Error(`${ref} changed while choosing. Look again.`);
    await this.#toggle(radio, true, `Could not choose that option in ${ref}.`);
    return async () => {
      const now = await radio.isChecked().catch(() => undefined);
      return now === true ? undefined : `The page did not keep the option chosen in ${ref}. Look again.`;
    };
  }

  async #selectCustom(ref: Ref, handle: ElementHandle, values: string[]): Promise<Verify> {
    const [value] = values;
    if (value === undefined || values.length !== 1) throw new Error(`${ref} takes exactly one option.`);
    const found = await this.#openOptions(handle, value);
    const choice = choose(found.texts, value);
    const option = choice.ok ? found.elements[choice.index] : undefined;
    await Promise.all(found.elements.filter((item) => item !== option).map((item) => item.dispose()));
    if (!choice.ok || option === undefined) {
      await this.#closeOptions(handle);
      throw noMatch(ref, choice.ok ? [] : choice.candidates);
    }
    const label = found.texts[choice.index] ?? "";
    await this.#attempt(
      () => option.click({ timeout: ACTION_MS }),
      `Could not choose that option in ${ref}.`,
    );
    const input = await handle.evaluate(dom.typeable);
    return async () => {
      const current: unknown = await handle.evaluate(dom.fieldValue).catch(() => undefined);
      if (typeof current !== "string") return `${ref} left the page after choosing. Look again.`;
      const shown = collapse(current);
      if (shown === label || (!input && shown.includes(label))) return undefined;
      return `The page changed the option chosen in ${ref}. Look again.`;
    };
  }

  /** Opens a custom combobox, types the filter if it takes text, and reads the visible options. */
  async #openOptions(
    handle: ElementHandle,
    filter: string | undefined,
  ): Promise<{ elements: ElementHandle[]; texts: string[] }> {
    await this.#attempt(
      () => handle.click({ timeout: ACTION_MS }),
      "Could not open the options. Look again.",
    );
    if (filter !== undefined && (await handle.evaluate(dom.typeable))) {
      await this.#attempt(
        () => handle.fill(filter, { timeout: ACTION_MS }),
        "Could not type into the field to filter its options. Look again.",
      );
    }
    await this.#settle();
    const elements = await this.#elements(handle, dom.listOptions);
    return { elements, texts: await this.#texts(elements) };
  }

  async #closeOptions(handle: ElementHandle): Promise<void> {
    await handle.press("Escape", { timeout: ACTION_MS }).catch(() => undefined);
    await handle.evaluate(dom.blur).catch(() => undefined);
  }

  /** Checks a checkbox or radio, through its label when the input itself is hidden. */
  async #toggle(handle: ElementHandle, checked: boolean, failure: string): Promise<void> {
    if (await handle.isVisible()) {
      await this.#attempt(() => handle.setChecked(checked, { timeout: ACTION_MS }), failure);
      return;
    }
    if ((await handle.isChecked().catch(() => undefined)) === checked) return;
    const label = (await handle.evaluateHandle(dom.firstLabel)).asElement();
    if (label === null) throw new Error(`${failure} It is hidden and has no label. Look again.`);
    await this.#attempt(() => label.click({ timeout: ACTION_MS }), failure);
    await label.dispose();
  }

  // ---------- page plumbing ----------

  #current(): Page {
    if (this.#page === undefined) throw new Error("This session has no page. Open a new session.");
    return this.#page;
  }

  #assertOpen(): void {
    if (this.#closed) throw new Error("This session is closed. Open a new session.");
  }

  #adopt(page: Page): void {
    this.#page = page;
    if (this.#adopted.has(page)) return;
    this.#adopted.add(page);
    page.setDefaultTimeout(ACTION_MS);
    page.on("dialog", (dialog) => {
      this.#dialogs.push(collapse(dialog.message()).slice(0, DIALOG_LIMIT));
      dialog.dismiss().catch(() => undefined);
    });
    page.on("close", () => {
      if (this.#page !== page) return;
      const open = this.#context.pages().filter((item) => !item.isClosed());
      const last = open.at(-1);
      if (last) this.#page = last;
    });
  }

  #deniedBy(url: string): Verdict | undefined {
    try {
      const verdict = this.#checkUrl(url);
      return verdict.effect === "deny" ? verdict : undefined;
    } catch {
      return { effect: "deny", class: "navigate", reason: "The URL could not be checked." };
    }
  }

  async #route(route: Route): Promise<void> {
    const request = route.request();
    try {
      if (request.isNavigationRequest() || request.resourceType() === "document") {
        const denied = this.#deniedBy(request.url());
        if (denied) {
          this.#denied.push(`${where(request.url())} is not allowed (${denied.reason})`);
          await route.abort("blockedbyclient");
          return;
        }
      }
      if (blockedResource(request.resourceType(), this.#visible)) {
        await route.abort("blockedbyclient");
        return;
      }
      await route.continue();
    } catch {
      // The page or context closed while the request was waiting.
    }
  }

  /** Returns an error message when the page could not be loaded. Policy failures surface in #guard. */
  async #navigate(url: string): Promise<string | undefined> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error("Use an absolute http or https URL.");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Use an absolute http or https URL.");
    }
    const denied = this.#deniedBy(url);
    if (denied) throw new Error(`${where(url)} is not allowed (${denied.reason}). Choose another URL.`);
    try {
      await this.#current().goto(url, { waitUntil: "domcontentloaded", timeout: GOTO_MS });
      return undefined;
    } catch {
      return `Could not open ${where(url)}. Check the URL and try again.`;
    }
  }

  async #finish(verify?: Verify, loadError?: string): Promise<PageState> {
    await this.#settle();
    await this.#guard();
    const problem = verify ? await verify() : undefined;
    const state = await this.#capture();
    const failure = loadError ?? problem;
    if (failure !== undefined) throw new Error(failure);
    return state;
  }

  /** Waits until requests and the DOM have been quiet for 200 ms, up to 5 seconds. */
  async #settle(): Promise<void> {
    const started = Date.now();
    const deadline = started + SETTLE_MS;
    await this.#current()
      .waitForLoadState("domcontentloaded", { timeout: SETTLE_MS })
      .catch(() => undefined);
    for (;;) {
      const now = Date.now();
      const last = Math.max(started, this.#networkAt, await this.#mutatedAt(now));
      if (this.#inflight.size === 0 && now - last >= QUIET_MS) return;
      if (now >= deadline) return;
      await delay(POLL_MS);
    }
  }

  async #mutatedAt(now: number): Promise<number> {
    let latest = 0;
    for (const frame of this.#current().frames()) {
      const value = await withTimeout(
        frame.evaluate(dom.mutatedAt).catch(() => now),
        EVALUATE_MS,
        now,
      );
      if (typeof value === "number" && Number.isFinite(value))
        latest = Math.max(latest, Math.min(value, now));
    }
    return latest;
  }

  /** Leaves the page if any document in it is not allowed, before anything is captured. */
  async #guard(): Promise<void> {
    const problems = this.#denied.splice(0);
    for (const frame of this.#current().frames()) {
      const url = frame.url();
      if (exemptFrame(url)) continue;
      const denied = this.#deniedBy(url);
      if (denied) problems.push(`${where(url)} is not allowed (${denied.reason})`);
    }
    const [first] = problems;
    if (first === undefined) return;
    await this.#current()
      .goto("about:blank", { timeout: ACTION_MS })
      .catch(() => undefined);
    await this.#capture().catch(() => undefined);
    throw new Error(`Left the page: ${first}. Choose another URL.`);
  }

  async #capture(): Promise<PageState> {
    const page = this.#current();
    const captured = await this.#snapshotter.capture(page).catch(async () => {
      await this.#settle();
      return this.#snapshotter.capture(page);
    });
    const previous = this.#handles;
    this.#handles = captured.handles;
    await Promise.all([...previous.values()].map((handle) => handle.dispose().catch(() => undefined)));
    const dialogs = this.#dialogs.splice(0).map((text) => `Dialog: ${text}`);
    this.#state = { ...captured.state, messages: [...captured.state.messages, ...dialogs] };
    return this.#state;
  }

  async #target(ref: Ref): Promise<{ handle: ElementHandle; element: PageElement }> {
    const element = this.#state?.elements.find((item) => item.ref === ref);
    const handle = this.#handles.get(ref);
    if (element === undefined || handle === undefined) {
      throw new Error(`${ref} is not on the page. Look again to get current refs.`);
    }
    const connected = await handle.evaluate(dom.isConnected).catch(() => false);
    if (!connected) throw new Error(`${ref} is no longer on the page. Look again to get current refs.`);
    return { handle, element };
  }

  /** Runs a Playwright step, replacing its error, which can quote selectors or values. */
  async #attempt(step: () => Promise<unknown>, failure: string): Promise<void> {
    try {
      await step();
    } catch {
      throw new Error(failure);
    }
  }

  async #elements(handle: ElementHandle, find: (el: Element) => Element[]): Promise<ElementHandle[]> {
    const list: JSHandle = await handle.evaluateHandle(find);
    const properties = await list.getProperties();
    const entries = [...properties.entries()]
      .filter(([key]) => /^\d+$/.test(key))
      .sort(([a], [b]) => Number(a) - Number(b));
    const elements: ElementHandle[] = [];
    for (const [, property] of entries) {
      const element = property.asElement();
      if (element) elements.push(element as ElementHandle);
      else await property.dispose();
    }
    await list.dispose();
    return elements;
  }

  async #texts(elements: ElementHandle[]): Promise<string[]> {
    return Promise.all(
      elements.map(async (element) => {
        const text: unknown = await element.evaluate(dom.choiceText).catch(() => "");
        return typeof text === "string" ? text : "";
      }),
    );
  }
}
