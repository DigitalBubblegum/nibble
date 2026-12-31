/**
 * Interfaces between Nibble modules. Owner-approved changes only (see AGENTS.md).
 * Types only: no runtime code belongs here.
 *
 * Each module's index.ts exports the factory named in its section, typed as shown:
 *   export const startEgress: StartEgress = ...
 *
 * Failures are thrown as Error. Messages may reach the agent, so they must say
 * what to do next and must never contain a typed value or a secret.
 */
import type { ElementHandle, Page } from "playwright";

// ---------- Pages ----------

export type Mode = "read" | "act";
export type Tier = "agent" | "http" | "browser";

/** Short element id within a session, e.g. "e7". Never reused in that session. */
export type Ref = string;

/** Finds the same element again in a later run. */
export interface ElementKey {
  role: string;
  label: string;
  /** Nearest fieldset, section or form name. */
  group?: string;
  /** Position among elements that otherwise share this key, from 0. */
  nth: number;
  /** Origin and path of each frame from the top document down. Empty for the top document. */
  frames: string[];
}

export interface PageElement {
  ref: Ref;
  key: ElementKey;
  /** Current value. Password values are always "••••". */
  value?: string;
  checked?: boolean;
  required?: boolean;
  disabled?: boolean;
  /**
   * Known options. Absent when they only load after opening the control.
   * A radio group is one element: its options are the choices, set with "select".
   */
  options?: string[];
  /** Input type, for policy and rendering: "password", "file", "submit"... */
  inputType?: string;
  /** Accepted file types of a file input. */
  accept?: string[];
}

export interface PageState {
  /** Changes whenever a new document loads, even at the same URL. */
  documentId: string;
  url: string;
  title: string;
  /** Main visible content as markdown. */
  content: string;
  elements: PageElement[];
  /** Visible validation errors and alerts. */
  messages: string[];
}

// ---------- 01 egress ----------

export interface Egress {
  /** Proxy that Chromium must use. */
  proxyUrl: string;
  /** Guarded fetch for tiers 1 and 2. */
  fetch(url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }): Promise<Response>;
  close(): Promise<void>;
}
/** Export: startEgress */
export type StartEgress = (rules: Pick<Rules, "denyDomains" | "allowPrivateHosts">) => Promise<Egress>;

// ---------- 02 policy and action log ----------

export type Effect = "allow" | "ask" | "deny";
export type ActionClass = "navigate" | "input" | "click" | "upload" | "password" | "irreversible";

export interface Rules {
  /** Domains that documents may load from. Subdomains are included. */
  allowDomains: "any" | string[];
  denyDomains: string[];
  /** "host:port" entries exempt from the private-network block. */
  allowPrivateHosts: string[];
  actions: Record<ActionClass, Effect>;
  /** Absolute directories that uploads may come from. */
  uploadRoots: string[];
  /** Deny every irreversible action, whatever `actions` says. */
  dryRun: boolean;
}

export interface Verdict {
  effect: Effect;
  class: ActionClass;
  reason: string;
}

export interface Policy {
  rules: Rules;
  checkUrl(url: string): Verdict;
  /** `state` is the page the action would run on. */
  checkAction(action: Action, state: PageState): Promise<Verdict>;
}

export interface LogEntry {
  session: string;
  event: "open" | "action" | "approval" | "handoff" | "finish" | "replay";
  /** Origin and path only: query strings can carry tokens. */
  url: string;
  action?: Action["kind"];
  target?: ElementKey;
  effect?: Effect;
  ok: boolean;
  /** Must never contain a typed value. */
  detail?: string;
}
export interface ActionLog {
  append(entry: LogEntry): Promise<void>;
}
/** Export: loadPolicy. Throws if the file is invalid. */
export type LoadPolicy = (securityFile: string) => Promise<Policy>;
/** Export: createActionLog */
export type CreateActionLog = (logFile: string) => ActionLog;

// ---------- 03 reader ----------

export type ReadResult =
  | { ok: true; tier: "agent" | "http"; url: string; title: string; content: string }
  /** The caller should move to the browser tier. */
  | { ok: false; reason: string };
/** Export: read. `checkUrl` is applied to the first URL and to every redirect. */
export type Read = (url: string, egress: Egress, checkUrl: Policy["checkUrl"]) => Promise<ReadResult>;

// ---------- 04 snapshot ----------

export interface Captured {
  state: PageState;
  handles: Map<Ref, ElementHandle>;
}
/** One per session: it remembers which key has which ref. */
export interface Snapshotter {
  capture(page: Page): Promise<Captured>;
}
/** Export: createSnapshotter */
export type CreateSnapshotter = () => Snapshotter;
export interface RenderOptions {
  tier: Tier;
  /** Approximate token budget. */
  budget: number;
  /** Where to continue, from a previous "more" line. */
  cursor?: string;
}
/** Export: render */
export type Render = (state: PageState, options: RenderOptions) => string;
/** Export: renderDiff. Only what changed. Falls back to a full render when the document changed. */
export type RenderDiff = (before: PageState, after: PageState, options: RenderOptions) => string;

// ---------- 05 browser ----------

export type Action =
  | { kind: "goto"; url: string }
  | { kind: "click"; ref: Ref }
  | { kind: "fill"; ref: Ref; value: string }
  | { kind: "select"; ref: Ref; values: string[] }
  | { kind: "check"; ref: Ref; checked: boolean }
  | { kind: "upload"; ref: Ref; path: string }
  | { kind: "press"; ref: Ref; key: string };

/** Playwright storage state, held in memory only. */
export type LoginState = Record<string, unknown>;

export interface BrowserSession {
  readonly page: Page;
  /** Latest capture. */
  state(): PageState;
  /** Capture again without acting. */
  refresh(): Promise<PageState>;
  /** Runs one action, waits for the page to settle and returns the new state. Does not check policy. */
  perform(action: Action): Promise<PageState>;
  /** Options of a select or combobox, opening it if needed. */
  options(ref: Ref, filter?: string): Promise<string[]>;
  exportLogin(): Promise<LoginState>;
  close(): Promise<void>;
}
export interface BrowserPool {
  open(options: { url: string; visible?: boolean; login?: LoginState }): Promise<BrowserSession>;
  close(): Promise<void>;
}
/** Export: startBrowser */
export type StartBrowser = (egress: Egress, checkUrl: Policy["checkUrl"]) => Promise<BrowserPool>;

// ---------- 06 vault ----------

export interface Vault {
  save(profile: string, login: LoginState): Promise<void>;
  load(profile: string): Promise<LoginState>;
  list(): Promise<string[]>;
  remove(profile: string): Promise<void>;
}
/** Where the encryption key lives. Tests pass a fake. */
export interface KeyStore {
  /** Returns the 32-byte key, creating it on first use. */
  key(): Promise<Uint8Array>;
}
/** Export: createVault. Uses the system keychain when `keys` is omitted. */
export type CreateVault = (directory: string, keys?: KeyStore) => Vault;

// ---------- 07 recipes ----------

export type ParamValue = string | string[] | boolean;

export type RecipeStep =
  | { kind: "goto"; url: string }
  | { kind: "click"; target: ElementKey; param?: string }
  | { kind: "press"; target: ElementKey; key: string }
  | { kind: "fill" | "select" | "check" | "upload"; target: ElementKey; param: string };

export interface Recipe {
  version: 1;
  name: string;
  startUrl: string;
  /** Parameter name to the label it was recorded from. */
  params: Record<string, string>;
  steps: RecipeStep[];
}

/** A performed action, with its value, held in memory only. */
export interface PerformedStep {
  action: Action;
  target?: ElementKey;
}

export type ReplayResult = { ok: true } | { ok: false; step: number; reason: string };

export interface Recipes {
  /** Removes values and saves. Returns what was written. */
  save(name: string, startUrl: string, steps: PerformedStep[]): Promise<Recipe>;
  load(name: string): Promise<Recipe>;
  list(): Promise<Pick<Recipe, "name" | "startUrl" | "params">[]>;
  /**
   * Resolves each step against the current page and passes it to `run`.
   * `run` applies policy and performs it; it throws to stop the replay.
   */
  replay(
    recipe: Recipe,
    params: Record<string, ParamValue>,
    current: () => PageState,
    run: (action: Action) => Promise<void>,
  ): Promise<ReplayResult>;
  /** Same resolution, using values still in memory. For handoff. */
  refill(
    steps: PerformedStep[],
    current: () => PageState,
    run: (action: Action) => Promise<void>,
  ): Promise<ReplayResult>;
}

/** Export: createRecipes */
export type CreateRecipes = (directory: string) => Recipes;

// ---------- 08 handoff ----------

export type BlockKind = "captcha" | "login" | "bot-wall";

export interface Handoff {
  /** Null when nothing blocks the agent. */
  detect(session: BrowserSession): Promise<BlockKind | null>;
  /** Starts the alarm and notification. Call the result to stop them. */
  alert(message: string): () => void;
  /** Opens a visible copy of the session with its fields refilled. */
  takeOver(
    session: BrowserSession,
    steps: PerformedStep[],
  ): Promise<{ visible: BrowserSession; refill: ReplayResult }>;
}

/** Export: createHandoff */
export type CreateHandoff = (browser: BrowserPool, recipes: Pick<Recipes, "refill">) => Handoff;

// ---------- 09 engine ----------

export type SessionStatus = "ready" | "needs-approval" | "blocked" | "failed" | "finished";

export interface Result {
  session: string;
  status: SessionStatus;
  /** Markdown for the agent. */
  text: string;
}

/** Operations available to agents. */
export interface AgentApi {
  open(input: { url: string; mode: Mode; profile?: string }): Promise<Result>;
  /** Runs in order and stops at the first action that fails, is held or is denied. */
  act(input: { session: string; actions: Action[] }): Promise<Result>;
  /** Full snapshot, the next part of one, or one element's options. */
  look(input: { session: string; cursor?: string; ref?: Ref; filter?: string }): Promise<Result>;
  /** On success, `recipe` names the recording. A name is generated if omitted. */
  finish(input: { session: string; success: boolean; recipe?: string }): Promise<Result>;
  replay(input: {
    recipe: string;
    params: Record<string, ParamValue>;
    url?: string;
    profile?: string;
  }): Promise<Result>;
  sessions(): Promise<Pick<Result, "session" | "status">[]>;
  recipes(): Promise<Pick<Recipe, "name" | "startUrl" | "params">[]>;
}

/** Operations for the owner. Never exposed over MCP. */
export interface OwnerApi {
  pending(): Promise<{ session: string; status: "needs-approval" | "blocked"; summary: string }[]>;
  decide(input: { session: string; approve: boolean }): Promise<Result>;
  /** Opens the visible window and stops the alarm. */
  takeOver(input: { session: string }): Promise<void>;
  /** Returns control to the agent. */
  resume(input: { session: string }): Promise<Result>;
  login(input: { profile: string; url: string }): Promise<void>;
  /** Saves the login opened by `login` and closes its window. */
  loginDone(input: { profile: string }): Promise<void>;
}

export interface Client {
  agent: AgentApi;
  owner: OwnerApi;
  close(): Promise<void>;
}
/** Export: connect, from src/daemon. Starts the daemon if needed. */
export type Connect = () => Promise<Client>;
