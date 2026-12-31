#!/usr/bin/env node
import { Cli } from "./cli.ts";

/** Every command goes through the CLI. */
async function main(): Promise<void> {
  const code = await Cli.main(process.argv.slice(2));
  process.exitCode = code;
}

main().catch((error: unknown) => {
  process.stderr.write(`nibble: ${error instanceof Error ? error.message : "failed to start"}\n`);
  process.exitCode = 1;
});
