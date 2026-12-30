import { randomBytes } from "node:crypto";
import { chmod, link, mkdir, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  Action,
  PageState,
  ParamValue,
  PerformedStep,
  Recipe,
  Recipes,
  ReplayResult,
} from "../contracts.ts";
import { RecipeFile } from "./file.ts";
import { RecipeNames } from "./names.ts";
import { Recorder } from "./recorder.ts";
import { Replay } from "./replay.ts";

export class RecipeStore implements Recipes {
  private readonly directory: string;
  private readonly names = new RecipeNames();
  private readonly files = new RecipeFile();
  private readonly recorder = new Recorder();
  private readonly replayEngine = new Replay();

  constructor(directory: string) {
    this.directory = directory;
  }

  async save(name: string, startUrl: string, steps: PerformedStep[]): Promise<Recipe> {
    this.names.assertRecipeName(name);
    await mkdir(this.directory, { recursive: true });
    const taken = new Set(await this.recipeNames());
    const unique = this.names.uniqueRecipeName(name, taken);
    const recipe = this.recorder.record(unique, startUrl, steps);
    try {
      await this.writeAtomic(this.path(unique), this.files.stringify(recipe));
    } catch (error) {
      if (this.isExists(error)) return this.save(name, startUrl, steps);
      throw error;
    }
    return recipe;
  }

  async load(name: string): Promise<Recipe> {
    this.names.assertRecipeName(name);
    let text: string;
    try {
      text = await readFile(this.path(name), "utf8");
    } catch {
      throw new Error(`Recipe ${name} was not found. List recipes and pick an existing name.`);
    }
    const recipe = this.files.parseText(text);
    if (recipe.name !== name) {
      throw new Error(`Malformed recipe: file name ${name} does not match recipe name ${recipe.name}.`);
    }
    return recipe;
  }

  async list(): Promise<Pick<Recipe, "name" | "startUrl" | "params">[]> {
    const names = await this.recipeNames();
    const recipes: Pick<Recipe, "name" | "startUrl" | "params">[] = [];
    for (const name of names.sort()) {
      try {
        const recipe = await this.load(name);
        recipes.push({ name: recipe.name, startUrl: recipe.startUrl, params: recipe.params });
      } catch {
        // A damaged file must not hide the recipes that still load.
      }
    }
    return recipes;
  }

  replay(
    recipe: Recipe,
    params: Record<string, ParamValue>,
    current: () => PageState,
    run: (action: Action) => Promise<void>,
  ): Promise<ReplayResult> {
    return this.replayEngine.replay(recipe, params, current, run);
  }

  refill(
    steps: PerformedStep[],
    current: () => PageState,
    run: (action: Action) => Promise<void>,
  ): Promise<ReplayResult> {
    return this.replayEngine.refill(steps, current, run);
  }

  private path(name: string): string {
    return join(this.directory, `${name}.json`);
  }

  private async writeAtomic(path: string, body: string): Promise<void> {
    const temporary = join(this.directory, `.${randomBytes(8).toString("hex")}.tmp`);
    try {
      await writeFile(temporary, body, { encoding: "utf8", flag: "wx", mode: 0o600 });
      await chmod(temporary, 0o600);
      await link(temporary, path);
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }

  private async recipeNames(): Promise<string[]> {
    try {
      const entries = await readdir(this.directory);
      return entries
        .filter((entry) => entry.endsWith(".json") && !entry.startsWith("."))
        .map((entry) => entry.slice(0, -5));
    } catch (error) {
      if (this.isMissing(error)) return [];
      throw error;
    }
  }

  private isExists(error: unknown): boolean {
    return typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST";
  }

  private isMissing(error: unknown): boolean {
    return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
  }
}
