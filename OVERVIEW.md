# Nibble: overview

Status: v1 is in development and not usable yet. As of 30 December 2026:

- **Built:** 00 scaffold, 02 policy, 03 reader, and the coming-soon page and waitlist from 13 site.
- **In review:** 01 egress, 04 snapshot, 06 vault, 07 recipes, 12 benchmark.
- **Not started:** 05 browser, 08 handoff, 09 engine, 10 CLI, 11 MCP, and the full site and demo from 13.

See the [open pull requests](https://github.com/DigitalBubblegum/nibble/pulls) for current progress.

Nibble is an open source translation layer between AI agents and the web. It runs the browser itself, gives the agent a small markdown description of each page, and carries out the actions the agent chooses. The agent never needs a screenshot. Successful runs are recorded and can be replayed for almost no tokens.

Nibble perceives and executes. The agent decides, including what goes in every field.

## Success measures

| Measure | Definition | Target |
|---|---|---|
| Context tokens per task (headline) | Growth of the agent's context from the first turn to the last | At least 80% below the screenshot arm |
| Applications per context window | Usable window ÷ context tokens per correctly completed application | Report; derived from the headline |
| Wall-clock time per task | Prompt sent to final answer | Lower than the screenshot arm |
| Correct completion (guard) | Every required field holds the expected value | No worse than the screenshot arm |

The 80% figure is a target, not a claim. Nothing is published until the benchmark (spec 12) has measured it. The benchmark also reports Playwright MCP and Vercel's agent-browser, which already use text snapshots. Those are the harder comparisons, and the first ones a sceptical reader will ask for. Nibble's own case rests on recipes, approval rules and measured results.

The starting point is an estimate from manual use: about 20 applications in a week's usage allowance, about 5 a day. A usage allowance is not a context window, so do not quote 20 as a per-window figure.

## Architecture

```
agent ── MCP server (11) ──┐
                           ├── daemon + engine (09) ──┬── policy + action log (02)
human ── CLI (10) ─────────┘                          ├── reader: tiers 1, 2 (03) ──┐
                                                      ├── browser: tier 3 (05) ─────┼── egress (01) ── web
                                                      │     └── snapshot (04)       │
                                                      ├── vault: logins (06)        │
                                                      ├── recipes (07)
                                                      └── handoff: alarm (08)
```

A page opened for reading uses the first tier that works:

1. **Agent-friendly source.** Markdown the site serves for that URL.
2. **Plain HTTP.** Fetch the HTML and extract the content.
3. **Chromium.** Render the page.

A page opened for acting goes straight to Chromium.

## Decisions

| Decision | Reason |
|---|---|
| Nibble owns a headless Chromium | Replay needs Nibble to execute steps, and it avoids depending on each agent's browser |
| Read the live DOM, never predict from JavaScript source | Bundled code and options loaded by API make static analysis unreliable |
| Compact markdown with numbered elements, then diffs | Forms change as they are filled, and resending the page wastes tokens |
| `act` takes a list of actions | One call can fill a whole form, so there are fewer turns |
| CLI and MCP are thin clients of one local daemon | A browser must outlive one CLI command, and a human must be able to approve a session an MCP client opened |
| All traffic goes through one egress guard | Redirects and DNS tricks bypass checks made on the URL alone |
| Recipes hold parameter names, never typed values | Values are personal data |
| Three approval levels in `security.json`: `everything`, `final`, `yolo` | The owner picks the trade between speed and control; `final` is the default |
| A broken recipe stops and reports | Simple and honest for v1 |
| Handoff reopens the page in a visible window and refills it from memory | A headless Chromium cannot become visible while running |
| Apache-2.0 licence | Permissive, with a patent grant |
| TypeScript strict, Playwright, MCP SDK, Node 24 | Matches the ecosystem; Node 20 is past end of life |

## Not in v1

Multi-user hosting, stealth or bot-detection evasion, CAPTCHA solving, attaching to an existing browser, Windows.

**Backlog:** self-healing recipes, phone push alerts, attach mode, saved passwords filled by reference, Windows, hosted sessions, team policies.

## Security position

- Page text is untrusted. Nibble drops hidden text and labels page content as untrusted. This reduces prompt injection; it does not prevent it. The policy layer is the real control.
- Agents get no approve tool, and human commands require an interactive terminal. An agent with unrestricted shell access running as the same user could still defeat this. The README must say so.
- Saved logins, typed values and upload contents never appear in results, logs or recipes. The one exception is current field values in a snapshot, with password values always masked.

## Build order

`src/contracts.ts` comes first, so modules can be built in parallel against fakes.

| Wave | Specs | Needs |
|---|---|---|
| 0 | 00 scaffold | Contracts approved |
| 1 | 01 egress, 02 policy, 03 reader, 04 snapshot, 06 vault, 07 recipes, 12 benchmark | 00 |
| 2 | 05 browser | 01, 04 |
| 3 | 08 handoff | 05, 07 |
| 4 | 09 engine | 01 to 08 |
| 5 | 10 CLI, 11 MCP | 09 |
| 6 | 13 site and demo | 11, 12 |

The benchmark is in wave 1 on purpose. Its baseline arms do not need Nibble, and they show how large the opportunity is before most of the code is written.

## Before publishing live-site results

Live forms are run by hand, as dry runs only. Check each platform's terms before publishing results from it.
