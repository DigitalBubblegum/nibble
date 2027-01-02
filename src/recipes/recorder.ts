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
  "gridcell",
]);
/** Roles where moving with these keys picks an answer. */
const PICKER_ROLES = new Set([
  "slider",
  "spinbutton",
  "combobox",
  "listbox",
  "radiogroup",
  "tree",
  "treegrid",
  "grid",
  "select",
]);
const PICKING_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Space",
]);
const LENIENT_UTF8 = new TextDecoder("utf-8");
const PERCENT_ESCAPE = /^%[0-9a-fA-F]{2}$/;
/** Shorter values match too many labels by chance. */
const MIN_VALUE_LENGTH = 3;

export class Recorder {
  private readonly names = new RecipeNames();
  private readonly urls = new RecipeUrls();

  record(name: string, startUrl: string, steps: PerformedStep[]): Recipe {
    this.names.assertRecipeName(name);
    const cleanedStart = this.urls.stripQuery(startUrl);
    this.assertNoStoredValues(name, cleanedStart, steps);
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
  private assertNoStoredValues(name: string, cleanedStart: string, steps: PerformedStep[]): void {
    const values = steps.flatMap((step) => this.valuesOf(step.action));
    const slugs = values.map((value) => this.slug(value)).filter((value) => value.length >= MIN_VALUE_LENGTH);
    if (values.some((value) => name.includes(value)) || slugs.some((slug) => name.includes(slug))) {
      throw new Error(
        "Save failed: the recipe name contains a value entered in this run, so the file name would store it. Choose a name that describes the task.",
      );
    }
    const holdsValue = (texts: string[]): boolean => {
      const text = texts
        .flatMap((item) => [item, this.decoded(item)])
        .join("\n")
        .toLowerCase();
      return values.some((value) => text.includes(value));
    };
    const addressHolds = (addresses: string[]): boolean =>
      addresses.some((address) => this.holdsOutsideHost(address, values));
    if (addressHolds([cleanedStart])) {
      throw new Error(
        "Save failed: the start URL contains a value entered in this run, so the recipe would store it. Start from a page whose address holds no personal value.",
      );
    }
    steps.forEach((step, index) => {
      const number = String(index + 1);
      const action = step.action;
      if (action.kind === "press" && !isNamedKey(action.key)) {
        throw new Error(
          `Save failed at step ${number}: only named keys such as Enter or Tab can be recorded. Type text with fill and record again.`,
        );
      }
      if (action.kind === "goto") {
        if (addressHolds([this.urls.stripQuery(action.url)])) {
          throw new Error(
            `Save failed at step ${number}: the address contains a value entered in this run, so the recipe would store it. Record again without that step.`,
          );
        }
        return;
      }
      const target = step.target;
      if (target === undefined) return;
      if (
        action.kind === "press" &&
        PICKER_ROLES.has(target.role) &&
        PICKING_KEYS.has(this.mainKey(action.key))
      ) {
        throw new Error(
          `Save failed at step ${number}: moving through this ${target.role} with keys would store the choice in the recipe. Set the field with select or fill and record again.`,
        );
      }
      if ((action.kind === "click" || action.kind === "press") && CHOICE_ROLES.has(target.role)) {
        throw new Error(
          `Save failed at step ${number}: clicking this ${target.role} would store the choice in the recipe. Set the field with select or check and record again.`,
        );
      }
      if (holdsValue([target.label, target.group ?? ""]) || addressHolds(target.frames)) {
        throw new Error(
          `Save failed at step ${number}: the target's name contains a value entered in this run, so the recipe would store it. Record again without that step.`,
        );
      }
    });
  }

  /**
   * Finds a value anywhere in an address, as written and decoded, except a match that lies wholly
   * inside the host and port, which name the site. A match that crosses into the scheme, the user
   * part or the path still counts. Text that is not an http or https address is checked whole.
   */
  private holdsOutsideHost(address: string, values: string[]): boolean {
    const split = this.urls.splitHost(address) ?? { before: address, host: "", after: "" };
    const forms = [
      [split.before, split.host, split.after],
      [this.decoded(split.before), this.decoded(split.host), this.decoded(split.after)],
    ];
    return forms.some(([before = "", host = "", after = ""]) => {
      const text = `${before}${host}${after}`.toLowerCase();
      const hostStart = before.toLowerCase().length;
      const hostEnd = hostStart + host.toLowerCase().length;
      return values.some((value) => {
        for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + 1)) {
          if (at < hostStart || at + value.length > hostEnd) return true;
        }
        return false;
      });
    });
  }

  /** Decodes each run of percent escapes on its own, so one malformed escape does not hide the rest. */
  private decoded(text: string): string {
    let result = "";
    let run = "";
    for (let index = 0; index < text.length;) {
      const escape = text.slice(index, index + 3);
      if (PERCENT_ESCAPE.test(escape)) {
        run += escape;
        index += 3;
        continue;
      }
      result += this.decodeRun(run) + text.charAt(index);
      run = "";
      index += 1;
    }
    return result + this.decodeRun(run);
  }

  /** Decodes the bytes of a run leniently, so an invalid byte becomes U+FFFD and the rest still decodes. */
  private decodeRun(run: string): string {
    if (run === "") return run;
    const bytes = new Uint8Array(run.length / 3);
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Number.parseInt(run.slice(index * 3 + 1, index * 3 + 3), 16);
    }
    return LENIENT_UTF8.decode(bytes);
  }

  private slug(value: string): string {
    return value
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  }

  private mainKey(key: string): string {
    return key.split("+").pop() ?? key;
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
