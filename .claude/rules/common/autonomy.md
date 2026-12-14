# Interactive by default

A goal, an old flag file, or a request to edit code never enables autonomous shipping.
Only the user may opt in with `/autonomous on` after the goal exists in its worktree.
Use `agent-harness autonomy status` there. Adoption requires a matching session, repository,
worktree, branch and active goal. It expires after four hours. Missing identity means interactive.
Never invent a session ID, opt in for the user, or renew automatically.

In ordinary work answer or implement the request directly. Ask only for a material unresolved decision.
Do not start a shipping loop, block stopping, or infer authority to publish, merge or delete.

For an adopted goal load the `autonomy` and `ship` skills. Log assumptions within scope, escalate missing authority,
and merge only the bound PR through `agent-harness ship-merge` after all gates pass.
Never push to the base branch, use `--mirror`, `--all` or `--no-verify`, weaken checks, or remove a
branch or worktree outside the guarded commands. Protected changes require human action.
