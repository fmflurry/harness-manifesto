# Verification

Before verification, use the `eval-create` skill on changed rules, ADRs, skills, critical journeys or confirmed agent mistakes. Check for coverage gaps and draft missing cases for human review.

Follow the repository's verification instructions. Read `agent-harness verification-policy` or
`.claude/agent-harness.json` in the target checkout. Honor explicitly required `verify` commands.
Use the `verification-gate` skill for the command matrix.

- `local` (default): independently run the affected build or typecheck, lint and relevant tests.
- `ci-first`: run focused checks locally. Leave expensive builds and broad suites to CI unless explicitly requested.
  Check the required results for this exact commit. Report pending, missing or failed CI and any unpushed changes.
  Never claim full verification on a different revision or while checks are pending.

Report commands, outcomes, and gaps. Neither the Stop hook nor a subagent summary proves the build passed.
