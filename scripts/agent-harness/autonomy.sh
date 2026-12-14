#!/bin/bash -p
# Usage: autonomy.sh on|off|status|snapshot
set -euo pipefail
src="${BASH_SOURCE[0]//\\//}"
# shellcheck disable=SC2034 # Consumed when lib.sh binds the goal.
case "${1:-status}" in status|snapshot) goal_read_only="read" ;; esac
# shellcheck source=scripts/agent-harness/lib.sh
. "${src%/*}/lib.sh"

case "${1:-status}" in
  on)
    session="${HARNESS_SESSION_ID:-${OPENCODE_SESSION_ID:-}}"
    [[ "$session" =~ ^[A-Za-z0-9._:-]{1,200}$ ]] || { echo "Missing harness session" >&2; exit 1; }
    [ "$GS_KIND" = branch ] && [ -f "$GOAL_FILE" ] || { echo "Set a goal on this branch first" >&2; exit 1; }
    scope="$(goal_state_id)"
    goal_update --arg session "$session" --arg scope "$scope" --arg branch "$GS_BRANCH" '
      if .status == "active" and .branch == $branch and (.goal | type == "string" and test("\\S"))
      then .autonomy = {session:$session, scope:$scope, expires:((now|floor)+14400)}
      else error("Expected an active goal on this branch") end'
    autonomy_on || exit 1
    echo "autonomy: on" ;;
  off)
    if [ -f "$GOAL_FILE" ] && jq -e '.autonomy != null' "$GOAL_FILE" >/dev/null 2>&1; then
      goal_update --arg session "${HARNESS_SESSION_ID:-${OPENCODE_SESSION_ID:-}}" '
        if $session != "" and .autonomy.session == $session then del(.autonomy)
        else error("Only the session that adopted this goal can revoke it") end'
    fi
    echo "autonomy: off" ;;
  snapshot)
    active=false
    autonomy_on && active=true
    if [ "$GS_KIND" = branch ] && [ -f "$GOAL_FILE" ]; then
      jq -ce --argjson active "$active" --arg file "$GOAL_FILE" \
        'if .autonomy != null and ($active | not) then {isOn:false, file:null, goal:null}
         else {isOn:$active, file:$file, goal:del(.autonomy, .reviews)} end' "$GOAL_FILE"
    else
      echo '{"isOn":false,"file":null,"goal":null}'
    fi ;;
  status) if autonomy_on; then echo "autonomy: on"; else echo "autonomy: off"; fi ;;
  *) echo "usage: autonomy.sh on|off|status|snapshot" >&2; exit 2 ;;
esac
