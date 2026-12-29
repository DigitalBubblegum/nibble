import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { KeyStore } from "../contracts.ts";

const KEY_BYTES = 32;
const SERVICE = "nibble";
const ACCOUNT = "vault";
const COMMAND_MS = 10_000;

interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
  missing: boolean;
}

/** Operating-system keychain, with `NIBBLE_KEY` only when no keychain tool exists. */
export class SystemKeyStore implements KeyStore {
  private cached: Uint8Array | undefined;
  private readonly keychain: Keychain;
  private readonly env: EnvKey;

  constructor() {
    this.keychain = new Keychain(new Command());
    this.env = new EnvKey();
  }

  async key(): Promise<Uint8Array> {
    if (this.cached !== undefined) return this.cached;
    const fromKeychain = await this.keychain.tryLoadOrCreate();
    const key = fromKeychain ?? this.env.read();
    this.cached = key;
    return key;
  }
}

class EnvKey {
  read(): Uint8Array {
    const value = process.env["NIBBLE_KEY"];
    if (value === undefined || value === "") {
      throw new Error(
        "No vault key is available. Unlock the system keychain, or set NIBBLE_KEY to a base64-encoded 32-byte key.",
      );
    }
    return new KeyBytes().decode(value, "NIBBLE_KEY must be a base64-encoded 32-byte key.");
  }
}

class KeyBytes {
  readonly size = KEY_BYTES;

  decode(value: string, message: string): Uint8Array {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) {
      throw new Error(message);
    }
    const bytes = Buffer.from(value, "base64");
    if (bytes.byteLength !== this.size || bytes.toString("base64") !== value) {
      throw new Error(message);
    }
    return Uint8Array.from(bytes);
  }

  encode(bytes: Uint8Array): string {
    return Buffer.from(bytes).toString("base64");
  }

  create(): Uint8Array {
    return Uint8Array.from(randomBytes(this.size));
  }
}

class Keychain {
  private readonly command: Command;
  private readonly keys: KeyBytes;

  constructor(command: Command) {
    this.command = command;
    this.keys = new KeyBytes();
  }

  async tryLoadOrCreate(): Promise<Uint8Array | undefined> {
    const tool = this.tool();
    if (tool === undefined) return undefined;
    if (tool === "security") return this.macos();
    return this.linux();
  }

  private tool(): "security" | "secret-tool" | undefined {
    if (process.platform === "darwin") return "security";
    if (process.platform === "linux") return "secret-tool";
    return undefined;
  }

  private async linux(): Promise<Uint8Array | undefined> {
    const lookup = await this.command.run("secret-tool", ["lookup", "service", SERVICE, "account", ACCOUNT]);
    if (lookup.missing) return undefined;
    if (lookup.code === 0) {
      return this.keys.decode(
        lookup.stdout.trim(),
        "The keychain vault key is unreadable. Unlock the keychain and retry.",
      );
    }
    if (lookup.code !== 1 || lookup.stderr.trim() !== "") {
      return undefined;
    }
    const created = this.keys.create();
    const stored = await this.command.run(
      "secret-tool",
      ["store", "--label", "Nibble vault key", "service", SERVICE, "account", ACCOUNT],
      this.keys.encode(created),
    );
    if (stored.missing) return undefined;
    if (stored.code !== 0) {
      throw new Error("Could not store the vault key in the system keychain. Unlock the keychain and retry.");
    }
    return created;
  }

  private async macos(): Promise<Uint8Array | undefined> {
    const lookup = await this.command.run("security", [
      "find-generic-password",
      "-s",
      SERVICE,
      "-a",
      ACCOUNT,
      "-w",
    ]);
    if (lookup.missing) return undefined;
    if (lookup.code === 0) {
      return this.keys.decode(
        lookup.stdout.trim(),
        "The keychain vault key is unreadable. Unlock the keychain and retry.",
      );
    }
    if (lookup.code !== 44) {
      throw new Error(
        "Could not read the vault key from the system keychain. Unlock the keychain and retry.",
      );
    }
    const created = this.keys.create();
    const encoded = this.keys.encode(created);
    const stored = await this.command.run(
      "security",
      ["-i"],
      `add-generic-password -U -s ${SERVICE} -a ${ACCOUNT} -w ${encoded}\n`,
    );
    if (stored.missing) return undefined;
    if (stored.code !== 0) {
      throw new Error("Could not store the vault key in the system keychain. Unlock the keychain and retry.");
    }
    const verify = await this.command.run("security", [
      "find-generic-password",
      "-s",
      SERVICE,
      "-a",
      ACCOUNT,
      "-w",
    ]);
    if (verify.missing || verify.code !== 0) {
      throw new Error("Could not store the vault key in the system keychain. Unlock the keychain and retry.");
    }
    const saved = this.keys.decode(
      verify.stdout.trim(),
      "The keychain vault key is unreadable. Unlock the keychain and retry.",
    );
    if (saved.byteLength !== created.byteLength || !timingSafeEqual(saved, created)) {
      throw new Error("Could not store the vault key in the system keychain. Unlock the keychain and retry.");
    }
    return created;
  }
}

class Command {
  readonly timeoutMs = COMMAND_MS;

  run(file: string, args: string[], stdin?: string): Promise<CommandResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(file, args, {
        stdio: [stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let settled = false;

      const finish = (result: CommandResult): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };

      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        if (settled) return;
        settled = true;
        reject(new Error("The system keychain did not respond. Unlock the keychain and retry."));
      }, this.timeoutMs);

      child.stdout?.on("data", (chunk: Buffer) => {
        stdout.push(chunk);
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr.push(chunk);
      });
      child.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") {
          finish({ code: null, stdout: "", stderr: "", missing: true });
          return;
        }
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error("The system keychain could not be started. Unlock the keychain and retry."));
      });
      child.on("close", (code) => {
        finish({
          code,
          stdout: Buffer.concat(stdout).toString("utf8"),
          stderr: Buffer.concat(stderr).toString("utf8"),
          missing: false,
        });
      });

      if (stdin !== undefined) {
        child.stdin?.on("error", () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(
            new Error("Could not store the vault key in the system keychain. Unlock the keychain and retry."),
          );
        });
        child.stdin?.end(stdin);
      }
    });
  }
}
