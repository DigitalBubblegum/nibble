import {
  createServer,
  request as httpRequest,
  type ClientRequest,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { connect } from "node:net";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import type { Pinned } from "./guard.ts";

type Pin = (hostname: string, port: number) => Promise<Pinned>;

export class LoopbackProxy {
  readonly url: string;
  readonly #server: ReturnType<typeof createServer>;
  readonly #sockets: Set<Duplex>;
  readonly #requests: Set<ClientRequest>;

  private constructor(
    server: ReturnType<typeof createServer>,
    url: string,
    sockets: Set<Duplex>,
    requests: Set<ClientRequest>,
  ) {
    this.#server = server;
    this.url = url;
    this.#sockets = sockets;
    this.#requests = requests;
  }

  static async start(options: {
    authorize: (header: string | undefined) => boolean;
    pin: Pin;
    user: string;
    password: string;
  }): Promise<LoopbackProxy> {
    const sockets = new Set<Duplex>();
    const requests = new Set<ClientRequest>();
    const server = createServer((request, response) => {
      LoopbackProxy.#onRequest(options, request, response, requests).catch((error: unknown) => {
        LoopbackProxy.#fail(response, error);
      });
    });
    server.on("connect", (request, socket, head) => {
      LoopbackProxy.#track(sockets, socket);
      LoopbackProxy.#onConnect(options, request, socket, head, sockets).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "CONNECT failed";
        socket.end(`HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n${message}`);
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address() as AddressInfo;
    const url = `http://${options.user}:${options.password}@127.0.0.1:${String(address.port)}`;
    return new LoopbackProxy(server, url, sockets, requests);
  }

  async close(): Promise<void> {
    for (const socket of this.#sockets) socket.destroy();
    this.#sockets.clear();
    for (const request of this.#requests) request.destroy();
    this.#requests.clear();
    await new Promise<void>((resolve, reject) => {
      this.#server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
      this.#server.closeAllConnections();
    });
  }

  static #track(sockets: Set<Duplex>, socket: Duplex): void {
    sockets.add(socket);
    socket.on("close", () => {
      sockets.delete(socket);
    });
  }

  static async #onRequest(
    options: {
      authorize: (header: string | undefined) => boolean;
      pin: Pin;
    },
    request: IncomingMessage,
    response: ServerResponse,
    requests: Set<ClientRequest>,
  ): Promise<void> {
    if (!options.authorize(LoopbackProxy.#header(request, "proxy-authorization"))) {
      response.writeHead(407, {
        "proxy-authenticate": 'Basic realm="nibble"',
        connection: "close",
      });
      response.end("Proxy authentication required");
      return;
    }
    const target = request.url ?? "";
    let url: URL;
    try {
      url = new URL(target);
    } catch {
      response.writeHead(400, { connection: "close" }).end("Absolute URL required");
      return;
    }
    if (url.protocol !== "http:") {
      response.writeHead(403, { connection: "close" }).end("Plain proxy requests must use http");
      return;
    }
    const port = url.port !== "" ? Number(url.port) : 80;
    const pinned = await options.pin(url.hostname, port);
    await LoopbackProxy.#forward(request, response, url, pinned, requests);
  }

  static async #onConnect(
    options: {
      authorize: (header: string | undefined) => boolean;
      pin: Pin;
    },
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    sockets: Set<Duplex>,
  ): Promise<void> {
    if (!options.authorize(LoopbackProxy.#header(request, "proxy-authorization"))) {
      socket.end(
        'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="nibble"\r\nConnection: close\r\n\r\n',
      );
      return;
    }
    let url: URL;
    try {
      url = new URL(`http://${request.url ?? ""}`);
    } catch {
      socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      return;
    }
    const port = LoopbackProxy.#connectPort(request.url ?? "", url);
    const pinned = await options.pin(url.hostname, port);
    await new Promise<void>((resolve, reject) => {
      const upstream = connect({ host: pinned.address, port: pinned.port, family: pinned.family }, () => {
        LoopbackProxy.#track(sockets, upstream);
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length > 0) upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
        resolve();
      });
      upstream.on("error", reject);
      socket.on("error", reject);
    });
  }

  static #forward(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
    pinned: Pinned,
    requests: Set<ClientRequest>,
  ): Promise<void> {
    const headers: Record<string, string | string[] | undefined> = { ...request.headers };
    delete headers["proxy-authorization"];
    delete headers["proxy-connection"];
    headers.host = url.host;
    return new Promise((resolve, reject) => {
      const upstream = httpRequest(
        {
          hostname: pinned.hostname,
          port: pinned.port,
          path: `${url.pathname}${url.search}`,
          method: request.method,
          headers,
          agent: false,
          lookup: (_hostname, lookupOptions, callback) => {
            if (lookupOptions.all === true) {
              callback(null, [{ address: pinned.address, family: pinned.family }]);
              return;
            }
            callback(null, pinned.address, pinned.family);
          },
        },
        (incoming) => {
          response.writeHead(incoming.statusCode ?? 502, incoming.headers);
          incoming.pipe(response);
          incoming.on("end", resolve);
        },
      );
      requests.add(upstream);
      upstream.on("close", () => {
        requests.delete(upstream);
      });
      upstream.on("error", reject);
      request.pipe(upstream);
    });
  }

  static #connectPort(target: string, url: URL): number {
    const match = /:(\d+)$/.exec(target);
    if (match !== null) {
      const port = Number(match[1]);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error("CONNECT target port is invalid. Use host:port.");
      }
      return port;
    }
    return url.port !== "" ? Number(url.port) : 443;
  }

  static #header(request: IncomingMessage, name: string): string | undefined {
    const value = request.headers[name];
    return typeof value === "string" ? value : undefined;
  }

  static #fail(response: ServerResponse, error: unknown): void {
    if (response.headersSent) {
      response.destroy();
      return;
    }
    const message = error instanceof Error ? error.message : "Proxy request failed";
    response.writeHead(403, { connection: "close", "content-type": "text/plain; charset=utf-8" });
    response.end(message);
  }
}
