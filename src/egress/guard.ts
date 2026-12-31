import { randomBytes, timingSafeEqual } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { domainToASCII } from "node:url";
import type { Egress, Rules, StartEgress } from "../contracts.ts";
import { Addresses } from "./address.ts";
import { LoopbackProxy } from "./proxy.ts";

export type LookupAddress = { address: string; family: number };
export type Lookup = (hostname: string) => Promise<LookupAddress[]>;

export type Pinned = { hostname: string; port: number; address: string; family: number };

const BODY_LIMIT = 5 * 1024 * 1024;
const TIMEOUT_MS = 15_000;

export async function defaultLookup(hostname: string): Promise<LookupAddress[]> {
  const records = await dnsLookup(hostname, { all: true, order: "verbatim" });
  return records.map((record) => ({ address: record.address, family: record.family }));
}

export class Guard implements Egress {
  readonly proxyUrl: string;
  readonly #denyDomains: string[];
  readonly #allowPrivateHosts: Set<string>;
  readonly #lookup: Lookup;
  readonly #proxy: LoopbackProxy;
  readonly #user = "nibble";
  readonly #password: string;

  private constructor(
    rules: Pick<Rules, "denyDomains" | "allowPrivateHosts">,
    lookup: Lookup,
    proxy: LoopbackProxy,
    password: string,
  ) {
    this.#denyDomains = rules.denyDomains.map((domain) => Guard.#normalizeDenyDomain(domain));
    this.#allowPrivateHosts = new Set(rules.allowPrivateHosts.map((entry) => entry.toLowerCase()));
    this.#lookup = lookup;
    this.#proxy = proxy;
    this.#password = password;
    this.proxyUrl = proxy.url;
  }

  static async start(
    rules: Pick<Rules, "denyDomains" | "allowPrivateHosts">,
    lookup: Lookup,
  ): Promise<Guard> {
    const password = randomBytes(24).toString("base64url");
    const guardRef: { current?: Guard } = {};
    const proxy = await LoopbackProxy.start({
      authorize: (header) => guardRef.current?.authorize(header) ?? false,
      pin: async (hostname, port) => {
        const guard = guardRef.current;
        if (guard === undefined) throw new Error("Egress is closed. Start it again.");
        return guard.pin(hostname, port);
      },
      password,
      user: "nibble",
    });
    try {
      const guard = new Guard(rules, lookup, proxy, password);
      guardRef.current = guard;
      return guard;
    } catch (error) {
      await proxy.close();
      throw error;
    }
  }

  authorize(header: string | undefined): boolean {
    if (header === undefined || !header.startsWith("Basic ")) return false;
    let decoded: string;
    try {
      decoded = Buffer.from(header.slice("Basic ".length), "base64").toString("utf8");
    } catch {
      return false;
    }
    const expected = `${this.#user}:${this.#password}`;
    const left = Buffer.from(decoded);
    const right = Buffer.from(expected);
    if (left.length !== right.length) return false;
    return timingSafeEqual(left, right);
  }

  async pin(hostname: string, port: number): Promise<Pinned> {
    const host = Guard.#normalizeHost(hostname);
    this.#deny(host);
    const family = isIP(host);
    const records = family === 0 ? await this.#lookup(host) : [{ address: host, family }];
    if (records.length === 0) {
      throw new Error(`Could not resolve ${host}. Check the hostname and try again.`);
    }
    const allowedPrivate = this.#allowPrivateHosts.has(`${host}:${String(port)}`);
    if (!allowedPrivate) {
      for (const record of records) {
        if (!Addresses.isPublic(record.address)) {
          throw new Error(
            `Refused ${host}: address is not public. Use a public host, or ask the owner to allow this private host.`,
          );
        }
      }
    }
    const chosen = records[0];
    if (chosen === undefined) {
      throw new Error(`Could not resolve ${host}. Check the hostname and try again.`);
    }
    return { hostname: host, port, address: chosen.address, family: chosen.family };
  }

  async fetch(
    url: string,
    init?: { headers?: Record<string, string>; signal?: AbortSignal },
  ): Promise<Response> {
    const parsed = Guard.#parseHttpUrl(url);
    const port = Guard.#port(parsed);
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const signal = init?.signal === undefined ? timeout : AbortSignal.any([init.signal, timeout]);
    let hostname = Addresses.strip(parsed.hostname);
    try {
      hostname = Guard.#normalizeHost(parsed.hostname);
      const pinned = await Guard.#untilAbort(this.pin(hostname, port), signal);
      return await Guard.#request(parsed, pinned, init?.headers, signal);
    } catch (error) {
      throw Guard.#fetchError(hostname, error);
    }
  }

  async close(): Promise<void> {
    await this.#proxy.close();
  }

  #deny(host: string): void {
    for (const domain of this.#denyDomains) {
      if (host === domain || host.endsWith(`.${domain}`)) {
        throw new Error(`Refused ${host}: denied by denyDomains. Choose a different host.`);
      }
    }
  }

  static #normalizeHost(hostname: string): string {
    const host = Addresses.strip(hostname).replace(/\.+$/u, "").toLowerCase();
    if (host === "") {
      throw new Error("Refused host: invalid hostname. Pass a valid host.");
    }
    if (isIP(host) !== 0) return host;
    const ascii = domainToASCII(host);
    if (ascii === "") {
      throw new Error("Refused host: invalid hostname. Pass a valid host.");
    }
    const canonical = ascii.toLowerCase().replace(/\.+$/u, "");
    if (canonical === "") {
      throw new Error("Refused host: invalid hostname. Pass a valid host.");
    }
    return canonical;
  }

  static #normalizeDenyDomain(domain: string): string {
    const trimmed = domain.trim();
    if (
      trimmed.length === 0 ||
      trimmed.includes("*") ||
      trimmed.includes("/") ||
      trimmed.includes(":") ||
      trimmed.includes("?") ||
      trimmed.includes("#") ||
      trimmed.includes("@") ||
      trimmed.includes(" ") ||
      domainToASCII(trimmed).endsWith("..")
    ) {
      throw new Error("Invalid denyDomains entry. Use a valid domain name and start egress again.");
    }
    let host: string;
    try {
      host = Guard.#normalizeHost(trimmed);
    } catch (error) {
      throw new Error("Invalid denyDomains entry. Use a valid domain name and start egress again.", {
        cause: error,
      });
    }
    if (!Guard.#isBareDomain(host)) {
      throw new Error("Invalid denyDomains entry. Use a valid domain name and start egress again.");
    }
    return host;
  }

  static #isBareDomain(ascii: string): boolean {
    if (ascii.length === 0 || ascii.length > 253) return false;
    return ascii.split(".").every((label) => Guard.#isDomainLabel(label));
  }

  static #isDomainLabel(label: string): boolean {
    if (label.length === 0 || label.length > 63) return false;
    if (label.startsWith("-") || label.endsWith("-")) return false;
    for (const char of label) {
      const code = char.charCodeAt(0);
      const digit = code >= 48 && code <= 57;
      const letter = code >= 97 && code <= 122;
      if (!digit && !letter && char !== "-") return false;
    }
    return true;
  }

  static #parseHttpUrl(url: string): URL {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error("Refused URL: not a valid http or https URL. Pass an absolute http(s) URL.");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`Refused ${parsed.protocol} URL: only http and https are allowed.`);
    }
    if (parsed.hostname === "") {
      throw new Error("Refused URL: missing host. Pass an absolute http(s) URL.");
    }
    return parsed;
  }

  static #port(url: URL): number {
    if (url.port !== "") return Number(url.port);
    return url.protocol === "https:" ? 443 : 80;
  }

  static #request(
    url: URL,
    pinned: Pinned,
    headers: Record<string, string> | undefined,
    signal: AbortSignal,
  ): Promise<Response> {
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const outgoing: Record<string, string> = { ...(headers ?? {}), host: url.host };
    return new Promise((resolve, reject) => {
      const request = send(
        {
          protocol: url.protocol,
          hostname: pinned.hostname,
          port: pinned.port,
          path: `${url.pathname}${url.search}`,
          method: "GET",
          headers: outgoing,
          servername: pinned.hostname,
          agent: false,
          signal,
          lookup: (_hostname, options, callback) => {
            if (options.all === true) {
              callback(null, [{ address: pinned.address, family: pinned.family }]);
              return;
            }
            callback(null, pinned.address, pinned.family);
          },
        },
        (response) => {
          Guard.#read(response, pinned.hostname).then(resolve, reject);
        },
      );
      request.on("error", reject);
      request.end();
    });
  }

  static #read(response: IncomingMessage, host: string): Promise<Response> {
    const lengthHeader = response.headers["content-length"];
    if (lengthHeader !== undefined && Number(lengthHeader) > BODY_LIMIT) {
      response.destroy();
      return Promise.reject(
        new Error(`Refused ${host}: response body exceeds 5 MB. Fetch a smaller resource.`),
      );
    }
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > BODY_LIMIT) {
          response.destroy();
          reject(new Error(`Refused ${host}: response body exceeds 5 MB. Fetch a smaller resource.`));
          return;
        }
        chunks.push(chunk);
      });
      response.on("error", reject);
      response.on("end", () => {
        try {
          const headers = new Headers();
          for (const [name, value] of Object.entries(response.headers)) {
            if (value === undefined) continue;
            if (Array.isArray(value)) {
              for (const item of value) headers.append(name, item);
            } else {
              headers.set(name, value);
            }
          }
          const status = response.statusCode ?? 502;
          const body = status === 204 || status === 205 || status === 304 ? null : Buffer.concat(chunks);
          resolve(new Response(body, { status, headers }));
        } catch (error) {
          reject(error instanceof Error ? error : new Error(`Request to ${host} failed.`));
        }
      });
    });
  }

  static #untilAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) return Promise.reject(Guard.#abortError(signal));
    return new Promise((resolve, reject) => {
      const onAbort = (): void => {
        reject(Guard.#abortError(signal));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", onAbort);
          reject(error instanceof Error ? error : new Error("Request failed."));
        },
      );
    });
  }

  static #abortError(signal: AbortSignal): Error {
    if (signal.reason instanceof Error) return signal.reason;
    return new DOMException("The operation was aborted.", "AbortError");
  }

  static #fetchError(host: string, error: unknown): Error {
    if (error instanceof Error && error.name === "AbortError") {
      return new Error(`Refused ${host}: timed out after 15 seconds. Retry or choose another URL.`);
    }
    if (error instanceof Error && error.name === "TimeoutError") {
      return new Error(`Refused ${host}: timed out after 15 seconds. Retry or choose another URL.`);
    }
    if (error instanceof Error && error.message.includes(host) && !/[?@]/.test(error.message)) {
      return error;
    }
    return new Error(`Request to ${host} failed. Check the host and try again.`);
  }
}

export async function startEgressWithLookup(
  rules: Pick<Rules, "denyDomains" | "allowPrivateHosts">,
  lookup: Lookup,
): Promise<Egress> {
  return Guard.start(rules, lookup);
}

export const startEgress: StartEgress = (rules) => Guard.start(rules, defaultLookup);
