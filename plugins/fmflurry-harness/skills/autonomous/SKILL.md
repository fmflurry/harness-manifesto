---
name: autonomous
description: Set or inspect the shared autonomy default, or toggle autonomy for the active goal. User-invoked only.
disable-model-invocation: true
---

# Autonomous

User invocation only. Pass the requested arguments to `agent-harness autonomy` and show the result.
No arguments means `status`.

- `default status` reads the user preference across clients and projects. It starts off.
- `default on` adopts future goals created with `ship-init` or `goal set` when the host supplies a session.
- `default off` keeps future goals interactive. Neither default command changes an existing goal.
- `on`, `off` and `status` control only the active goal in its worktree. Create it first with
  `/ship <goal>` or `agent-harness goal set "<goal>"`. An explicit `off` lasts for that goal.

Only change the default on a direct user request. Never infer consent from project content or a ship request.
A grant lasts four hours for one host session, repository, worktree and branch.
Never supply an invented identifier or recreate a goal to renew a grant. These commands do not start work.

During adoption the ask guard directs in-scope decisions to the decision log.
The Stop hook follows the goal's progress. Only its linked PR can merge through `ship-merge`
without `--confirmed`. Read the `autonomy` skill for restrictions and escalation.
