import type { Action, PageElement, PageState } from "../contracts.ts";

/** Said on every take-over, because the reopened page may have lost what the site kept. */
export const REOPENED =
  "The page was reopened in a new window, so anything the site kept on its server for the old page, such as an uploaded file or a step already sent, may need doing again.";

/** Scheme, host and port of an address, or null when it has none. */
export function siteOf(url: string): string | null {
  try {
    const origin = new URL(url).origin;
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}

/** Host name only, for alerts: a full address can become a clickable link in a notification. */
export function hostOf(url: string): string {
  try {
    const host = new URL(url).hostname;
    return host === "" ? "the page" : host;
  } catch {
    return "the page";
  }
}

/** Origin and path only: query strings and fragments can carry tokens. */
export function logUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:")
      return `${parsed.origin}${parsed.pathname}`;
    return parsed.protocol;
  } catch {
    return "";
  }
}

/** Every typed value an action carries. */
export function valuesOf(action: Action): string[] {
  switch (action.kind) {
    case "fill":
      return [action.value];
    case "select":
      return [...action.values];
    case "upload":
      return [action.path];
    default:
      return [];
  }
}

/** Replaces each secret in a message. Longest first, so a value inside another is still hidden. */
export function scrub(text: string, secrets: Iterable<string>): string {
  let result = text;
  const sorted = [...new Set(secrets)].filter((item) => item.length > 0).sort((a, b) => b.length - a.length);
  for (const secret of sorted) result = result.split(secret).join("••••");
  return result;
}

/** Describes an action without its value. */
export function describe(action: Action, state: PageState | undefined): string {
  if (action.kind === "goto") return `go to ${logUrl(action.url)}`;
  const element = state?.elements.find((item) => item.ref === action.ref);
  const name = element ? labelOf(element) : action.ref;
  switch (action.kind) {
    case "click":
      return `click ${name}`;
    case "press":
      return `press ${safeKey(action.key)} in ${name}`;
    case "fill":
      return `fill ${name}`;
    case "select":
      return `choose in ${name}`;
    case "check":
      return `${action.checked ? "tick" : "untick"} ${name}`;
    case "upload":
      return `upload a file to ${name}`;
  }
}

function labelOf(element: PageElement): string {
  const label = element.key.label.replace(/\s+/g, " ").trim().slice(0, 60);
  return label === "" ? `${element.ref} (${element.key.role})` : `${element.ref} "${label}"`;
}

function safeKey(key: string): string {
  return /^[A-Za-z0-9+]{1,30}$/.test(key) ? key : "a key";
}
