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

export class HandoffService implements Handoff {
  readonly #browser: BrowserPool;
  readonly #recipes: Pick<Recipes, "refill">;
  readonly #alarm: Alarm;

  constructor(browser: BrowserPool, recipes: Pick<Recipes, "refill">, alarm: Alarm) {
    this.#browser = browser;
    this.#recipes = recipes;
    this.#alarm = alarm;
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
    const login = await session.exportLogin();
    const visible = await this.#browser.open({ url, visible: true, login });

    // Keep each step's place in the full list, so a failure names the step the caller knows.
    const kept: { step: PerformedStep; number: number }[] = [];
    for (const [index, step] of (Array.isArray(steps) ? steps : []).entries()) {
      if (refillable(step)) kept.push({ step, number: index + 1 });
    }

    const result = await this.#recipes.refill(
      kept.map((item) => item.step),
      () => visible.state(),
      async (action) => {
        if (!REFILLABLE.has(action.kind)) throw new HandoffError("Only fields are refilled.");
        const element = visible.state().elements.find((item) => "ref" in action && item.ref === action.ref);
        // The person types any password themselves; Nibble never puts one in the window.
        if (element?.inputType === "password") return;
        await visible.perform(action);
      },
    );
    if (result.ok) return { visible, refill: result };

    const original = kept[result.step - 1]?.number ?? result.step;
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

function refillable(step: unknown): step is PerformedStep {
  if (typeof step !== "object" || step === null) return false;
  const action = (step as { action?: unknown }).action;
  if (typeof action !== "object" || action === null) return false;
  const kind = (action as { kind?: unknown }).kind;
  return typeof kind === "string" && REFILLABLE.has(kind as Action["kind"]);
}
