export class RecipeUrls {
  parse(url: string): URL {
    try {
      return new URL(url);
    } catch {
      throw new Error(`URL ${JSON.stringify(url)} is invalid. Use an absolute http or https URL.`);
    }
  }

  host(url: string): string {
    return this.parse(url).host;
  }

  stripQuery(url: string): string {
    const parsed = this.parse(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Recipe URLs must be http or https.");
    }
    if (parsed.search !== "" && (parsed.pathname === "/" || parsed.pathname === "")) {
      throw new Error(
        "This page needs its query string to load. Recipes cannot store query strings because they may hold a token. Use a URL whose path identifies the page.",
      );
    }
    return `${parsed.origin}${parsed.pathname}`;
  }

  withoutQuery(url: string): string {
    const parsed = this.parse(url);
    return `${parsed.origin}${parsed.pathname}`;
  }
}
