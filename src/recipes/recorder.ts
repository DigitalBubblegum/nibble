import type { ElementKey, PerformedStep, Recipe, RecipeStep } from "../contracts.ts";
import { RecipeNames } from "./names.ts";
import { RecipeUrls } from "./urls.ts";

export class Recorder {
  private readonly names = new RecipeNames();
  private readonly urls = new RecipeUrls();

  record(name: string, startUrl: string, steps: PerformedStep[]): Recipe {
    this.names.assertRecipeName(name);
    const cleanedStart = this.urls.stripQuery(startUrl);
    const kept = this.keepLastSets(steps);
    const params = Object.create(null) as Record<string, string>;
    const taken = new Set<string>();
    const recipeSteps: RecipeStep[] = [];

    for (const step of kept) {
      recipeSteps.push(this.toRecipeStep(step, params, taken));
    }

    return {
      version: 1,
      name,
      startUrl: cleanedStart,
      params,
      steps: recipeSteps,
    };
  }

  keepLastSets(steps: PerformedStep[]): PerformedStep[] {
    const dropped = new Set<number>();
    const last = new Map<string, number>();
    steps.forEach((step, index) => {
      const kind = step.action.kind;
      if (kind === "fill" || kind === "select" || kind === "check" || kind === "upload") {
        const id = this.keyId(this.requireTarget(step));
        const previous = last.get(id);
        if (previous !== undefined) dropped.add(previous);
        last.set(id, index);
        return;
      }
      if (kind === "click" || kind === "goto") last.clear();
    });
    return steps.filter((_, index) => !dropped.has(index));
  }

  keyId(key: ElementKey): string {
    return JSON.stringify([key.role, key.label, key.group ?? null, key.nth, key.frames]);
  }

  keysEqual(left: ElementKey, right: ElementKey): boolean {
    return this.keyId(left) === this.keyId(right);
  }

  private toRecipeStep(step: PerformedStep, params: Record<string, string>, taken: Set<string>): RecipeStep {
    const action = step.action;
    if (action.kind === "goto") {
      return { kind: "goto", url: this.urls.stripQuery(action.url) };
    }
    const target = this.requireTarget(step);
    if (action.kind === "click") return { kind: "click", target };
    if (action.kind === "press") return { kind: "press", target, key: action.key };
    const param = this.names.uniqueParam(this.names.paramFromLabel(target.label), taken);
    taken.add(param);
    params[param] = target.label;
    return { kind: action.kind, target, param };
  }

  private requireTarget(step: PerformedStep): ElementKey {
    if (step.target === undefined) {
      throw new Error("A recorded action is missing its element key. Capture the page and try again.");
    }
    return step.target;
  }
}
