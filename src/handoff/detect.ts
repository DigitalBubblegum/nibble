import type { Frame, Page } from "playwright";
import type { BlockKind } from "../contracts.ts";

/** Cloudflare Turnstile's widget frame. Its page-level scripts on other hosts are not challenges. */
function isTurnstile(url: URL): boolean {
  return hostIs(url, "challenges.cloudflare.com") && url.pathname.includes("/turnstile/");
}

/**
 * Frames that only show a challenge to a person. An invisible reCAPTCHA anchor is left out:
 * it runs in the background and challenges nobody until it opens a bframe.
 */
const CAPTCHA_FRAMES: ((url: URL) => boolean)[] = [
  (url) => /\/recaptcha\/(api2|enterprise)\/bframe$/.test(url.pathname),
  (url) =>
    /\/recaptcha\/(api2|enterprise)\/anchor$/.test(url.pathname) &&
    url.searchParams.get("size") !== "invisible",
  (url) => hostIs(url, "hcaptcha.com") && !url.hash.includes("invisible"),
  (url) => hostIs(url, "arkoselabs.com") || hostIs(url, "funcaptcha.com"),
  (url) => hostIs(url, "captcha-delivery.com"),
  (url) => hostIs(url, "geetest.com"),
  isTurnstile,
];

/** Wording that challenge and bot-wall pages put in their title or heading. */
const WALL_WORDS = [
  "just a moment",
  "checking your browser",
  "checking if the site connection is secure",
  "verify you are human",
  "verifying you are human",
  "are you a robot",
  "are you human",
  "attention required",
  "pardon our interruption",
  "access denied",
  "unusual traffic",
];

/** Statuses that a challenge or wall is served with. */
const WALL_STATUSES = new Set([401, 403, 429, 503]);

/** A captcha frame smaller than this is a badge or a hidden helper, not a challenge. */
const MIN_FRAME_PX = 30;

/** A page that never gives control back must not stall the engine: after this, report no block. */
export const DETECT_MS = 3_000;

/** Resolves to `fallback` after `ms`. A late rejection of `promise` is swallowed. */
function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      resolve(fallback);
    }, ms);
  });
  const settled = promise.catch(() => fallback);
  return Promise.race([settled, late]).finally(() => {
    clearTimeout(timer);
  });
}

function hostIs(url: URL, domain: string): boolean {
  return url.hostname === domain || url.hostname.endsWith(`.${domain}`);
}

/** The address of a captcha frame, or null when the frame is anything else. */
function captchaUrl(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return CAPTCHA_FRAMES.some((matches) => matches(url)) ? url : null;
}

/**
 * A Turnstile widget stays on the page once passed, often without the person doing anything.
 * It counts as passed when every Turnstile answer field on the page that holds it has a value.
 */
async function turnstilePassed(frame: Frame): Promise<boolean> {
  const parent = frame.parentFrame();
  if (parent === null) return false;
  try {
    const passed: unknown = await parent.evaluate(() => {
      const answers = [...document.querySelectorAll('input[name="cf-turnstile-response"]')];
      // With no answer field to read, it cannot be told apart from a passed one: report nothing.
      return answers.every((answer) => answer instanceof HTMLInputElement && answer.value.length > 0);
    });
    return passed === true;
  } catch {
    return false;
  }
}

async function shownChallengeFrame(frame: Frame): Promise<boolean> {
  const url = captchaUrl(frame.url());
  if (url === null) return false;
  try {
    const element = await frame.frameElement();
    if (!(await element.isVisible())) return false;
    const box = await element.boundingBox();
    if (box === null || box.width < MIN_FRAME_PX || box.height < MIN_FRAME_PX) return false;
    return !(isTurnstile(url) && (await turnstilePassed(frame)));
  } catch {
    return false;
  }
}

interface PageFacts {
  status: number;
  heading: string;
  challengeMarker: boolean;
  login: boolean;
}

/** Runs in the page. Everything it returns is checked again before use. */
function readFacts(): PageFacts {
  const shown = (element: Element): boolean =>
    element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    element.getClientRects().length > 0;

  const [navigation] = performance.getEntriesByType("navigation");
  const status =
    navigation !== undefined &&
    "responseStatus" in navigation &&
    typeof navigation.responseStatus === "number"
      ? navigation.responseStatus
      : 0;

  const headings = [...document.querySelectorAll("h1, h2")].filter(shown).slice(0, 3);
  const heading = [document.title, ...headings.map((element) => element.textContent)].join(" ");

  // Only elements of a challenge page itself, not the detection script many normal pages load.
  const challengeMarker =
    document.querySelector("#challenge-form, #challenge-stage, #cf-challenge-running") !== null;

  const fieldSelector =
    'input:not([type="hidden"], [type="submit"], [type="button"], [type="reset"], [type="image"], [type="checkbox"], [type="radio"]), select, textarea';
  const allFields = [...document.querySelectorAll(fieldSelector)].filter(shown);
  const passwords = [...document.querySelectorAll('input[type="password"]')].filter(
    (element) => shown(element) && element.getAttribute("autocomplete") !== "new-password",
  );
  let login = false;
  if (passwords.length === 1 && allFields.length <= 3) {
    const [password] = passwords;
    const scope = password?.closest("form") ?? document.body;
    const fields = [...scope.querySelectorAll(fieldSelector)].filter(shown);
    const onlyInputs = fields.every((element) => element.tagName === "INPUT");
    // Little else on the page: its main purpose is the password form.
    const text = document.body.innerText.length;
    login = onlyInputs && fields.length <= 3 && text < 2_000;
  }
  return { status, heading, challengeMarker, login };
}

function validFacts(value: unknown): PageFacts | null {
  if (typeof value !== "object" || value === null) return null;
  const facts = value as Record<string, unknown>;
  if (
    typeof facts.status !== "number" ||
    typeof facts.heading !== "string" ||
    typeof facts.challengeMarker !== "boolean" ||
    typeof facts.login !== "boolean"
  ) {
    return null;
  }
  return {
    status: facts.status,
    heading: facts.heading.slice(0, 2_000),
    challengeMarker: facts.challengeMarker,
    login: facts.login,
  };
}

/**
 * Reports only what a person would see blocking them. When unsure it returns null:
 * a missed block costs little, because the agent still sees the page.
 */
export function detectBlock(page: Page, ms = DETECT_MS): Promise<BlockKind | null> {
  return withTimeout(detectNow(page), ms, null);
}

async function detectNow(page: Page): Promise<BlockKind | null> {
  const frames = page.frames().filter((frame) => frame !== page.mainFrame());
  for (const frame of frames) {
    if (await shownChallengeFrame(frame)) return "captcha";
  }

  const facts = validFacts(await page.evaluate(readFacts));
  if (facts === null) return null;

  const heading = facts.heading.toLowerCase().replace(/\s+/g, " ");
  const wallWords = WALL_WORDS.some((words) => heading.includes(words));
  if (wallWords && (WALL_STATUSES.has(facts.status) || facts.challengeMarker)) return "bot-wall";
  if (facts.login) return "login";
  return null;
}
