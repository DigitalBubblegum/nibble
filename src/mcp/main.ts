import { startMcp } from "./index.ts";

async function main(): Promise<void> {
  const mcp = await startMcp();
  const stop = (): void => {
    void mcp.close().finally(() => process.exit(0));
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

main().catch((error: unknown) => {
  process.stderr.write(`nibble mcp: ${error instanceof Error ? error.message : "failed to start"}\n`);
  process.exit(1);
});
