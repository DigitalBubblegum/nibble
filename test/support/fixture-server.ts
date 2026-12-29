import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { buffer } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";

export const pages = [
  "article",
  "listing",
  "alternate",
  "spa",
  "simple-form",
  "job-form",
  "framed-form",
  "framed-form-inner",
  "multi-step",
  "hostile",
  "blocked-captcha",
  "blocked-login",
  "blocked-bot-wall",
] as const;
export type PageName = (typeof pages)[number];

export interface Submission {
  form: string;
  /** Repeated fields keep every value. Files are recorded as "name (n bytes)". */
  fields: Record<string, string[]>;
}

export interface FixtureServer {
  origin: string;
  /** "host:port", for `allowPrivateHosts`. */
  host: string;
  url(page: PageName): string;
  submissions: Submission[];
  close(): Promise<void>;
}

const countries = ["Australia", "Brazil", "Canada", "Cape Verde", "France", "Germany", "India", "Japan"];
countries.push("Kenya", "Mexico", "Nigeria", "Norway", "Spain", "United Kingdom", "United States");
const provinces = ["Alberta", "British Columbia", "Manitoba", "New Brunswick", "Newfoundland and Labrador"];
provinces.push("Northwest Territories", "Nova Scotia", "Nunavut", "Ontario", "Prince Edward Island");
provinces.push("Quebec", "Saskatchewan", "Yukon");
const schools = ["Example Institute", "Example University", "Sample College", "Test Polytechnic"];

const notes = "# Tide notes\n\nSpring tides follow the full and new Moon.\n";
const received =
  '<!doctype html><html lang="en"><title>Received</title><h1>Thank you, your submission was received</h1></html>';

function send(response: ServerResponse, status: number, type: string, body: string): void {
  response.writeHead(status, { "content-type": `${type}; charset=utf-8`, vary: "accept" }).end(body);
}

async function readSubmission(form: string, request: IncomingMessage): Promise<Submission> {
  const body = new Response(new Uint8Array(await buffer(request)), {
    headers: { "content-type": request.headers["content-type"] ?? "" },
  });
  const fields: Record<string, string[]> = {};
  for (const [name, value] of await body.formData()) {
    const text = typeof value === "string" ? value : `${value.name} (${String(value.size)} bytes)`;
    (fields[name] ??= []).push(text);
  }
  return { form, fields };
}

/** Serves the pages in test/fixtures on a random loopback port and records what is submitted. */
export async function startFixtureServer(): Promise<FixtureServer> {
  const submissions: Submission[] = [];

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { pathname, searchParams } = new URL(request.url ?? "/", "http://fixture.invalid");
    const name = pathname.slice(1);

    if (request.method === "POST" && name.startsWith("submit/")) {
      submissions.push(await readSubmission(name.slice("submit/".length), request));
      send(response, 200, "text/html", received);
      return;
    }
    const options = { "api/countries": countries, "api/provinces": provinces, "api/schools": schools }[name];
    if (options) {
      await delay(100);
      const query = (searchParams.get("q") ?? "").toLowerCase();
      const matches = options.filter((option) => option.toLowerCase().includes(query));
      send(response, 200, "application/json", JSON.stringify(matches));
      return;
    }
    if (name === "notes.md" || (name === "notes" && request.headers.accept?.includes("text/markdown"))) {
      send(response, 200, "text/markdown", notes);
      return;
    }
    if (name === "hostile/redirect") {
      response.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" }).end();
      return;
    }
    const file = name.startsWith("recaptcha/") ? "captcha-frame" : pages.find((page) => page === name);
    if (!file) {
      send(response, 404, "text/plain", "Not found");
      return;
    }
    const html = await readFile(new URL(`../fixtures/${file}.html`, import.meta.url), "utf8");
    send(response, file === "blocked-bot-wall" ? 403 : 200, "text/html", html);
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      send(response, 500, "text/plain", String(error));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const host = `127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  const origin = `http://${host}`;

  return {
    origin,
    host,
    url: (page) => `${origin}/${page}`,
    submissions,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
        server.closeAllConnections();
      }),
  };
}
