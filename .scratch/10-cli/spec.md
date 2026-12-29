# 10 CLI

**Needs:** 09
**Owns:** `src/cli/`

## Goal

Everything Nibble does, from a terminal, for agents that use a shell and for the owner.

## Commands

| For agents | For the owner |
|---|---|
| `nibble open <url> [--act] [--profile p]` | `nibble pending` |
| `nibble act <session> '<json actions>'` (or `-` for standard input) | `nibble approve <session>` / `deny <session>` |
| `nibble look <session> [--ref e4] [--filter can] [--cursor c]` | `nibble takeover <session>` / `resume <session>` |
| `nibble finish <session> [--failed] [--recipe name]` | `nibble login <profile> <url>` |
| `nibble replay <recipe> --params <file\|-> [--url u] [--profile p]` | `nibble watch` |
| `nibble sessions` / `nibble recipes` | `nibble stop` |

- Print results as markdown on standard output and errors on standard error. `--json` prints the raw result.
- Exit codes: 0 ready or finished, 1 failed, 2 wrong usage, 3 waiting for the owner.
- `watch` shows waiting sessions as they arrive and lets the owner approve, deny or take over with one key.
- Owner commands that act refuse to run without an interactive terminal. Before approving, show the site, the action and the form's current values.
- Remove terminal control characters from page text before printing.
- Parse arguments with `node:util`. Add no CLI framework.

## Must not

Contain logic that the MCP server would also need. That belongs in 09.

## Acceptance

- A shell script completes `job-form` as far as approval, and its exit code is 3.
- `approve` with piped input is refused.
- Every status gives the documented exit code.
- An escape sequence in a page title does not reach the terminal.
- `--help` documents every command.
