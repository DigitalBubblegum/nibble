import type { Connect } from "../contracts.ts";
import { DaemonClient } from "./client.ts";

export { DaemonClient, runtimeDir, type ConnectOptions } from "./client.ts";
export { startDaemon, type Daemon, type DaemonOptions, type Service } from "./server.ts";
export { PROTOCOL_VERSION } from "./protocol.ts";

/** Export: connect. Starts the daemon if needed. */
export const connect: Connect = async () => {
  const client = new DaemonClient();
  await client.ready();
  return client;
};
