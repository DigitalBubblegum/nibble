# 06 Vault

**Needs:** 00
**Owns:** `src/vault/`
**Implements:** `Vault`

## Goal

Keep the owner's logged-in sessions on their machine, encrypted, and out of the agent's reach.

## Behaviour

- Store each profile in `~/.local/share/nibble/profiles/<name>.enc`, mode 0600, in a directory with mode 0700.
- Encrypt with AES-256-GCM from `node:crypto`, using a new nonce on every write. Authenticate the profile name and format version with the data.
- Keep the key in the operating system's keychain: `security` on macOS, `secret-tool` on Linux. Where the tool allows, pass the key by standard input, not as an argument, because arguments are visible to other processes.
- If no keychain is available, read a base64 32-byte key from `SALIENT_KEY`. If that is missing, refuse and explain. Never write a key beside the data.
- Profile names match `[a-z0-9-]{1,40}`.
- Write to a temporary file and rename it, so a crash cannot damage a profile.

The agent may choose a profile by name. It never receives the contents.

## Acceptance

- Data survives a save and load, and the file does not contain a known cookie value.
- Changing one byte, or renaming one profile's file to another name, makes loading fail.
- A wrong or missing key gives a clear error that contains no secrets.
- Names such as `../x` are refused.
- File and directory modes are correct.
- Tests use a fake keychain and never touch the real one.
