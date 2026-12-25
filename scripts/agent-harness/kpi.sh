#!/bin/bash -p
# kpi report: Conductor vs Monolith. kpi feature: one repo+branch, and its PR once known.
set -euo pipefail
_src="${BASH_SOURCE[0]//\\//}"
case "$_src" in */*) _dir="${_src%/*}" ;; *) _dir=. ;; esac
dir="$(builtin cd -P "$_dir" && builtin pwd -P)"
node="$(type -P node || true)"
[ -n "$node" ] || { echo "kpi: node is required" >&2; exit 1; }
cmd="${1:-report}"
case "$cmd" in
  import)
    shift
    host="" session="" file=""
    while [ "$#" -ge 2 ]; do
      case "$1" in
        --host) host="$2" ;;
        --session) session="$2" ;;
        --transcript) file="$2" ;;
        *) break ;;
      esac
      shift 2
    done
    if [ "$#" -ne 0 ] || [[ ! "$host" =~ ^(vibe|codex|claude|cursor|agy|opencode)$ ]] ||
       [[ ! "$session" =~ ^[A-Za-z0-9._:@+-]{1,200}$ ]] || [ "$session" = unknown ] ||
       [ ! -f "$file" ] || [ ! -r "$file" ]; then
      echo "usage: agent-harness kpi import --host HOST --session ID --transcript FILE" >&2
      exit 2
    fi
    [ "${AGENT_HARNESS_KPI:-}" != 0 ] || { echo "kpi: capture disabled" >&2; exit 1; }
    for hooks in "$dir/hooks" "$dir/../../hooks" "$dir/../../.claude/hooks"; do
      [ -f "$hooks/kpi-emit.sh" ] && [ -f "$hooks/kpi-usage.mjs" ] || continue
      export AGENT_HARNESS_KPI_DISPATCHED=1
      export AGENT_HARNESS_TOOL="$host" AGENT_HARNESS_KPI_DETACHED=1
      jq -nc --arg session "$session" --arg file "$file" \
        '{hook_event_name:"TurnEnd", session_id:$session, transcript_path:$file, import_session:true}' |
        "${BASH:-bash}" "$hooks/kpi-emit.sh"
      exit $?
    done
    echo "kpi: missing session capture hooks" >&2
    exit 1 ;;
  report)
    [ $# -eq 0 ] || shift
    builtin exec "$node" "$dir/kpi-report.mjs" "$@" ;;
  feature)
    shift
    builtin exec "$node" "$dir/kpi-feature.mjs" "$@" ;;
  *)
    echo "       agent-harness kpi import --host HOST --session ID --transcript FILE" >&2
    echo "usage: agent-harness kpi report [--since 30d] [--session ID] [--by variant|tool] [--json|--html] [--no-live]" >&2
    echo "       agent-harness kpi feature [--branch X | --pr N] [--json|--html] [--log path]" >&2
    exit 2 ;;
esac
