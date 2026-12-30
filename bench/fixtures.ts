import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { startFixtureServer, type FixtureServer, type Submission } from "../test/support/fixture-server.ts";

export type BenchSubmission = Submission;

const VARIANT = /^\/job-form\/([1-9]|10)$/;

/**
 * The shared test fixture server, so the benchmark measures the same pages every module tests against.
 * The only addition is the ten `job-form/N` variants for the volume task. Each variant posts to
 * `/submit/job-form/N`, so the grader can tell the ten submissions apart.
 */
export class Fixtures {
  origin = "";
  private shared: FixtureServer | undefined;
  private server: Server | undefined;

  get submissions(): BenchSubmission[] {
    return this.shared?.submissions ?? [];
  }

  clearSubmissions(): void {
    this.shared?.submissions.splice(0);
  }

  url(page: string): string {
    return `${this.origin}/${page}`;
  }

  async start(): Promise<void> {
    const shared = await startFixtureServer();
    this.shared = shared;
    const server = createServer((request, response) => {
      this.handle(shared, request, response).catch((error: unknown) => {
        if (!response.headersSent) response.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
        response.end(String(error));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    this.server = server;
    this.origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  }

  async close(): Promise<void> {
    const server = this.server;
    if (server !== undefined) {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
        server.closeAllConnections();
      });
    }
    await this.shared?.close();
  }

  private async handle(
    shared: FixtureServer,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const { pathname } = new URL(request.url ?? "/", "http://fixture.invalid");
    const variant = VARIANT.exec(pathname)?.[1];
    if (request.method === "GET" && variant !== undefined) {
      const html = await (await fetch(shared.url("job-form"))).text();
      const page = html
        .replace("<h1>Apply: Backend Engineer</h1>", `<h1>Apply: Backend Engineer ${variant}</h1>`)
        .replace('action="/submit/job-form"', `action="/submit/job-form/${variant}"`);
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page);
      return;
    }
    await Fixtures.forward(shared, request, response);
  }

  private static forward(
    shared: FixtureServer,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const [hostname, port] = shared.host.split(":");
    return new Promise((resolve, reject) => {
      const upstream = httpRequest(
        {
          hostname,
          port: Number(port),
          path: request.url ?? "/",
          method: request.method,
          headers: request.headers,
        },
        (reply) => {
          response.writeHead(reply.statusCode ?? 502, reply.headers);
          reply.pipe(response);
          reply.on("end", () => {
            resolve();
          });
          reply.on("error", reject);
        },
      );
      upstream.on("error", reject);
      request.pipe(upstream);
    });
  }
}
