import assert from "node:assert/strict";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import type { KeyStore, LoginState } from "../contracts.ts";
import { createVault } from "./index.ts";

const COOKIE = "FAKE_COOKIE_nibble_vault_marker_7f3a";
const KEY_A = Uint8Array.from(Buffer.alloc(32, 0x11));
const KEY_B = Uint8Array.from(Buffer.alloc(32, 0x22));

const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

class FakeKeyStore implements KeyStore {
  readonly calls: number[] = [];
  private readonly bytes: Uint8Array;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  key(): Promise<Uint8Array> {
    this.calls.push(this.bytes.byteLength);
    return Promise.resolve(this.bytes);
  }
}

function login(): LoginState {
  return {
    cookies: [{ name: "session", value: COOKIE, domain: "example.test", path: "/" }],
    origins: [],
  };
}

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "nibble-vault-"));
  temps.push(dir);
  return dir;
}

async function writeSecretTool(bin: string, script: string): Promise<void> {
  const file = path.join(bin, "secret-tool");
  await writeFile(file, script, { mode: 0o700 });
  await chmod(file, 0o700);
}

function modeOf(statMode: number): number {
  return statMode & 0o777;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return `${error.name}\n${error.message}\n${error.stack ?? ""}`;
  return String(error);
}

function assertNoSecrets(error: unknown, secrets: string[]): void {
  const text = errorText(error);
  for (const secret of secrets) {
    assert.equal(text.includes(secret), false, "error must not contain a secret");
  }
}

async function withEnv(
  patch: { path?: string; nibbleKey?: string | undefined; clearKey?: boolean },
  run: () => Promise<void>,
): Promise<void> {
  const previousPath = process.env["PATH"];
  const previousKey = process.env["NIBBLE_KEY"];
  try {
    if (patch.path !== undefined) process.env["PATH"] = patch.path;
    if (patch.clearKey === true) delete process.env["NIBBLE_KEY"];
    else if (patch.nibbleKey !== undefined) process.env["NIBBLE_KEY"] = patch.nibbleKey;
    await run();
  } finally {
    if (previousPath === undefined) delete process.env["PATH"];
    else process.env["PATH"] = previousPath;
    if (previousKey === undefined) delete process.env["NIBBLE_KEY"];
    else process.env["NIBBLE_KEY"] = previousKey;
  }
}

test("Data survives a save and load, and the file does not contain a known cookie value.", async () => {
  const dir = await tempDir();
  const vault = createVault(dir, new FakeKeyStore(KEY_A));
  const saved = login();
  await vault.save("work", saved);
  const loaded = await vault.load("work");
  assert.deepEqual(loaded, saved);

  const file = await readFile(path.join(dir, "work.enc"));
  assert.equal(file.includes(COOKIE), false);
  assert.equal(file.toString("utf8").includes(COOKIE), false);
  assert.equal(file.toString("latin1").includes(COOKIE), false);
});

test("Changing one byte, or renaming one profile's file to another name, makes loading fail.", async () => {
  const dir = await tempDir();
  const vault = createVault(dir, new FakeKeyStore(KEY_A));
  await vault.save("alpha", login());
  await vault.save("beta", {
    cookies: [{ name: "session", value: "FAKE_OTHER_COOKIE", domain: "example.test" }],
  });

  const alphaPath = path.join(dir, "alpha.enc");
  const bytes = await readFile(alphaPath);
  const flipped = Buffer.from(bytes);
  const last = flipped.byteLength - 1;
  flipped[last] = (flipped[last] ?? 0) ^ 0xff;
  await writeFile(alphaPath, flipped);
  await assert.rejects(
    () => vault.load("alpha"),
    (error: unknown) => {
      assertNoSecrets(error, [COOKIE, "FAKE_OTHER_COOKIE"]);
      return true;
    },
  );

  await vault.save("alpha", login());
  await rename(path.join(dir, "alpha.enc"), path.join(dir, "beta.enc"));
  await assert.rejects(
    () => vault.load("beta"),
    (error: unknown) => {
      assertNoSecrets(error, [COOKIE, "FAKE_OTHER_COOKIE"]);
      return true;
    },
  );
});

test("A wrong or missing key gives a clear error that contains no secrets.", async () => {
  const dir = await tempDir();
  const writer = createVault(dir, new FakeKeyStore(KEY_A));
  await writer.save("work", login());

  const wrong = createVault(dir, new FakeKeyStore(KEY_B));
  await assert.rejects(
    () => wrong.load("work"),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /key|decrypt|vault/i);
      assertNoSecrets(error, [
        COOKIE,
        Buffer.from(KEY_A).toString("base64"),
        Buffer.from(KEY_B).toString("base64"),
      ]);
      return true;
    },
  );

  const emptyPath = await tempDir();
  await withEnv({ path: emptyPath, clearKey: true }, async () => {
    const vault = createVault(dir);
    await assert.rejects(
      () => vault.load("work"),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /NIBBLE_KEY|keychain|key/i);
        assertNoSecrets(error, [COOKIE, Buffer.from(KEY_A).toString("base64")]);
        return true;
      },
    );
  });
});

test("Names such as ../x are refused.", async () => {
  const dir = await tempDir();
  const vault = createVault(dir, new FakeKeyStore(KEY_A));
  const bad = ["../x", "..", "a/b", "Work", "has_underscore", "", "x".repeat(41), "ok.name", "a b"];
  for (const name of bad) {
    await assert.rejects(() => vault.save(name, login()), /name/i);
    await assert.rejects(() => vault.load(name), /name/i);
    await assert.rejects(() => vault.remove(name), /name/i);
  }
  assert.deepEqual(await readdir(dir), []);
});

test("File and directory modes are correct.", async () => {
  const parent = await tempDir();
  const dir = path.join(parent, "profiles");
  const vault = createVault(dir, new FakeKeyStore(KEY_A));
  await vault.save("work", login());

  const dirStat = await lstat(dir);
  const fileStat = await lstat(path.join(dir, "work.enc"));
  assert.equal(dirStat.isDirectory(), true);
  assert.equal(fileStat.isFile(), true);
  assert.equal(modeOf(dirStat.mode), 0o700);
  assert.equal(modeOf(fileStat.mode), 0o600);
});

test("Tests use a fake keychain and never touch the real one.", async () => {
  const dir = await tempDir();
  const keys = new FakeKeyStore(KEY_A);
  const vault = createVault(dir, keys);
  await vault.save("work", login());
  await vault.load("work");
  assert.ok(keys.calls.length >= 1);
  const names = await readdir(dir);
  assert.deepEqual(names, ["work.enc"]);
  for (const name of names) {
    const body = await readFile(path.join(dir, name));
    assert.equal(body.includes(Buffer.from(KEY_A)), false);
    assert.equal(body.toString("utf8").includes(Buffer.from(KEY_A).toString("base64")), false);
  }
});

test("list returns saved profile names and remove deletes one profile.", async () => {
  const dir = await tempDir();
  const vault = createVault(dir, new FakeKeyStore(KEY_A));
  assert.deepEqual(await vault.list(), []);
  await vault.save("beta", login());
  await vault.save("alpha", login());
  assert.deepEqual(await vault.list(), ["alpha", "beta"]);
  await vault.remove("alpha");
  assert.deepEqual(await vault.list(), ["beta"]);
  await assert.rejects(() => vault.load("alpha"));
});

test("a new nonce is used on every write.", async () => {
  const dir = await tempDir();
  const vault = createVault(dir, new FakeKeyStore(KEY_A));
  await vault.save("work", login());
  const first = await readFile(path.join(dir, "work.enc"));
  await vault.save("work", login());
  const second = await readFile(path.join(dir, "work.enc"));
  assert.equal(first.equals(second), false);
  assert.deepEqual(await vault.load("work"), login());
});

test("a symlink profile file is refused.", async () => {
  const dir = await tempDir();
  const vault = createVault(dir, new FakeKeyStore(KEY_A));
  await vault.save("work", login());
  const target = path.join(dir, "target.enc");
  await rename(path.join(dir, "work.enc"), target);
  await symlink(target, path.join(dir, "work.enc"));
  await assert.rejects(() => vault.load("work"));
  await vault.save("other", login());
  await rm(path.join(dir, "other.enc"));
  await symlink(target, path.join(dir, "other.enc"));
  await assert.rejects(() => vault.save("other", login()));
});

test("NIBBLE_KEY is used only when no keychain tool is available, and no key file is written.", async () => {
  const dir = await tempDir();
  const emptyPath = await tempDir();
  const encoded = Buffer.from(KEY_A).toString("base64");
  await withEnv({ path: emptyPath, nibbleKey: encoded }, async () => {
    const vault = createVault(dir);
    await vault.save("work", login());
    assert.deepEqual(await vault.load("work"), login());
  });
  const names = await readdir(dir);
  assert.deepEqual(names, ["work.enc"]);
  const body = await readFile(path.join(dir, "work.enc"));
  assert.equal(body.includes(COOKIE), false);
  assert.equal(body.includes(encoded), false);
});

test("an invalid NIBBLE_KEY is refused without echoing the key.", async () => {
  const dir = await tempDir();
  const emptyPath = await tempDir();
  const bogus = "not-a-valid-nibble-key";
  await withEnv({ path: emptyPath, nibbleKey: bogus }, async () => {
    const vault = createVault(dir);
    await assert.rejects(
      () => vault.save("work", login()),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /NIBBLE_KEY/);
        assertNoSecrets(error, [bogus, COOKIE]);
        return true;
      },
    );
  });
});

test("a stub keychain receives the key on stdin, not as an argument.", async () => {
  const dir = await tempDir();
  const bin = await tempDir();
  const log = path.join(bin, "calls.log");
  const store = path.join(bin, "store.bin");
  const tool = process.platform === "darwin" ? "security" : "secret-tool";
  const script =
    process.platform === "darwin"
      ? `#!/bin/sh
log=${JSON.stringify(log)}
store=${JSON.stringify(store)}
printf 'argv:%s\\n' "$*" >> "$log"
if [ "$1" = "-i" ]; then
  cmd=
  IFS= read -r cmd || true
  printf 'stdin:%s\\n' "$cmd" >> "$log"
  key=\${cmd##* -w }
  printf '%s' "$key" > "$store"
  exit 0
fi
case " $* " in
  *" find-generic-password "*)
    if [ -f "$store" ]; then
      IFS= read -r key < "$store" || true
      printf '%s' "$key"
      exit 0
    fi
    exit 44
    ;;
esac
exit 1
`
      : `#!/bin/sh
log=${JSON.stringify(log)}
store=${JSON.stringify(store)}
printf 'argv:%s\\n' "$*" >> "$log"
if [ "$1" = "lookup" ]; then
  if [ -f "$store" ]; then
    IFS= read -r key < "$store" || true
    printf '%s' "$key"
    exit 0
  fi
  exit 1
fi
if [ "$1" = "store" ]; then
  IFS= read -r key || true
  printf 'stdin:%s\\n' "$key" >> "$log"
  printf '%s' "$key" > "$store"
  exit 0
fi
exit 1
`;
  await writeFile(path.join(bin, tool), script, { mode: 0o700 });
  await chmod(path.join(bin, tool), 0o700);

  const previousPath = process.env["PATH"] ?? "";
  await withEnv({ path: `${bin}${path.delimiter}${previousPath}`, clearKey: true }, async () => {
    const vault = createVault(dir);
    await vault.save("work", login());
    assert.deepEqual(await vault.load("work"), login());
  });

  const calls = await readFile(log, "utf8");
  const stored = (await readFile(store)).toString("utf8").trim();
  assert.equal(stored.length > 0, true);
  assert.equal(calls.includes(stored), true);
  for (const line of calls.split("\n")) {
    if (line.startsWith("argv:")) {
      assert.equal(line.includes(stored), false, "key must not appear in process arguments");
    }
  }
  const body = await readFile(path.join(dir, "work.enc"));
  assert.equal(body.includes(COOKIE), false);
});

test("save does not follow a profiles directory that is a symlink.", async () => {
  const parent = await tempDir();
  const real = path.join(parent, "real");
  const link = path.join(parent, "profiles");
  await mkdir(real, { mode: 0o700 });
  await symlink(real, link);
  const vault = createVault(link, new FakeKeyStore(KEY_A));
  await assert.rejects(() => vault.save("work", login()));
  assert.deepEqual(await readdir(real), []);
});

test("a keychain lookup error does not replace the stored vault key.", async (t) => {
  if (process.platform !== "linux") {
    t.skip("secret-tool lookup errors are a Linux keychain case");
    return;
  }
  const dir = await tempDir();
  const bin = await tempDir();
  const store = path.join(bin, "store.bin");
  const previousPath = process.env["PATH"] ?? "";
  await writeSecretTool(
    bin,
    `#!/bin/sh
store=${JSON.stringify(store)}
if [ "$1" = "lookup" ]; then
  if [ -f "$store" ]; then
    IFS= read -r key < "$store" || true
    printf '%s' "$key"
    exit 0
  fi
  exit 1
fi
if [ "$1" = "store" ]; then
  IFS= read -r key || true
  printf '%s' "$key" > "$store"
  exit 0
fi
exit 1
`,
  );

  await withEnv({ path: `${bin}${path.delimiter}${previousPath}`, clearKey: true }, async () => {
    const vault = createVault(dir);
    await vault.save("work", login());
  });
  const original = (await readFile(store)).toString("utf8").trim();
  assert.equal(original.length > 0, true);

  const errorLog = path.join(bin, "error-calls.log");
  await writeSecretTool(
    bin,
    `#!/bin/sh
store=${JSON.stringify(store)}
log=${JSON.stringify(errorLog)}
printf 'argv:%s\\n' "$*" >> "$log"
if [ "$1" = "lookup" ]; then
  printf 'secret-tool: Timeout was reached\\n' >&2
  exit 1
fi
if [ "$1" = "store" ]; then
  IFS= read -r key || true
  printf '%s' "$key" > "$store"
  exit 0
fi
exit 1
`,
  );

  await withEnv({ path: `${bin}${path.delimiter}${previousPath}`, clearKey: true }, async () => {
    const vault = createVault(dir);
    await assert.rejects(
      () => vault.load("work"),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /NIBBLE_KEY|keychain|key/i);
        assertNoSecrets(error, [COOKIE, original]);
        return true;
      },
    );
  });
  const errorCalls = await readFile(errorLog, "utf8");
  assert.equal(errorCalls.includes("argv:store"), false);
  assert.equal((await readFile(store)).toString("utf8").trim(), original);

  await writeSecretTool(
    bin,
    `#!/bin/sh
store=${JSON.stringify(store)}
if [ "$1" = "lookup" ]; then
  if [ -f "$store" ]; then
    IFS= read -r key < "$store" || true
    printf '%s' "$key"
    exit 0
  fi
  exit 1
fi
if [ "$1" = "store" ]; then
  IFS= read -r key || true
  printf '%s' "$key" > "$store"
  exit 0
fi
exit 1
`,
  );
  await withEnv({ path: `${bin}${path.delimiter}${previousPath}`, clearKey: true }, async () => {
    const vault = createVault(dir);
    assert.deepEqual(await vault.load("work"), login());
  });
});

test("a keychain with no vault key does not get a new key over saved profiles.", async () => {
  const dir = await tempDir();
  const bin = await tempDir();
  const log = path.join(bin, "calls.log");
  await createVault(dir, new FakeKeyStore(KEY_A)).save("work", login());
  const before = await readFile(path.join(dir, "work.enc"));
  const tool = process.platform === "darwin" ? "security" : "secret-tool";
  const notFound = process.platform === "darwin" ? 44 : 1;
  await writeFile(
    path.join(bin, tool),
    `#!/bin/sh
printf 'argv:%s\\n' "$*" >> ${JSON.stringify(log)}
exit ${String(notFound)}
`,
    { mode: 0o700 },
  );
  await chmod(path.join(bin, tool), 0o700);

  const previousPath = process.env["PATH"] ?? "";
  await withEnv({ path: `${bin}${path.delimiter}${previousPath}`, clearKey: true }, async () => {
    const check = (error: unknown): boolean => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /vault key could not be found/);
      assert.match(error.message, /left untouched/);
      assert.match(error.message, /only remove saved profiles as a last resort/i);
      assertNoSecrets(error, [COOKIE]);
      return true;
    };
    await assert.rejects(() => createVault(dir).load("work"), check);
    await assert.rejects(() => createVault(dir).save("other", login()), check);
  });

  const calls = await readFile(log, "utf8");
  assert.equal(calls.includes("argv:store"), false, "no new key may be stored");
  assert.equal(calls.includes("argv:-i"), false, "no new key may be stored");
  assert.deepEqual(await readdir(dir), ["work.enc"]);
  assert.deepEqual(await readFile(path.join(dir, "work.enc")), before);
  assert.deepEqual(await createVault(dir, new FakeKeyStore(KEY_A)).load("work"), login());
});

test("a vault key that the keychain did not keep is refused before any profile is written.", async (t) => {
  if (process.platform !== "linux") {
    t.skip("secret-tool store checks are a Linux keychain case");
    return;
  }
  const dir = await tempDir();
  const bin = await tempDir();
  await writeSecretTool(
    bin,
    `#!/bin/sh
if [ "$1" = "store" ]; then
  IFS= read -r key || true
  exit 0
fi
exit 1
`,
  );
  const previousPath = process.env["PATH"] ?? "";
  await withEnv({ path: `${bin}${path.delimiter}${previousPath}`, clearKey: true }, async () => {
    await assert.rejects(
      () => createVault(dir).save("work", login()),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /Could not store the vault key/);
        assertNoSecrets(error, [COOKIE]);
        return true;
      },
    );
  });
  assert.deepEqual(await readdir(dir), []);
});

test("NIBBLE_KEY is used when secret-tool is installed but the secret service is unavailable.", async (t) => {
  if (process.platform !== "linux") {
    t.skip("secret-tool availability is a Linux keychain case");
    return;
  }
  const dir = await tempDir();
  const bin = await tempDir();
  const store = path.join(bin, "store.bin");
  const encoded = Buffer.from(KEY_A).toString("base64");
  await writeSecretTool(
    bin,
    `#!/bin/sh
printf 'Cannot autolaunch D-Bus without X11 $DISPLAY\\n' >&2
exit 1
`,
  );
  const previousPath = process.env["PATH"] ?? "";
  await withEnv({ path: `${bin}${path.delimiter}${previousPath}`, nibbleKey: encoded }, async () => {
    const vault = createVault(dir);
    await vault.save("work", login());
    assert.deepEqual(await vault.load("work"), login());
  });
  await assert.rejects(() => readFile(store));
  const body = await readFile(path.join(dir, "work.enc"));
  assert.equal(body.includes(COOKIE), false);
  assert.equal(body.includes(encoded), false);
});

test("an unavailable secret service without NIBBLE_KEY gives a clear error that contains no secrets.", async (t) => {
  if (process.platform !== "linux") {
    t.skip("secret-tool availability is a Linux keychain case");
    return;
  }
  const dir = await tempDir();
  const bin = await tempDir();
  await writeSecretTool(
    bin,
    `#!/bin/sh
printf 'Cannot autolaunch D-Bus without X11 $DISPLAY\\n' >&2
exit 1
`,
  );
  const previousPath = process.env["PATH"] ?? "";
  await withEnv({ path: `${bin}${path.delimiter}${previousPath}`, clearKey: true }, async () => {
    const vault = createVault(dir);
    await assert.rejects(
      () => vault.save("work", login()),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /NIBBLE_KEY|keychain|key/i);
        assertNoSecrets(error, [COOKIE, Buffer.from(KEY_A).toString("base64")]);
        return true;
      },
    );
  });
  assert.deepEqual(await readdir(dir), []);
});

test("the encrypted file is not valid JSON of the login state.", async () => {
  const dir = await tempDir();
  const vault = createVault(dir, new FakeKeyStore(KEY_A));
  await vault.save("work", login());
  const text = await readFile(path.join(dir, "work.enc"), "utf8");
  assert.throws(() => {
    JSON.parse(text);
  });
});
