import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { DaemonClient } from "../daemon/index.ts";

test(
  "nibble mcp starts the MCP server and stdout carries only protocol messages",
  { timeout: 30_000 },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "nibble-cli-mcp-"));
    const child: ChildProcess = spawn(process.execPath, ["src/cli/index.ts", "mcp"], {
      env: { ...process.env, NIBBLE_RUNTIME_DIR: dir },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdout: string[] = [];
    const stderr: string[] = [];
    let pending = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      pending += chunk;
      for (let end = pending.indexOf("\n"); end !== -1; end = pending.indexOf("\n")) {
        stdout.push(pending.slice(0, end));
        pending = pending.slice(end + 1);
      }
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr.push(chunk);
    });
    const send = (message: unknown): void => {
      child.stdin?.write(`${JSON.stringify(message)}\n`);
    };
    const waitFor = async (id: number): Promise<unknown> => {
      for (let i = 0; i < 200; i += 1) {
        for (const line of stdout) {
          try {
            const parsed = JSON.parse(line) as { id?: number };
            if (parsed.id === id) return parsed;
          } catch {
            // Every stdout line is checked as JSON-RPC below.
          }
        }
        await delay(50);
      }
      assert.fail(`no reply for ${String(id)}; stdout=${stdout.join(" | ")} stderr=${stderr.join("")}`);
    };
    try {
      send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "cli-mcp-test", version: "0" },
        },
      });
      const initialized = (await waitFor(1)) as {
        jsonrpc?: string;
        result?: { serverInfo?: { name?: string } };
      };
      assert.equal(initialized.jsonrpc, "2.0");
      assert.equal(initialized.result?.serverInfo?.name, "nibble");
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
      const listed = (await waitFor(2)) as { result?: { tools?: { name: string }[] } };
      const names = (listed.result?.tools ?? []).map((tool) => tool.name).sort();
      assert.deepEqual(names, ["act", "finish", "look", "open", "recipes", "replay", "sessions"]);
      assert.equal(pending, "", `unterminated stdout: ${pending}`);
      for (const line of stdout) {
        if (line.trim() === "") continue;
        const parsed = JSON.parse(line) as { jsonrpc?: string };
        assert.equal(parsed.jsonrpc, "2.0", line);
      }
    } finally {
      child.kill("SIGTERM");
      await delay(100);
      child.kill("SIGKILL");
      const stopper = new DaemonClient({ dir, start: false });
      await stopper.stop().catch(() => undefined);
      await stopper.close().catch(() => undefined);
      await rm(dir, { recursive: true, force: true });
    }
  },
);
