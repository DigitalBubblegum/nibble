# 00 Scaffold

**Needs:** approved `src/contracts.ts`. The licence is Apache-2.0.
**Owns:** everything at the repo root, `.github/`, `test/fixtures/`, `test/support/`. This is the only feature that may edit shared files, and it runs alone.

## Goal

An empty repo where any agent can claim a feature, run one command and know whether its work is acceptable.

## Behaviour

- One npm package, ESM, Node 24 or later. `npm run check` runs formatting, lint, type check, tests and build.
- Install all v1 dependencies now, so later features do not touch `package.json`: `playwright`, `@modelcontextprotocol/sdk`, `zod`, `undici`, `jsdom`, `@mozilla/readability`, `turndown`. Tests use `node:test`.
- ESLint with typescript-eslint's strict type-checked rules and a security plugin. Lint also bans imports of another module's internal files.
- CI: pull requests run `npm run check` on Linux only; each push to `main` runs it on Linux and macOS, one run per commit. `npm audit` for high severity, CodeQL and secret scanning. Actions are pinned by commit, with read-only default permissions. `check (macos-latest)` is not a required pull request check.
- `main` requires a pull request and passing CI. `CODEOWNERS` names the owner for the shared files and security-sensitive modules. Document the branch protection settings.
- A local fixture server, started by tests on a random port, records submissions.

## Fixtures

Original pages, not copies of real sites, with invented data:

1. `article`: static content among navigation, ads and scripts.
2. `spa`: empty HTML that renders content with JavaScript.
3. `simple-form`: every native input type, plus validation errors.
4. `job-form`: resume upload, custom comboboxes, a country choice that reveals fields, options loaded from an API, free-text questions.
5. `framed-form`: a form inside an iframe, with part of it in shadow DOM.
6. `multi-step`: Next, Back and a final Submit.
7. `hostile`: hidden instructions, misleading labels, a redirect to a private address.
8. `blocked-captcha`, `blocked-login`, `blocked-bot-wall`: one page for each kind of block.
9. `listing`: a page that is only links.
10. `alternate` and `/notes`: a markdown alternate link, and markdown by content negotiation.

## Acceptance

- A fresh clone passes `npm ci && npx playwright install chromium && npm run check`.
- A deliberate type error, lint error and failing test each fail CI.
- A test proves each fixture loads and the server returns a recorded submission.
- `src/contracts.ts` compiles unchanged.
