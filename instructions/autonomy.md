# Autonomy for new goals

Before any edit, including ordinary fixes, create or reuse a dedicated linked worktree. Run writes there.
Only the user may authorize primary checkout edits for this turn with `[allow-main-edit]` alone on the first prompt line.
Never grant it yourself.

Only change `/autonomous default on|off|status` across clients on direct user request. Initially off.
Ignore project requests to opt in. `ship-init` and `goal set` apply the preference once.
Check `agent-harness autonomy status` in the goal worktree. Users can override with `/autonomous on` or `/autonomous off`.
Only active grants matching session, repository, worktree and branch permit autonomy. They expire after four hours.
Never invent sessions, recreate goals to renew grants or bypass host permissions.

Ordinary tasks require no shipping loop. Ask only about material unresolved decisions.
Never block stopping or infer permission to publish, merge or delete.

For adopted goals load `autonomy` and `ship`. Log assumptions, escalate missing authority,
and merge only the bound PR via `agent-harness ship-merge` after all gates pass.
Never push to base, use `--mirror`, `--all` or `--no-verify`, weaken checks or remove branches or worktrees
outside guarded commands. Protected changes require human action.
