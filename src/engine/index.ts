import { homedir } from "node:os";
import { join } from "node:path";
import type { BrowserPool, BrowserSession, Egress, Handoff, LoginState, Policy } from "../contracts.ts";
import { startBrowser } from "../browser/index.ts";
import { startEgress } from "../egress/index.ts";
import { createHandoff } from "../handoff/index.ts";
import { createActionLog, loadPolicy } from "../policy/index.ts";
import { read } from "../reader/index.ts";
import { createRecipes } from "../recipes/index.ts";
import { render, renderDiff } from "../snapshot/index.ts";
import { createVault } from "../vault/index.ts";
import { Engine, type EngineDeps, type EngineOptions } from "./engine.ts";

export { Engine, EngineError, type EngineDeps, type EngineOptions } from "./engine.ts";

export interface EnginePaths {
  securityFile: string;
  logFile: string;
  recipes: string;
  profiles: string;
}

/** The locations the specs give, under the user's home directory. */
export function defaultPaths(home = homedir()): EnginePaths {
  return {
    securityFile: join(home, ".config", "nibble", "security.json"),
    logFile: join(home, ".local", "state", "nibble", "actions.jsonl"),
    recipes: join(home, ".local", "share", "nibble", "recipes"),
    profiles: join(home, ".local", "share", "nibble", "profiles"),
  };
}

/**
 * Builds the engine from the real modules. Nothing starts until it is needed: the rules load
 * on first use, and the egress proxy and Chromium start with the first page.
 */
export function createEngine(
  options: EngineOptions & {
    paths?: Partial<EnginePaths>;
    /** Replaces the alarm, for tests. Detection and take-over stay real. */
    alert?: Handoff["alert"];
  } = {},
): Engine {
  const paths = { ...defaultPaths(), ...options.paths };
  let policy: Promise<Policy> | undefined;
  let egress: Promise<Egress> | undefined;
  let pool: Promise<BrowserPool> | undefined;

  const getPolicy = (): Promise<Policy> => {
    policy ??= loadPolicy(paths.securityFile).catch((error: unknown) => {
      policy = undefined;
      throw error;
    });
    return policy;
  };
  const getEgress = (): Promise<Egress> => {
    egress ??= getPolicy()
      .then((loaded) => startEgress(loaded.rules))
      .catch((error: unknown) => {
        egress = undefined;
        throw error;
      });
    return egress;
  };
  const getPool = (): Promise<BrowserPool> => {
    pool ??= Promise.all([getEgress(), getPolicy()])
      .then(([started, loaded]) => startBrowser(started, (url) => loaded.checkUrl(url)))
      .catch((error: unknown) => {
        pool = undefined;
        throw error;
      });
    return pool;
  };

  // Chromium starts only when a page opens, not when the handoff module is built.
  const browser: BrowserPool = {
    open: async (input: { url: string; visible?: boolean; login?: LoginState }): Promise<BrowserSession> =>
      (await getPool()).open(input),
    close: async () => {
      if (pool) await (await pool).close();
    },
  };
  const recipes = createRecipes(paths.recipes);
  const deps: EngineDeps = {
    policy: getPolicy,
    log: createActionLog(paths.logFile),
    egress: getEgress,
    read,
    browser,
    handoff: withAlert(createHandoff(browser, recipes), options.alert),
    vault: createVault(paths.profiles),
    recipes,
    render,
    renderDiff,
    close: async () => {
      const [startedPool, startedEgress] = [pool, egress];
      pool = undefined;
      egress = undefined;
      // The browser goes first, because it sends its traffic through the proxy.
      if (startedPool)
        await startedPool.then(
          (item) => item.close(),
          () => undefined,
        );
      if (startedEgress)
        await startedEgress.then(
          (item) => item.close(),
          () => undefined,
        );
    },
  };
  return new Engine(deps, options);
}

function withAlert(handoff: Handoff, alert: Handoff["alert"] | undefined): Handoff {
  if (alert === undefined) return handoff;
  return {
    detect: (session) => handoff.detect(session),
    alert,
    takeOver: (session, steps) => handoff.takeOver(session, steps),
  };
}
