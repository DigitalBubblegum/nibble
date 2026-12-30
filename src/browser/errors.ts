/** An error written by this module: safe to show the agent and says what to do next. */
export class BrowserError extends Error {}

/** Replaces any other error, which can quote selectors, values or page text. */
export function translate(error: unknown, fallback: string): BrowserError {
  return error instanceof BrowserError ? error : new BrowserError(fallback);
}
