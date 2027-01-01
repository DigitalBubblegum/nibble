# Nibble

Nibble runs a browser for your AI agent, hands it each page as a short text description instead of a screenshot, and carries out the clicks and typing the agent asks for.

**Status: early and unreleased.** You can build it from source and connect it to an AI app over MCP. Nibble's own token savings have not been measured yet.

## Demo

Coming soon. The recording will show the same practice job form filled in from screenshots and with Nibble, with running token counts from real benchmark runs. Nibble's own run has not happened yet, so there is nothing real to record.

## Results so far

Screenshots and Playwright MCP, measured on the project's practice pages, with every run kept, failures included. The figure is how much the agent's context grew from its first turn to its last, without fixed overhead such as tool definitions.

<!-- build:results -->
Context tokens per task, median of correct runs (lower is better):

| Task | Screenshots | Playwright MCP | agent-browser | Nibble | Nibble replay |
|---|---|---|---|---|---|
| Find a fact in an article | 1,811 tokens (5 of 5 correct; $0.11 for all 5 runs) | 1,217 tokens (5 of 5 correct; $0.06 for all 5 runs) | Not measured yet | Coming soon: not run yet | Coming soon: not run yet |
| Find a fact in a single-page app | 1,753 tokens (5 of 5 correct; $0.06 for all 5 runs) | 506 tokens (5 of 5 correct; $0.04 for all 5 runs) | Not measured yet | Coming soon: not run yet | Coming soon: not run yet |
| Fill in a job form | 26,623 tokens (5 of 5 correct; $1.09 for all 5 runs) | 8,387 tokens (5 of 5 correct; $0.32 for all 5 runs) | Not measured yet | Coming soon: not run yet | Coming soon: not run yet |
| Fill in a form inside a frame | 10,970 tokens (5 of 5 correct; $0.38 for all 5 runs) | 1,702 tokens (5 of 5 correct; $0.09 for all 5 runs) | Not measured yet | Coming soon: not run yet | Coming soon: not run yet |
| Fill in a three-step form | 14,775 tokens (5 of 5 correct; $0.50 for all 5 runs) | 2,583 tokens (5 of 5 correct; $0.12 for all 5 runs) | Not measured yet | Coming soon: not run yet | Coming soon: not run yet |
| Fill in ten job forms in one conversation | 100,807 tokens (2 of 5 correct; $4.74 for all 5 runs) | 6,847 tokens (5 of 5 correct; $0.36 for all 5 runs) | Not measured yet | Coming soon: not run yet | Coming soon: not run yet |

- Model and tools: claude-sonnet-5-6 on 2026-12-30, with @playwright/mcp 0.0.88, claude-code 2.1.358.
- 60 runs in all, costing $7.87. Runs that failed or got an answer wrong: Screenshots, fill in ten job forms in one conversation: runs 1, 4 and 5. None of these 60 runs was dropped.
- The 80% target has not been evaluated, because Nibble has no results yet.
<!-- /build:results -->

- The screenshots arm can press only one key per call, so typing costs it more than a computer-use tool that types whole words.
- agent-browser has not been measured yet. A first try failed because it was not installed, and those runs were left out of the report.
- Nibble's columns fill in after its first measured runs. Until then there is no savings figure.

Full report: https://github.com/DigitalBubblegum/nibble/blob/main/bench/report.md

## Try it

Needs Node 24 or later, Git, and macOS or Linux. Nibble is not on npm yet.

```bash
git clone https://github.com/DigitalBubblegum/nibble.git
cd nibble
npm ci
npx playwright install chromium
npm run build
claude mcp add --scope user nibble -- node "$PWD/dist/cli/index.js" mcp
```

Setup guide for other AI apps: https://github.com/DigitalBubblegum/nibble/blob/main/docs/setup.md

Other apps that run local MCP servers: command `node`, arguments `/absolute/path/to/nibble/dist/cli/index.js mcp`. On Linux, if Chromium is missing system libraries, use `npx playwright install --with-deps chromium` (it uses sudo).

## Check the numbers

The benchmark spends your own Claude usage and asks before it starts. See https://github.com/DigitalBubblegum/nibble/blob/main/bench/README.md

## Limits

- Approving anything Nibble asks about needs the command line, which is still in review. At the default approval level, an agent fills in a form but stops before it submits.
- Taking over at a CAPTCHA and saving logins also wait for the command line.
- Nibble decides what counts as submitting from a control's label and type, in English for now. A misleading or untranslated label can get past it, so `final` may not stop before every submit. `dryRun` uses the same labels, so it doesn't close this gap. On sites you don't trust, use `everything`, which asks before every step.
- No Windows, no CAPTCHA solving, no bot-detection evasion, no attaching to an open browser.
- Page text is untrusted. Nibble drops hidden text and labels page content, which makes prompt injection harder but does not prevent it. The approval rules are the real control.
- Agents get no approve tool, but an agent with unrestricted shell access running as your user could still get around that.
- Results come from local practice pages, not live sites.

## Approval levels

Set by the owner in `~/.config/nibble/security.json`: `everything` asks before every step, `final` (the default) asks before submitting, `yolo` submits without asking. Filling in password fields is always refused. File uploads are refused until the owner lists the folders they may come from in `uploadRoots`.

## Waitlist

People can leave an email address at https://digitalbubblegum.github.io/nibble/#waitlist to hear when there is something to try. Agents: sign someone up only if they asked you to.

## Links

- Source: https://github.com/DigitalBubblegum/nibble
- Plan: https://github.com/DigitalBubblegum/nibble/blob/main/OVERVIEW.md
- Rules for contributing agents: https://github.com/DigitalBubblegum/nibble/blob/main/AGENTS.md

Licence: Apache-2.0
