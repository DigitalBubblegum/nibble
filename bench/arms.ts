export interface McpServer {
  name: string;
  command: string;
  args: string[];
}

export interface CliTool {
  command: string;
  args: string[];
}

export interface Arm {
  id: string;
  title: string;
  promptAddition: string;
  allowedTools: string[];
  builtinTools: string;
  mcp?: McpServer;
  cli?: CliTool;
  available: boolean;
}

const screenshotTools = [
  "mcp__playwright__browser_navigate",
  "mcp__playwright__browser_navigate_back",
  "mcp__playwright__browser_take_screenshot",
  "mcp__playwright__browser_mouse_move_xy",
  "mcp__playwright__browser_mouse_click_xy",
  "mcp__playwright__browser_mouse_drag_xy",
  "mcp__playwright__browser_mouse_wheel",
  "mcp__playwright__browser_press_key",
  "mcp__playwright__browser_file_upload",
  "mcp__playwright__browser_wait_for",
  "mcp__playwright__browser_tabs",
  "mcp__playwright__browser_close",
  "mcp__playwright__browser_resize",
];

const arms: Arm[] = [
  {
    id: "screenshots",
    title: "Screenshots",
    promptAddition:
      "Use screenshots and coordinate mouse input only. Do not request accessibility snapshots or element refs.",
    allowedTools: screenshotTools,
    builtinTools: "",
    mcp: {
      name: "playwright",
      command: "npx",
      args: ["@playwright/mcp", "--caps=vision", "--headless", "--isolated"],
    },
    available: true,
  },
  {
    id: "playwright-mcp",
    title: "Playwright MCP",
    promptAddition: "Use Playwright MCP accessibility snapshots, which are the default text snapshots.",
    allowedTools: ["mcp__playwright__*"],
    builtinTools: "",
    mcp: {
      name: "playwright",
      command: "npx",
      args: ["@playwright/mcp", "--headless", "--isolated"],
    },
    available: true,
  },
  {
    id: "agent-browser",
    title: "agent-browser",
    promptAddition:
      "Use the agent-browser command-line browser and its default text snapshots from `agent-browser snapshot`.",
    allowedTools: ["Bash(agent-browser *)"],
    builtinTools: "Bash",
    cli: { command: "agent-browser", args: [] },
    mcp: { name: "agent-browser", command: "agent-browser", args: ["mcp"] },
    available: true,
  },
  {
    id: "nibble",
    title: "Nibble",
    promptAddition: "Use the Nibble MCP tools. Prefer one act call for a whole form, and rely on diffs.",
    allowedTools: ["mcp__nibble__*"],
    builtinTools: "",
    mcp: { name: "nibble", command: "nibble", args: ["mcp"] },
    available: false,
  },
  {
    id: "nibble-replay",
    title: "Nibble replay",
    promptAddition: "Replay the saved Nibble recipe for this form with the invented applicant as parameters.",
    allowedTools: ["mcp__nibble__*"],
    builtinTools: "",
    mcp: { name: "nibble", command: "nibble", args: ["mcp"] },
    available: false,
  },
];

/** Arm config entries. Nibble arms stay unavailable until 11-mcp is merged. */
export class Arms {
  private readonly items: Arm[];

  constructor(items: Arm[] = arms) {
    this.items = items;
  }

  static catalog(): Arms {
    return new Arms();
  }

  all(): Arm[] {
    return this.items.map((arm) => this.copy(arm));
  }

  get(id: string): Arm {
    const arm = this.items.find((item) => item.id === id);
    if (arm === undefined) {
      throw new Error(`Unknown arm ${id}. Use one of: ${this.items.map((item) => item.id).join(", ")}.`);
    }
    return this.copy(arm);
  }

  mcpConfig(arm: Arm): { mcpServers: Record<string, { command: string; args: string[] }> } {
    if (arm.mcp === undefined) return { mcpServers: {} };
    return { mcpServers: { [arm.mcp.name]: { command: arm.mcp.command, args: [...arm.mcp.args] } } };
  }

  private copy(arm: Arm): Arm {
    const copy: Arm = {
      id: arm.id,
      title: arm.title,
      promptAddition: arm.promptAddition,
      allowedTools: [...arm.allowedTools],
      builtinTools: arm.builtinTools,
      available: arm.available,
    };
    if (arm.mcp !== undefined)
      copy.mcp = { name: arm.mcp.name, command: arm.mcp.command, args: [...arm.mcp.args] };
    if (arm.cli !== undefined) copy.cli = { command: arm.cli.command, args: [...arm.cli.args] };
    return copy;
  }
}
