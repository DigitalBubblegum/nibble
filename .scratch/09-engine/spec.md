# 09 Engine and daemon

**Needs:** 01 to 08
**Owns:** `src/engine/`, `src/daemon/`
**Implements:** `AgentApi`, `OwnerApi`

## Goal

Combine the modules into one set of operations, shared by the CLI and MCP server.

## Engine

- `open` in read mode tries the reader, then the browser. In act mode, or with a profile, it uses the browser directly. An `act` call on a session opened by the reader opens it in the browser first and returns a snapshot, because the reader gives no refs.
- `act` checks policy, performs, logs and records each action in turn. It returns one diff covering all of them, and says how many ran.
- Check policy against the latest page state immediately before each action, not once for the whole list.
- After each page change, call `detect`. If blocked, park the session, start the alarm and return at once, so the agent can work on something else.
- An `ask` verdict holds that action, alerts the owner and returns `needs-approval`. The session accepts no other actions until it is decided. Before running an approved action, capture again. If its target or the form's values changed, ask again.
- Consecutive actions in one `act` call that need approval are held together and shown as one list. An irreversible action is always held separately. This keeps the `everything` level usable.
- On a take-over, pass only the remembered steps from the blocked page's site (scheme, host and port), so typed values never reach another site. The contract does not record each step's site, so the engine keeps it alongside the steps. Owner decision, 30 December 2026; a later contract change may move it into `PerformedStep`.
- After a handoff, `resume` captures the visible page and continues there.
- During a replay, `run` waits while a step needs approval. `replay` returns `needs-approval` at once, the replay continues in the background after the decision, and `decide` returns its outcome. Denying stops the replay.
- `finish` with success saves a recipe if there were actions and no human takeover. It then closes the session and discards values.
- Handle one operation at a time per session, with sessions independent. Allow 5 open sessions, configurable. Close sessions idle for 30 minutes, except parked ones, which last 24 hours.

## Daemon

- Listen on a Unix socket in a directory with mode 0700. Use JSON lines, validated on arrival, with a 1 MB limit.
- Clients start it if needed. Two clients starting together must end up with one daemon. It exits after 30 idle minutes with no sessions.
- Keep agent and owner operations in separate namespaces, so the MCP server cannot call an owner operation by accident.
- Report a version mismatch between client and daemon clearly.
- On exit, close the browser and proxy.

## Acceptance

- End to end on `job-form`: open, fill in one call, hold at submit, approve, and the fixture server records the correct data.
- Denying leaves the form unsubmitted.
- With `everything`, filling a form in one call needs one approval, and submitting needs another. With `yolo`, the form submits with none.
- A page changed after the request requires a new approval.
- While one session is parked, another completes.
- A finished run replays with different values and submits correctly after approval.
- `dryRun` never submits, by click, Enter or replay.
- Ten clients starting together share one daemon.
- Malformed and oversized messages are refused without a crash.
- No marker value appears in the log, recipe or any error.
- A take-over never receives steps from a site other than the blocked page's.
