---
name: autonomous
description: Turn autonomous mode on, off, or check its status with /autonomous on|off|status. User-invoked only.
disable-model-invocation: true
---

# Autonomous

User invocation only. Pass `on`, `off` or `status` to `agent-harness autonomy` in the goal worktree.
Default to `status`. Show the actual result.

Create the goal first with `/ship <goal>` or `agent-harness goal set "<goal>"`.
`on` adopts the active goal for the current host session and branch for four hours.
It requires the session ID supplied by the host. Never supply an invented identifier.
A replacement goal requires fresh consent. `off` revokes adoption. Neither command starts work.

During adoption the ask guard directs in-scope decisions to the decision log.
The Stop hook follows the goal's progress. Only its linked PR can merge through `ship-merge`
without `--confirmed`. Read the `autonomy` skill for restrictions and escalation.
