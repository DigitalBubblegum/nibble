# 02 Policy and action log

**Needs:** 00
**Owns:** `src/policy/`
**Implements:** `Policy`, `ActionLog`

## Goal

The owner writes the rules once. Every action is allowed, held for approval or denied, and is logged.

## Rules file

`~/.config/nibble/security.json`, which the owner edits by hand. It is validated on load. An invalid file or unknown key stops startup with a clear message; it never falls back to defaults. If the file is missing, use these defaults:

```json
{
  "approval": "final",
  "actions": {},
  "allowDomains": "any",
  "denyDomains": [],
  "allowPrivateHosts": [],
  "uploadRoots": [],
  "dryRun": false
}
```

`approval` sets the effect for each action class:

| Level | navigate, input, click | upload | irreversible | password |
|---|---|---|---|---|
| `everything` | ask | ask | ask | deny |
| `final` (default) | allow | allow | ask | deny |
| `yolo` | allow | allow | allow | deny |

`actions` overrides single classes, for example `{ "upload": "ask" }`. The loader resolves both into `Rules.actions`, so no other module needs to know about levels.

`yolo` submits without asking. It does not turn off domain rules, the private-network block, `uploadRoots`, `dryRun`, the action log or CAPTCHA handoff. Startup prints a warning while it is active. Only this file can turn it on: there is no flag, tool or command, so an agent cannot request it.

## Classifying actions

- `goto` is `navigate`. Only `http:` and `https:` are ever allowed.
- `fill` on a password field is `password`. Other `fill`, `select` and `check` actions are `input`.
- `upload` is always denied when the real path, after resolving symlinks, is outside `uploadRoots`. Otherwise it uses the `upload` effect.
- A click is `irreversible` when its label suggests submitting, applying, paying, buying, sending, publishing, deleting or confirming, or when it is a submit control not clearly labelled as Next, Continue, Search, Filter or Back. An unlabelled button is `irreversible`.
- `press` with Enter is `irreversible` unless the target is a search box, multiline text box or combobox. Enter or Space on a button is classified as a click on it.
- `dryRun` denies every `irreversible` action.

This is a heuristic based on labels, in English for v1. A misleading or untranslated label can defeat it. Say so in the README. When unsure, choose `irreversible`.

## Action log

Append one JSON line per event to `~/.local/state/nibble/actions.jsonl`, mode 0600, with a timestamp. Record the target but never the value. Remove query strings and fragments from URLs.

## Acceptance

- A table test covers every rule above, including Enter in a normal text field.
- Upload is denied for `../` paths and for a symlink that leads outside a root.
- `dryRun` denies submit even when `irreversible` is `allow`.
- Domain matching accepts subdomains and rejects lookalikes.
- A malformed rules file prevents startup.
- Each approval level gives the effects in the table, and an override changes only its own class.
- `yolo` still refuses a denied domain, a private address and an upload from outside `uploadRoots`, and prints its warning.
- After filling a field with a unique marker, the marker is absent from the log.
