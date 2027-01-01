#!/usr/bin/env node
import { startMcp } from "../mcp/index.ts";

/** Minimal `nibble mcp` entry. Other commands belong to 10-cli. */
async function main(): Promise<void> {
  if (process.argv[2] !== "mcp") {
    process.stderr.write("Usage: nibble mcp\n");
    process.exit(2);
  }
  const mcp = await startMcp();
  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    void mcp.close().finally(() => process.exit(0));
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  process.stdin.once("end", stop);
  process.stdin.once("close", stop);
}

main().catch((error: unknown) => {
  process.stderr.write(`nibble mcp: ${error instanceof Error ? error.message : "failed to start"}\n`);
  process.exit(1);
});
