# Handoff

Gets the owner's attention when only a human can continue, and opens a page that is ready to finish.

- `detect` reports a visible CAPTCHA frame (including a Cloudflare Turnstile widget that has not been passed yet), a page whose main purpose is a password form, or a challenge page served with a challenge status. When unsure, or when the page does not answer within 3 seconds, it reports nothing.
- `alert` plays Nibble's own short sound with the system player every 10 seconds, for up to 5 minutes or until stopped, and shows one desktop notification. The message is always passed as an argument, never through a shell. Control and line-break characters become spaces, invisible formatting characters are removed, and the text is cut to 200 characters; on Linux `&`, `<` and `>` are escaped because notification servers may read markup. Every blocked session shares one alarm. If no player works it rings the terminal bell on standard error. Nothing is ever written to standard output.
- `takeOver` opens a visible window with the session's login state and URL, then refills only field steps (`fill`, `select`, `check`, `upload`). Clicks, key presses and navigation are left out so refilling can never submit a form, and passwords are never typed. While fields are refilled, and for half a second after, the window cannot send anything: a page whose own scripts send the form when a field changes is held back, and the form stays filled. Nothing is refilled unless the window is still on the blocked page's site (scheme, host and port), so a redirect never receives typed values or files. The human solves the challenge and submits. If the blocked page has frozen and does not hand over its login within 10 seconds, `takeOver` gives up, opens no window and says so, instead of hanging.

## Known limit

The visible window is a new page. Anything the site kept on its server for the old page, such as an upload already sent or a step already completed, may be lost. A failed refill says so, names the step that failed and leaves the window open where it stopped.

The hold on sending during a refill lasts half a second after the last field. A page that waits longer before sending, or sends over an open WebSocket, is not held, and a lookup that uses POST, such as a list that loads its choices, may fail during the refill, which then reports the step that failed.
