# Repository settings

`main` is protected:

- Changes go through a pull request.
- Required checks: `check (ubuntu-latest)`, `audit`, `analyze`. The branch must be up to date.
- Pull requests run `check` on Linux only. Each push to `main` runs `check` on Linux and macOS, one run per commit, so a newer merge does not cancel an older run. `check (macos-latest)` is no longer a required pull request check.
- Rules apply to administrators. Force pushes and deletion are blocked.

Secret scanning and push protection are on.

## Known limit

GitHub does not require the owner's approval on owner files. Agents currently push with the owner's account, and GitHub does not let an account approve its own pull request, so that rule would block everything. Until agents have their own account, the owner gate in `AGENTS.md` is a convention, not a control. Once they do, turn on "Require review from Code Owners".
