# 05 Browser

**Needs:** 01, 04
**Owns:** `src/browser/`
**Implements:** `StartBrowser`, `BrowserPool`, `BrowserSession`

## Goal

Own Chromium, and turn one action into one reliable change on the page.

## Behaviour

- One headless Chromium process with an isolated context per session. Visible sessions use a second process, started on demand.
- Send all traffic through `egress.proxyUrl`, including loopback, which Chromium skips by default. Disable WebRTC paths that avoid the proxy. Block service workers and downloads.
- Block images, fonts and media in headless sessions. Do not block them in visible ones, because CAPTCHAs need them.
- Call `checkUrl` for every document load in every frame. Playwright does not intercept redirected requests again, so also check the final URL. If it is not allowed, leave the page and return an error before any content is captured.
- Follow a popup or new tab as the session's current page. Dismiss dialogs and report their text in `messages`.
- After each action, wait until the DOM and relevant requests are quiet for 200 ms, up to 5 seconds, then capture.
- `select` works on native selects and on custom comboboxes: open, type to filter, choose the exact match. If there is no exact match, fail and list the closest options. Never guess.
- After `fill`, `select`, `check` and `upload`, read the value back. If the page rejected or changed it, report that.
- An unknown or removed ref fails with a message telling the agent to look again.
- Do not disguise the browser. Stealth is out of scope.

## Must not

Decide policy for actions, retry irreversible clicks, or write login state to disk.

## Acceptance

- Every action kind works on `simple-form`, `job-form` and `framed-form`.
- Fields revealed by the country choice and options loaded from the API appear in the returned state.
- Two sessions do not share cookies.
- A redirect to a disallowed document returns an error and no page content.
- Chromium cannot reach a non-exempt loopback server by page, fetch, image or WebSocket.
- An ambiguous option fails and lists candidates.
- Closing the pool leaves no Chromium process.
