import type { BrowserContextOptions, LaunchOptions } from "playwright";
import type { LoginState } from "../contracts.ts";
import { BrowserError } from "./errors.ts";

type StorageState = Exclude<NonNullable<BrowserContextOptions["storageState"]>, string>;
type Cookie = StorageState["cookies"][number];
type Origin = StorageState["origins"][number];

const BLOCKED_WHEN_HEADLESS = new Set(["image", "font", "media"]);

/** Headless sessions skip heavy resources; visible ones keep them because CAPTCHAs need them. */
export function blockedResource(resourceType: string, visible: boolean): boolean {
  return !visible && BLOCKED_WHEN_HEADLESS.has(resourceType);
}

export function launchOptions(proxyUrl: string, visible: boolean): LaunchOptions {
  let parsed: URL;
  try {
    parsed = new URL(proxyUrl);
  } catch {
    throw new BrowserError("The egress proxy URL is invalid. Restart egress.");
  }
  if (parsed.protocol !== "http:") {
    throw new BrowserError("The egress proxy must be an http proxy. Restart egress.");
  }
  return {
    headless: !visible,
    proxy: {
      server: `${parsed.protocol}//${parsed.host}`,
      username: decodeURIComponent(parsed.username),
      password: decodeURIComponent(parsed.password),
      // Chromium skips the proxy for loopback unless told otherwise.
      bypass: "<-loopback>",
    },
    // Keep WebRTC from opening UDP paths that do not go through the proxy.
    args: ["--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
  };
}

export function contextOptions(login: LoginState | undefined): BrowserContextOptions {
  const options: BrowserContextOptions = { serviceWorkers: "block", acceptDownloads: false };
  if (login !== undefined) options.storageState = loginStorage(login);
  return options;
}

const INVALID = "This saved login is not valid. Save the login again.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(record: Record<string, unknown>, name: string): string {
  const value = record[name];
  if (typeof value !== "string") throw new BrowserError(INVALID);
  return value;
}

function cookieOf(value: unknown): Cookie {
  if (!isRecord(value)) throw new BrowserError(INVALID);
  const { expires, httpOnly, secure, sameSite } = value;
  if (typeof expires !== "number" || typeof httpOnly !== "boolean" || typeof secure !== "boolean") {
    throw new BrowserError(INVALID);
  }
  if (sameSite !== "Strict" && sameSite !== "Lax" && sameSite !== "None") throw new BrowserError(INVALID);
  return {
    name: text(value, "name"),
    value: text(value, "value"),
    domain: text(value, "domain"),
    path: text(value, "path"),
    expires,
    httpOnly,
    secure,
    sameSite,
  };
}

function originOf(value: unknown): Origin {
  if (!isRecord(value) || !Array.isArray(value["localStorage"])) throw new BrowserError(INVALID);
  const localStorage = value["localStorage"].map((item: unknown) => {
    if (!isRecord(item)) throw new BrowserError(INVALID);
    return { name: text(item, "name"), value: text(item, "value") };
  });
  return { origin: text(value, "origin"), localStorage };
}

/** Validates a login before it reaches Chromium. Held in memory only. */
export function loginStorage(login: LoginState): StorageState {
  const { cookies, origins } = login;
  if (!Array.isArray(cookies) || !Array.isArray(origins)) throw new BrowserError(INVALID);
  return { cookies: cookies.map(cookieOf), origins: origins.map(originOf) };
}
