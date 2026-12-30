import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, readdir, rename, unlink } from "node:fs/promises";
import path from "node:path";
import type { KeyStore, LoginState, Vault } from "../contracts.ts";

const PROFILE_NAME = /^[a-z0-9-]{1,40}$/;
const MAGIC = Buffer.from("NBLVLT01");
const VERSION = 1;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const HEADER_BYTES = MAGIC.byteLength + NONCE_BYTES + TAG_BYTES;
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/** Encrypted login profiles on disk. */
export class FileVault implements Vault {
  private readonly directory: string;
  private readonly keys: KeyStore;

  constructor(directory: string, keys: KeyStore) {
    this.directory = directory;
    this.keys = keys;
  }

  async save(profile: string, login: LoginState): Promise<void> {
    const file = this.fileFor(profile);
    await this.ensureDirectory();
    await this.refuseUnsafeTarget(file);
    const payload = await this.encrypt(profile, login);
    await this.writeAtomic(profile, file, payload);
  }

  async load(profile: string): Promise<LoginState> {
    const file = this.fileFor(profile);
    await this.ensureDirectory();
    const payload = await this.readRegularFile(file, profile);
    return this.decrypt(profile, payload);
  }

  async list(): Promise<string[]> {
    await this.ensureDirectory();
    const names = await readdir(this.directory);
    const profiles: string[] = [];
    for (const name of names) {
      if (!name.endsWith(".enc")) continue;
      const profile = name.slice(0, -4);
      if (!PROFILE_NAME.test(profile)) continue;
      const stat = await lstat(path.join(this.directory, name));
      if (stat.isFile() && !stat.isSymbolicLink()) profiles.push(profile);
    }
    profiles.sort();
    return profiles;
  }

  async remove(profile: string): Promise<void> {
    const file = this.fileFor(profile);
    await this.ensureDirectory();
    let stat;
    try {
      stat = await lstat(file);
    } catch (error) {
      if (isNotFound(error)) {
        throw new Error(`No saved profile named "${profile}". Save a login for this profile first.`, {
          cause: error,
        });
      }
      throw new Error(`Could not remove profile "${profile}". Check the vault directory and retry.`, {
        cause: error,
      });
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`Could not remove profile "${profile}". The stored file is not a regular file.`);
    }
    await unlink(file);
  }

  private fileFor(profile: string): string {
    if (!PROFILE_NAME.test(profile)) {
      throw new Error("Profile name must match [a-z0-9-]{1,40}.");
    }
    return path.join(this.directory, `${profile}.enc`);
  }

  private async ensureDirectory(): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: DIR_MODE });
    const stat = await lstat(this.directory);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error("The vault directory must be a real directory. Choose a different path.");
    }
    await chmod(this.directory, DIR_MODE);
  }

  private async refuseUnsafeTarget(file: string): Promise<void> {
    try {
      const stat = await lstat(file);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new Error("Could not save the profile. The stored file is not a regular file.");
      }
    } catch (error) {
      if (isNotFound(error)) return;
      throw error;
    }
  }

  private async writeAtomic(profile: string, file: string, payload: Buffer): Promise<void> {
    const tmp = path.join(this.directory, `.${profile}.${randomBytes(16).toString("hex")}.tmp`);
    const handle = await open(
      tmp,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      FILE_MODE,
    );
    try {
      await handle.writeFile(payload);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await chmod(tmp, FILE_MODE);
      await this.refuseUnsafeTarget(file);
      await rename(tmp, file);
      await chmod(file, FILE_MODE);
    } catch (error) {
      await unlink(tmp).catch(() => undefined);
      throw error;
    }
  }

  private async readRegularFile(file: string, profile: string): Promise<Buffer> {
    let handle;
    try {
      handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    } catch (error) {
      if (isNotFound(error)) {
        throw new Error(`No saved profile named "${profile}". Save a login for this profile first.`, {
          cause: error,
        });
      }
      throw new Error(`Could not load profile "${profile}". The stored file is not a regular file.`, {
        cause: error,
      });
    }
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) {
        throw new Error(`Could not load profile "${profile}". The stored file is not a regular file.`);
      }
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  }

  private async encrypt(profile: string, login: LoginState): Promise<Buffer> {
    const key = await this.keyBytes();
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(profile));
    const plain = Buffer.from(JSON.stringify(login), "utf8");
    const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    key.fill(0);
    return Buffer.concat([MAGIC, nonce, tag, ciphertext]);
  }

  private async decrypt(profile: string, payload: Buffer): Promise<LoginState> {
    if (payload.byteLength < HEADER_BYTES || !timingSafeEqual(payload.subarray(0, MAGIC.byteLength), MAGIC)) {
      throw decryptError(profile);
    }
    const nonce = payload.subarray(MAGIC.byteLength, MAGIC.byteLength + NONCE_BYTES);
    const tag = payload.subarray(MAGIC.byteLength + NONCE_BYTES, HEADER_BYTES);
    const ciphertext = payload.subarray(HEADER_BYTES);
    const key = await this.keyBytes();
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, nonce);
      decipher.setAAD(aad(profile));
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return parseLogin(plain, profile);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Could not decrypt profile")) throw error;
      throw decryptError(profile);
    } finally {
      key.fill(0);
    }
  }

  private async keyBytes(): Promise<Buffer> {
    const raw = await this.keys.key();
    if (raw.byteLength !== KEY_BYTES) {
      throw new Error("The vault key must be 32 bytes. Check the keychain or NIBBLE_KEY and retry.");
    }
    return Buffer.from(raw);
  }
}

function aad(profile: string): Buffer {
  return Buffer.from(`nibble-vault:${String(VERSION)}:${profile}`, "utf8");
}

function decryptError(profile: string): Error {
  return new Error(
    `Could not decrypt profile "${profile}". Check that the vault key is correct and the file was not changed.`,
  );
}

function parseLogin(plain: Buffer, profile: string): LoginState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(plain.toString("utf8")) as unknown;
  } catch {
    throw decryptError(profile);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw decryptError(profile);
  }
  return parsed as LoginState;
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
