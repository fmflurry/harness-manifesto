#!/usr/bin/env bash
set -u
input="$(cat)"
ROOT="$(git -C "${CLAUDE_PROJECT_DIR:-$PWD}" worktree list --porcelain 2>/dev/null | sed -n '1s/^worktree //p')"
[ -n "$ROOT" ] || ROOT="${CLAUDE_PROJECT_DIR:-$PWD}"
STATE_DIR="$ROOT/.claude/state"
[ "${AGENT_HARNESS_TEST:-}" = 1 ] && STATE_DIR="${AGENT_STATE_DIR:-${TLTB_STATE_DIR:-$STATE_DIR}}"
# shellcheck source=goal-state.sh
source_file="${BASH_SOURCE[0]//\\//}"
. "${source_file%/*}/goal-state.sh"
report_policy() {
  if [ "$(verification_policy)" = ci-first ]; then
    echo "Verification policy: ci-first. Run focused local checks. Require green CI for the current HEAD before claiming full verification."
  fi
}
trap report_policy EXIT
goal_session_active "$input" "$STATE_DIR" || exit 0
LOG="$(goal_decisions_path "$STATE_DIR")"
cat <<MSG
AUTONOMOUS MODE ON for this session and goal only. Decide within the user's scope, log every assumption to $LOG (show-your-work), and escalate missing authority. Merge only the bound PR via \`agent-harness ship-merge <pr>\`.
MSG
if [ -f "$GOAL_FILE" ]; then
  jq -r '"Goal: \(.goal) | status=\(.status) pr=\(.pr // "none") fixes=\(.fix_iterations)/\(.max_fix_iterations)"' "$GOAL_FILE" 2>/dev/null || true
fi
exit 0
