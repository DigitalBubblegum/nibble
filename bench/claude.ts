import { spawn } from "node:child_process";
import type { Arm } from "./arms.ts";

export interface ClaudeArgvInput {
  prompt: string;
  arm: Arm;
  model: string;
  mcpConfigPath: string;
  /** Passed to Claude Code as --max-budget-usd, a hard stop for one run. */
  maxBudgetUsd?: number;
}

export interface ClaudeRunResult {
  stdout: string;
  stderr: string;
  /** null when the process was killed by a signal. */
  exitCode: number | null;
  durationMs: number;
}

export interface ClaudeClient {
  /** Resolves whatever the exit code. Rejects only when the process could not start. */
  run(input: { argv: string[]; cwd: string; env?: NodeJS.ProcessEnv }): Promise<ClaudeRunResult>;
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
      // Runs start in an empty temporary folder, so this skips the owner's user settings and hooks.
      "--setting-sources",
      "project",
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
    if (input.maxBudgetUsd !== undefined) argv.push("--max-budget-usd", String(input.maxBudgetUsd));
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

  /** Runs a command and returns its first output line, for recording tool versions. */
  static async version(command: string, args: string[]): Promise<string> {
    let result: ClaudeRunResult;
    try {
      result = await new Claude(command).spawn(args, process.cwd());
    } catch {
      return "not installed";
    }
    const line = result.stdout.trim().split("\n")[0]?.trim() ?? "";
    if (result.exitCode !== 0 || line === "") return "unknown";
    return line.slice(0, 100);
  }

  private spawn(argv: string[], cwd: string, env?: NodeJS.ProcessEnv): Promise<ClaudeRunResult> {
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
        resolve({ stdout, stderr, exitCode: code, durationMs: Date.now() - started });
      });
    });
  }
}
