# Draft posts

Drafts for the owner to edit and publish. Nothing here is posted automatically. The figure sentence below comes from `bench/report.json` through `node site/build.js`; do not edit it by hand.

<!-- build:post -->
On our practice job form, an agent working from screenshots grew its context by 26,623 tokens; with Playwright MCP's text snapshots it grew by 8,387 tokens (medians, claude-sonnet-5-6).
<!-- /build:post -->

## X

> Many AI agents fill in web forms by looking at screenshots. That's slow and burns tokens.
>
> Nibble is an open source browser layer that hands the agent each page as short text instead. We measured two existing approaches first, screenshots and Playwright MCP's text snapshots, and published every one of their runs.
>
> [figure sentence above]
>
> Nibble's own numbers come next. https://digitalbubblegum.github.io/nibble/

## LinkedIn

> I'm building Nibble, an open source browser layer for AI agents. Instead of screenshots, it gives the agent a short text description of each page, fills in many fields in one step, and can replay a form it has done before.
>
> Before claiming anything, we benchmarked two existing approaches, screenshots and Playwright MCP's text snapshots, on practice pages and committed every one of their runs, including the failures. [figure sentence above]
>
> Nibble's own run is next, and the result goes on the site whichever way it goes. It's early: you can build it from source today, and there's a waitlist if you want to hear when it's ready.
>
> https://digitalbubblegum.github.io/nibble/
