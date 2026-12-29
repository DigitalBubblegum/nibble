# 08 Handoff and alarm

**Needs:** 05, 07
**Owns:** `src/handoff/`
**Implements:** `Handoff`

## Goal

When only a human can continue, get their attention quickly and give them a page that is ready to finish.

## Detect

Report `captcha`, `login` or `bot-wall`, based on visible evidence: known CAPTCHA frames, a page whose main purpose is a password form, or a challenge page or status. An invisible CAPTCHA script that is not challenging the user is not a block. Prefer missing a block to a false alarm; the agent can still see the page.

## Alert

- Play a loud sound with the system player (`afplay`, `paplay`, `pw-play` or `aplay`), and repeat it every 10 seconds until stopped or for 5 minutes. Show a desktop notification with `osascript` or `notify-send`.
- Ship one short sound made for this project. Do not change the system volume.
- Pass messages as arguments, never through a shell. Site names are untrusted text.
- If no player works, ring the terminal bell on standard error. Never write to standard output, which carries MCP messages.
- Several blocked sessions share one alarm.

## Take over

- Open a visible window with the same login state and URL, then call `refill` with the steps held in memory.
- Leave out irreversible steps, so refilling can never submit a form.
- If refilling fails, leave the window open where it stopped and say which step failed.
- The human solves the challenge and may submit. Nibble never attempts to solve it.

Server-side state may not survive reopening. That is a known limit; report it, do not hide it.

## Acceptance

- Each `blocked-*` fixture is detected, and no other fixture triggers detection.
- The alarm repeats, stops when told and stops after its limit, tested with a fake player and clock.
- A message containing shell characters is passed through unchanged and runs nothing.
- Taking over `job-form` restores every field and makes no submission.
- Nothing is written to standard output.
