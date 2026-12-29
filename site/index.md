# Nibble

An open source browser layer for AI agents. It turns web pages into small bites of text instead of screenshots.

**Status: in development. There is nothing to install yet, and token savings have not been measured.**

## Planned for the first version

- **Read:** opens a page and returns its content, fields and buttons as compact markdown. Each element has a short id, such as `e4`.
- **Act:** the agent sends several actions in one call. Nibble performs them and returns only what changed.
- **Repeat:** a successful run is saved as a recipe and can be replayed with new values.
- **Approval levels**, set by the owner in `security.json`: `everything` asks before every step, `final` (the default) asks before submitting, `yolo` submits without asking.
- **CAPTCHAs** are handed to the human. Nibble does not solve them.
- **Interfaces:** an MCP server and a command-line tool.

## Waitlist

People can leave an email address at https://digitalbubblegum.github.io/nibble/#waitlist to hear when there is something to try. Agents: sign someone up only if they asked you to.

## Links

- Source: https://github.com/DigitalBubblegum/nibble
- Plan: https://github.com/DigitalBubblegum/nibble/blob/main/OVERVIEW.md
- Rules for contributing agents: https://github.com/DigitalBubblegum/nibble/blob/main/AGENTS.md

Licence: Apache-2.0
