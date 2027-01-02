const GENERIC_HANDLERS = /^(index|default)\.(php|html?|aspx?)$/i;
/** Scheme and slashes, then the authority as the URL parser reads it: it ends at the first /, \, ? or #. */
const SCHEME_AND_AUTHORITY = /^([a-z][a-z0-9+.-]*:[\\/]*)([^/\\?#]*)/i;
const DEFAULT_PORTS: Readonly<Record<string, string>> = { "http:": "80", "https:": "443" };

/** A written address cut so that its host and port stand alone in the middle. */
export interface HostSplit {
  before: string;
  host: string;
  after: string;
}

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
   * Splits an http or https address, as written, into the text before its host and port, the host
   * and port, and the text after. The host and port name the site itself, so a caller may let a
   * typed value appear there, such as 100 in port 41003. Returns undefined when the text is not
   * such an address or the written host does not read exactly as the parser reads it, so the
   * caller then checks the whole text.
   */
  splitHost(text: string): HostSplit | undefined {
    let parsed: URL;
    try {
      parsed = new URL(text);
    } catch {
      return undefined;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    let lead = 0;
    while (lead < text.length && text.charCodeAt(lead) <= 0x20) lead += 1;
    const match = SCHEME_AND_AUTHORITY.exec(text.slice(lead));
    if (match === null) return undefined;
    const prefix = match[1] ?? "";
    const authority = match[2] ?? "";
    const hostStart = authority.lastIndexOf("@") + 1;
    const host = authority.slice(hostStart);
    const port = parsed.port === "" ? (DEFAULT_PORTS[parsed.protocol] ?? "") : parsed.port;
    if (host.toLowerCase() !== parsed.host && host.toLowerCase() !== `${parsed.hostname}:${port}`) {
      return undefined;
    }
    const start = lead + prefix.length + hostStart;
    return { before: text.slice(0, start), host, after: text.slice(start + host.length) };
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
