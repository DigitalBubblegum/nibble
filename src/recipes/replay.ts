import type {
  Action,
  ElementKey,
  PageState,
  ParamValue,
  PerformedStep,
  Recipe,
  ReplayResult,
} from "../contracts.ts";
import { RecipeChoices } from "./choices.ts";
import { RecipeFile } from "./file.ts";
import { Recorder } from "./recorder.ts";
import { RecipeUrls } from "./urls.ts";

/** An error raised by replay itself, whose message holds no page text or value. */
class StepError extends Error {}

export class Replay {
  private readonly files = new RecipeFile();
  private readonly recorder = new Recorder();
  private readonly urls = new RecipeUrls();
  private readonly choices = new RecipeChoices();

  async replay(
    recipe: Recipe,
    params: Record<string, ParamValue>,
    current: () => PageState,
    run: (action: Action) => Promise<void>,
  ): Promise<ReplayResult> {
    let parsed: Recipe;
    try {
      parsed = this.files.parse(recipe);
    } catch (error) {
      return {
        ok: false,
        step: 0,
        reason: error instanceof Error ? error.message : "The recipe is invalid.",
      };
    }

    const paramError = this.checkParams(parsed, params);
    if (paramError !== undefined) return { ok: false, step: 0, reason: paramError };

    const hostError = this.checkHost(parsed.startUrl, current().url);
    if (hostError !== undefined) return { ok: false, step: 0, reason: hostError };

    for (const [index, step] of parsed.steps.entries()) {
      const number = index + 1;
      try {
        const action = this.resolve(step, params, current());
        if (action.kind === "goto") {
          const gotoHost = this.checkHost(parsed.startUrl, action.url);
          if (gotoHost !== undefined) return { ok: false, step: number, reason: gotoHost };
        }
        await run(action);
      } catch (error) {
        return this.fail(number, error, step.kind === "goto" ? undefined : step.target);
      }
    }
    return { ok: true };
  }

  async refill(
    steps: PerformedStep[],
    current: () => PageState,
    run: (action: Action) => Promise<void>,
  ): Promise<ReplayResult> {
    for (const [index, step] of steps.entries()) {
      const number = index + 1;
      try {
        await run(this.refillAction(step, current()));
      } catch (error) {
        return this.fail(number, error, step.target);
      }
    }
    return { ok: true };
  }

  private checkParams(recipe: Recipe, params: Record<string, ParamValue>): string | undefined {
    const expected = Object.keys(recipe.params);
    const given = Object.keys(params);
    const missing = expected.filter((name) => !Object.hasOwn(params, name));
    const unknown = given.filter((name) => !Object.hasOwn(recipe.params, name));
    if (missing.length > 0 || unknown.length > 0) {
      return `Bad parameters. Expected: ${expected.join(", ") || "(none)"}.`;
    }
    for (const step of recipe.steps) {
      if (
        step.kind !== "fill" &&
        step.kind !== "select" &&
        step.kind !== "check" &&
        step.kind !== "upload" &&
        !(step.kind === "click" && step.param !== undefined)
      ) {
        continue;
      }
      if (step.kind === "click") {
        const value = params[step.param ?? ""];
        if (typeof value !== "string") {
          return `Bad parameters. Expected: ${expected.join(", ")}. ${step.param ?? "choice"} must be a string.`;
        }
        continue;
      }
      const value = params[step.param];
      if (step.kind === "select") {
        if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
          return `Bad parameters. Expected: ${expected.join(", ")}. ${step.param} must be a list of strings.`;
        }
      } else if (step.kind === "check") {
        if (typeof value !== "boolean") {
          return `Bad parameters. Expected: ${expected.join(", ")}. ${step.param} must be a boolean.`;
        }
      } else if (typeof value !== "string") {
        return `Bad parameters. Expected: ${expected.join(", ")}. ${step.param} must be a string.`;
      }
    }
    return undefined;
  }

  private checkHost(startUrl: string, currentUrl: string): string | undefined {
    try {
      if (this.urls.origin(startUrl) !== this.urls.origin(currentUrl)) {
        return `Replay refused: the current page is not on the recipe's scheme and host. Open a URL on ${this.urls.origin(startUrl)}.`;
      }
    } catch {
      return "Replay refused: the current page URL is invalid. Open the recipe start URL.";
    }
    return undefined;
  }

  private resolve(
    step: Recipe["steps"][number],
    params: Record<string, ParamValue>,
    state: PageState,
  ): Action {
    if (step.kind === "goto") return { kind: "goto", url: step.url };
    if (step.kind === "click") {
      if (step.param === undefined) return { kind: "click", ref: this.match(step.target, state) };
      const value = params[step.param];
      if (typeof value !== "string") throw new StepError(`parameter ${step.param} must be a string`);
      try {
        const unnamed = this.choices.unnamedRadio(step.target, value, state.elements);
        if (unnamed !== undefined) return { kind: "click", ref: unnamed.ref };
        const group = this.choices.groupedRadio(step.target, state.elements);
        if (group !== undefined) {
          const option = this.choices.optionOf(group, value);
          return { kind: "select", ref: group.ref, values: [option] };
        }
      } catch (error) {
        throw new StepError(error instanceof Error ? error.message : "no exact option match.");
      }
      return { kind: "click", ref: this.match({ ...step.target, label: value }, state) };
    }
    const ref = this.match(step.target, state);
    if (step.kind === "press") return { kind: "press", ref, key: step.key };
    const value = params[step.param];
    if (step.kind === "fill") {
      if (typeof value !== "string") throw new StepError(`parameter ${step.param} must be a string`);
      return { kind: "fill", ref, value };
    }
    if (step.kind === "upload") {
      if (typeof value !== "string") throw new StepError(`parameter ${step.param} must be a string`);
      return { kind: "upload", ref, path: value };
    }
    if (step.kind === "select") {
      if (!Array.isArray(value)) throw new StepError(`parameter ${step.param} must be a list of strings`);
      return { kind: "select", ref, values: value };
    }
    if (typeof value !== "boolean") throw new StepError(`parameter ${step.param} must be a boolean`);
    return { kind: "check", ref, checked: value };
  }

  private refillAction(step: PerformedStep, state: PageState): Action {
    if (step.action.kind === "goto") return step.action;
    const target = step.target;
    if (target === undefined) {
      throw new StepError("A recorded action is missing its element key. Capture the page and try again.");
    }
    const ref = this.match(target, state);
    const action = step.action;
    if (action.kind === "click") return { kind: "click", ref };
    if (action.kind === "press") return { kind: "press", ref, key: action.key };
    if (action.kind === "fill") return { kind: "fill", ref, value: action.value };
    if (action.kind === "select") return { kind: "select", ref, values: action.values };
    if (action.kind === "check") return { kind: "check", ref, checked: action.checked };
    return { kind: "upload", ref, path: action.path };
  }

  private match(target: ElementKey, state: PageState): string {
    const matches = state.elements.filter((element) => this.recorder.keysEqual(element.key, target));
    if (matches.length === 1) {
      const match = matches[0];
      if (match !== undefined) return match.ref;
    }
    if (matches.length === 0) {
      throw new StepError(
        "no exact target match. The field was renamed or is missing. Record the recipe again.",
      );
    }
    throw new StepError("several elements match the target. Record the recipe again.");
  }

  /**
   * Reports the step and the target's role only. Text thrown by `run` is never copied,
   * because it can quote page text or a typed value; only this module's own messages are kept.
   */
  private fail(step: number, error: unknown, target?: ElementKey): ReplayResult {
    const detail = error instanceof StepError ? error.message : "the action failed or was refused.";
    const where = target === undefined ? "" : ` Target ${target.role}.`;
    return { ok: false, step, reason: `Step ${String(step)} failed.${where} ${detail}` };
  }
}
