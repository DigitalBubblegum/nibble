# 11 MCP server

**Needs:** 09
**Owns:** `src/mcp/`, and the one `nibble mcp` entry file in `src/cli/`

## Goal

Any MCP client can use Nibble after one line of configuration. The entry point is `nibble mcp`, over standard input and output.

## Tools

`open`, `act`, `look`, `finish`, `replay`, `sessions` and `recipes`: exactly the operations in `AgentApi`, with the same names and inputs.

- Return the result's `text` as one text block. Do not repeat it as structured data, which would double the tokens. Never return an image.
- Tool definitions occupy the agent's context all the time. Keep all of them together under 1,200 estimated tokens.
- Descriptions must teach the efficient pattern: fill many fields in one `act`, rely on the diff, and use `look` only when something is missing. They must also say that a parked session should be left while other work continues.
- Return failures as tool errors that state the next step.
- Provide no tool for approving, resuming or logging in, and say in the error that only the owner can.

## Setup documentation

Write `docs/setup.md` with tested steps for Claude Code, Codex and Grok, including how to prefer Nibble over a built-in browser tool. Check each client's current documentation first. If a client cannot use local MCP servers, say so and give the CLI route. Built-in browsing cannot be replaced, only made less preferred.

## Acceptance

- An MCP test client completes `job-form` as far as approval.
- The tool list matches `AgentApi` exactly and is within its token limit.
- No owner operation can be reached.
- Standard output contains only protocol messages, even while the alarm is active.
- Calls continue to work after the daemon restarts, and lost sessions are reported clearly.
