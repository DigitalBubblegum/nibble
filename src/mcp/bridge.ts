import type { AgentApi, Client, Result } from "../contracts.ts";
import { connect } from "../daemon/index.ts";

const LOST =
  /Lost the connection to the Nibble daemon|The Nibble daemon is not running|The Nibble daemon did not start|The Nibble daemon did not answer/;

/** Talks to the daemon. Reads may reconnect; writes interrupted mid-call are not retried. */
export class Bridge {
  readonly #connect: () => Promise<Client>;
  #client: Client | undefined;

  constructor(connectClient: () => Promise<Client> = connect) {
    this.#connect = connectClient;
  }

  async ready(): Promise<void> {
    await this.#agent();
  }

  async close(): Promise<void> {
    const client = this.#client;
    this.#client = undefined;
    await client?.close();
  }

  open(input: Parameters<AgentApi["open"]>[0]): Promise<Result> {
    return this.#write((agent) => agent.open(input));
  }

  act(input: Parameters<AgentApi["act"]>[0]): Promise<Result> {
    return this.#write((agent) => agent.act(input));
  }

  look(input: Parameters<AgentApi["look"]>[0]): Promise<Result> {
    return this.#read((agent) => agent.look(input));
  }

  finish(input: Parameters<AgentApi["finish"]>[0]): Promise<Result> {
    return this.#write((agent) => agent.finish(input));
  }

  replay(input: Parameters<AgentApi["replay"]>[0]): Promise<Result> {
    return this.#write((agent) => agent.replay(input));
  }

  sessions(): ReturnType<AgentApi["sessions"]> {
    return this.#read((agent) => agent.sessions());
  }

  recipes(): ReturnType<AgentApi["recipes"]> {
    return this.#read((agent) => agent.recipes());
  }

  async #read<T>(run: (agent: AgentApi) => Promise<T>): Promise<T> {
    try {
      return await run(await this.#agent());
    } catch (error) {
      if (!Bridge.lost(error)) throw error;
      this.#client = undefined;
      return run(await this.#agent());
    }
  }

  async #write<T>(run: (agent: AgentApi) => Promise<T>): Promise<T> {
    try {
      return await run(await this.#agent());
    } catch (error) {
      if (!Bridge.lost(error)) throw error;
      this.#client = undefined;
      throw new Error(
        "The daemon restarted during this call. The action was not retried. Check sessions, then send it again if it did not run.",
        { cause: error },
      );
    }
  }

  async #agent(): Promise<AgentApi> {
    this.#client ??= await this.#connect();
    return this.#client.agent;
  }

  static lost(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error);
    return LOST.test(message);
  }
}
