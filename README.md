<a href="https://digitalbubblegum.github.io/nibble/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="site/logo-dark.svg" />
    <img src="site/logo.svg" alt="Nibble logo: a mouse nibbling a page" width="96" height="96" />
  </picture>
</a>

# Nibble

Nibble runs a browser for your AI agent, hands it each page as a short text description instead of a screenshot, and carries out the clicks and typing the agent asks for. Successful runs can be saved as recipes and replayed.

**Status: early and unreleased.** You can build it from source and connect it to an AI app over MCP. Nibble's own token savings have not been measured yet. Site: https://digitalbubblegum.github.io/nibble/

## Results so far

The [benchmark](bench/README.md) runs Claude Code against local practice pages and grades every submitted field. Context tokens are how much the agent's context grew from its first turn to its last; fixed overhead is in the [full report](bench/report.md).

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

The screenshots arm presses one key per call, so typing costs it more than a computer-use tool that types whole words. agent-browser has not been measured yet: a first try failed because it was not installed, and those runs were left out of the report. Nibble's columns fill in after its first measured runs.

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

The [setup guide](docs/setup.md) covers other AI apps and how to make your agent prefer Nibble. Other apps that run local MCP servers take the command `node` with the arguments `/absolute/path/to/nibble/dist/cli/index.js mcp`. On Linux, if Chromium is missing system libraries, use `npx playwright install --with-deps chromium` (it uses sudo).

## Approvals and rules

The owner sets how much an agent may do in `~/.config/nibble/security.json`:

- `everything` asks before every step.
- `final` (the default) works freely, then asks before it submits.
- `yolo` submits without asking.

Filling in password fields is always refused. File uploads are refused until you list the folders they may come from in `uploadRoots`. The file also takes allowed and denied domains and a dry-run switch. Approving, taking over at a CAPTCHA and saving logins are owner commands in the command line, which is still in review, so for now a form at the default level stops before it submits.

## Security limits

- Nibble decides what counts as submitting from a control's label and type, in English for v1. A misleading or untranslated label can defeat it, so `final` may not stop before every submit. `dryRun` uses the same labels, so it doesn't close this gap. On sites you don't trust, use `everything`, which asks before every step.
- Page text is untrusted. Nibble drops hidden text and labels page content as untrusted. This reduces prompt injection; it does not prevent it. The approval rules are the real control.
- Agents get no approve tool. The owner commands, in the command line that is still in review, are specified to refuse to run without an interactive terminal. An agent with unrestricted shell access running as the same user could still defeat this.
- Saved logins, typed values and upload contents never appear in results, logs or recipes. The one exception is current field values in a snapshot, with password values always masked.
- Not in v1: Windows, CAPTCHA solving, bot-detection evasion, attaching to an existing browser.

## Develop

- [Overview](OVERVIEW.md): goals, architecture, security position and build order
- [Module contracts](src/contracts.ts)
- [Rules for contributors and agents](AGENTS.md)

```bash
npm ci
npx playwright install chromium
npm run check
```

The site's figures come from `bench/report.json`: run `node site/build.js` after the report changes, and `node --test site/*.test.js` to check the site.

Licensed under [Apache-2.0](LICENSE).
