# Benchmark harness

CI never calls a model. Real runs spend the owner's allowance.

```bash
node bench/run.ts --arm playwright-mcp --max-budget-usd 2
node bench/make-report.ts --in bench/results/screenshots-….json --in bench/results/playwright-mcp-….json \
  --in bench/results/agent-browser-….json --json bench/report.json --md bench/report.md
```

The run command prints how many runs it plans and asks before starting. Pass `--yes` only after you have checked that count. `--max-budget-usd` stops any single run that would cost more than that amount.

Each run command saves a runs file in `bench/results/` (or `--out`), with the requested model, the model Claude Code reported, the tool versions and one record per run. The raw stream of every run is kept in a `.raw` folder beside it. The raw files stay on your machine and are the saved copy: `bench/.gitignore` keeps the `.raw` folders out of git, because Claude Code's first stream line lists local settings such as installed skills and plugins. The runs files and the report may be committed.

A run that crashes, exits with an error or stops without a result is recorded as failed or incomplete with its reason. Those runs are listed in the report and counted in total usage and cost, but never in the token medians, and a Nibble arm with any failed run cannot meet the 80% target.

Arms: `screenshots`, `playwright-mcp` (both use `@playwright/mcp` pinned in `arms.ts`; the screenshots arm passes `--snapshot-mode none` so its tools return no page text) and `agent-browser` (install it first; its version is recorded). `nibble` and `nibble-replay` are set up in `arms.ts` to use `nibble mcp`, but are still marked unavailable there, so the run command refuses them and they have not been run yet.

The screenshots arm has Playwright MCP's screenshot and coordinate tools only. It has no tool that types a whole string, so it types one key per call, which makes it cost more than a computer-use tool with a type action would. Keep that in mind when reading the saving against it.

Runs use the shared test fixture pages from `test/support/fixture-server.ts`, plus ten `job-form/N` variants for the volume task. They start in an empty temporary folder with `--permission-mode dontAsk`, the arm's allowed tools only and `--setting-sources project`, so your user settings and hooks are not loaded. Each run folder also gets a small `resume.pdf` for the form tasks, and is deleted afterwards. Run them only against these local pages.

## Baseline report

`bench/report.md` and `bench/report.json` hold the first baseline, made on 2026-12-30 with `claude-sonnet-5-6`, from the two runs files in `bench/results/`. It covers the `screenshots` and `playwright-mcp` arms only: 60 kept runs, 30 per arm, at a total cost of $7.8695. `playwright-mcp` succeeded in 30 of 30 runs and `screenshots` in 27 of 30, with its three misses on the volume task. The 80% target was not evaluated, because no Nibble arm has been run yet. New baselines need real runs on a machine with a browser.
