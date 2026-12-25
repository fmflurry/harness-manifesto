# KPI event schema

Local JSONL log at `~/.agent-harness/kpi/events.jsonl`. `AGENT_HARNESS_KPI_LOG` changes the path. `AGENT_HARNESS_KPI=0` writes nothing. A missing `jq` exits 0 and writes nothing. Hooks never block the tool.

One JSON object per line. Unknown fields are ignored by `agent-harness kpi report`. Reports reconcile live calls with transcript counts. A `tool_result` never adds a call.

The log has no prompts, tool arguments, secrets, or absolute paths. The collector keeps validated identifiers, counts and effort labels. It discards prompts, question text, answers, thinking content and tool arguments.

## Fields on every line

| Field | Type | Meaning |
| --- | --- | --- |
| `ts` | string | UTC time `YYYY-MM-DDTHH:MM:SSZ` |
| `kind` | string | One of the kinds below |
| `variant` | string | `conductor`, `monolith`, or `unknown`. `orchestration` is stored as `conductor` |
| `harness_version` | string | Plugin version, currently stamped from `AGENT_HARNESS_VERSION` |
| `tool` | string | `opencode`, `claude`, `cursor`, `agy`, `codex`, or `vibe`. A CLI event with no host signal is `unattributed` |
| `repo` | string | `owner/name` of the worktree the event ran in. Worktrees of one clone share that origin. Otherwise the repo directory name or a short hash |
| `branch` | string | Branch of that worktree (`git rev-parse --abbrev-ref HEAD`), or `unknown` |
| `session_id` | string | Host session id, or a short hash when the raw id is not a safe token. `unknown` when absent |
| `tokens` | number or null | Host input plus output, or a reported scalar when no breakdown is available. Null when unknown |

## Optional fields

| Field | Type | When |
| --- | --- | --- |
| `models` | string[] | Distinct model IDs, optionally prefixed by `provider/`, up to 128 characters each |
| `reasoning_efforts` | string[] | Recognized settings such as `high`, `xhigh`, `adaptive`, or `disabled` |
| `input_tokens`, `output_tokens` | number | Host-reported counts |
| `cache_read_tokens`, `cache_write_tokens` | number | Cached input read and new cache entries written |
| `reasoning_tokens` | number | Host-reported thinking or reasoning tokens |
| `iterations` | number | Assistant replies or completed model steps |
| `user_turns` | number | User submissions, excluding tool results |
| `questions` | number | Individual questions in structured question tools. One per call if the question list is missing |
| `usage_snapshot` | boolean | Cumulative counters for this session |
| `tools`, `skills` | object | Snapshot counts keyed by validated names |
| `skill_names` | string[] | Multiple skills requested in one tool call |
| `agent_id` | string | Distinguishes children sharing a parent session ID |
| `tool_name` | string | Tool call or tool result. `^[A-Za-z0-9._:-]{1,64}$` |
| `skill` | string | Tool name is Skill, `skill`, `use_skill`, `lookup_skill`, or `load_skill`. Taken from `skill`, `skill_name`, `name`, `id`, or a leading-slash command. `^[a-z0-9:-]{1,64}$` after lowercasing and stripping a leading `/` |
| `call_id` | string | Optional. The host `tool_use_id` when it matches `^[A-Za-z0-9._:-]{1,80}$`. A second write with the same id, kind, and timestamp is dropped. Not a report field |
| `agent` | string | `subagent_type` on Task/Agent (OpenCode: `task`) and on `subagent_spawn` / `subagent_stop`. `^[A-Za-z0-9._:-]{1,64}$` |
| `duration_ms` | number or null | On `tool_result`. Null when the host did not send a duration. Non-negative and below 24 hours |
| `ok` | boolean | On `tool_result`. False when the host reports an error; otherwise true |
| `guard` | string | `git`, `ask`, `secret`, `budget`, or `pr-visual-report` |
| `outcome` | string | `merged`, `blocked`, `escalated`, or `open` |
| `pr` | number | Pull request number |
| `review` | string | `code` or `security` |
| `verdict` | string | `pass` or `fail` |
| `important` | number | Important review findings |
| `nit` | number | Nit findings |
| `pre_existing` | number | Pre-existing findings |
| `fix_iterations` | number | Fix rounds |
| `task` | string | Eval task id |
| `task_kind` | string | Eval task kind |
| `pass` | boolean | Eval checker passed |
| `mode` | string | `checker` or `model` |
| `tool_calls` | number | Eval tool-call count |
| `wall_ms` | number | Eval wall time |
| `source` | string | Session start source: `startup`, `resume`, `clear`, or `compact` |
| `ci_first_pass` | boolean | PR outcome |
| `review_rounds` | number | PR outcome |
| `time_to_merge_ms` | number | PR outcome |
| `reverted_within_7d` | boolean | PR outcome |
| `marked` | string | CLI events only. `session` when no session id was available, `host` when the host is `unattributed`, or `session,host` when both are missing. Omitted when the session and host are known. Hook events do not carry it |

## Kinds

`session_start`, `session_end`, `session_usage`, `user_turn`, `tool_call`, `tool_result`, `subagent_spawn`, `subagent_stop`, `guard_block`, `review_round`, `fix_round`, `ship`, `pr_open`, `eval_result`, `pr_outcome`, `session_bind`.

`session_bind` records that a session is working in a worktree. It stores `repo`, `branch`, `tool`, and `session_id` only. `ship-init` writes one after it creates the worktree. `goal` writes one when the current checkout, or the worktree a review enters, is a linked worktree (its git dir differs from the common git dir). The main checkout is not bound.

The same facts are kept in `bindings.json` next to the log, keyed by `session_id`, with `repo`, `branch`, `tool`, and `ts`. That file has no absolute path. A later event of that session with no resolvable directory uses the binding. A newer bind for the same session replaces the older one.

## Which directory an event belongs to

The hook's own working directory is the last choice. The command text is read only to find a directory, then discarded. It is not written to the log. Each git lookup is abandoned after about a second, and walking one command stops after 12 lookups. Outside the test suite the emit returns immediately and finishes in the background.

1. The shell command, walked left to right. `&&`, `;`, `|`, `||`, `&`, `(`, `)`, `{`, and `}` are their own tokens. A simulated directory starts at the payload directory, or the hook directory when that is missing. `cd <dir>` moves it when the next token is `&&` or `;`. `(` saves that directory and `)` restores it, so a `cd` inside a subshell does not move the command that follows. `git -C` and `git --work-tree` are resolved from the simulated directory, so `git -C .` after `cd` is that directory. Each `git` command remembers that directory, or the simulated directory when neither flag is set, and the last `git` command wins. When that directory is not a checkout, the command drops the earlier directory and attribution falls through to the next step. A bare absolute path is a target only when its own simple command has no `cd` and no `git -C`, and only when the line has no `git` command. An absolute path includes a Windows drive letter (`C:/`, `C:\`) and a UNC path. When `cygpath` exists, `cygpath -u` turns that path into a POSIX path.
2. `file_path`, `path`, or `filePath` on the tool input, resolved against the payload directory.
3. The payload `cwd` when it is inside a git checkout. OpenCode passes the same hints through `AGENT_HARNESS_KPI_CWD`, `AGENT_HARNESS_KPI_COMMAND`, and `AGENT_HARNESS_KPI_FILE`. Those variables are not log fields.
4. The session binding, when nothing above named a directory.
5. The hook process directory.

Repo comes from `git -C <dir> remote get-url origin`. Branch comes from `git -C <dir> rev-parse --abbrev-ref HEAD`.

Claude `PreToolUse` and the Cursor adapter export those hints before `kpi-emit.sh` runs. Cursor `postToolUse` still prints `{}` and still drops the shell command and the tool output from the event.

CLI events (`goal` reviews, the git guard) copy a session id from `HARNESS_SESSION_ID`, `AGENT_HARNESS_SESSION_ID`, `OPENCODE_SESSION_ID`, `CURSOR_SESSION_ID`, or `CLAUDE_SESSION_ID` when one of those is set. The host comes from `AGENT_HARNESS_TOOL`, or from the Cursor, OpenCode, or Claude environment. When neither is available the event stays `session_id: unknown`, `tool: unattributed`, and `marked` names the gap. `unknown` is not counted as a session.

## Session capture

Use Bash (Git Bash on Windows), jq and Node.js 22.6 or newer. Reinstall after an upgrade to copy the helper and register new hooks. JSONL transcripts are read locally up to 64 MiB. Malformed lines are skipped. Missing, unreadable and larger files leave the hook counters intact. Capture only uses the file supplied by the host or explicitly selected for import.

| Host | Sources |
| --- | --- |
| Claude Code | Prompt submissions, pre/post tool hooks, Stop and SubagentStop. Repeated assistant message IDs update one reply. Child usage comes from `agent_transcript_path` only. |
| Cursor | Prompt, tool, stop, session and child hooks. Uses reported usage and compatible JSONL messages when available. |
| Codex | Prompt and tool hooks, rollout `turn_context`, `event_msg` and `response_item` records. A Stop writes `session_usage`. SessionEnd closes the thread. Changes in cumulative token usage count model steps, including tool-only steps. |
| Antigravity | Session, tool and Stop hooks. Reads usage metadata, including Gemini cache and thinking counters, and supports multi-skill lookups. |
| OpenCode | Session steps, user inbox items, skill activations, tool hooks and usage updates. Session totals take precedence over step totals. Idle and deletion emit snapshots. |
| Vibe | CLI attribution and explicit import. The integration does not register session hooks. A saved `meta.json` supplies `token_usage` and the configured model when present. A compatible message log supplies turns and tool calls. |

Run these commands from the relevant worktree. Give related files the same host and session ID. An import records a snapshot at import time. It cannot reconstruct historical event timing.

```bash
agent-harness kpi import --host vibe --session example --transcript "/path/to/meta.json"
agent-harness kpi report --session example --by tool --no-live
agent-harness kpi report --by tool --json --no-live
```

The importer also reads JSONL with user and assistant roles, assistant `usage`, Claude tool-use blocks, OpenAI-style `tool_calls` or Codex rollout records. It accepts the six host names above in their journal form. No session directories are searched.

Reports take the highest observed cumulative value for each counter within a host and session, distinguishing child IDs where available. For each tool and skill, the larger of the live and snapshot counts wins. This prevents a second Stop, a repeated import or a transcript overlapping live hooks from counting the same activity twice. The totals cover observed data only. With `--since` or a branch filter a selected snapshot may include earlier work from that session.

Input and output follow each provider's accounting. For example, Codex includes cached input in input tokens and reasoning in output tokens. Claude reports cache reads and creation separately. Adding all five fields together can double-count tokens. A missing field is unknown. A reported zero is preserved. Questions in ordinary prose are outside the structured question count.

`install.sh` merges `SessionStart`, `UserPromptSubmit` and `PostToolUse` commands for `kpi-emit.sh` into Claude settings. Global installs use `~/.claude/hooks`. Project installs (`--local`) use `bash "$CLAUDE_PROJECT_DIR/.claude/hooks/kpi-emit.sh"`. Conductor and Monolith share that merge. The merge keeps one command per event, matcher, and script. A matcher of `*`, an empty matcher, and a missing matcher are the same match-all.

The user-level `~/.claude/hooks/kpi-emit.sh` writes the event. It returns without writing only when `.claude/settings.json` or `.claude/settings.local.json` in that checkout also runs a different `kpi-emit.sh`, such as the `$CLAUDE_PROJECT_DIR` project install. A vendored copy that those settings do not call does not swallow the event. When it does skip, it prints `kpi-emit: skipped, project hook is registered` on stderr. A second non-snapshot `session_start`, `session_end`, or `subagent_stop` for the same session in the same second is dropped, and stderr says `kpi-emit: skipped duplicate`. Outside the test suite the hook detaches and that stderr is discarded; the feature report still names a missing log or an empty selection.

## Feature report

`agent-harness kpi feature` reads the same log for one feature. The feature key is `repo` + `branch`. The PR number is added once an event on that branch has `pr`, or when `--pr` is passed. `--branch` defaults to the current branch. `--pr` without `--branch` uses the branch on the events for that PR, and still counts earlier events on that branch that have no PR number yet.

```bash
agent-harness kpi feature
agent-harness kpi feature --pr 53 --json
agent-harness kpi feature --html --log ~/.agent-harness/kpi/events.jsonl
```

The text report, and the sanitised `docs/pr-reports/<branch-slug>.metrics.json` written next to it, contain:

| Value | Rule |
| --- | --- |
| Wall | Last event time minus first event time |
| Active | Sum of gaps between events. A gap longer than `--gap` minutes is idle and is left out. The default is 5 |
| Sessions | Distinct `session_id` per host among `user_turn`, `session_usage`, `tool_call`, `tool_result`, `session_start`, `session_end`, `subagent_spawn`, and `subagent_stop`. `N/A` when those events were not collected. A real zero means the log was collected and that host had no session |
| Tools and skills | Live and snapshot counts reconciled per session. JSON includes all observed names. Text and PR panels display the top eight |
| Agents | `tool_call` counts for `main`, or for a subagent when the event's session is that child. A Task/Agent call on the parent session stays on `main`. A subagent with no tool calls of its own is counted once per spawn |
| Failures and durations | `tool_result` with `ok: false`, and `duration_ms` when it is a non-negative number below 24 hours |
| Guard blocks | `guard_block` events, split by `git`, `ask`, `secret`, `budget`, and `pr-visual-report`. A repeated block with the same timestamp, guard, repo, branch, session, variant, and tool is counted once |
| Review and fix rounds | `review_round` and `fix_round` events. If those events are absent, the report uses `review_rounds` or `fix_iterations` from a later outcome |
| Models and reasoning | Distinct observed model IDs and effort labels |
| Interaction | User turns, model iterations and structured questions |
| Tokens | Sum of known session totals, including child usage. The breakdown shows input, output, cache reads and writes, and reasoning |

`N/A` in the sessions, failure, guard, review, fix, tool, skill, and agent cells means the value was not collected. `n/a` on wall, active, and tokens still means the host sent no number. The JSON uses `null` for `N/A` and a number, including `0`, when the value was collected.

An event recorded on `master`, `main`, `HEAD`, or `unknown` is counted on a feature branch when that session has a `session_bind` for the branch, or when a commit on the branch carries a `Session-Id:` trailer for that same session. The trailer is read from local `git log` between the merge base (`origin/main`, `origin/master`, `main`, or `master`) and the branch. A trailer with no KPI event does not create a session. GitHub authors and model names are not sessions.

`coverage` on the report is `{ collected, reason, warnings }`. `collected` is true only when the branch has a session event with a real `session_id`. Admin events (`review_round`, `guard_block`, `fix_round`, `session_bind`, `pr_open`, `ship`) do not make it true. `reason` is null when collection succeeded. Otherwise it is the first match of:

| Reason | When |
| --- | --- |
| `log missing` | The log file is absent |
| `invalid JSON lines` | The file has no valid event, only broken lines |
| `jq missing` | `jq` is not on `PATH`. Events already in the log are still counted |
| `capture disabled` | `AGENT_HARNESS_KPI=0`. Events already in the log are still counted |
| `empty selection` | The log parsed and no event matched the repo and branch |
| `no session events for branch` | Matching events exist and none of them is a session event |

`partial` is true when session events were not collected, the repo or branch is unknown, or capture is blocked (`jq` missing, `AGENT_HARNESS_KPI=0`, or the log is missing). Unknown tokens are not partial. A report can be partial and still show real session counts when the log already holds them and capture is blocked.

stderr and `coverage.warnings` name the gap: `log absent`, `jq missing`, `capture disabled`, `empty selection`, `invalid JSON lines`, `no session events for branch`. A missing log does not also warn that the selection is empty. A file of only broken lines does not either.

The metrics file keeps only those aggregates, plus `coverage`. Names must already match the field patterns above. Prompts, arguments, and absolute paths are not written. `pr-report` reads the file, inserts a Metrics panel into the show-me HTML, and prints a `## Metrics` table for the PR body. The table adds `Coverage: <reason>` when `reason` is set. `pr-report-check` warns when that table is missing or partial and still accepts a valid visual report. Conductor and Monolith both run `kpi feature` before the visual report.
