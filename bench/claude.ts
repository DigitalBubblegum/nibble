import { spawn } from "node:child_process";
import type { Arm } from "./arms.ts";

export interface ClaudeArgvInput {
  prompt: string;
  arm: Arm;
  model: string;
  mcpConfigPath: string;
}

export interface ClaudeClient {
  run(input: {
    argv: string[];
    cwd: string;
    env?: NodeJS.ProcessEnv;
  }): Promise<{ stdout: string; durationMs: number }>;
}

/** Builds and runs Claude Code without interaction. Tests inject a fake client. */
export class Claude {
  private readonly command: string;

  constructor(command: string) {
    this.command = command;
  }

  argv(input: ClaudeArgvInput): string[] {
    const argv = [
      "-p",
      input.prompt,
      "--output-format",
      "stream-json",
      "--verbose",
      "--strict-mcp-config",
      "--mcp-config",
      input.mcpConfigPath,
      "--model",
      input.model,
      "--tools",
      input.arm.builtinTools,
      "--permission-mode",
      "dontAsk",
      "--append-system-prompt",
      input.arm.promptAddition,
      "--no-session-persistence",
    ];
    if (input.arm.allowedTools.length > 0) {
      argv.push("--allowedTools", ...input.arm.allowedTools);
    }
    return argv;
  }

  client(): ClaudeClient {
    return {
      run: ({ argv, cwd, env }) => this.spawn(argv, cwd, env),
    };
  }

  private spawn(
    argv: string[],
    cwd: string,
    env?: NodeJS.ProcessEnv,
  ): Promise<{ stdout: string; durationMs: number }> {
    const started = Date.now();
    const isScript =
      this.command.endsWith(".mjs") || this.command.endsWith(".js") || this.command.endsWith(".ts");
    const file = isScript ? process.execPath : this.command;
    const args = isScript ? [this.command, ...argv] : argv;
    return new Promise((resolve, reject) => {
      const child = spawn(file, args, {
        cwd,
        env: env ?? process.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });
      child.on("error", (error) => {
        reject(error);
      });
      child.on("close", (code) => {
        if (code !== 0 && stdout.trim() === "") {
          reject(new Error(`Claude Code exited ${String(code)}. ${stderr.trim()}`.trim()));
          return;
        }
        resolve({ stdout, durationMs: Date.now() - started });
      });
    });
  }
}
