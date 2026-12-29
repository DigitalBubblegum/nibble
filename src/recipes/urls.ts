const GENERIC_HANDLERS = /^(index|default)\.(php|html?|aspx?)$/i;

export class RecipeUrls {
  parse(url: string): URL {
    try {
      return new URL(url);
    } catch {
      throw new Error("URL is invalid. Use an absolute http or https URL.");
    }
  }

  host(url: string): string {
    return this.parse(url).host;
  }

  origin(url: string): string {
    return this.httpUrl(url).origin;
  }

  stripQuery(url: string): string {
    const parsed = this.httpUrl(url);
    if (parsed.search !== "" && this.needsQuery(parsed.pathname)) {
      throw new Error(
        "This page needs its query string to load. Recipes cannot store query strings because they may hold a token. Use a URL whose path identifies the page.",
      );
    }
    return `${parsed.origin}${parsed.pathname}`;
  }

  withoutQuery(url: string): string {
    const parsed = this.httpUrl(url);
    return `${parsed.origin}${parsed.pathname}`;
  }

  httpUrl(url: string): URL {
    const parsed = this.parse(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Recipe URLs must be http or https.");
    }
    return parsed;
  }

  private needsQuery(pathname: string): boolean {
    if (pathname === "/" || pathname === "") return true;
    const last =
      pathname
        .split("/")
        .filter((part) => part !== "")
        .at(-1) ?? "";
    return GENERIC_HANDLERS.test(last);
  }
}
