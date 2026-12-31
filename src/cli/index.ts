#!/usr/bin/env node
import { startMcp } from "../mcp/index.ts";
import { Cli, Text } from "./cli.ts";

/** `nibble mcp` starts the MCP server. Every other command goes through the CLI. */
async function main(): Promise<void> {
  if (process.argv[2] === "mcp") {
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
    return;
  }
  // Set the exit code rather than exiting, so piped output is fully written first.
  process.exitCode = await Cli.main(process.argv.slice(2));
}

main().catch((error: unknown) => {
  const message = Text.plain(error instanceof Error ? error.message : "failed to start");
  if (process.argv[2] === "mcp") {
    process.stderr.write(`nibble mcp: ${message}\n`);
    process.exit(1);
  }
  process.stderr.write(`nibble: ${message}\n`);
  process.exitCode = 1;
});
