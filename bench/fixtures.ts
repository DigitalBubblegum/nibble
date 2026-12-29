import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { buffer } from "node:stream/consumers";

export interface BenchSubmission {
  form: string;
  fields: Record<string, string[]>;
}

const pages = new Set(["article", "spa", "job-form", "framed-form", "framed-form-inner", "multi-step"]);

/** Local fixture server for benchmark tasks, including generated job-form variants. */
export class Fixtures {
  readonly submissions: BenchSubmission[] = [];
  origin = "";
  private server: Server | undefined;

  url(page: string): string {
    return `${this.origin}/${page}`;
  }

  async start(): Promise<void> {
    const server = createServer((request, response) => {
      this.handle(request, response).catch((error: unknown) => {
        response.writeHead(500, { "content-type": "text/plain; charset=utf-8" }).end(String(error));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    this.server = server;
    this.origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  }

  close(): Promise<void> {
    const server = this.server;
    if (server === undefined) return Promise.resolve();
    return new Promise((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
      server.closeAllConnections();
    });
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { pathname } = new URL(request.url ?? "/", "http://fixture.invalid");
    const name = pathname.slice(1);

    if (request.method === "POST" && name.startsWith("submit/")) {
      this.submissions.push(await Fixtures.readSubmission(name.slice("submit/".length), request));
      Fixtures.send(response, 200, "text/html", "<!doctype html><title>Received</title><h1>Thank you</h1>");
      return;
    }

    const variant = /^job-form\/([1-9]|10)$/.exec(name);
    if (variant?.[1] !== undefined) {
      const html = await Fixtures.page("job-form");
      const n = variant[1];
      Fixtures.send(
        response,
        200,
        "text/html",
        html.replace("<h1>Apply: Backend Engineer</h1>", `<h1>Apply: Backend Engineer ${n}</h1>`),
      );
      return;
    }

    if (name === "framed-form-inner" || pages.has(name)) {
      Fixtures.send(response, 200, "text/html", await Fixtures.page(name));
      return;
    }

    if (name.startsWith("api/")) {
      const lists: Record<string, string[]> = {
        "api/countries": ["Canada", "France", "Japan"],
        "api/provinces": ["Ontario", "Quebec"],
        "api/schools": ["Example University", "Sample College"],
      };
      const options = lists[name];
      if (options !== undefined) {
        Fixtures.send(response, 200, "application/json", JSON.stringify(options));
        return;
      }
    }

    Fixtures.send(response, 404, "text/plain", "Not found");
  }

  private static async page(name: string): Promise<string> {
    return readFile(new URL(`../test/fixtures/${name}.html`, import.meta.url), "utf8");
  }

  private static send(response: ServerResponse, status: number, type: string, body: string): void {
    response.writeHead(status, { "content-type": `${type}; charset=utf-8` }).end(body);
  }

  private static async readSubmission(form: string, request: IncomingMessage): Promise<BenchSubmission> {
    const body = new Response(new Uint8Array(await buffer(request)), {
      headers: { "content-type": request.headers["content-type"] ?? "" },
    });
    const fields: Record<string, string[]> = {};
    for (const [key, value] of await body.formData()) {
      const text = typeof value === "string" ? value : `${value.name} (${String(value.size)} bytes)`;
      (fields[key] ??= []).push(text);
    }
    return { form, fields };
  }
}
