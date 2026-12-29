# Repository settings

`main` is protected:

- Changes go through a pull request.
- Required checks: `check (ubuntu-latest)`, `check (macos-latest)`, `audit`, `analyze`. The branch must be up to date.
- Rules apply to administrators. Force pushes and deletion are blocked.

Secret scanning and push protection are on.

## Known limit

GitHub does not require the owner's approval on owner files. Agents currently push with the owner's account, and GitHub does not let an account approve its own pull request, so that rule would block everything. Until agents have their own account, the owner gate in `AGENTS.md` is a convention, not a control. Once they do, turn on "Require review from Code Owners".
