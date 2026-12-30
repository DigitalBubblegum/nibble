import { basename } from "node:path";
import type {
  Action,
  ElementKey,
  PageState,
  ParamValue,
  PerformedStep,
  Recipe,
  ReplayResult,
} from "../contracts.ts";
import { RecipeFile } from "./file.ts";
import { Recorder } from "./recorder.ts";
import { RecipeUrls } from "./urls.ts";

export class Replay {
  private readonly files = new RecipeFile();
  private readonly recorder = new Recorder();
  private readonly urls = new RecipeUrls();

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
      return this.fail(0, error);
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
        return this.fail(
          number,
          error,
          step.kind === "goto" ? undefined : step.target,
          this.paramValues(params),
        );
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
        return this.fail(number, error, step.target, this.stepValues(steps));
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
      if (step.kind !== "fill" && step.kind !== "select" && step.kind !== "check" && step.kind !== "upload") {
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
    const ref = this.match(step.target, state);
    if (step.kind === "click") return { kind: "click", ref };
    if (step.kind === "press") return { kind: "press", ref, key: step.key };
    const value = params[step.param];
    if (step.kind === "fill") {
      if (typeof value !== "string") throw new Error(`parameter ${step.param} must be a string`);
      return { kind: "fill", ref, value };
    }
    if (step.kind === "upload") {
      if (typeof value !== "string") throw new Error(`parameter ${step.param} must be a string`);
      return { kind: "upload", ref, path: value };
    }
    if (step.kind === "select") {
      if (!Array.isArray(value)) throw new Error(`parameter ${step.param} must be a list of strings`);
      return { kind: "select", ref, values: value };
    }
    if (typeof value !== "boolean") throw new Error(`parameter ${step.param} must be a boolean`);
    return { kind: "check", ref, checked: value };
  }

  private refillAction(step: PerformedStep, state: PageState): Action {
    if (step.action.kind === "goto") return step.action;
    const target = step.target;
    if (target === undefined) {
      throw new Error("A recorded action is missing its element key. Capture the page and try again.");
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
      throw new Error(
        `no exact target match for ${target.role} "${target.label}". The field was renamed or is missing. Record the recipe again.`,
      );
    }
    throw new Error(
      `several elements match target ${target.role} "${target.label}". Record the recipe again.`,
    );
  }

  private paramValues(params: Record<string, ParamValue>): string[] {
    const values = Object.values(params).flatMap((value) => (Array.isArray(value) ? value : [value]));
    return values.filter((value) => typeof value === "string").flatMap((value) => [value, basename(value)]);
  }

  private stepValues(steps: PerformedStep[]): string[] {
    return steps.flatMap(({ action }) => {
      if (action.kind === "fill") return [action.value];
      if (action.kind === "select") return action.values;
      if (action.kind === "upload") return [action.path, basename(action.path)];
      return [];
    });
  }

  /** Replaces every match of every value, ignoring case, by marking the matched ranges and rebuilding once. */
  private scrub(message: string, values: string[]): string {
    const { lowered, startOf, endOf } = this.lowerWithMap(message);
    const ranges: [number, number][] = [];
    for (const value of new Set(values)) {
      const needle = value.toLowerCase();
      if (needle === "") continue;
      for (let at = lowered.indexOf(needle); at !== -1; at = lowered.indexOf(needle, at + 1)) {
        ranges.push([startOf[at] ?? 0, endOf[at + needle.length - 1] ?? message.length]);
      }
    }
    ranges.sort((left, right) => left[0] - right[0]);
    let result = "";
    let from = 0;
    for (const [start, end] of ranges) {
      if (end <= from) continue;
      if (start >= from) result += `${message.slice(from, start)}[value]`;
      from = end;
    }
    return result + message.slice(from);
  }

  /** Lower-cases one character at a time and remembers where each lowered unit came from. */
  private lowerWithMap(text: string): { lowered: string; startOf: number[]; endOf: number[] } {
    let lowered = "";
    const startOf: number[] = [];
    const endOf: number[] = [];
    let index = 0;
    for (const char of text) {
      const lower = char.toLowerCase();
      for (let unit = 0; unit < lower.length; unit += 1) {
        startOf.push(index);
        endOf.push(index + char.length);
      }
      lowered += lower;
      index += char.length;
    }
    return { lowered, startOf, endOf };
  }

  private fail(step: number, error: unknown, target?: ElementKey, values: string[] = []): ReplayResult {
    const detail = error instanceof Error ? error.message : "replay failed";
    const where = target === undefined ? "" : ` Target ${target.role} "${target.label}".`;
    return {
      ok: false,
      step,
      reason: `Step ${String(step)} failed.${this.scrub(`${where} ${detail}`, values)}`,
    };
  }
}
