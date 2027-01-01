#!/bin/bash -p
# Resolve one goal file per repo + worktree + branch. Source this; do not execute it.
# scripts/agent-harness/goal-state.sh and .claude/hooks/goal-state.sh are the same file.
# Hooks must not source lib.sh, so both sides source this instead.

# Native jq.exe writes CRLF. Normalize its output before Bash compares IDs
# or statuses. Installed copies keep using their pinned jq executable.
case "${OSTYPE:-}" in
  msys*|cygwin*|win32*)
    _goal_jq="$(type -P jq || true)"
    if declare -F jq >/dev/null && [ -n "${JQ:-}" ]; then _goal_jq="$JQ"; fi
    jq() { "$_goal_jq" "$@" | tr -d '\r'; return "${PIPESTATUS[0]}"; }
    ;;
esac

goal_scope_clear() {
  GS_WT=""
  GS_BRANCH=""
  GS_REPO=""
  GS_KIND=none
}

goal_scope_resolve() {
  local start="$1" top repo branch
  goal_scope_clear
  [ -n "$start" ] || return 0
  top="$(git -C "$start" rev-parse --show-toplevel 2>/dev/null)" || return 0
  GS_WT="$(cd "$top" && pwd -P 2>/dev/null)" || { goal_scope_clear; return 0; }
  repo="$(git -C "$GS_WT" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" || { goal_scope_clear; return 0; }
  GS_REPO="$(cd "$repo" && pwd -P 2>/dev/null)" || { goal_scope_clear; return 0; }
  if branch="$(git -C "$GS_WT" symbolic-ref --quiet --short HEAD 2>/dev/null)"; then
    GS_KIND=branch
    GS_BRANCH="$branch"
  elif git -C "$GS_WT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    GS_KIND=detached
    GS_BRANCH=detached
  else
    goal_scope_clear
  fi
}

# primary is CLAUDE_PROJECT_DIR when set, otherwise the only directory.
# A non-git primary is the whole scope: an unrelated cwd must not replace it.
# A git primary uses that checkout, not the main worktree.
# When the process cwd is another worktree of the same repository, it wins.
goal_scope_select() {
  local primary="$1" secondary="${2:-}" p_repo p_wt p_branch p_kind
  goal_scope_resolve "$primary"
  [ "${GS_KIND:-none}" != none ] || return 0
  [ -n "$secondary" ] || return 0
  p_repo="$GS_REPO"
  p_wt="$GS_WT"
  p_branch="$GS_BRANCH"
  p_kind="$GS_KIND"
  goal_scope_resolve "$secondary"
  if [ "${GS_KIND:-none}" = none ] || [ "$GS_REPO" != "$p_repo" ]; then
    GS_REPO="$p_repo"
    GS_WT="$p_wt"
    GS_BRANCH="$p_branch"
    GS_KIND="$p_kind"
  fi
}

goal_state_id() {
  printf '%s\n%s\n%s\n' "$GS_REPO" "$GS_WT" "$GS_BRANCH" | git -C "$GS_WT" hash-object --stdin 2>/dev/null
}

# goal_decisions_path <state-dir>: the bound goal's decision log, or the shared log when no goal is bound.
goal_decisions_path() {
  local slug=""
  [ ! -f "${GOAL_FILE:-}" ] || slug="$(jq -r '.slug // empty' "$GOAL_FILE" 2>/dev/null || true)"
  if [[ "$slug" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]]; then
    printf '%s/decisions/%s.tsv\n' "$1" "$slug"
  else
    printf '%s/decisions.tsv\n' "$1"
  fi
}

# goal_branch_worktree <dir> <branch>: print the registered goal worktree of <branch> in the repository of <dir>,
# only while that worktree still has <branch> checked out.
goal_branch_worktree() {
  local common reg path
  [ -n "$2" ] || return 1
  common="$(git -C "$1" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" || return 1
  reg="$common/agent-harness/goals/${2//\//-}.json"
  [ -f "$reg" ] || return 1
  path="$(jq -r '.path // empty' "$reg" 2>/dev/null)" || return 1
  [ -n "$path" ] && [ -d "$path" ] || return 1
  [ "$(git -C "$path" symbolic-ref --quiet --short HEAD 2>/dev/null)" = "$2" ] || return 1
  printf '%s\n' "$path"
}

goal_bind_file() {
  local dir="$1" id legacy dest branch
  if [ "${GS_KIND:-none}" = none ]; then
    GOAL_FILE="$dir/goal.json"
    return 0
  fi
  id="$(goal_state_id 2>/dev/null || true)"
  if [ "${2:-}" = read ]; then
    GOAL_FILE="$dir/goals/$id.json"
    [[ "$id" =~ ^[0-9a-f]{40}$ ]]
    return
  fi
  if [[ ! "$id" =~ ^[0-9a-f]{40}$ ]]; then
    mkdir -p "$dir/goals" 2>/dev/null || true
    GOAL_FILE="$dir/goals/invalid-key.json"
    return 0
  fi
  mkdir -p "$dir/goals" 2>/dev/null || true
  GOAL_FILE="$dir/goals/$id.json"
  legacy="$dir/goal.json"
  [ -f "$legacy" ] || return 0
  branch="$(jq -r '.branch // empty' "$legacy" 2>/dev/null || true)"
  dest="$dir/goal.shared.quarantine.json"
  if [ -e "$dest" ]; then
    dest="$dir/goal.shared.quarantine.$(date -u +%Y%m%dT%H%M%SZ).json"
  fi
  if [ -e "$dest" ]; then
    dest="$dir/goal.shared.quarantine.$$.json"
  fi
  mv "$legacy" "$dest" 2>/dev/null || return 0
  printf 'agent-harness: quarantined shared goal state %s -> %s (recorded branch %s; current %s at %s). It was not applied to this checkout.\n' \
    "$legacy" "$dest" "${branch:-unknown}" "$GS_BRANCH" "$GS_WT" >&2
}

# Reading a hook event must never create, migrate or adopt a goal.
goal_is_autonomous() {
  local session="$1" id
  [[ "$session" =~ ^[A-Za-z0-9._:-]{1,200}$ ]] || return 1
  [ "$GS_KIND" = branch ] && [ -f "$GOAL_FILE" ] || return 1
  id="$(goal_state_id)" || return 1
  jq -se --arg sid "$session" --arg id "$id" --arg branch "$GS_BRANCH" '
    length == 1 and (.[0] |
      .status == "active" and .branch == $branch and (.goal | type == "string" and test("\\S"))
      and .autonomy.session == $sid and .autonomy.scope == $id
      and (.autonomy.expires | type == "number" and . > now and . <= now + 14400))
  ' "$GOAL_FILE" >/dev/null 2>&1
}

goal_session_active() {
  [ -d "$2/goals" ] || return 1
  local session cwd project
  session="$(jq -ser 'if length == 1 then .[0].session_id | strings | select(test("^[a-zA-Z0-9._:-]{1,200}\\z")) else empty end' <<<"$1" 2>/dev/null)" || return 1
  cwd="$(jq -r '.cwd // empty' <<<"$1" 2>/dev/null)" || return 1
  cwd="${cwd:-$PWD}"
  project="${CLAUDE_PROJECT_DIR:-$cwd}"
  goal_scope_resolve "$cwd"
  [ "$GS_KIND" = branch ] || return 1
  if [ "$project" != "$cwd" ]; then
    local repo="$GS_REPO"
    goal_scope_resolve "$project"
    [ "$repo" = "$GS_REPO" ] || return 1
    goal_scope_resolve "$cwd"
  fi
  goal_bind_file "$2" read && goal_is_autonomous "$session"
}

# A project may defer expensive verification to CI. Do not execute config strings.
verification_policy() {
  local file="${CLAUDE_PROJECT_DIR:-$PWD}/.claude/agent-harness.json" top
  if [ ! -f "$file" ]; then
    top="$(git -C "${CLAUDE_PROJECT_DIR:-$PWD}" rev-parse --show-toplevel 2>/dev/null)" || top=""
    [ -z "$top" ] || file="$top/.claude/agent-harness.json"
  fi
  if [ -f "$file" ] && jq -se 'length == 1 and .[0].verificationPolicy == "ci-first"' "$file" >/dev/null 2>&1; then
    echo ci-first
  else
    echo local
  fi
}

# local_ci_command <checkout>: how to run the project's own CI locally; fails when it has none.
local_ci_command() {
  local pm=npm
  if [ -f "$1/package.json" ] && jq -e '.scripts["ci:local"] | strings | test("\\S")' "$1/package.json" >/dev/null 2>&1; then
    if [ -f "$1/bun.lock" ] || [ -f "$1/bun.lockb" ]; then pm=bun
    elif [ -f "$1/pnpm-lock.yaml" ]; then pm=pnpm
    elif [ -f "$1/yarn.lock" ]; then pm=yarn
    fi
    echo "$pm run ci:local"
  elif [ -f "$1/scripts/ci-local.sh" ]; then
    echo "bash scripts/ci-local.sh"
  else
    return 1
  fi
}

# local_ci_record <checkout> <sha>: result file of that commit, shared by every worktree of the repository.
local_ci_record() {
  local common
  [[ "$2" =~ ^[0-9a-f]{40,64}$ ]] || return 1
  common="$(git -C "$1" rev-parse --git-common-dir 2>/dev/null)" || return 1
  common="${common%$'\r'}"
  case "$common" in /*|[A-Za-z]:/*|[A-Za-z]:\\*) ;; *) common="$1/$common" ;; esac
  printf '%s/agent-harness/local-ci/%s\n' "$common" "$2"
}

# local_ci_result <checkout> <sha>: pass, fail, or nothing when ci:local never ran on that commit.
local_ci_result() {
  local record
  record="$(local_ci_record "$1" "$2")" && [ -f "$record" ] || return 0
  sed -nE 's/^result=(pass|fail)$/\1/p' "$record"
}
