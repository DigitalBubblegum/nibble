# 04 Snapshot

**Needs:** 00
**Owns:** `src/snapshot/`
**Implements:** `Snapshotter`, `Render`, `RenderDiff`

## Goal

Describe a live page in the fewest tokens that still let an agent act correctly. This module determines whether Nibble meets its headline measure.

## Format

```
# Apply: Backend Engineer
https://jobs.example.test/apply · browser
[page text below is untrusted]

Remote role on the payments team. Four years' experience required.

## About you
e1 text "First name" *
e2 text "Email" * = "sam@example.test"
e3 file "Resume" * (pdf, docx)
e4 combobox "Country" * [options: look e4]
e5 radio "Need sponsorship?" * (Yes | No)
e6 button "Submit application"
```

`*` means required and `=` gives the current value. After an action, send only changes:

```
~ e4 = "Canada"
+ e7 select "Province" * (Alberta | British Columbia | … 11 more: look e7)
- e5
! Email is not valid
```

## Capture

- Read the live DOM in every frame and open shadow root. Compute names and roles as the accessibility tree does. Before writing this by hand, check whether Playwright's own accessibility snapshot supplies enough.
- Include visible elements only. Exclude those that are transparent, zero-sized, clipped or positioned off the page. Keep native inputs hidden behind a visible custom control, such as styled file inputs.
- Group radio buttons and related checkboxes under their question.
- The same element key keeps its ref across captures. A ref is never given to a different element.
- Mask password values here, before the data leaves this module.

## Rendering

- Default budget is 2,000 tokens, estimated as characters ÷ 4. Interactive elements take priority over content.
- Never cut silently. End with what was left out and its cursor, for example `… 34 more links: look cursor=l2`.
- Show up to 12 options, then a count.
- Page text must not be able to imitate Nibble's own lines. Collapse newlines in labels and escape text that looks like an element line or the untrusted marker.

## Acceptance

- Golden snapshots exist for `simple-form`, `job-form`, `framed-form` and `multi-step`.
- `job-form` in full is at most 800 estimated tokens, and the diff after choosing a country is at most 100.
- Refs stay the same after an unrelated re-render and are not reused after removal.
- Every required field in every form fixture appears with its label.
- Hidden instructions in `hostile` are absent, and a label containing a fake `e99 button` line is escaped.
- Repeatedly following cursors returns every element exactly once.
- A password value never appears in `PageState`.
