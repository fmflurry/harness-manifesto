#!/usr/bin/env bash
# Global Claude command hooks only. Never source project code or evaluate a matcher.
set -eu
name="${1:?missing hook}"
[[ "$name" =~ ^[a-zA-Z0-9_-]+\.sh$ ]] && [ "$name" != dispatch.sh ] || exit 2
dir="${BASH_SOURCE[0]%/*}"
# The legacy KPI probe only recognizes filenames. Do not let it override
# the event-specific decision below.
if [ "$name" = kpi-emit.sh ]; then export AGENT_HARNESS_KPI_DISPATCHED=1; fi
settings="${CLAUDE_PROJECT_DIR:-}/.claude/settings.json"
if [ "${AGENT_HARNESS_PROJECT_HOOKS:-}" = 1 ] && [ -n "${CLAUDE_PROJECT_DIR:-}" ] &&
   [ -r "$settings" ] && [ -f "${settings%/*}/hooks/$name" ] && command -v jq >/dev/null; then
  payload="$(cat)"
  # Only yield when project settings explicitly opt in and the local command
  # really covers this event. Unknown/complex matchers keep the global guard.
  if jq -se --arg name "$name" --slurpfile config "$settings" '
    length == 1 and ($config | length == 1) and
    ($config[0].env.AGENT_HARNESS_PROJECT_HOOKS == "1") and
    (.[] | .hook_event_name as $event |
      (if $event == "Notification" then .notification_type
       elif $event == "SessionStart" then .source
       elif ($event == "PreToolUse" or $event == "PostToolUse") then .tool_name
       else null end) as $tool |
      any($config[0].hooks[$event][]?;
        (.matcher // "") as $m |
        ($m == "" or $m == "*" or
          ($tool != null and ($m | split("|") | index($tool)) != null))
        and any(.hooks[]?; .type == "command" and (.if == null) and
          .command == ("bash \"$CLAUDE_PROJECT_DIR/.claude/hooks/" + $name + "\""))))
  ' <<<"$payload" >/dev/null 2>&1; then
    exit 0
  fi
  exec bash "$dir/$name" <<<"$payload"
fi
exec bash "$dir/$name"
