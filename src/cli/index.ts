#!/usr/bin/env node
import { startMcp } from "../mcp/index.ts";
import { Cli } from "./cli.ts";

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
  const code = await Cli.main(process.argv.slice(2));
  process.exit(code);
}

main().catch((error: unknown) => {
  const prefix = process.argv[2] === "mcp" ? "nibble mcp" : "nibble";
  process.stderr.write(`${prefix}: ${error instanceof Error ? error.message : "failed to start"}\n`);
  process.exit(1);
});
