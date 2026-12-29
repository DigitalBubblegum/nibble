# Benchmark harness

CI never calls a model. Real runs spend the owner's allowance.

```bash
node bench/run.ts --arm playwright-mcp
node bench/make-report.ts --in runs.json --json report.json --md report.md
```

The run command prints how many runs it plans and asks before starting. Pass `--yes` only after you have checked that count.

Arms: `screenshots`, `playwright-mcp`, `agent-browser`. `nibble` and `nibble-replay` are config entries for after 11-mcp is merged.

A baseline report is not included. That gate is the owner's decision and needs real runs.
