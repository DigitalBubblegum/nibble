import { chromium, type Browser } from "playwright";
import type { BrowserPool, BrowserSession, Egress, LoginState, Policy } from "../contracts.ts";
import { contextOptions, launchOptions } from "./launch.ts";
import { Session } from "./session.ts";

export class Pool implements BrowserPool {
  readonly #proxyUrl: string;
  readonly #checkUrl: Policy["checkUrl"];
  readonly #headless: Browser;
  readonly #sessions = new Set<Session>();
  #visible: Promise<Browser> | undefined;
  #closed = false;

  private constructor(proxyUrl: string, checkUrl: Policy["checkUrl"], headless: Browser) {
    this.#proxyUrl = proxyUrl;
    this.#checkUrl = checkUrl;
    this.#headless = headless;
  }

  static async start(egress: Egress, checkUrl: Policy["checkUrl"]): Promise<Pool> {
    const headless = await chromium.launch(launchOptions(egress.proxyUrl, false));
    return new Pool(egress.proxyUrl, checkUrl, headless);
  }

  async open(options: { url: string; visible?: boolean; login?: LoginState }): Promise<BrowserSession> {
    if (this.#closed) throw new Error("The browser is closed. Start it again.");
    const { url, visible, login } = options as { url: unknown; visible?: unknown; login?: unknown };
    if (typeof url !== "string") throw new Error("Pass the URL to open.");
    if (visible !== undefined && typeof visible !== "boolean")
      throw new Error("visible must be true or false.");
    if (login !== undefined && (typeof login !== "object" || login === null)) {
      throw new Error("This saved login is not valid. Save the login again.");
    }
    const shown = visible === true;
    const settings = contextOptions(login as LoginState | undefined);
    const browser = shown ? await this.#visibleBrowser() : this.#headless;
    const context = await browser.newContext(settings);
    const holder: { session?: Session } = {};
    try {
      const session = await Session.open(context, this.#checkUrl, shown, url, () => {
        if (holder.session) this.#sessions.delete(holder.session);
      });
      holder.session = session;
      this.#sessions.add(session);
      return session;
    } catch (error) {
      await context.close().catch(() => undefined);
      throw error instanceof Error ? error : new Error("Could not open the page. Try again.");
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    await Promise.allSettled([...this.#sessions].map((session) => session.close()));
    const browsers: Promise<Browser>[] = [Promise.resolve(this.#headless)];
    if (this.#visible) browsers.push(this.#visible);
    await Promise.allSettled(browsers.map(async (browser) => (await browser).close()));
  }

  /** The visible process starts on first use. */
  #visibleBrowser(): Promise<Browser> {
    this.#visible ??= chromium.launch(launchOptions(this.#proxyUrl, true)).catch(() => {
      this.#visible = undefined;
      throw new Error("Could not start a visible browser. Check that a display is available.");
    });
    return this.#visible;
  }
}
