import { randomBytes } from "node:crypto";
import type {
  Action,
  ActionLog,
  AgentApi,
  BlockKind,
  BrowserPool,
  BrowserSession,
  Egress,
  Handoff,
  LogEntry,
  Mode,
  OwnerApi,
  PageState,
  ParamValue,
  PerformedStep,
  Policy,
  Read,
  Recipe,
  Recipes,
  Ref,
  Render,
  RenderDiff,
  ReplayResult,
  Result,
  SessionStatus,
  Tier,
  Vault,
} from "../contracts.ts";
import { ResultHeader } from "./header.ts";
import { describe, hostOf, logUrl, REOPENED, scrub, siteOf, valuesOf } from "./text.ts";

/** Everything the engine uses. Started lazily where starting costs something. */
export interface EngineDeps {
  policy: () => Promise<Policy>;
  log: ActionLog;
  egress: () => Promise<Egress>;
  read: Read;
  /** Starts Chromium on first use. */
  browser: BrowserPool;
  handoff: Handoff;
  vault: Pick<Vault, "load" | "save">;
  recipes: Recipes;
  render: Render;
  renderDiff: RenderDiff;
  /** Closes the browser and the egress proxy. */
  close: () => Promise<void>;
}

export interface EngineOptions {
  /** Open sessions allowed at once. Default 5. */
  maxSessions?: number;
  /** A session idle this long is closed. Default 30 minutes. */
  idleMs?: number;
  /** A parked (blocked) session lasts this long. Default 24 hours. */
  parkedMs?: number;
  /** Approximate token budget of a rendered page. Default 2000. */
  budget?: number;
  now?: () => number;
}

/** A failure the agent or owner should see. Its message never holds a typed value. */
export class EngineError extends Error {}

interface Step {
  step: PerformedStep;
  /** Scheme, host and port of the page the step ran on. Kept here because the contract has no place for it. */
  site: string | null;
}

/** What the owner is asked about. */
type Hold =
  | { kind: "actions"; actions: Action[]; fingerprint: string; summary: string }
  | {
      kind: "step";
      actions: [Action];
      fingerprint: string;
      summary: string;
      answer: (approved: boolean) => void;
    }
  | { kind: "start"; summary: string; start: () => Promise<Result> };

/** Results a background replay reports, in order. */
class Checkpoints {
  readonly #queue: Result[] = [];
  readonly #waiters: ((result: Result) => void)[] = [];

  push(result: Result): void {
    const waiter = this.#waiters.shift();
    if (waiter) waiter(result);
    else this.#queue.push(result);
  }

  next(): Promise<Result> {
    const queued = this.#queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve) => this.#waiters.push(resolve));
  }
}

interface Session {
  id: string;
  status: SessionStatus;
  tier: Tier;
  startUrl: string;
  profile: string | undefined;
  /** For a page read without a browser. */
  readState: PageState | undefined;
  browser: BrowserSession | undefined;
  /** The visible window opened by a take-over, until `resume`. */
  visible: BrowserSession | undefined;
  steps: Step[];
  takenOver: boolean;
  fromRecipe: boolean;
  hold: Hold | undefined;
  block: { kind: BlockKind; url: string } | undefined;
  /** Stops this session's alarm. */
  alarm: (() => void) | undefined;
  /** Said once in the next result, then forgotten. */
  notice: string | undefined;
  replay: Checkpoints | undefined;
  lastUsed: number;
  queue: Promise<unknown>;
}

const MINUTE = 60_000;

export class Engine implements AgentApi, OwnerApi {
  readonly #deps: EngineDeps;
  readonly #maxSessions: number;
  readonly #idleMs: number;
  readonly #parkedMs: number;
  readonly #budget: number;
  readonly #now: () => number;
  readonly #sessions = new Map<string, Session>();
  readonly #logins = new Map<string, BrowserSession>();
  /** Target keys of a held list, recorded when the owner was asked. */
  readonly #approvedTargets = new Map<string, (string | undefined)[]>();
  #closed = false;

  constructor(deps: EngineDeps, options: EngineOptions = {}) {
    this.#deps = deps;
    this.#maxSessions = options.maxSessions ?? 5;
    this.#idleMs = options.idleMs ?? 30 * MINUTE;
    this.#parkedMs = options.parkedMs ?? 24 * 60 * MINUTE;
    this.#budget = options.budget ?? 2_000;
    this.#now = options.now ?? Date.now;
  }

  /** Number of sessions still open, for the daemon's idle exit. */
  get openSessions(): number {
    return this.#sessions.size + this.#logins.size;
  }

  // ---------- Agent operations ----------

  async open(input: { url: string; mode: Mode; profile?: string }): Promise<Result> {
    this.#assertOpen();
    const { url, mode, profile } = input;
    if (typeof url !== "string" || url.length === 0) throw new EngineError("Pass the URL to open.");
    if (profile !== undefined && typeof profile !== "string")
      throw new EngineError("profile must be a name.");
    const verdict = (await this.#rules()).checkUrl(url);
    if (verdict.effect === "deny") throw new EngineError(`Cannot open this URL: ${verdict.reason}`);
    const session = this.#create(url, profile, false);
    return this.#locked(session, async () => {
      const start = (): Promise<Result> => this.#start(session, mode);
      if (verdict.effect === "ask") return this.#holdStart(session, `open ${logUrl(url)}`, start);
      return start();
    });
  }

  async act(input: { session: string; actions: Action[] }): Promise<Result> {
    const session = this.#get(input.session);
    if (!Array.isArray(input.actions) || input.actions.length === 0) {
      throw ResultHeader.wrap(
        session.id,
        session.status,
        new EngineError("Pass a list of one or more actions."),
      );
    }
    const actions = input.actions;
    return this.#locked(session, async () => {
      this.#assertAgentMayAct(session);
      if (session.browser === undefined) {
        await this.#toBrowser(session);
        const state = this.#browser(session).state();
        const page = this.#deps.render(state, { tier: "browser", budget: this.#budget });
        if (await this.#detect(session)) {
          return this.#result(session, `${page}\n\nNo actions ran. ${this.#blockedText(session)}`);
        }
        return this.#result(
          session,
          `${page}\n\nThis page was read without a browser, so it had no refs. It is now open in the browser. Use these refs and send the actions again. No actions ran.`,
        );
      }
      const browser = session.browser;
      const before = browser.state();
      const outcome = await this.#run(session, actions, true);
      return this.#actResult(session, before, browser.state(), outcome, actions.length);
    });
  }

  async look(input: { session: string; cursor?: string; ref?: Ref; filter?: string }): Promise<Result> {
    const session = this.#get(input.session);
    return this.#locked(session, async () => {
      const { cursor, ref, filter } = input;
      if (ref !== undefined) {
        if (session.browser === undefined) {
          throw new EngineError("This page was read without a browser and has no refs. Act on it first.");
        }
        let options: string[];
        try {
          options = await session.browser.options(ref, filter);
        } catch (error) {
          throw this.#failure(session, error, "Could not read the options. Look at the page again.");
        }
        const list = options.length === 0 ? "No options." : options.map((option) => `- ${option}`).join("\n");
        return this.#result(session, `Options of ${ref}:\n${list}`);
      }
      const state = session.browser ? session.browser.state() : session.readState;
      if (state === undefined) return this.#result(session, this.#statusLine(session));
      const options = cursor === undefined ? {} : { cursor };
      return this.#result(
        session,
        this.#deps.render(state, { tier: session.tier, budget: this.#budget, ...options }),
      );
    });
  }

  async finish(input: { session: string; success: boolean; recipe?: string }): Promise<Result> {
    const session = this.#get(input.session);
    return this.#locked(session, async () => {
      let text = "Closed the session.";
      try {
        const hold = session.hold;
        if (hold?.kind === "step") hold.answer(false);
        if (input.success && session.steps.length > 0 && !session.takenOver && !session.fromRecipe) {
          const name = input.recipe ?? recipeName(session.startUrl);
          let saved: Recipe;
          try {
            saved = await this.#deps.recipes.save(
              name,
              session.startUrl,
              session.steps.map((item) => item.step),
            );
          } catch (error) {
            throw this.#failure(session, error, "Could not save the recipe. The session was closed.");
          }
          const params = Object.keys(saved.params);
          text = `Saved recipe ${saved.name}${params.length > 0 ? ` with parameters ${params.join(", ")}` : ""}. Closed the session.`;
        } else if (input.success && session.takenOver) {
          text = "No recipe was saved, because the owner took over this session. Closed the session.";
        }
      } finally {
        await this.#log(session, { event: "finish", ok: input.success });
        await this.#close(session);
        session.status = "finished";
      }
      return this.#result(session, text);
    });
  }

  async replay(input: {
    recipe: string;
    params: Record<string, ParamValue>;
    url?: string;
    profile?: string;
  }): Promise<Result> {
    this.#assertOpen();
    let recipe: Recipe;
    try {
      recipe = await this.#deps.recipes.load(input.recipe);
    } catch (error) {
      throw safeError(
        error,
        "Could not load the recipe. List recipes and try again.",
        paramValues(input.params),
      );
    }
    const url = input.url ?? recipe.startUrl;
    const verdict = (await this.#rules()).checkUrl(url);
    if (verdict.effect === "deny") throw new EngineError(`Cannot open this URL: ${verdict.reason}`);
    const session = this.#create(url, input.profile, true);
    const params = input.params;
    return this.#locked(session, async () => {
      const start = async (): Promise<Result> => {
        const opened = await this.#start(session, "act");
        if (session.status !== "ready") return opened;
        return this.#startReplay(session, recipe, params);
      };
      if (verdict.effect === "ask") return this.#holdStart(session, `open ${logUrl(url)}`, start);
      return start();
    });
  }

  sessions(): Promise<Pick<Result, "session" | "status">[]> {
    return Promise.resolve(
      [...this.#sessions.values()].map((item) => ({ session: item.id, status: item.status })),
    );
  }

  recipes(): Promise<Pick<Recipe, "name" | "startUrl" | "params">[]> {
    return this.#deps.recipes.list();
  }

  // ---------- Owner operations ----------

  pending(): Promise<{ session: string; status: "needs-approval" | "blocked"; summary: string }[]> {
    const list: { session: string; status: "needs-approval" | "blocked"; summary: string }[] = [];
    for (const session of this.#sessions.values()) {
      if (session.status === "needs-approval" && session.hold) {
        list.push({ session: session.id, status: "needs-approval", summary: session.hold.summary });
      } else if (session.status === "blocked" && session.block) {
        list.push({
          session: session.id,
          status: "blocked",
          summary: `${blockName(session.block.kind)} on ${hostOf(session.block.url)}`,
        });
      }
    }
    return Promise.resolve(list);
  }

  async decide(input: { session: string; approve: boolean }): Promise<Result> {
    const session = this.#get(input.session);
    if (typeof input.approve !== "boolean") {
      throw ResultHeader.wrap(session.id, session.status, new EngineError("approve must be true or false."));
    }
    return this.#locked(session, async () => {
      const hold = session.hold;
      if (session.status !== "needs-approval" || hold === undefined) {
        throw new EngineError(`Session ${session.id} is not waiting for approval.`);
      }
      this.#stopAlarm(session);
      session.hold = undefined;
      session.status = "ready";
      await this.#log(session, {
        event: "approval",
        effect: input.approve ? "allow" : "deny",
        ok: true,
        detail: input.approve ? "approved" : "denied",
      });

      if (hold.kind === "start") {
        if (input.approve) return hold.start();
        await this.#close(session);
        session.status = "finished";
        return this.#result(session, "Denied. The page was not opened.");
      }

      const browser = this.#browser(session);
      if (!input.approve) {
        if (hold.kind === "step") {
          hold.answer(false);
          return this.#nextCheckpoint(session);
        }
        return this.#result(session, `Denied. Nothing ran: ${hold.summary}.`);
      }

      let state: PageState;
      try {
        state = await browser.refresh();
      } catch (error) {
        throw this.#failure(session, error, "Could not read the page again. Look at it and retry.");
      }
      if (fingerprint(state, hold.actions) !== hold.fingerprint) {
        this.#hold(session, { ...hold, fingerprint: fingerprint(state, hold.actions) }, state);
        return this.#result(
          session,
          `The page changed after the request, so nothing ran. Approve again to run: ${hold.summary}.`,
        );
      }
      if (hold.kind === "step") {
        hold.answer(true);
        return this.#nextCheckpoint(session);
      }
      const before = state;
      const outcome = await this.#run(session, hold.actions, false, true);
      return this.#actResult(session, before, browser.state(), outcome, hold.actions.length);
    });
  }

  async takeOver(input: { session: string }): Promise<void> {
    const session = this.#get(input.session);
    await this.#locked(session, async () => {
      if (session.status !== "blocked" || session.browser === undefined) {
        throw new EngineError(`Session ${session.id} is not waiting for a take-over.`);
      }
      if (session.visible) throw new EngineError(`Session ${session.id} is already taken over.`);
      const browser = session.browser;
      // Typed values belong to the blocked page's site. Steps from any other site, such as an
      // earlier page of a flow that redirected here, never reach the visible window.
      const site = siteOf(browser.page.url());
      const steps = session.steps
        .filter((item) => site !== null && item.site === site)
        .map((item) => item.step);
      let visible: BrowserSession;
      let refill: ReplayResult;
      try {
        ({ visible, refill } = await this.#deps.handoff.takeOver(browser, steps));
      } catch (error) {
        throw this.#failure(session, error, "Could not open the visible window. Try the take-over again.");
      }
      this.#stopAlarm(session);
      session.visible = visible;
      session.takenOver = true;
      // A stopped refill already says the page was reopened; say it once.
      const reason = refill.ok ? "" : this.#scrub(session, refill.reason);
      session.notice = /reopened in a new window/.test(reason) ? reason : `${reason} ${REOPENED}`.trim();
      await this.#log(session, { event: "handoff", ok: true, detail: "taken over" });
    });
  }

  async resume(input: { session: string }): Promise<Result> {
    const session = this.#get(input.session);
    return this.#locked(session, async () => {
      if (session.status !== "blocked") throw new EngineError(`Session ${session.id} is not blocked.`);
      const old = session.browser;
      if (session.visible) {
        session.browser = session.visible;
        session.visible = undefined;
        session.tier = "browser";
        if (old) await old.close().catch(() => undefined);
      }
      const browser = this.#browser(session);
      let state: PageState;
      try {
        state = await browser.refresh();
      } catch (error) {
        throw this.#failure(session, error, "Could not read the page. Look at it and try again.");
      }
      this.#stopAlarm(session);
      session.block = undefined;
      session.status = "ready";
      await this.#log(session, { event: "handoff", ok: true, detail: "resumed" });
      // Without a take-over the same page may still be blocked: check before handing it back.
      if (old === session.browser && (await this.#detect(session))) {
        return this.#headed(
          session,
          `${this.#deps.render(state, { tier: "browser", budget: this.#budget })}\n\n${this.#blockedText(session)}`,
        );
      }
      const notice = session.notice;
      const page = this.#deps.render(state, { tier: "browser", budget: this.#budget });
      // The agent hears about the reopened page too, in its next result. Leave the notice for that result.
      return this.#headed(session, notice === undefined ? page : `${page}\n\n${notice}`);
    });
  }

  async login(input: { profile: string; url: string }): Promise<void> {
    this.#assertOpen();
    if (typeof input.profile !== "string" || !/^[a-z0-9-]{1,40}$/.test(input.profile)) {
      throw new EngineError("Use a profile name of 1 to 40 lowercase letters, digits and hyphens.");
    }
    const verdict = (await this.#rules()).checkUrl(input.url);
    if (verdict.effect === "deny") throw new EngineError(`Cannot open this URL: ${verdict.reason}`);
    if (this.#logins.has(input.profile)) {
      throw new EngineError(`A login window for ${input.profile} is already open. Finish it with loginDone.`);
    }
    const window = await this.#deps.browser.open({ url: input.url, visible: true });
    this.#logins.set(input.profile, window);
  }

  async loginDone(input: { profile: string }): Promise<void> {
    const window = this.#logins.get(input.profile);
    if (window === undefined) throw new EngineError(`No login window is open for ${input.profile}.`);
    this.#logins.delete(input.profile);
    try {
      await this.#deps.vault.save(input.profile, await window.exportLogin());
    } catch (error) {
      throw safeError(error, `Could not save the login for ${input.profile}. Log in again.`);
    } finally {
      await window.close().catch(() => undefined);
    }
  }

  // ---------- Lifetime ----------

  /** Closes sessions idle too long. Parked sessions last longer. */
  async sweep(): Promise<void> {
    const now = this.#now();
    for (const session of [...this.#sessions.values()]) {
      // A session waiting for the owner, blocked or waiting for approval, is parked.
      const parked = session.status === "blocked" || session.status === "needs-approval";
      const limit = parked ? this.#parkedMs : this.#idleMs;
      if (now - session.lastUsed >= limit) {
        await this.#locked(session, () => this.#close(session));
      }
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await Promise.allSettled([...this.#sessions.values()].map((session) => this.#close(session)));
    await Promise.allSettled([...this.#logins.values()].map((window) => window.close()));
    this.#logins.clear();
    await this.#deps.close();
  }

  // ---------- Internals ----------

  #create(url: string, profile: string | undefined, fromRecipe: boolean): Session {
    if (this.#sessions.size >= this.#maxSessions) {
      throw new EngineError(
        `${String(this.#maxSessions)} sessions are already open. Finish one before opening another.`,
      );
    }
    let id = `s${randomBytes(3).toString("hex")}`;
    while (this.#sessions.has(id)) id = `s${randomBytes(3).toString("hex")}`;
    const session: Session = {
      id,
      status: "ready",
      tier: "browser",
      startUrl: url,
      profile,
      readState: undefined,
      browser: undefined,
      visible: undefined,
      steps: [],
      takenOver: false,
      fromRecipe,
      hold: undefined,
      block: undefined,
      alarm: undefined,
      notice: undefined,
      replay: undefined,
      lastUsed: this.#now(),
      queue: Promise.resolve(),
    };
    this.#sessions.set(id, session);
    return session;
  }

  /** Opens the page: the reader first in read mode, otherwise the browser. */
  async #start(session: Session, mode: Mode): Promise<Result> {
    try {
      if (mode === "read" && session.profile === undefined) {
        const read = await this.#tryReader(session.startUrl);
        if (read) {
          session.tier = read.tier;
          session.readState = read.state;
          await this.#log(session, { event: "open", ok: true, detail: `tier ${read.tier}` });
          return this.#result(
            session,
            this.#deps.render(read.state, { tier: read.tier, budget: this.#budget }),
          );
        }
      }
      await this.#toBrowser(session);
    } catch (error) {
      await this.#log(session, { event: "open", ok: false, detail: "open failed" });
      await this.#close(session);
      session.status = "failed";
      throw this.#failure(session, error, "Could not open the page. Check the URL and try again.");
    }
    const browser = this.#browser(session);
    const state = browser.state();
    const blocked = await this.#detect(session);
    const page = this.#deps.render(state, { tier: "browser", budget: this.#budget });
    if (blocked) return this.#result(session, `${page}\n\n${this.#blockedText(session)}`);
    return this.#result(session, page);
  }

  async #tryReader(url: string): Promise<{ tier: "agent" | "http"; state: PageState } | undefined> {
    try {
      const policy = await this.#deps.policy();
      const result = await this.#deps.read(url, await this.#deps.egress(), (next) => policy.checkUrl(next));
      if (!result.ok) return undefined;
      const state: PageState = {
        documentId: `read:${randomBytes(4).toString("hex")}`,
        url: result.url,
        title: result.title,
        content: result.content,
        elements: [],
        messages: [],
      };
      return { tier: result.tier, state };
    } catch {
      // Any reader failure moves on to the browser tier, which applies the same rules.
      return undefined;
    }
  }

  /** Opens the session's page in the headless browser, with its saved login if it has one. */
  async #toBrowser(session: Session): Promise<void> {
    const url = session.readState?.url ?? session.startUrl;
    const login = session.profile === undefined ? undefined : await this.#deps.vault.load(session.profile);
    const browser = await this.#deps.browser.open(login === undefined ? { url } : { url, login });
    session.browser = browser;
    session.tier = "browser";
    session.readState = undefined;
    await this.#log(session, { event: "open", ok: true, detail: "tier browser" });
  }

  /**
   * Checks and performs actions in order. Policy is checked against the latest page
   * immediately before each one. `approved` means the owner already allowed every action.
   */
  async #run(session: Session, actions: Action[], refreshFirst: boolean, approved = false): Promise<Outcome> {
    const browser = this.#browser(session);
    const policy = await this.#deps.policy();
    let ran = 0;
    for (const [index, action] of actions.entries()) {
      let state: PageState;
      try {
        state = index === 0 && refreshFirst ? await browser.refresh() : browser.state();
      } catch (error) {
        return { ran, stop: `Could not read the page: ${this.#scrub(session, message(error), actions)}` };
      }
      const verdict = await policy.checkAction(action, state);
      const target =
        "ref" in action ? state.elements.find((item) => item.ref === action.ref)?.key : undefined;
      if (verdict.effect === "deny") {
        await this.#log(session, actionEntry(action, state, target, "deny", false, "denied"));
        return {
          ran,
          stop: `Action ${String(index + 1)} (${describe(action, state)}) was denied: ${verdict.reason}`,
        };
      }
      if (verdict.effect === "ask" && !approved) {
        const group = await this.#group(policy, actions.slice(index), state);
        await this.#log(session, actionEntry(action, state, target, "ask", true, "held"));
        const summary = `${group.map((item) => describe(item, state)).join(", ")} on ${hostOf(state.url)}`;
        this.#hold(
          session,
          { kind: "actions", actions: group, fingerprint: fingerprint(state, group), summary },
          state,
        );
        const later = actions.length - index - group.length;
        const resend =
          later > 0
            ? ` The ${String(later)} action${later === 1 ? "" : "s"} after these will not run; send ${later === 1 ? "it" : "them"} again once the owner decides.`
            : "";
        return { ran, held: group.length, stop: `Waiting for the owner to approve: ${summary}.${resend}` };
      }
      if (approved && index > 0 && target !== undefined) {
        // An approved list runs as shown to the owner. If a later target changed meanwhile, ask again.
        const expected = this.#approvedTargets.get(session.id)?.[index];
        if (expected !== undefined && expected !== JSON.stringify(target)) {
          const rest = actions.slice(index);
          const summary = `${rest.map((item) => describe(item, state)).join(", ")} on ${hostOf(state.url)}`;
          this.#hold(
            session,
            { kind: "actions", actions: rest, fingerprint: fingerprint(state, rest), summary },
            state,
          );
          return {
            ran,
            held: rest.length,
            stop: `The page changed, so the owner must approve again: ${summary}.`,
          };
        }
      }
      try {
        await browser.perform(action);
      } catch (error) {
        await this.#log(session, actionEntry(action, state, target, verdict.effect, false, "failed"));
        return {
          ran,
          stop: `Action ${String(index + 1)} (${describe(action, state)}) failed: ${this.#scrub(session, message(error), actions)}`,
        };
      }
      ran += 1;
      session.steps.push({
        step: target === undefined ? { action } : { action, target },
        site: siteOf(state.url),
      });
      await this.#log(
        session,
        actionEntry(action, state, target, verdict.effect, true, approved ? "approved" : undefined),
      );
      if (await this.#changedPage(session, action, state)) {
        return { ran, stop: this.#blockedText(session) };
      }
    }
    return { ran };
  }

  /** Consecutive actions that need approval are held together; an irreversible one alone. */
  async #group(policy: Policy, actions: Action[], state: PageState): Promise<Action[]> {
    const [first, ...rest] = actions;
    if (first === undefined) return [];
    const firstVerdict = await policy.checkAction(first, state);
    if (firstVerdict.class === "irreversible") return [first];
    const group = [first];
    for (const action of rest) {
      const verdict = await policy.checkAction(action, state);
      if (verdict.effect !== "ask" || verdict.class === "irreversible") break;
      group.push(action);
    }
    return group;
  }

  /** After a page change, checks for a block. True when the session is now parked. */
  async #changedPage(session: Session, action: Action, before: PageState): Promise<boolean> {
    const after = this.#browser(session).state();
    const changed =
      after.documentId !== before.documentId ||
      after.url !== before.url ||
      action.kind === "click" ||
      action.kind === "press" ||
      action.kind === "goto";
    if (!changed) return false;
    return this.#detect(session);
  }

  async #detect(session: Session): Promise<boolean> {
    const browser = this.#browser(session);
    let kind: BlockKind | null;
    try {
      kind = await this.#deps.handoff.detect(browser);
    } catch {
      kind = null;
    }
    if (kind === null) return false;
    const url = browser.page.url();
    session.status = "blocked";
    session.block = { kind, url };
    session.lastUsed = this.#now();
    this.#stopAlarm(session);
    session.alarm = this.#deps.handoff.alert(
      `Nibble needs you: ${blockName(kind)} on ${hostOf(url)} in session ${session.id}. Take over to continue.`,
    );
    await this.#log(session, { event: "handoff", ok: true, detail: kind });
    return true;
  }

  #blockedText(session: Session): string {
    const block = session.block;
    if (block === undefined) return "";
    return `This session is parked: ${blockName(block.kind)} on ${hostOf(block.url)} needs the owner. The owner has been alerted and will take over. Work on something else and check sessions later.`;
  }

  #hold(session: Session, hold: Hold, state: PageState | undefined): void {
    session.hold = hold;
    session.status = "needs-approval";
    if (hold.kind !== "start" && state) {
      this.#approvedTargets.set(
        session.id,
        hold.actions.map((action) => {
          if (!("ref" in action)) return undefined;
          const key = state.elements.find((item) => item.ref === action.ref)?.key;
          return key === undefined ? undefined : JSON.stringify(key);
        }),
      );
    }
    this.#stopAlarm(session);
    const where = state ? hostOf(state.url) : hostOf(session.startUrl);
    session.alarm = this.#deps.handoff.alert(
      `Nibble is waiting for your approval in session ${session.id} on ${where}.`,
    );
  }

  async #holdStart(session: Session, summary: string, start: () => Promise<Result>): Promise<Result> {
    this.#hold(session, { kind: "start", summary, start }, undefined);
    await this.#log(session, { event: "open", effect: "ask", ok: true, detail: "held" });
    return this.#result(session, `Waiting for the owner to approve: ${summary}.`);
  }

  /** Runs the recipe in the background. Returns at the first approval, block, failure or the end. */
  #startReplay(session: Session, recipe: Recipe, params: Record<string, ParamValue>): Promise<Result> {
    const checkpoints = new Checkpoints();
    session.replay = checkpoints;
    const browser = this.#browser(session);
    const secrets = paramValues(params);
    const outcome = { denied: false };
    const run = async (action: Action): Promise<void> => {
      {
        const policy = await this.#deps.policy();
        const state = browser.state();
        const verdict = await policy.checkAction(action, state);
        const target =
          "ref" in action ? state.elements.find((item) => item.ref === action.ref)?.key : undefined;
        if (verdict.effect === "deny") {
          await this.#log(session, actionEntry(action, state, target, "deny", false, "denied"));
          throw new EngineError(`denied: ${verdict.reason}`);
        }
        if (verdict.effect === "ask") {
          await this.#log(session, actionEntry(action, state, target, "ask", true, "held"));
          const summary = `${describe(action, state)} on ${hostOf(state.url)}`;
          const answer = new Promise<boolean>((resolve) => {
            this.#hold(
              session,
              {
                kind: "step",
                actions: [action],
                fingerprint: fingerprint(state, [action]),
                summary,
                answer: resolve,
              },
              state,
            );
          });
          checkpoints.push(this.#result(session, `Waiting for the owner to approve: ${summary}.`));
          if (!(await answer)) {
            outcome.denied = true;
            throw new EngineError("denied by the owner.");
          }
          // The owner's decision already captured the page again and compared it.
        }
        await browser.perform(action);
        session.steps.push({
          step: target === undefined ? { action } : { action, target },
          site: siteOf(state.url),
        });
        await this.#log(session, actionEntry(action, state, target, verdict.effect, true, "replay"));
        if (await this.#changedPage(session, action, state)) throw new EngineError("blocked");
      }
    };
    const before = browser.state();
    void (async () => {
      let result: Result;
      try {
        const replayed = await this.#deps.recipes.replay(recipe, params, () => browser.state(), run);
        await this.#log(session, {
          event: "replay",
          ok: replayed.ok,
          detail: replayed.ok ? "done" : `stopped at step ${String(replayed.step)}`,
        });
        const after = this.#sessions.has(session.id) ? browser.state() : before;
        const diff = this.#deps.renderDiff(before, after, { tier: "browser", budget: this.#budget });
        if (replayed.ok) {
          result = this.#result(session, `${diff}\n\nThe replay finished.`);
        } else if (session.status === "blocked") {
          result = this.#result(session, `${diff}\n\n${this.#blockedText(session)}`);
        } else if (outcome.denied) {
          session.status = "ready";
          result = this.#result(
            session,
            `${diff}\n\nDenied. The replay stopped at step ${String(replayed.step)}.`,
          );
        } else {
          session.status = "failed";
          result = this.#result(session, `${diff}\n\nThe replay stopped. ${scrub(replayed.reason, secrets)}`);
        }
      } catch (error) {
        session.status = "failed";
        result = this.#result(session, `The replay stopped: ${scrub(message(error), secrets)}`);
      }
      session.replay = undefined;
      if (session.status === "needs-approval") session.status = "ready";
      checkpoints.push(result);
    })();
    return checkpoints.next();
  }

  #nextCheckpoint(session: Session): Promise<Result> {
    const replay = session.replay;
    if (replay === undefined) return Promise.resolve(this.#result(session, this.#statusLine(session)));
    return replay.next();
  }

  #actResult(session: Session, before: PageState, after: PageState, outcome: Outcome, total: number): Result {
    const diff = this.#deps.renderDiff(before, after, { tier: "browser", budget: this.#budget });
    const lines = [diff, "", `Ran ${String(outcome.ran)} of ${String(total)} actions.`];
    if (outcome.stop !== undefined) lines.push(outcome.stop);
    return this.#result(session, lines.join("\n"));
  }

  #result(session: Session, text: string): Result {
    const notice = session.notice;
    if (notice !== undefined && session.status === "ready") {
      session.notice = undefined;
      return this.#headed(session, `${text}\n\n${notice}`);
    }
    return this.#headed(session, text);
  }

  /** One Result, with the session header built in one place. */
  #headed(session: Session, text: string): Result {
    session.lastUsed = this.#now();
    return {
      session: session.id,
      status: session.status,
      text: ResultHeader.apply(session.id, session.status, text),
    };
  }

  #statusLine(session: Session): string {
    switch (session.status) {
      case "needs-approval":
        return `Waiting for the owner to approve: ${session.hold?.summary ?? "an action"}.`;
      case "blocked":
        return this.#blockedText(session);
      default:
        return `Session ${session.id} is ${session.status}.`;
    }
  }

  #assertAgentMayAct(session: Session): void {
    if (session.replay) throw new EngineError("A replay is running in this session. Wait for it to finish.");
    if (session.status === "needs-approval") {
      throw new EngineError(
        `Session ${session.id} is waiting for the owner to approve: ${session.hold?.summary ?? "an action"}. Work on something else and check sessions later.`,
      );
    }
    if (session.status === "blocked") throw new EngineError(this.#blockedText(session));
    if (session.status === "failed")
      throw new EngineError(`Session ${session.id} failed. Finish it and open the page again.`);
  }

  #browser(session: Session): BrowserSession {
    if (session.browser === undefined)
      throw new EngineError("This session has no browser page. Act on it first.");
    return session.browser;
  }

  #get(id: string): Session {
    this.#assertOpen();
    const session = typeof id === "string" ? this.#sessions.get(id) : undefined;
    if (session === undefined) {
      throw new EngineError(
        `Session ${typeof id === "string" && /^s[0-9a-f]{6}$/.test(id) ? id : "with that id"} is not open. It may have finished, timed out or closed when Nibble restarted. Open the page again.`,
      );
    }
    session.lastUsed = this.#now();
    return session;
  }

  /** The owner's rules, with a load failure reported like any other error. */
  async #rules(): Promise<Policy> {
    try {
      return await this.#deps.policy();
    } catch (error) {
      throw safeError(error, "Could not load the security rules. Check security.json and try again.");
    }
  }

  #assertOpen(): void {
    if (this.#closed) throw new EngineError("Nibble is shutting down. Try again in a moment.");
  }

  /** One operation at a time per session; sessions are independent. */
  #locked<T>(session: Session, operation: () => Promise<T>): Promise<T> {
    const result = session.queue.then(async () => {
      try {
        return await operation();
      } catch (error) {
        // Read status now: close, finish or approval may have changed it during the call.
        throw ResultHeader.wrap(session.id, session.status, error);
      }
    });
    session.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async #close(session: Session): Promise<void> {
    this.#stopAlarm(session);
    const hold = session.hold;
    if (hold?.kind === "step") hold.answer(false);
    session.hold = undefined;
    this.#sessions.delete(session.id);
    this.#approvedTargets.delete(session.id);
    // Typed values are discarded with the steps.
    session.steps = [];
    session.notice = undefined;
    const windows = [session.browser, session.visible].filter((item) => item !== undefined);
    session.browser = undefined;
    session.visible = undefined;
    await Promise.allSettled(windows.map((window) => window.close()));
  }

  #stopAlarm(session: Session): void {
    const stop = session.alarm;
    session.alarm = undefined;
    if (stop) stop();
  }

  async #log(session: Session, entry: Omit<LogEntry, "session" | "url"> & { url?: string }): Promise<void> {
    const url = entry.url ?? this.#currentUrl(session);
    try {
      await this.#deps.log.append({ ...entry, session: session.id, url: logUrl(url) });
    } catch {
      // A failed log write must not stop the work; the log module reports its own errors.
    }
  }

  #currentUrl(session: Session): string {
    try {
      if (session.browser) return session.browser.state().url;
    } catch {
      // Not captured yet: fall back to the address the session opened.
    }
    return session.readState?.url ?? session.startUrl;
  }

  /** An error safe to show: never a typed value. */
  #failure(session: Session, error: unknown, fallback: string): EngineError {
    return safeError(error, fallback, session.steps.map((item) => item.step.action).flatMap(valuesOf));
  }

  #scrub(session: Session, text: string, extra: Action[] = []): string {
    const secrets = [...session.steps.map((item) => item.step.action), ...extra].flatMap(valuesOf);
    return scrub(text, secrets);
  }
}

interface Outcome {
  ran: number;
  held?: number;
  stop?: string;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : "";
}

/** An error safe to show: its own message with any typed value hidden, or the fallback when it has none. */
function safeError(error: unknown, fallback: string, secrets: Iterable<string> = []): EngineError {
  if (error instanceof EngineError) return error;
  const text = message(error);
  return new EngineError(text === "" ? fallback : scrub(text, secrets));
}

/** The typed values in a replay's parameters. */
function paramValues(params: Record<string, ParamValue>): string[] {
  return Object.values(params).flatMap((value) =>
    typeof value === "string" ? [value] : Array.isArray(value) ? value : [],
  );
}

/** What must not change between the request and the approval: the document, the targets and the form's values. */
function fingerprint(state: PageState, actions: Action[]): string {
  return JSON.stringify({
    document: state.documentId,
    targets: actions.map((action) =>
      action.kind === "goto"
        ? action.url
        : (state.elements.find((item) => item.ref === action.ref)?.key ?? null),
    ),
    values: state.elements.map((item) => [item.ref, item.value ?? null, item.checked ?? null]),
  });
}

function actionEntry(
  action: Action,
  state: PageState,
  target: PageState["elements"][number]["key"] | undefined,
  effect: LogEntry["effect"],
  ok: boolean,
  detail?: string,
): Omit<LogEntry, "session" | "url"> & { url: string } {
  return {
    event: "action",
    url: action.kind === "goto" ? action.url : state.url,
    action: action.kind,
    ...(target === undefined ? {} : { target }),
    ...(effect === undefined ? {} : { effect }),
    ok,
    ...(detail === undefined ? {} : { detail }),
  };
}

function blockName(kind: BlockKind): string {
  return kind === "captcha" ? "a CAPTCHA" : kind === "login" ? "a login page" : "a bot check";
}

/** A recipe name from the page address, such as "example-com-apply". */
function recipeName(url: string): string {
  let base = "recipe";
  try {
    const parsed = new URL(url);
    base = `${parsed.hostname}${parsed.pathname}`;
  } catch {
    // Keep the fallback.
  }
  const slug = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug === "" ? "recipe" : slug;
}
