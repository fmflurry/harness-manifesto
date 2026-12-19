# Harness Manifesto (Antigravity)

Behavioral and workflow rules from `fmflurry/harness-manifesto` for Antigravity workspaces. Merge with project-specific instructions; project rules win on conflict.

## Core Guidelines

Follow `CLAUDE.md` in this repository:

- **Think Before Coding:** state assumptions explicitly, resolve ambiguity before editing (use the `socratic-design` skill when load-bearing decisions are unresolved).
- **Simplicity First:** minimum code that solves the stated problem; no speculative abstractions or unrequested flexibility.
- **Surgical Changes:** touch only what the request requires; match local style.
- **Goal-Driven Execution & Verification Gate:** define verifiable criteria, use TDD for behavior changes, and independently run build/lint/test verification before claiming completion.
- **Destructive Actions:** confirm before destructive or shared-state writes unless explicitly authorized in the same turn.

## Skills & Harness CLI

- All harness skills (`ship`, `tdd`, `coder`, `planner`, `git-workflow`, `verification-gate`, `angular-cop`, `dotnet-cop`, `security`, etc.) are registered in `.agents/skills.json` for automatic discovery. Load the matching skill via `lookup_skill` before executing its workflow.
- For `/ship` or end-to-end delivery requests, follow `skills/ship/SKILL.md` (dedicated worktree, verification, local code + security + stack cop review, visual/outcome reports, and `ship-merge`).
- If `agent-harness` is not on `PATH` (for example in a fresh remote VM), invoke `scripts/agent-harness/agent-harness.sh` from this repository or install the plugin and CLI with `./install-agy.sh`.
