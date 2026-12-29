# 12 Benchmark

**Needs:** 00 for the harness and baseline arms. Adding the Nibble arm needs only a config entry once 11 is merged.
**Owns:** `bench/`

## Goal

Show whether Nibble saves tokens, in a way a sceptic can repeat.

## Design

An arm is a config entry: an MCP server command or a command-line tool, allowed tools and a short prompt addition. The harness runs the same task, model and settings for every arm.

1. **Screenshots:** a browser tool set limited to screenshots and coordinate input.
2. **Playwright MCP:** its default text snapshots.
3. **agent-browser:** Vercel's command-line browser, with its default text snapshots.
4. **Nibble:** a first run.
5. **Nibble replay:** the same form with a saved recipe.

Run Claude Code without interaction, loading only the arm's MCP server, and read token usage per turn from its streamed JSON. Check the current flags for both tools before building. Claude in Chrome, the owner's actual pain point, needs a signed-in browser, so record it by hand and label it separately.

## Tasks

- Read: find a fact in `article` and in `spa`.
- Form: complete `job-form`, `framed-form` and `multi-step` for an invented applicant.
- Volume: complete ten generated variants of `job-form` in one conversation.

Submissions to the local fixture server are allowed and used for grading. Live forms are run by hand with `dryRun`, and are never submitted.

## Measures

- **Context tokens:** total input on the last turn, including cached input, minus the first turn, plus the last output. This excludes fixed prompt overhead, so report that separately; tool definitions cost tokens too.
- **Total usage:** input, cache writes, cache reads and output, summed over all turns. Also report cost if the tool gives it.
- Time, turns and correctness. Grade the recorded submission field by field against the expected values.

Run each combination at least 5 times. Report the median and range. Include failures, and never drop a run without listing it. Save the model, tool versions, date and raw results for every report.

## Continuous checks

CI does not call a model. It checks the size of fixture snapshots against the limits in spec 04, once that is merged.

## Acceptance

- Grading and token arithmetic are tested with recorded output, including failed and incomplete runs.
- One command runs an arm, and one command creates the report as JSON and markdown.
- The harness prints the number of runs planned and asks before starting, because runs use the owner's allowance.
- A baseline report for arms 1 to 3 is committed before 05 is started.
- The report states whether the 80% target was met, whichever way it goes.
