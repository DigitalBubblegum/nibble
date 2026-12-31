import type { CreateVault } from "../contracts.ts";
import { SystemKeyStore } from "./keys.ts";
import { FileVault } from "./vault.ts";

/** Export: createVault. Uses the system keychain when `keys` is omitted. */
export const createVault: CreateVault = (directory, keys) =>
  new FileVault(directory, keys ?? new SystemKeyStore(directory));
