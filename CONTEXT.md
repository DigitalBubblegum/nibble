# Glossary

- **Agent**: the AI model using Nibble. It decides; Nibble executes.
- **Owner**: the human supervising the project. Approves contract changes and merges.
- **Session**: one task in one isolated browser context.
- **Tier**: how a page was obtained: `agent`, `http` or `browser`.
- **Snapshot**: the markdown description of a page.
- **Diff**: a snapshot containing only what changed since the last one.
- **Element**: something on the page the agent can act on.
- **Ref**: an element's short id within a session, such as `e7`. Never reused.
- **Element key**: role, label, group, position and frame. Finds the same element again in a later run.
- **Rules**: the owner's policy file, `security.json`.
- **Irreversible action**: one that may have an effect outside the browser, such as submit, pay, send or delete.
- **Approval level**: `everything`, `final` or `yolo`: how often Nibble asks the owner.
- **Approval**: the owner allowing one held action.
- **Handoff**: the owner taking over a session at a CAPTCHA, login or bot wall.
- **Parked**: a session waiting for the owner. Other sessions continue.
- **Recipe**: a recorded run, with parameters in place of values.
- **Profile**: a saved, encrypted login.
- **Arm**: one tool setup compared in the benchmark.
