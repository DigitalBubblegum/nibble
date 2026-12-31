import type { ElementKey, Recipe, RecipeStep } from "../contracts.ts";
import { RecipeChoices } from "./choices.ts";
import { isNamedKey } from "./keys.ts";
import { RecipeNames } from "./names.ts";
import { RecipeUrls } from "./urls.ts";

const STEP_KINDS = new Set(["goto", "click", "press", "fill", "select", "check", "upload"]);

export class RecipeFile {
  private readonly names = new RecipeNames();
  private readonly urls = new RecipeUrls();
  private readonly choices = new RecipeChoices();

  parse(value: unknown): Recipe {
    const raw = this.record(value, "recipe");
    this.onlyKeys(raw, ["version", "name", "startUrl", "params", "steps"]);
    if (raw.version !== 1) throw this.invalid("version must be 1");
    if (typeof raw.name !== "string") throw this.invalid("name must be a string");
    this.names.assertRecipeName(raw.name);
    if (typeof raw.startUrl !== "string") throw this.invalid("startUrl must be a string");
    const startUrl = this.storedUrl(raw.startUrl);
    const params = this.params(raw.params);
    if (!Array.isArray(raw.steps)) throw this.invalid("steps must be an array");
    const taken = new Set(Object.keys(params));
    const steps = raw.steps.map((step, index) => this.step(step, index, params, taken));
    return { version: 1, name: raw.name, startUrl, params, steps };
  }

  parseText(text: string): Recipe {
    let value: unknown;
    try {
      value = JSON.parse(text) as unknown;
    } catch {
      throw this.invalid("file is not JSON");
    }
    return this.parse(value);
  }

  stringify(recipe: Recipe): string {
    return `${JSON.stringify(recipe, null, 2)}\n`;
  }

  private params(value: unknown): Record<string, string> {
    const raw = this.record(value, "params");
    const params = Object.create(null) as Record<string, string>;
    for (const [name, label] of Object.entries(raw)) {
      if (typeof label !== "string") throw this.invalid(`parameter ${name} must map to a label`);
      params[name] = label;
    }
    return params;
  }

  private step(
    value: unknown,
    index: number,
    params: Record<string, string>,
    taken: Set<string>,
  ): RecipeStep {
    const raw = this.record(value, `step ${String(index + 1)}`);
    if (typeof raw.kind !== "string" || !STEP_KINDS.has(raw.kind)) {
      throw this.invalid(`step ${String(index + 1)} has an unknown kind`);
    }
    if (raw.kind === "goto") {
      this.onlyKeys(raw, ["kind", "url"]);
      if (typeof raw.url !== "string") throw this.invalid(`step ${String(index + 1)} needs a url`);
      return { kind: "goto", url: this.storedUrl(raw.url) };
    }
    const target = this.key(raw.target, index);
    if (raw.kind === "click") {
      this.onlyKeys(raw, ["kind", "target", "param"]);
      if (raw.param !== undefined) {
        if (typeof raw.param !== "string" || raw.param === "") {
          throw this.invalid(`step ${String(index + 1)} needs a parameter name`);
        }
        if (!this.choices.isAnswer(target.role)) {
          throw this.invalid(`step ${String(index + 1)} click on a ${target.role} cannot carry a parameter`);
        }
        if (!Object.hasOwn(params, raw.param)) {
          throw this.invalid(`step ${String(index + 1)} refers to unknown parameter ${raw.param}`);
        }
        return { kind: "click", target: this.choices.keyOf(target), param: raw.param };
      }
      if (this.choices.isAnswer(target.role)) {
        const blanked = this.choices.blankAnswer(target);
        const param = this.choices.addParam(blanked, params, taken);
        return { kind: "click", target: blanked, param };
      }
      return { kind: "click", target };
    }
    if (raw.kind === "press") {
      this.onlyKeys(raw, ["kind", "target", "key"]);
      if (typeof raw.key !== "string" || !isNamedKey(raw.key)) {
        throw this.invalid(`step ${String(index + 1)} needs a named key such as Enter`);
      }
      return { kind: "press", target, key: raw.key };
    }
    this.onlyKeys(raw, ["kind", "target", "param"]);
    if (typeof raw.param !== "string" || raw.param === "") {
      throw this.invalid(`step ${String(index + 1)} needs a parameter name`);
    }
    if (!Object.hasOwn(params, raw.param)) {
      throw this.invalid(`step ${String(index + 1)} refers to unknown parameter ${raw.param}`);
    }
    if (raw.kind === "fill" || raw.kind === "select" || raw.kind === "check" || raw.kind === "upload") {
      return { kind: raw.kind, target, param: raw.param };
    }
    throw this.invalid(`step ${String(index + 1)} has an unknown kind`);
  }

  private key(value: unknown, index: number): ElementKey {
    const raw = this.record(value, `step ${String(index + 1)} target`);
    this.onlyKeys(raw, ["role", "label", "group", "nth", "frames"]);
    if (typeof raw.role !== "string" || typeof raw.label !== "string") {
      throw this.invalid(`step ${String(index + 1)} target needs role and label`);
    }
    if (typeof raw.nth !== "number" || !Number.isInteger(raw.nth) || raw.nth < 0) {
      throw this.invalid(`step ${String(index + 1)} target needs a non-negative nth`);
    }
    if (!Array.isArray(raw.frames) || raw.frames.some((frame) => typeof frame !== "string")) {
      throw this.invalid(`step ${String(index + 1)} target needs frames`);
    }
    const key: ElementKey = {
      role: raw.role,
      label: raw.label,
      nth: raw.nth,
      frames: raw.frames.filter((frame): frame is string => typeof frame === "string"),
    };
    if (raw.group !== undefined) {
      if (typeof raw.group !== "string") {
        throw this.invalid(`step ${String(index + 1)} target group must be a string`);
      }
      key.group = raw.group;
    }
    return key;
  }

  private storedUrl(url: string): string {
    let parsed: URL;
    try {
      parsed = this.urls.httpUrl(url);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("URL is invalid.")) throw error;
      throw this.invalid("stored URLs must be http or https");
    }
    if (parsed.search !== "" || parsed.hash !== "") {
      throw this.invalid("stored URLs must not include a query string or hash");
    }
    return this.urls.withoutQuery(url);
  }

  private record(value: unknown, what: string): Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw this.invalid(`${what} must be an object`);
    }
    return value as Record<string, unknown>;
  }

  private onlyKeys(raw: Record<string, unknown>, allowed: string[]): void {
    for (const key of Object.keys(raw)) {
      if (!allowed.includes(key)) throw this.invalid(`unexpected field ${key}`);
    }
  }

  private invalid(detail: string): Error {
    return new Error(`Malformed recipe: ${detail}. Load a recipe saved by Nibble.`);
  }
}
