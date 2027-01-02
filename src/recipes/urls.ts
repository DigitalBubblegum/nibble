const GENERIC_HANDLERS = /^(index|default)\.(php|html?|aspx?)$/i;
/** Scheme and authority as the URL parser reads them: the authority ends at the first /, \, ? or #. */
const SCHEME_AND_AUTHORITY = /^[a-z][a-z0-9+.-]*:[\\/]*[^/\\?#]*/i;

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

  /**
   * The parts of an address that could hold a value someone typed: everything but the scheme,
   * host and port, both as parsed and as written. The host and port name the site itself, so a
   * short typed value that happens to appear in them, such as 100 in port 41003, is no reason to
   * refuse a save. Text that is not an http or https URL is returned whole.
   */
  valueBearingParts(url: string): string[] {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return [url];
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return [url];
    const written = url.trim();
    const authority = SCHEME_AND_AUTHORITY.exec(written);
    const rest = authority === null ? written : written.slice(authority[0].length);
    return [parsed.username, parsed.password, `${parsed.pathname}${parsed.search}${parsed.hash}`, rest];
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
