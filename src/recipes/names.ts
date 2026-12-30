/** Vault naming rule, copied locally: `[a-z0-9-]{1,40}`. */
const RECIPE_NAME = /^[a-z0-9-]{1,40}$/;

export class RecipeNames {
  isRecipeName(name: string): boolean {
    return RECIPE_NAME.test(name);
  }

  assertRecipeName(name: string): void {
    if (!this.isRecipeName(name)) {
      throw new Error(
        `Recipe name ${JSON.stringify(name)} is invalid. Use 1 to 40 characters: lowercase letters, digits and hyphens.`,
      );
    }
  }

  paramFromLabel(label: string): string {
    const slug = label
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");
    return slug === "" ? "field" : slug;
  }

  uniqueParam(base: string, taken: Set<string>): string {
    if (!taken.has(base)) return base;
    for (let n = 2; ; n += 1) {
      const candidate = `${base}_${String(n)}`;
      if (!taken.has(candidate)) return candidate;
    }
  }

  uniqueRecipeName(base: string, taken: Set<string>): string {
    this.assertRecipeName(base);
    if (!taken.has(base)) return base;
    for (let n = 2; ; n += 1) {
      const suffix = `-${String(n)}`;
      const trimmed = base.slice(0, 40 - suffix.length).replace(/-+$/g, "");
      const candidate = `${trimmed}${suffix}`;
      if (this.isRecipeName(candidate) && !taken.has(candidate)) return candidate;
    }
  }
}
