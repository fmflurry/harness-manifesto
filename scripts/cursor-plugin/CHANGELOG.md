# Changelog

Versions of the fmflurry-harness Cursor plugin. The number lives in `scripts/cursor-plugin/config.json` and is copied into `.cursor-plugin/plugin.json` by `node scripts/build-cursor-plugin.mjs`.

## [0.11.1] - 2027-01-02

- Update `@opencode/plugin` to 2.4.4 and the `tar` (8.2.4), `glob` (15.0.21) and `minimatch` (11.0.33) overrides in both npm and Bun lockfiles.
- Set the root `package.json` version to the plugin version, so the release workflow publishes `v0.11.1` on merge.

## [0.11.0] - 2027-01-01

- Run the project's `ci:local` (or `scripts/ci-local.sh`) with `agent-harness local-ci run` before a PR opens. When it is green on the exact head, `/pr`, `/ship` and `ship-merge` do not wait for GitHub Actions. Red, absent or `ci-first`: unchanged.
- Align the KPI version stamp with the plugin version.

## [0.10.1] - 2026-12-28

- Update the `flurryx` skill to v1.5.1 (functional SWR loaders `createLoader` / `createKeyedLoader`, optimistic updates with isolated rollback, fine-grained selectors, `.for(idOrSignal)`, `invalidateCacheFor`, bidirectional `mirrorKey`, `immutable()`, `historyLimit`, `deriveFrom`, persistent hydration/migrations, SSR-safe `STORE_REGISTRY`, and `@flurryx/devtools`).

## [0.10.0] - 2026-12-24

- Capture model, reasoning, token breakdowns, tool and skill use, user turns and structured questions across session hooks and reports.

## [0.9.1] - 2026-12-22

- Remove the external `opencode-skill-creator` plugin from the shared OpenCode configuration.
- Update the harness dependencies in both npm and Bun lockfiles to address known vulnerabilities.

## [0.9.0] - 2026-12-19

- Require a linked worktree for project edits, including ordinary tasks outside the shipping workflow.
- Check native edit targets, patches and shell working directories before execution.

## [0.8.2] - 2026-12-18

- Report pending teardown after a merge and allow cleanup to resume without repeating the merge.
- Verify registered Codex worktrees and protect sibling edits when Git initialization was interrupted.
- Clean up the temporary repositories created by worktree attribution tests.

## [0.8.1] - 2026-12-18

- Harden security rules and `security-review` skill with global loopback `Origin`/`Host` guards, dedicated rate limiting on unauthenticated auth/pairing redemption endpoints, strict `default-src`/`script-src 'self'` CSP for served PWAs and desktop webviews, and recursion bounds for custom renderers.
- Add a 24 KB warning ceiling for `docs/memory/INDEX.md` in `memory-lint.sh`, `project-memory` rule/skill, and add matching review evals (`security-loopback-csp`, `memory-index-budget`).

## [0.8.0] - 2026-12-17

- Share an optional per-user autonomy default across clients. Bind each new goal to its host session for at most four hours.

## [0.7.5] - 2026-12-16

- Load Interfectio Commentarum on every Codex turn in both variants and bundle the Haruspex rubric for scoped cleanup.

## [0.7.4] - 2026-12-14

- Draft review exercises from decisions, skills, reviews or changes and require human review before adding a key to the suite.

## [0.7.3] - 2026-12-14

- Recognize Codex as a distinct host in the shared KPI emitter without reading Codex transcripts.

## [0.7.2] - 2026-12-14

- Scope autonomous behavior to an explicitly adopted goal for one session, checkout and branch. Keep base branch protections interactive.
- Read project verification policy and load detailed shipping and verification guidance on demand.
- Harden evaluation fixtures and Windows commit provenance.

## [0.7.1] - 2026-12-10

- Add Antigravity (`agy`) harness plugin builder (`scripts/build-agy.mjs`), hook adapter (`scripts/agy/agy-adapter.sh`), and installer (`install-agy.sh`). `.claude/hooks/kpi-emit.sh` and `scripts/agent-harness/kpi-feature.mjs` now recognize `agy` as a host alongside `opencode`, `claude`, and `cursor`, and `HARNESS_VERSION` in `kpi-emit.sh` matches `0.7.1`.

## [0.7.0] - 2026-12-09

- Token hygiene for long autonomous runs. `.claude/settings.json` adds `CLAUDE_CODE_AUTO_COMPACT_WINDOW=250000` beside `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE=80`, so Claude Code auto-compacts near 200k tokens on a 1M-context model too. A reinstall (`install.sh`, `bootstrap.ps1`) sets those two env keys in an existing `settings.json` and keeps every other key. Review agents (`code-reviewer`, `security-reviewer`, `database-reviewer`, `comment-judge`, the cops, `cop`) get a `tools:` allowlist (Read, Grep, Glob, Bash, Skill, code-memory) and a scope paragraph: read the diff once from the brief's path, read only the FILES and their direct callers, never explore the repo. Writers get the same scope paragraph. `brief-contract` requires a pre-written diff path (`<wt>/.reviews/diff.patch`) and a FILES list in every subagent brief. `ship` redirects verify output to `<wt>/.reviews/<cmd>.log` and reads only the tail and the failures, updates the session log before a goal wait over 5 minutes, and reads the allowed merge methods before merging. `ship-merge` falls back to the repo's first allowed method, with a warning, when the requested one is not allowed, instead of refusing. `strategic-compact` writes the checkpoint at a phase boundary above ~150k tokens. The stop gate escalates when a goal's Claude Code token cost (input-equivalent: `input + cache_creation × 1.25 + cache_read × 0.1 + output × 5`, subagents included) passes `goalTokenBudget` in `.claude/agent-harness.json` (default 40,000,000; `0` turns it off), even while the goal makes progress.

## [0.6.1] - 2026-12-10

- Harden harness hooks, scripts, rules, and CI for Windows Git Bash. `kpi-emit.sh` adds `kill_tree` (`taskkill //F //T //PID` via `/proc/$pid/winpid`), a 5s `GIT_Q_TIMEOUT`, CR stripping on `git_q` output, and symlink-safe `$HOME` resolution in `project_hook_owns_emit`. `pr-visual-report.sh`, `cop-review-gate.sh`, `ship-stop-gate.sh`, `lib.sh`, and `report.sh` accept Windows drive-letter paths (`[A-Za-z]:/*`, `[A-Za-z]:\\*`) and strip trailing CR on git worktree paths and marker fields. Added `.gitattributes` (LF default, CRLF only for `.bat`/`.cmd`), `scripts/check-script-modes.sh`, the `common/windows-cross-platform` rule/instruction, review checklist entries, `windows-cross-platform.test.mjs`, and expanded `windows-latest` CI coverage in `git-guard.yml`.

## [0.6.0] - 2026-12-07

- A pull request opens only after a cop review of the full branch diff. `/cop-review <base>` reviews `git diff <base>...HEAD`; the caller fixes the Important findings and records the verdict with `agent-harness cop-gate mark --verdict approve|block --base <base>`. `pr-visual-report.sh` runs the new `cop-review-gate.sh` on `gh pr create` / `new` and `az repos pr create`, and denies a create without a record for HEAD and the PR base, a `block` verdict without a `Waiver:` line under `## Cop review`, a line-ending rewrite (`git diff --numstat` against `--ignore-cr-at-eol`) without an EOL waiver, and a change marked `--unverified` that is not a draft with a `Not verified locally:` line. On Azure DevOps it denies `PR #<n>` in a title or body (`!<n>` links a pull request). `pr-report-check` runs the same checks except the draft flag. `agent-harness cop-gate eol` lists rewritten files and warns when `.gitattributes` has no eol policy. `FMFLURRY_COP_GATE=off` turns the gate off. `angular-cop` flags templates of zoneless or OnPush components that read non-signal state (reactive-form getters, fields set in async callbacks, observables without `async`).

## [0.5.0] - 2026-11-18

- `ship-merge` no longer stops at a check GitHub Actions refused to start because the account is out of budget (its annotation says the payments failed or the spending limit was reached). That job tested nothing, so the merge accepts it once the goal records a passing code review and a passing security review of the exact head. It then warns, merges, posts a "Merged without CI" comment on the PR, and sets `ci_budget` on the goal. Any other failing or pending check still blocks. The ship skill no longer escalates on that refusal, and the outcome report must say CI did not run.

## [0.4.48] - 2026-11-14

- The user-level KPI hook was returning before it wrote whenever the checkout contained `kpi-emit.sh`. This repo's Claude settings call `~/.claude/hooks/kpi-emit.sh`, so every count in `kpi feature` was N/A. The user-level hook now writes unless settings also run a different project script. A repeated tool use with the same id, and a repeated session boundary in the same second, are written once. OpenCode 2 session location and the skill tool's `id` are recorded. Reinstall so the installed hook updates. Events that were never written are not backfilled.

## [0.4.47] - 2026-11-11

- OpenCode agents no longer pin a model. A primary agent uses the model selected for the session, and a subagent uses the model of the agent that invoked it. The installer no longer writes `OPENCODE_MODEL_*` or `OPENCODE_REASONING_*`. A reinstall removes those exports, and the Windows bootstrap clears the User-scope variables it used to set. The `myMistral` provider definition stays available and is not a default.
- A project install merges Claude hooks by event, matcher, and script, and writes them as `bash "$CLAUDE_PROJECT_DIR/.claude/hooks/<script>"`, so a second copy does not run. A copied script whose first line is a shebang stays executable.

## [0.4.46] - 2026-11-11

- KPI events take repo and branch from the session worktree (`cwd`, `git -C`, `cd`, absolute paths, and file paths) and from a session binding or a `Session-Id` trailer. A feature report with no session capture shows N/A instead of 0.
- A shell command keeps the directory of its last git command. A later path does not override it, a `cd` inside `()` does not leak, and a git command outside a checkout does not keep an earlier directory. Drive-letter and UNC paths count as absolute. Git probes stop after about a second, and the emit does not block the hook. A session id containing `/` or `..` does not create a task-marker path. Cursor markers stay under `$HOME/.fmflurry-harness`, not a shared temp directory.

## [0.4.45] - 2026-11-10

- OpenCode 2 only: the OpenCode 1 single-file plugins are gone, so OpenCode 2 no longer reports them as failed. `opencode.jsonc` uses `plugins` and names only `opencode-skill-creator`; `kdco-primitives` moves to `plugins/lib/`. A reinstall retires the old files, a stray `plugins/ecc-hooks.ts` and the old `plugins/kdco-primitives/`.
- The OpenCode autonomy guards judge the checkout a shell call runs in (its `workdir`), not the session folder.

## [0.4.44] - 2026-11-10

- The OpenCode `notification` and `llm-metrics` plugins are removed, with the llm-metrics TUI sidebar, dashboard script and `LLM_METRICS.md`. A reinstall moves those files from an existing install into `.settings-opencode-retired/<stamp>/`, outside plugin discovery, instead of leaving them loaded.

## [0.4.43] - 2026-11-09

- New `agent-harness prune-branches [--confirmed]` deletes local branches other than `backup/*` whose tip is already in `origin/<base>`, judged against the sha origin reports at run time (`git ls-remote`), so a rewritten local ref proves nothing, and that no goal file or registry entry claims. It keeps the base and current branch, branches checked out in a worktree, symbolic refs, and branches still at the tip of `origin/<base>`. It never touches remotes and only lists what it would do without `--confirmed`. The git guard allows exactly that shape.

## [0.4.42] - 2026-11-09

- `ship-init`, `ship-merge`, `cleanup`, `teardown-merged-worktree`, `worktree-rm` and `goal` accept a trailing `--repo <absolute path>`, so a session in one repo can start and manage a goal worktree of another repo with or without Orca. The guard allows exactly that trailing shape; cd and env prefixes stay denied.

## [0.4.41] - 2026-11-09

- New `agent-harness prune-backups [--confirmed]` retires leftover `backup/*` branches that no goal file or registry entry lists, such as those left by goals torn down before 0.4.40. A backup already in `refs/remotes/origin/<base>` is deleted; any other is archived to `refs/harness/backups/<name>` first (create-only, a taken name keeps the branch). A symbolic ref and a branch checked out in a worktree are kept. Without `--confirmed` it only lists what it would do. The git guard allows exactly `agent-harness prune-backups [--confirmed]`; cleanup and prune-backups share one archive helper.
- The guard now denies shell options (such as `bash -x`) in front of a harness script. `git branch -D` on a `backup/*` branch names prune-backups in its denial; other branch deletions keep the generic text.
- Known gap: the guard does not yet see through command substitution or stdin-fed shells in front of harness scripts.

## [0.4.40] - 2026-11-08

- Post-merge cleanup reads a goal's backup branches from its registry entry when the worktree is already gone (`goal backup-add` now mirrors them there). A backup that is not an ancestor of the merged head, which is every pre-rebase snapshot after a squash merge, is moved to `refs/harness/backups/<name>` instead of staying a branch. An archive ref is never moved: a taken name keeps the branch.
- `worktree-rm` no longer stops when the Orca app is not running (`runtime_unavailable`). It checks instead that no process has its working directory inside the worktree, and stops when it cannot tell (no `lsof`, or an `lsof` that cannot see the calling shell). A goal created via Orca still needs the app for teardown.

## [0.4.39] - 2026-11-08

- Each goal keeps its own decision log at `.claude/state/decisions/<slug>.tsv` (`agent-harness goal decisions-path` prints it); `ship-init` creates it and the post-merge cleanup archives it to `decisions/archive/`. The autonomy hooks name that path.
- The PR body guard and the push and `gh pr create` review gates read the checkout the command runs in (`cd <dir> &&`, `git -C`, or `gh pr create --head <branch>` mapped to its registered goal worktree), not the session's checkout.

## [0.4.38] - 2026-11-07

- Post-merge teardown consults Orca only for goals created via Orca. A goal created via git no longer stops when the Orca app is not running; it is removed through git.

## [0.4.37] - 2026-11-06

- Autonomous post-merge cleanup now succeeds after teardown removes the goal worktree, using the goal registry entry as proof under strict, fail-closed checks. Guard denials for a bad cleanup shape or a chained or cd-prefixed ship-init now say what is wrong; no guard decision changed.

## [0.4.36] - 2026-11-05

- Agent shell commits carry the installed harness version, source revision, and per-session identifier. Existing Git hooks continue to run; human shells are unaffected. PR guidance retains each commit's provenance when squash merging.

## [0.4.35] - 2026-11-05

- Sync eligible Azure DevOps work items to Active at work start and Resolved after merge, without changing board columns or moving backwards.

## [0.4.34] - 2026-11-03

- Split project memory, on by default. The `project-memory` skill and `/memory-init` scaffold a short root `AGENTS.md` and `docs/memory/` (`INDEX.md`, `contexts/<bounded-context>.md`, immutable ADRs in `decisions/`, `glossary.md`), each doc with `owner`, `reviewed`, and `refs` frontmatter. The `project-memory` rule loads a context file only when the task touches that bounded context.
- `memory-lint.sh` (also `agent-harness memory-lint`) fails on a missing `owner` or `reviewed`, a `reviewed` date older than 90 days, or a dead ref path or symbol. The ship stop gate adds its findings to the block reason. `pr-visual-report.sh` runs it on `gh pr create` and `pr-report-check`, and requires `mémoire : màj` or `mémoire : aucun changement` in the PR body when `docs/memory` exists. `FMFLURRY_MEMORY=off` turns it off.
- architect and writer emit an ADR when a decision is made. doc-updater updates the touched bounded-context file.

## [0.4.33] - 2026-11-02

- PR report links are absolute. A relative `docs/pr-reports/...` link in a PR body opened GitHub's compare page, so the PNG and HTML were unreachable. The new `agent-harness pr-report-links` prints the `## Visual report` section with `https://<host>/<owner>/<repo>/blob/<sha>/...` URLs pinned to the commit that holds the report (the PNG gets `?raw=true`). It refuses files that are not committed yet. `pr-report` no longer prints a relative section; it points to `pr-report-links`.
- `pr-visual-report.sh` rejects relative `docs/pr-reports/` links in the section for `gh` commands and `pr-report-check`. Azure DevOps PRs keep relative links. `pr-report-links` refuses an SSH alias host unless `PR_REPORT_HOST` is set, warns when the commit is not pushed, and adds the cloud artifact `<img>` when present.
- The hook also inspects `gh-*` wrappers (such as `gh-isag`, which runs `gh` with another token) and wrappers called by path. Before, `gh-isag pr create` slipped past the check.

## [0.4.32] - 2026-10-31

- show-me draws a Statechart when the topic is a lifecycle, workflow, or protocol. States use reader-facing labels. Phase fills and the `breaks`, `mayBreak`, and `bugPath` marks are the cream-adapted vocabulary from @poteto's `/statechart` in backnotprop/pstack (MIT, Copyright 2026 Lauren Tan). The skill does not run TLC or Pele. A small offline example lives at `skills/show-me/references/statechart-example.html`.
- The default page is cream `#FAF6EE`, soft cards, and a system serif stack. Product colors still apply when the topic is that product. A dark theme is only for an explicit ask.
- Conductor and Monolith share `skills/show-me`. The `/show-me` command names the statechart form. `pr-visual-report` follows the same cream default.

## [0.4.31] - 2026-10-29

- Goal state is one file per repository, branch, and worktree: `<main>/.claude/state/goals/<hash>.json`. The hash is the git common directory, the worktree path, and the branch (`detached` when HEAD is detached). Switching branches or using two worktrees no longer shares stop counters, the stop gate, or a wait. An old unkeyed `.claude/state/goal.json` is renamed to `goal.shared.quarantine.json` and is not applied to the current branch. `autonomy.on` stays in the main checkout. CLI and hooks use the same key.
- `agent-harness goal reset [--field stop_blocks|total_blocks|gate|wait|all]` clears those fields for the current checkout only, prints what it cleared, and exits 2 on an unknown field or when no goal file exists. `gate` clears the stored stop-gate block and a stop-gate escalation, not a human escalation. The command is allowed while autonomous.

## [0.4.30] - 2026-10-29

- The ship stop gate counts local progress before a PR exists. A change to the registered worktree branch tip, to `.reviews`, or to a higher `fix_iterations` is progress, the same as a new PR head. Progress resets `stop_blocks` to 0. `total_blocks` still increases on every counted stop and still escalates at 30.
- `agent-harness goal wait "<reason>" --ttl 30m` (1s through 24h) marks a bounded wait. Stops inside that TTL are allowed and not counted. The gate also skips the count while the hook input, a live pid, an inflight marker, or a known test or review process in the worktree shows background work. The Cursor adapter forwards status, type, and pids only. OpenCode passes the session id and running child sessions.
- Before both review verdicts pass for the current local tip, the block says to finish local review. It does not say to push. The ship skill documents `goal wait`. Conductor and Monolith share this hook.

## [0.4.29] - 2026-10-29

- Autonomous mode can remove a worktree with `agent-harness worktree-rm <path> --confirmed` when the tree is clean and the branch is merged into the default branch. A squash merge counts when `gh pr view --json state` is MERGED, or when the branch tip is reachable from the default branch or the trees are equal. A dirty worktree, unmerged work, the main checkout, and a path that is not one of the repo's worktrees are refused, and the message names the reason. Raw `git worktree remove` stays denied. With autonomy off, the command is unchanged, including the human confirm prompt.
- `install_agent_harness_tree` copies the sibling `.mjs` files next to the shell scripts. `agent-harness kpi feature` and `agent-harness eval` can load `kpi-feature.mjs`, `kpi-report.mjs`, and `eval-run.mjs` from the installed copy, including under `.claude/scripts/agent-harness`.

## [0.4.28] - 2026-10-28

- `SessionStart` runs `.claude/hooks/cloud-session-bootstrap.sh` when `CLAUDE_CODE_REMOTE=true` and the project does not vendor the harness. Vendored means a `.claude/.harness-variant` file, or `.claude/CLAUDE.md` together with `.claude/hooks/autonomy-context.sh`, or a `plugin.json` that contains a `"version"` field (`.cursor-plugin/plugin.json` or `plugins/fmflurry-harness/.cursor-plugin/plugin.json`). The hook shallow-clones `https://github.com/fmflurry/settings-opencode` into a temp directory and runs `install.sh --yes monolith`. Success is quiet. A clone or install failure logs a warning and exits 0. The hook does nothing when `CLAUDE_CODE_REMOTE` is unset. The installer merges the command into Claude settings. The Cursor plugin build mirrors the script.
- `./install.sh --yes` with no variant installs Monolith, and so does `settings-sync` when no variant is passed and `HARNESS_VARIANT` is unset. The interactive prompt defaults to Monolith. `conductor` selects Conductor. `orchestration` remains an alias of Conductor. `bootstrap.ps1` with no variant installs Monolith.
- The git guard allows a multi-megabyte quoted `echo` in one awk pass. Git Bash no longer lowercases that command and scans it with `=~` before the quote walker. A guarded token or an expansion still goes through the full parser.

## [0.4.27] - 2026-10-28

- `security-reviewer` reads three vendored attack-class references under `skills/security-review/references/` only when the diff touches that surface: `ATTACK-CLASSES.md` (injection, access control, SSRF, deserialization), `WEB-PROTOCOL-AND-AUTH.md` (sessions and identity protocols), and `CLIENT-SIDE.md` (DOM and browser trust). They are verbatim copies from cloudflare/security-audit-skill at `c1c8a8c1471069fb0e188eeaff69b8e8db6564a8`, MIT.
- Every finding cites `file:line`, the data flow from source to sink, and a repro or test, and is classified Confirmed, Needs validation, or Rejected. Only a Confirmed Important finding blocks. Needs validation is listed separately.
- Conductor and Monolith share the references and the agent text. The Cursor plugin build and the skill sync copy them into the install.

## [0.4.26] - 2026-10-28

- The git guard denies an unparsed command only when it contains a guarded git or gh operation the parser cannot resolve. A variable `-C` on `status`, `diff`, `log`, `ls-remote`, or `merge-base` is allowed. Heredoc bodies are not commands: a quoted body is literal, and an unquoted body is data except for `$(...)` and backticks. Quoted strings are not scanned as commands.
- Push ref parsing ignores redirections and pipes. `git push -u origin <branch> 2>&1` uses the branch as the review key.
- `ship-init` and `teardown-merged-worktree` have to be the only command. A chain with `&&`, `;`, or `|` is denied.
- A `guard_block` is written once when both the global hook and a project hook are installed. The global hook skips when the repo vendors `kpi-emit.sh`, and a second write of the same block is dropped. `agent-harness kpi report` also collapses duplicate guard blocks already in the log.
- `pr-visual-report` is stored as the guard name, with `git`, `ask`, `secret`, and `budget`.
- A command with no guarded token skips the parser. A quoted span longer than 4096 bytes is not walked character by character: short quotes stay as written, and a long literal becomes one marker. `$(...)` and backticks inside a long double quote are still checked.

## [0.4.25] - 2026-10-27

- Stale cached data is fixed by invalidating on the write, not by removing the cache. A path-scoped cache-invalidation rule (Claude paths, Cursor globs, OpenCode instruction off the always-on list) says: keep the decorator, TTL, HTTP cache, memory cache, or output cache; invalidate or update the affected entries in the same change; a cross-module write uses an explicit change signal; tests cover a refetch after the write.
- The flurryx skill and angular-cop's flurryx page record that anti-pattern and the invalidate-on-write idiom. The line that said to remove `@SkipIfCached` when a method always re-fetches now only covers a method that was never meant to hit the cache.
- code-reviewer and angular-cop rate as Important: a diff that drops or bypasses a cache without invalidation, and a write next to a cached read with no invalidation and no refresh-after-write test. dotnet-cop says the same for `IMemoryCache`, `HybridCache`, and output cache: evict or tag-invalidate on the write.
- `.claude/hooks/cache-invalidation.sh` warns when the branch diff (merge-base through the worktree; or `git diff HEAD` when no merge-base exists) removes `@SkipIfCached`, `CACHE_NO_TIMEOUT`, or another cache marker and adds no `invalidateCacheFor` or `onCacheInvalidate`. It exits 0. Cursor surfaces that warning as a preToolUse agent message and still allows the tool. It does not block the stop. Content checks in `stop.sh` are warn-only, and a real deletion of a cache must stay possible. `ship-stop-gate` blocks only an unfinished autonomous goal.
- A cache removal or bypass is allowed only when the task, spec, or PR description explicitly says so. An agent must not do it on its own to fix stale data. An instructed removal names knock-on effects. Review rates only an uninstructed removal as Important. The hook warning says the removal is fine when it was explicitly instructed, and otherwise says to invalidate on the write.

## [0.4.24] - 2026-10-27

- Claude Code's main agent (the session default) uses the settings model alias opus in `.claude/settings.json`, for Conductor and Monolith. A fresh global `~/.claude` install and a fresh project `.claude` install both get it. The settings merge writes that alias only when the key is missing or empty, and leaves a value that is already set.
- `/setup-harness` talks about the main agent chat. It no longer calls that chat the conductor.
- Shared Postgres skills name `postgres-dba` only when that agent is installed. Otherwise the work sits with `database-reviewer` or the main agent. Conductor still has `postgres-dba`. Monolith does not.
- The README separates the Conductor roster from Monolith: 9 agents, the main agent coordinates, and `/orchestrate` loads the `conductor` skill.

## [0.4.23] - 2026-10-27

- `agent-harness kpi feature` reports one feature (repo + branch, and the PR number once known): wall time, active time with gaps over 5 minutes excluded, sessions per host, top tools and skills, calls per agent, tool failures and durations, guard blocks, review and fix rounds, and tokens when the host sent them.
- The command writes a sanitised `docs/pr-reports/<slug>.metrics.json` with no prompts, arguments, or absolute paths. `pr-report` inserts that file as a Metrics panel in the show-me HTML and a short table in the PR body. `pr-report-check` warns when the metrics are missing or partial and still accepts a valid visual report.
- Conductor and Monolith both run `kpi feature` before rendering the visual report.

## [0.4.22] - 2026-10-27

- KPI lines record a sanitised `skill` (`^[a-z0-9:-]{1,64}$`) when the tool is Skill, and `agent` (`subagent_type`) on Task/Agent calls and on subagent spawn and stop. Claude reads the agent from the transcript when SubagentStop omits it. OpenCode uses the child session's parent and agent.
- Claude `PostToolUse`, Cursor `postToolUse`, and OpenCode `tool.execute.after` append `tool_result` with `tool_name`, `duration_ms`, and `ok`. The installer registers that hook for global and project installs, in Claude settings and the Cursor plugin. The hook never blocks the tool.
- Tokens: OpenCode sums input and output from `message.updated` onto the session end or the subagent stop. Claude sums input and output from the stop transcript (8 MiB cap). Cursor leaves `tokens` null. Prompts, arguments, and absolute paths stay out of the log. `AGENT_HARNESS_KPI=0` still disables writes.
- The field list is `docs/kpi-events.md`.

## [0.4.21] - 2026-10-27

- Monolith command output remaps `agent:` frontmatter that named a folded agent to `main`. `postgres-dba` commands remap to `database-reviewer`. Claude `subagent_type` delegation lines in those commands are rewritten the same way. Conductor sources are unchanged.
- Skills and rules that named a folded agent as a dispatch target now say: if that agent is installed, dispatch to it; otherwise the main agent does the work inline and loads the matching skill (`planner`, `tdd`, `coder`, `git-workflow`, `architect`, and the rest of the fold). `cop` stands in for `angular-cop` and `dotnet-cop` when those agents are absent.
- `code-reviewer`, `security-reviewer`, and `build-error-resolver` say the main agent applies the fixes when `coder` is not installed.
- `node scripts/cursor-plugin/check.mjs` and `scripts/variants/dangling-agents.test.mjs` build Monolith for the Cursor plugin, Claude, OpenCode, and a project install, and fail if a removed agent is still an `agent:`, `subagent_type`, or dispatch target. Lists of folded agents that are not installed, and the `conductor` skill loaded by `/orchestrate`, stay allowed.

## [0.4.20] - 2026-10-27

- `./install.sh --local` applies a project-owned `.harness-local/` directory on top of the vendored `.claude/`, `.opencode/`, `AGENTS.md`, `.cursor/`, and `.agents` trees. Overlay files win. The installer never creates, edits, or deletes `.harness-local/`. Conductor and Monolith both do this. A local install with no variant stays Monolith.
- `.harness-local/exclude` lists skill ids and harness paths the installer must not install and must prune on every run. A skill id removes that skill from `.claude/skills`, `.opencode/skills`, and `.agents/skills`.
- The domain-rules hook stays off unless `.harness-local/domain-rules.json` sets `"enabled": true`. Claude runs `.claude/hooks/domain-rules.sh` before Edit, Write, and MultiEdit. OpenCode runs `plugins/domain-rules.ts` before write, edit, patch, and multiedit. The hook runs the project script (default `scripts/check-domain-rules.sh`). The harness ships no project rules.
- `./install.sh --local --status` prints the overlay files, the exclude entries, and whether domain-rules is enabled.
- A local install reached through a symlink, including macOS `/tmp`, still applies `.harness-local/` and prints why a root was skipped. Project settings use `./.claude/mods/autonomy-status`. Monolith records `.opencode/instructions/monolith.md`.

## [0.4.19] - 2026-10-26

- The Cursor plugin build defaults to Monolith. The primary agent may write, there is no first-tool gate, and `/orchestrate` is optional. `cop` and `comment-judge` are the merged reviewers. Folded specialists stay skills. The `threejs` and `openspec` umbrella skills stay in the plugin. Tier defaults stay Cursor models only: `grok-4.7`, `grok-4.6`, and `composer-2.5`.
- `./install-cursor.sh --variant conductor` and `HARNESS_VARIANT=conductor ./install-cursor.sh` build Conductor. `./install-cursor.sh --status` prints the installed variant from `.harness-variant`.
- `./install.sh --local` vendors `AGENTS.md`, `.cursor/rules`, and `.agents` into the project and defaults to Monolith. Global `./install.sh --yes` stays Conductor. `--variant` and `HARNESS_VARIANT` override both. `orchestration` remains an alias of Conductor.

## [0.4.18] - 2026-10-26

- Pull requests opened or updated by the harness include a show-me visual report. `agent-harness pr-report` writes `docs/pr-reports/<branch-slug>.html` and `.png` (offline HTML, one `@media` breakpoint) and copies both into `/opt/cursor/artifacts/pr-reports/` when that directory is writable. The PR template section `## Visual report` embeds the PNG and links the HTML.
- `.claude/hooks/pr-visual-report.sh` blocks `gh pr create`, `gh pr edit` / `gh pr new` body edits, and `az repos pr create` / `update` descriptions that omit the section. `agent-harness pr-report-check` checks the same rules. A docs typo or a version bump only may skip, with the reason on the skip line. Conductor and Monolith share the skill. OpenCode, Claude Code, and Cursor run the hook.

## [0.4.17] - 2026-10-26

- Local KPI log for Conductor vs Monolith. Hooks append JSON lines to `~/.agent-harness/kpi/events.jsonl` (`AGENT_HARNESS_KPI_LOG`, `AGENT_HARNESS_KPI=0` to disable). The log is separate from the OpenCode tok/s monitor. OpenCode, Claude Code, and Cursor write the same events. Tokens stay null unless the host sends a number.
- `agent-harness kpi report [--since 30d] [--by variant]` prints the comparison, with `--json` and `--html`. Sample sizes are shown. Fewer than 5 tasks or 3 PRs is flagged as too small to conclude. PR outcomes are read-only `gh` lookups.
- `agent-harness eval` runs `evals/tasks` in isolated worktrees. The default checkers do not call a model. `--run-model` is the paid Cursor-agent path.

## [0.4.16] - 2026-10-25

- Two install variants share one skill tree. Conductor stays the conductor-led default. `orchestration` remains an alias of `--variant` and `HARNESS_VARIANT`. Monolith is an install-time overlay (`variants/monolith/`): a short baseline, seven review subagents plus `cop` and `comment-judge`, and folded roles loaded as skills. `./install.sh conductor` and `./install.sh monolith` switch variants; with no name, `./install.sh` asks. `./install.sh --status` prints the installed variant. A switch removes the other variant's agents, commands, and rules. `--yes` with neither set stays Conductor.
- `threejs-*` is one `threejs` skill and `openspec-*` is one `openspec` skill. Each family lives under `references/`. The Cursor plugin build stays the Conductor variant.

## [0.4.15] - 2026-10-25

- show-me renders full-page PNG screenshots via `skills/show-me/scripts/screenshot.sh`. Detection order: Playwright chromium, then Chrome/Chromium, then Firefox (`--no-remote`, throwaway `--profile`, `timeout 60`). Full height is measure-then-capture, capped at 12000px. A 390px phone PNG is made only when the layout differs. Without a browser the helper never fails.
- show-me attaches the PNGs and the HTML through the host's attach-files tool (OpenBot). When attaching, it writes to `~/OpenBot/Shared/show-me/`.
- show-me runs `xdg-open` only when a display is set.

## [0.4.14] - 2026-10-24

- REST fallback when GitHub GraphQL is unavailable (the Claude Code cloud 403 `GitHub GraphQL is not available`, or a transport failure to the `/graphql` endpoint). Only that gh error switches `ship-merge`, `cleanup`, `teardown-merged-worktree`, `ship-init --adopt` and the review-thread check to `gh api repos/...`; any other gh failure refuses exactly as before. Every gate is unchanged, and the normal path sends gh the same arguments.
- In the fallback the protected-path file list must be complete: REST lists at most 3000 files, so `ship-merge` refuses when the count is 3000 or more or differs from the list.
- In the fallback the review-thread gate refuses when the PR has any review comment, because REST cannot tell which threads are resolved. Merge where GraphQL works instead.
- Every REST read is validated and fails closed on a parse error. The stop-gate hook is unchanged.

## [0.4.13] - 2026-10-20

- Worktree activity check uses the most recent Orca timestamp per path; Orca lists each worktree twice and the null entry made every teardown stop.

## [0.4.12] - 2026-10-20

- Teardown after merge. `ship-merge` now records `merged` in the goal registry as well as `goal.json`, and `teardown-merged-worktree` no longer stops on an `escalated` or `blocked` registry status when the PR is MERGED (every other check still applies; an unmerged escalated or blocked goal is still never torn down).
- The stop gate allows the stop, without counting a block, when the PR state cannot be read (gh error or auth), as the autonomy rule documents. Before, an unreadable state counted as no progress and escalated the goal.
- `gh` runs through `direnv exec <repo-root> <pinned gh>` when the repo has an `.envrc` and `direnv` is on PATH, in `ship-merge`, `teardown-merged-worktree`, `cleanup`, `ship-init` and the stop gate, so the repo's gh account is used instead of the personal token. Only the environment comes from `.envrc`; the `gh` binary stays the pinned one, and a `gh` that is not an absolute path never goes through direnv. An approved `.envrc` and the files it sources (`.envrc.local`, `.env`) are trusted.
- The git guard protects `.envrc` like the other harness files (shell writes are denied while autonomy is on) and denies `direnv allow`, `direnv permit`, `direnv grant` and `direnv edit` (editing approves the file) while autonomy is on, so an agent cannot plant and approve code that the harness scripts would load.
- When the PR state is unreadable the stop gate also prints `ship-stop-gate: PR state unreadable; allowing stop` and sends a `waiting` notification.
- `goal set` never replaces the `branch` or `slug` of an existing goal (active, escalated or done) with the cwd's branch. Only `ship-init` binds a goal to a branch.

## [0.4.11] - 2026-10-20

- Removed the `compress` skill (`/caveman:compress`). Its bundled scripts were flagged for reading credentials (#40), and nothing else in the harness used it.

## [0.4.10] - 2026-10-19

- Review gate before push. While autonomy is on and the goal is active, the git guard denies `git push` and `gh pr create` unless `agent-harness goal review code pass` and `agent-harness goal review security pass` are both recorded for the exact diff being pushed (a hash of the diff against `origin/<base>`, ignoring `docs/agent-reports/`). Pushes to `backup/*` are allowed, `gh pr create --head` and `-H` are denied, and the guard fails closed when it cannot compute the key or cannot read `goal.json`. The key is a hash of the byte-exact diff (`--binary --full-index`, no external diff or textconv, diff config overridden), so whitespace-only and binary changes need a new review. A push with no explicit refspec is denied while `remote.<name>.push` is set or `push.default` is `matching`. `gh pr new` is gated like `gh pr create`. Writes to `goal.json` and `autonomy.on` by relative path from `.claude/state`, or through `sponge`, are denied.
- New `agent-harness goal review <code|security> <pass|fail>` records a verdict for the current diff in `goal.json` (and the registry). The latest verdict per kind wins.
- `agent-harness goal bump` now reads the findings on stdin (`<reviewer>:<path>` or `ci:<check>`, one per line; empty stdin exits 2). It escalates with exit 3 when the same findings come back after a fix round, and the fix-round ceiling is 10 instead of 3 for new goals (an existing `goal.json` keeps its stored `max_fix_iterations`; a missing value means 10). `ship-init` writes `base`, `last_fingerprint` and `reviews` into `goal.json`.
- The ship loop reviews locally before the first push, opens the PR ready (not draft), and reviews every CI or comment fix locally before its push. CI, `loop-on-ci`, `fix-ci`, `ship-merge` and teardown are unchanged.
- `pushd` with no argument, `pushd +N` and `pushd -N` rotate the directory stack, so the directory becomes unknown, like `popd`.
- `agent-harness ship-merge <pr> 2>&1 | tail` is no longer denied; `gh pr merge | tail` still is.

## [0.4.9] - 2026-10-19

- The autonomy git guard scan is rewritten as linear awk passes with a bounded number of forks. Commands of 200K characters or 5000 lines are decided in under a second, and decisions are unchanged except two: a relative path with `..` is resolved correctly under bash 3.2 (see below), and `popd` now makes the directory unknown, so a later `git push` is judged as after an unresolvable `cd`.
- The guard denies with "cannot parse" when `awk` is missing, when an awk pass fails or is killed, and when its output is empty or truncated.
- The guard converts Windows path spellings (`C:\a\b`, `C:/a/b`) and asks a native `jq.exe` for LF output under Git Bash, and its branch-lookup cache only keys plain-ASCII paths.
- Hooks are registered as `bash <script>` in `.claude/settings.json`, in the settings the installer merges (existing direct entries are migrated) and in the Cursor hooks, and the git guard is tracked executable, so a lost exec bit can no longer silently disable a guard. The installer migrates only this repo's own hook scripts (a user's own hook command is left as written), marks copied hooks executable, and stops when a registered hook script is missing.
- Under bash 3.2 (the macOS system bash) a relative path with `..` was resolved wrongly, so `rm -rf ../<worktree>` could be allowed. It is now resolved correctly; the 0.4.8 guard has the same flaw.
- Under Git Bash the guard recognises `git.exe` and `gh.exe`, case-insensitive command names, `C:\...`, `//?/C:/...` and `/cygdrive/c/...` paths, and compares paths without case.
- A `git-guard` CI workflow runs the guard tests and `test-hooks.sh` on Linux (mawk and gawk), macOS and Windows Git Bash, and a seeded differential against the 0.4.8 guard on the Linux and macOS runners.

## [0.4.8] - 2026-10-18

- `/tdd refactor` pins current behavior with characterization tests that pass immediately. The restructure does not edit those tests. Planner, blast-radius, and `/verify` use that pin as the baseline.
- `install-cursor.sh` installs the agent-harness CLI with the same helper as `install.sh`.
- `/e2e` and `e2e-runner` read a project `e2e.json` override or discover the start command, ports, and test runner. `"enabled": false` opts out.
- The autonomy git guard applies the quote-aware scan to `gh`, so a quoted assignment can no longer hide `gh pr merge`.

## [0.4.7] - 2026-10-18

- The autonomy git guard denies a git or rm command it cannot parse: command substitution, backticks, ANSI-C quoting, brace expansion of a git word, and a base ref hidden by a line continuation. While autonomous, `git -c` and `GIT_CONFIG_*` are rejected; `--config-env` and `alias.*` are rejected in every mode. `--git-dir`, `--work-tree`, `GIT_DIR`, and `GIT_WORK_TREE` count when deciding which branch a push updates. Removing a worktree's `.git` metadata is denied, including without `-r`.

## [0.4.6] - 2026-10-18

- `socratic-design` prototypes any question a spike under 30 minutes can settle, and presents that result instead of asking. An L-sized task is restated in the agent's own words, and that restatement is confirmed, before planning.

## [0.4.5] - 2026-10-18

- Cop and comment-judge badges match the review tags: Important, Nit, Pre-existing, and a question. Only Important blocks, and a finding that cites an AGENTS.md hard rule also blocks. Questions never block. Pre-existing does not block. The APPROVE-WITH-CHANGES verdict and the five-color category ladder are gone. Category labels stay after the tag. The comment-judge JSON `tier` is `Important`, `Nit`, or `❓`.

## [0.4.4] - 2026-10-18

- `create-verification-skill` writes a project `verify-this` override from the repository's package.json, Makefile, .NET project, and CI workflow commands.
- `verify-this` runs that override when the project has one, and otherwise keeps its generic surfaces. Claude Code keeps the installed skill in front of a project skill, OpenCode v2 replaces it from `.opencode/skills`, and Cursor does not document same-name order, so the loader reads the file itself.

## [0.4.3] - 2026-10-18

- Always-applied Cursor rules drop from 21 files (1438 lines) to 7 files (502 lines). Domain rules load by path or by skill description. ESLint, secret scanners, and `npm audit` are named where prose used to restate them.
- `performance`, `patterns`, and `hooks` are skills. File-bound rules (`code-comments`, `testing`, `coding-style`, `security`) use `paths`. The `ai-ecosystem-audit` skill checks the always-on budget.

## [0.4.2] - 2026-10-18

- Pull request template with Risk, How to revert, and Tier. `/setup-harness` offers that template to a project that does not have one.
- The reviewer reads `REVIEW.md` when the repository has one and uses it as the single reference for the tag mapping. Otherwise it uses the default tag rules.

## [0.4.1] - 2026-10-17

- Enforcement ladder: code, then lint, tests, or static analysis, then a prose rule, then human review. A prose rule carries `why-not-tooled:`.
- From this version on, plugin changes bump the patch number only.

## [0.4.0] - 2026-10-17

- Review findings use the tags Important, Nit, and Pre-existing. Only Important blocks the merge. The Warning verdict is gone: Approve means no Important finding is open, and Block means at least one is.
- `check.mjs` rejects the old review severities in harness sources. GDPR, database, and plan risk levels stay, as do npm audit and CVE severities.

## [0.3.0] - 2026-10-17

- CodeMemory is skipped in cloud and remote agent sessions. `FMFLURRY_CODEMEMORY=on|off|auto` overrides detection (`auto` is the default). Hooks no-op when it is off. A local macOS session is unchanged.
- Ship review/fix rounds stop at 3. The no-progress rule is unchanged. Hitting the cap escalates with the remaining findings.

## [0.2.0] - 2026-10-17

- Semver is enforced. A change to plugin sources must bump `version` strictly above the base branch, and this file needs a heading for that version.
- Before 0.4.1: patch for fixes, chores, and doc tweaks; minor for new agents, skills, commands, rules, or behavior; major for breaking changes (renamed or removed agents or skills, tier key changes, installer contract changes). From 0.4.1 on, bump the patch only.

## [0.1.0] - 2026-10-07

- Initial plugin: conductor routing, specialist agents, skills, commands, rules, hooks, and the code-memory MCP server.
- Cursor models only (PR #24, 2026-10-15): tier defaults are Grok 4.7, with Grok 4.6 and Composer 2.5 fallbacks. Third-party slugs and `-fast` variants are rejected. That change shipped without a version bump, so the manifest stayed 0.1.0.
