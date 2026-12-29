# 07 Recipes

**Needs:** 00. Tests use fake pages; 05 is not required.
**Owns:** `src/recipes/`
**Implements:** `Recipes`

## Goal

Record a successful run automatically and repeat it with new values, without the agent reading the page again.

## Recording

- Store recipes as readable JSON in `~/.local/share/nibble/recipes/<name>.json`. Names follow the vault's rule. If a name exists, add a number; never overwrite.
- Replace every value with a parameter named after the field's label, such as `first_name`. Add a number to duplicates. This includes choices, checkboxes and upload paths.
- If a field was set more than once, keep only the last action, provided no click or navigation came between.
- Remove query strings from URLs unless the page needs them to load. In that case fail the save and explain, because the query may hold a token.

## Replay

- Check parameters first. Missing or unknown names fail before anything runs, and the error lists what is expected.
- `startUrl` may be replaced only by a URL on the same host.
- Find each target by exact element key. If there are no matches or several, stop. Do not use a similar element.
- Pass every step to `run`, so policy and approval apply exactly as in a live run.
- On failure, stop and report the step number, the target and the reason. Do not repair the recipe. Self-healing is on the backlog.

## Known limit

A recipe works on forms with the same fields. Two employers using the same platform often ask different questions, so one recipe will not cover both completely. Do not claim otherwise.

## Acceptance

- After recording with unique marker values, no marker appears in the file.
- Replay with new values sends the expected actions in order.
- A renamed, missing or duplicated target stops at the right step, and no later step runs.
- Bad parameters fail before the first step.
- A different host is refused.
- An error thrown by `run` stops the replay and is reported.
- A malformed recipe file is refused.
