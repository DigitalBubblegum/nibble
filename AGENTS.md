# Working on Nibble

These rules apply to every agent (Claude, Codex, Grok) and human contributor.

## Read first

1. `OVERVIEW.md`
2. `src/contracts.ts`
3. Your feature's spec: `.scratch/<feature>/spec.md`

Use the terms in `CONTEXT.md`. You should not need other feature specs.

## Claim a feature

One agent per feature, each with its own branch and worktree. The remote branch is the claim. The empty commit makes a second claim fail.

```bash
git fetch origin
git ls-remote --heads origin 'feat/*'     # already claimed
F=04-snapshot; ME=claude
git worktree add -b "feat/$F" "../nibble-$F" origin/main
cd "../nibble-$F"
git commit --allow-empty -m "chore: claim $F ($ME)"
git push -u origin "feat/$F"              # rejected means someone else has it: pick another
```

A feature is ready when everything in its `Needs` line is merged. A feature is done when its pull request is merged. There is no status field to update.

## Boundaries

- Edit only the files listed under **Owns** in your spec.
- `src/contracts.ts`, `package.json`, the lockfile, CI, lint config, rules in this file and all specs belong to the owner. If you need one changed, stop and open an issue titled `contract: <what and why>`. Do not work around it.
- Import other modules only through `src/contracts.ts` types and their `index.ts`. Use fakes for modules that are not merged.
- If two features need the same file, the spec is wrong. Raise it; do not negotiate in code.
- Do not refactor or review another agent's feature unless the owner asks.

## Build

- Write the failing test first. Every acceptance item in the spec maps to a named test.
- Use the smallest code that passes. Use Node built-ins before dependencies.
- TypeScript strict. No `any`, no non-null `!`, no lint disables without a reason on the same line.
- Validate anything from a page, a file, the socket or an agent before using it.
- Tests use the local fixtures. No test may reach the internet.
- Never put real personal data, cookies or credentials in fixtures, logs or commits.

## Finish

`npm run check` must pass. Open one pull request with the acceptance list, each item linked to its test. Then:

1. A different agent, which did not write the change, reviews it against the spec and this file, and posts its result on the pull request.
2. If CI passes and the review finds nothing blocking, the reviewer merges it.
3. Changes to `src/egress/`, `src/policy/`, `src/vault/`, `src/contracts.ts` or any other owner file wait for the owner, whatever the review says.

Never review or merge your own change. If you fail the same check three times, stop and report what you tried.
