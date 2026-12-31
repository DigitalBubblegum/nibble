import { runtimeDir } from "./client.ts";
import { startDaemon } from "./server.ts";

/** The daemon process, started by a client. Exits at once if another daemon already serves. */
async function main(): Promise<void> {
  const idle = Number.parseInt(process.env["NIBBLE_IDLE_MS"] ?? "", 10);
  const daemon = await startDaemon({
    dir: runtimeDir(),
    // The engine loads only once this daemon has the socket, so ten racing starters stay light.
    service: async () => (await import("../engine/index.ts")).createEngine(),
    ...(Number.isInteger(idle) && idle > 0 ? { idleMs: idle, tickMs: Math.min(idle, 60_000) } : {}),
  });
  if (daemon === null) return;
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.once(signal, () => void daemon.stop());
  }
  await daemon.stopped;
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(`nibble daemon: ${error instanceof Error ? error.message : "failed to start"}\n`);
    process.exit(1);
  },
);
