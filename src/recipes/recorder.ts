import { basename } from "node:path";
import type { ElementKey, PerformedStep, Recipe, RecipeStep } from "../contracts.ts";
import { isNamedKey } from "./keys.ts";
import { RecipeNames } from "./names.ts";
import { RecipeUrls } from "./urls.ts";

/** Roles whose label is the chosen value, so a click on one would store the choice. */
const CHOICE_ROLES = new Set([
  "option",
  "radio",
  "menuitemradio",
  "menuitemcheckbox",
  "checkbox",
  "switch",
  "treeitem",
]);
/** Shorter values match too many labels by chance. */
const MIN_VALUE_LENGTH = 3;

export class Recorder {
  private readonly names = new RecipeNames();
  private readonly urls = new RecipeUrls();

  record(name: string, startUrl: string, steps: PerformedStep[]): Recipe {
    this.names.assertRecipeName(name);
    const cleanedStart = this.urls.stripQuery(startUrl);
    this.assertNoStoredValues(steps);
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

  /** Fails the save when a value would end up in a key or a target. Messages never include the value. */
  private assertNoStoredValues(steps: PerformedStep[]): void {
    const values = steps.flatMap((step) => this.valuesOf(step.action));
    steps.forEach((step, index) => {
      const number = String(index + 1);
      const action = step.action;
      if (action.kind === "press" && !isNamedKey(action.key)) {
        throw new Error(
          `Save failed at step ${number}: only named keys such as Enter or Tab can be recorded. Type text with fill and record again.`,
        );
      }
      const target = step.target;
      if (target === undefined || action.kind === "goto") return;
      if ((action.kind === "click" || action.kind === "press") && CHOICE_ROLES.has(target.role)) {
        throw new Error(
          `Save failed at step ${number}: a ${target.role} was chosen by clicking, so the recipe would store the choice. Set the field with select or check and record again.`,
        );
      }
      const text = [target.label, target.group ?? ""].join("\n").toLowerCase();
      if (values.some((value) => text.includes(value))) {
        throw new Error(
          `Save failed at step ${number}: the target's name contains a value entered in this run, so the recipe would store it. Record again without that step.`,
        );
      }
    });
  }

  private valuesOf(action: PerformedStep["action"]): string[] {
    let values: string[] = [];
    if (action.kind === "fill") values = [action.value];
    if (action.kind === "select") values = action.values;
    if (action.kind === "upload") values = [action.path, basename(action.path)];
    return values
      .map((value) => value.trim().toLowerCase())
      .filter((value) => value.length >= MIN_VALUE_LENGTH);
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
      last.clear();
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
