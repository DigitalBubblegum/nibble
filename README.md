# Nibble

Lets AI agents browse the web with compact text snapshots, approval rules and replayable recipes, instead of screenshots.

**Status: early development. Nothing is usable yet.**

- [Overview](OVERVIEW.md): goals, architecture, security position and build order
- [Module contracts](src/contracts.ts)
- [Rules for contributors and agents](AGENTS.md)

## Develop

Requires Node 24.

```bash
npm ci
npx playwright install chromium
npm run check
```

Licensed under [Apache-2.0](LICENSE).
