# Setting up Nibble

This guide covers installing Nibble on your own computer and connecting it to an AI coding app: Claude Code, Codex or Grok Build. It describes what is on `main` today. Nibble is in early development, so read [What is not built or tested yet](#what-is-not-built-or-tested-yet) before relying on it.

Nibble runs locally. Your AI app starts it as an MCP server with the command `nibble mcp`, and talks to it over standard input and output. A web-only chat app that can reach only servers on the internet cannot use it.

## Before you start

- **Node 24.** Nibble requires Node 24 or later (`"engines": { "node": ">=24" }` in `package.json`). Check with `node --version`.
- **macOS or Linux.** Windows is not supported in v1.
- **Git**, to get the code. Nibble is not published to npm.

## 1. Install Nibble

```bash
git clone https://github.com/DigitalBubblegum/nibble.git
cd nibble
npm ci
npx playwright install chromium
npm run build
```

Nibble runs its own headless Chromium, so the `playwright install` step is required. Without it, every page opened in `act` mode fails with "Could not start Chromium. Run `npx playwright install chromium` and try again." So do `replay`, a page opened in `read` mode with a login profile, and a page Nibble cannot read without a browser.

On Linux, Chromium also needs some system libraries. On Debian or Ubuntu, if it is installed but still will not start, `npx playwright install --with-deps chromium` installs them too (it uses `sudo`). On other Linux distributions, install them with your package manager.

`npm run build` writes the program to `dist/`. Run it again after each `git pull`. Then restart the daemon (see [How it runs](#how-it-runs)) and restart your AI app, or reconnect its Nibble server (for example from `/mcp` in Claude Code), so both use the new code.

## 2. Put the `nibble` command on your path

From the `nibble` folder:

```bash
npm link
```

This makes `nibble` a command on your path, pointing at `dist/cli/index.js`. Check it:

```bash
nibble mcp < /dev/null
```

It should exit with code 0 and print nothing to standard output, because standard output carries only protocol messages. (This also starts the background daemon described in [How it runs](#how-it-runs).)

If `npm link` fails with a permission error, skip it and use the full-path form in every example below. Replace `nibble mcp` with:

```bash
node /absolute/path/to/nibble/dist/cli/index.js mcp
```

In an app's config, that is `command` `node` with `args` `["/absolute/path/to/nibble/dist/cli/index.js", "mcp"]`. The full-path form also helps when the AI app is started from a desktop launcher that does not see your shell's path, or when the `node` it finds is older than 24: then give the full path to your Node 24 binary as the command.

## 3. Connect your AI app

In each app, name the server `nibble`. The examples use user-wide scope, so Nibble is available in all your projects.

### Claude Code

```bash
claude mcp add --scope user nibble -- nibble mcp
```

Everything after `--` is the server command. Leave out `--scope user` to add it to the current project only (the default, `local` scope), or use `--scope project` to write a `.mcp.json` file that you can commit:

```json
{
  "mcpServers": {
    "nibble": {
      "command": "nibble",
      "args": ["mcp"]
    }
  }
}
```

With `--scope project`, Claude Code asks you to approve the server the first time you start a session in that project; until then `claude mcp list` shows it as pending approval. Check it with `claude mcp list` in a terminal, or `/mcp` inside a session. Once you have trusted the folder (by starting `claude` there and accepting), `nibble` should show as connected. Claude Code names the tools `mcp__nibble__open`, `mcp__nibble__act` and so on. To remove it: `claude mcp remove nibble --scope user`.

Source: [Claude Code MCP documentation](https://code.claude.com/docs/en/mcp).

### Codex

```bash
codex mcp add nibble -- nibble mcp
```

Or add this to `~/.codex/config.toml` (or a trusted project's `.codex/config.toml`):

```toml
[mcp_servers.nibble]
command = "nibble"
args = ["mcp"]
```

Check it with `codex mcp list` in a terminal, or `/mcp` inside Codex.

Source: [Codex MCP documentation](https://learn.chatgpt.com/docs/extend/mcp?surface=cli).

### Grok Build

```bash
grok mcp add nibble -- nibble mcp
```

This writes to `~/.grok/config.toml`. Add `--scope project` to write `.grok/config.toml` in the current folder instead. By hand, the entry is:

```toml
[mcp_servers.nibble]
command = "nibble"
args = ["mcp"]
```

Check it with `grok mcp list` or `grok mcp doctor nibble`, or `/mcps` inside the app. If the server starts but does not connect, Grok keeps its error output in `~/.grok/logs/mcp/nibble.stderr.log`.

Source: [Grok Build MCP documentation](https://docs.grok.com/build/features/mcp-servers). This covers Grok Build, the `grok` terminal app. Nibble cannot be added to a web chat at grok.com, because it runs on your computer.

## 4. Prefer Nibble over the built-in web tools

None of these apps lets you replace its built-in web tool with Nibble. You can tell the agent to prefer Nibble, and in some apps you can turn the built-in tool off.

Add a line like this to the app's instructions file:

```markdown
To open web pages and fill in forms, use the nibble MCP tools (open, act, look, finish) instead of
built-in web fetch or browser tools. Fill many fields in one act and rely on the diff. If a session is
waiting for the owner, leave it and carry on with other work.
```

| App | Instructions file | Turning a built-in tool off (optional) |
| --- | --- | --- |
| Claude Code | `CLAUDE.md` in the project, or `~/.claude/CLAUDE.md` for all projects | Add `"deny": ["WebFetch"]` under `permissions` in `~/.claude/settings.json` or the project's `.claude/settings.json`. This removes the fetch tool. |
| Codex (the `codex` terminal app) | `AGENTS.md` in the project, or `~/.codex/AGENTS.md` for all projects | The terminal app's built-in web tool is search. `web_search = "disabled"` in `config.toml` turns it off. OpenAI's desktop app also has a built-in browser, which this guide does not cover. |
| Grok Build | `AGENTS.md` in the project (Grok also reads `CLAUDE.md`) | Grok's web fetch tool is off by default; `web_fetch = false` under `[features]` in `~/.grok/config.toml` keeps it off. Its documentation gives no setting to turn off its web search tool. |

Nibble does not search the web. It opens pages you or the agent already have the address of. If you turn off an app's search tool, the agent loses search.

Sources: [Claude Code permissions](https://code.claude.com/docs/en/permissions), [Codex config basics](https://learn.chatgpt.com/docs/config-file/config-basic), [Codex AGENTS.md](https://learn.chatgpt.com/docs/agent-configuration/agents-md), [Grok Build project rules](https://docs.grok.com/build/features/project-rules), [Grok Build settings](https://docs.grok.com/build/settings/reference.md).

## What the agent can do

The MCP server offers exactly these seven tools, and nothing else:

| Tool | What it does |
| --- | --- |
| `open` | Opens a URL in `read` or `act` mode, optionally with a saved login profile. |
| `act` | Runs a list of actions in order: `goto`, `click`, `fill`, `select`, `check`, `upload`, `press`. |
| `look` | Returns the full snapshot, the next part of it, or one element's options. |
| `finish` | Closes the session. With `success: true` it saves a recipe when the run can be recorded. |
| `replay` | Replays a saved recipe with new parameter values. |
| `sessions` | Lists open sessions and their status. |
| `recipes` | Lists saved recipes, their start URLs and parameter names. |

There is no tool to approve, deny, take over, resume or log in. If an agent tries, the answer is that only the owner can. Results are plain text, never screenshots.

## Your rules

You, the owner, control what agents may do in `~/.config/nibble/security.json`. If the file is missing, Nibble uses these defaults:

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

With `final`, typing, choosing and ordinary clicks run straight away, and anything that looks like submitting, paying, sending or deleting waits for your approval. Filling a password field is refused at every approval level, and the file cannot change that. Pages on private network addresses are refused unless their exact `host:port` is listed in `allowPrivateHosts`, and uploads are refused unless the file is inside one of `uploadRoots`. If the file has a mistake, every `open` and `replay` fails with a message that names the problem; Nibble never falls back to the defaults.

Once Nibble has loaded this file, it does not read it again. After you edit it, restart the daemon (see [How it runs](#how-it-runs)) for the change to apply. The full rules are in [`.scratch/02-policy/spec.md`](../.scratch/02-policy/spec.md).

Nibble keeps its other files here:

| What | Where |
| --- | --- |
| Action log (targets only, never typed values) | `~/.local/state/nibble/actions.jsonl` |
| Saved recipes | `~/.local/share/nibble/recipes/` |
| Saved login profiles, encrypted | `~/.local/share/nibble/profiles/` |

## How it runs

`nibble mcp` starts a background Nibble process (the daemon) the first time it is needed, and every app you connect as the same user shares that one daemon. (Its socket is in `$XDG_RUNTIME_DIR/nibble` when that folder is private to you, otherwise in `~/.local/state/nibble/run`, so apps started with a different `XDG_RUNTIME_DIR` get a daemon of their own.) The daemon exits by itself after 30 minutes with no open sessions and no activity.

To restart it sooner, for example after editing `security.json` or rebuilding, stop it and let the next call start a new one. There is no `nibble stop` command on `main` yet, so end the process instead:

```bash
pkill -f 'dist/daemon/main.js'
```

This stops every Nibble daemon you are running and closes any open sessions. If a message from Nibble tells you to run `nibble stop`, use this line instead, and if the message comes back, restart your AI app too. If the daemon restarts in the middle of `open`, `act`, `finish` or `replay`, the agent is told that the action was not retried and to check `sessions`. `look`, `sessions` and `recipes` reconnect and try again by themselves.

## What is not built or tested yet

- **Owner commands.** Approving, denying, taking over a blocked page and saving logins are done from the terminal with `nibble approve`, `nibble deny`, `nibble takeover`, `nibble login` and the other commands in the CLI. The CLI is still in review ([#37](https://github.com/DigitalBubblegum/nibble/pull/37)). Today the only command on `main` is `nibble mcp`, so an action that waits for your approval cannot be approved yet, and there is no way yet to save a login profile.
- **A shell route for agents.** Apps that cannot use MCP servers will be able to use `nibble open`, `nibble act` and the other agent commands once the CLI lands.
- **Codex and Grok Build steps.** The Claude Code steps and the `nibble mcp` server itself were tested. The Codex and Grok Build steps follow those apps' current documentation but have not yet been run with the apps themselves.
- **Measured results.** The token savings Nibble aims for have not been measured yet.
