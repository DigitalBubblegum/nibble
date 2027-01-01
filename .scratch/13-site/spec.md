# 13 Site and demo

**Needs:** 11, 12
**Owns:** `site/`, `README.md`, `.github/workflows/pages.yml`

## Goal

A visitor understands what Nibble does, believes the number and can try it within two minutes.

## Contents

- A static GitHub Pages site: one HTML file and one CSS file, with no framework or tracking. The build reads figures from the benchmark's JSON, so they cannot be typed by hand.
- In order: what it does in one sentence, the side-by-side demo, results for all arms, installation, how to repeat the benchmark, limits.
- The demo is a recording of the same job form completed with screenshots and with Nibble, both with running token counts from real runs. State the playback speed. It uses the fixture form and an invented applicant.
- The README covers the same points briefly, plus rules, approvals and the security limits in `OVERVIEW.md`.
- Draft posts for X and LinkedIn are kept outside the repository, with the owner, who edits and publishes them.

## Must not

Publish a figure that is not in a committed report, leave out the Playwright MCP or agent-browser results, use real companies' branding, or show real personal data.

## Acceptance

- Every figure on the page comes from the report, and the build fails without one.
- Installation steps work on a clean machine.
- The page works at 360 px wide, by keyboard, and without JavaScript, and has no automated accessibility errors.
- Links are checked in CI.
