import type {
  Action,
  BlockKind,
  BrowserPool,
  BrowserSession,
  Handoff,
  PerformedStep,
  Recipes,
  ReplayResult,
} from "../contracts.ts";
import type { Alarm } from "./alarm.ts";
import { detectBlock } from "./detect.ts";

/** Said whenever a refill stops, because the reopened page may have lost what the site kept. */
export const REOPEN_LIMIT =
  "The page was reopened in a new window, so anything the site kept on its server, such as an uploaded file or a step already sent, may need doing again.";

/** Steps that only set a field. Clicks, key presses and navigation are left out: any of them could submit. */
const REFILLABLE = new Set<Action["kind"]>(["fill", "select", "check", "upload"]);

class HandoffError extends Error {}

/**
 * A frozen page can stall reading the session's login, so no window would ever open.
 * After this long, taking over gives up and says why.
 */
export const LOGIN_MS = 10_000;

/** Said when the blocked page does not hand over its login in time. */
export const FROZEN_PAGE =
  "Could not take over: the blocked page stopped responding while its login was being copied, so no window was opened. Try again, or open the site yourself.";

/** Rejects with `message` after `ms`. A late result or rejection of `promise` is ignored. */
function withLimit<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new HandoffError(message));
    }, ms);
  });
  promise.catch(() => undefined);
  return Promise.race([promise, late]).finally(() => {
    clearTimeout(timer);
  });
}

/** Said when the window is not on the blocked page's site, so nothing typed may go there. */
const OTHER_SITE =
  "Nothing more was refilled: the window is on a different site from the blocked page, for example after a redirect. Check the address before typing anything.";

/** The scheme, host and port of an address, or null when it has none. */
function originOf(url: string): string | null {
  try {
    const origin = new URL(url).origin;
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}

export class HandoffService implements Handoff {
  readonly #browser: BrowserPool;
  readonly #recipes: Pick<Recipes, "refill">;
  readonly #alarm: Alarm;
  readonly #loginMs: number;

  constructor(browser: BrowserPool, recipes: Pick<Recipes, "refill">, alarm: Alarm, loginMs = LOGIN_MS) {
    this.#browser = browser;
    this.#recipes = recipes;
    this.#alarm = alarm;
    this.#loginMs = loginMs;
  }

  async detect(session: BrowserSession): Promise<BlockKind | null> {
    return detectBlock(session.page);
  }

  alert(message: string): () => void {
    return this.#alarm.start(message);
  }

  async takeOver(
    session: BrowserSession,
    steps: PerformedStep[],
  ): Promise<{ visible: BrowserSession; refill: ReplayResult }> {
    // The live address, not the last capture, which can be out of date.
    const url = session.page.url();
    const login = await withLimit(session.exportLogin(), this.#loginMs, FROZEN_PAGE);
    const visible = await this.#browser.open({ url, visible: true, login });

    // Keep each step's place in the full list, so a failure names the step the caller knows.
    const kept: { step: PerformedStep; number: number }[] = [];
    for (const [index, step] of (Array.isArray(steps) ? steps : []).entries()) {
      if (refillable(step)) kept.push({ step, number: index + 1 });
    }
    if (kept.length === 0) return { visible, refill: { ok: true } };

    // Typed values and files belong to the blocked page's site. A redirect, such as a login
    // bounce, must never receive them, before or during the refill.
    const site = originOf(url);
    const onSite = (): boolean => site !== null && originOf(visible.page.url()) === site;
    const first = kept[0]?.number ?? 1;
    if (!onSite()) return { visible, refill: otherSite(first) };
    const watch = { leftSite: false };

    const result = await this.#recipes.refill(
      kept.map((item) => item.step),
      () => visible.state(),
      async (action) => {
        if (!onSite()) {
          watch.leftSite = true;
          throw new HandoffError(OTHER_SITE);
        }
        if (!REFILLABLE.has(action.kind)) throw new HandoffError("Only fields are refilled.");
        const element = visible.state().elements.find((item) => "ref" in action && item.ref === action.ref);
        // The person types any password themselves; Nibble never puts one in the window.
        if (element?.inputType === "password") return;
        await visible.perform(action);
      },
    );
    if (result.ok) return { visible, refill: result };

    const original = kept[result.step - 1]?.number ?? result.step;
    if (watch.leftSite || !onSite()) return { visible, refill: otherSite(original) };
    const reason = result.reason.replace(/^Step \d+ failed\./, `Step ${String(original)} failed.`);
    return {
      visible,
      refill: {
        ok: false,
        step: original,
        reason: `${reason} The window is left open where refilling stopped. ${REOPEN_LIMIT}`,
      },
    };
  }
}

function otherSite(step: number): ReplayResult {
  return {
    ok: false,
    step,
    reason: `Step ${String(step)} was not refilled. ${OTHER_SITE} The window is left open. ${REOPEN_LIMIT}`,
  };
}

function refillable(step: unknown): step is PerformedStep {
  if (typeof step !== "object" || step === null) return false;
  const action = (step as { action?: unknown }).action;
  if (typeof action !== "object" || action === null) return false;
  const kind = (action as { kind?: unknown }).kind;
  return typeof kind === "string" && REFILLABLE.has(kind as Action["kind"]);
}
