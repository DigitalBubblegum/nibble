import { Bridge } from "./bridge.ts";
import { NibbleMcp } from "./server.ts";

export { Bridge } from "./bridge.ts";
export { NibbleMcp } from "./server.ts";
export { Tools } from "./tools.ts";

/** Starts the MCP server on standard input and output. `nibble mcp` calls this. */
export async function startMcp(): Promise<NibbleMcp> {
  NibbleMcp.logsToStderr();
  const mcp = new NibbleMcp(new Bridge());
  await mcp.listen();
  return mcp;
}
