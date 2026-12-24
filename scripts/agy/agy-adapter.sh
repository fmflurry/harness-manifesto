#!/usr/bin/env bash
set -u

case "${OSTYPE:-}" in
  msys*|cygwin*|win32*)
    jq() { command jq "$@" | tr -d '\r'; return "${PIPESTATUS[0]}"; }
    ;;
esac

_self="${BASH_SOURCE[0]//\\//}"
SCRIPT="${1:-}"
EVENT="${2:-}"
SCRIPT="${SCRIPT//\\//}"

allow_and_exit() {
  case "$EVENT" in
    PreToolUse) printf '{"decision":"allow"}\n' ;;
    *) printf '{}\n' ;;
  esac
  exit 0
}

INPUT="$(cat 2>/dev/null || true)"

command -v jq >/dev/null 2>&1 || allow_and_exit

_script_dir="${_self%/*}"
[ "$_script_dir" = "$_self" ] && _script_dir="."
if [ -z "${PLUGIN_ROOT:-}" ]; then
  PLUGIN_ROOT="$(cd "$_script_dir/../.." 2>/dev/null && pwd -P)" || PLUGIN_ROOT=""
fi
export PLUGIN_ROOT

if [ -n "$SCRIPT" ]; then
  case "$SCRIPT" in
    /*|[A-Za-z]:/*|[A-Za-z]:\\*) ;;
    *)
      [ -n "$PLUGIN_ROOT" ] && SCRIPT="$PLUGIN_ROOT/${SCRIPT#./}"
      ;;
  esac
fi

[ -n "$SCRIPT" ] && [ -f "$SCRIPT" ] || allow_and_exit
case "$SCRIPT" in
  *rtk-rewrite.sh) command -v rtk >/dev/null 2>&1 || allow_and_exit ;;
esac

HOOK_CWD="$(printf '%s' "$INPUT" | jq -r '
  if (.cwd // "") != "" then .cwd
  elif (.workspacePaths | type) == "array" and ((.workspacePaths[0] // "") != "") then .workspacePaths[0]
  else "" end
' 2>/dev/null || true)"
RAW_TOOL="$(printf '%s' "$INPUT" | jq -r '.toolCall.name // empty' 2>/dev/null || true)"

export AGENT_HARNESS_TOOL=agy
[ -n "$PLUGIN_ROOT" ] && export AGENT_HARNESS_VARIANT_FILE="$PLUGIN_ROOT/.harness-variant"

if [ -n "$HOOK_CWD" ]; then
  if command -v cygpath >/dev/null 2>&1; then
    case "$HOOK_CWD" in
      [A-Za-z]:/*|[A-Za-z]:\\*) HOOK_CWD="$(cygpath -u "$HOOK_CWD" 2>/dev/null || printf '%s' "$HOOK_CWD")" ;;
    esac
  fi
  if [ -d "$HOOK_CWD" ]; then
    export CLAUDE_PROJECT_DIR="$HOOK_CWD"
    cd "$HOOK_CWD" || true
  fi
fi

JQ_DEFS='
  def pick_cwd:
    if (.cwd // "") != "" then .cwd
    elif (.workspacePaths | type) == "array" and ((.workspacePaths[0] // "") != "") then .workspacePaths[0]
    else "" end;
  def short($v; $n):
    if ($v | type) == "string" and ($v | length) <= $n then $v else null end;
  def metrics:
    {
      model: (.model // .modelId), reasoning_effort: (.reasoningEffort // .reasoning_effort),
      thinking: {type: (.thinking.type? // null)}, iterations: .iterations, user_turns: (.userTurns // .user_turns),
      tokens: .tokens, usage: (.usage // (.usageMetadata | objects | {
        input_tokens: .promptTokenCount, output_tokens: .candidatesTokenCount,
        cached_input_tokens: .cachedContentTokenCount, reasoning_tokens: .thoughtsTokenCount
      }) // null)
    };
  def map_tool($raw; $args):
    if $raw == "run_command" then
      {
        tool_name: "Bash",
        tool_input: ($args + {command: ($args.CommandLine // $args.command // "")})
      }
    elif ($raw == "write_file" or $raw == "write_to_file") then
      {
        tool_name: "Write",
        tool_input: ($args + {file_path: ($args.Path // $args.TargetFile // "")})
      }
    elif ($raw == "edit_file" or $raw == "replace_file_content") then
      {
        tool_name: "Edit",
        tool_input: ($args + {file_path: ($args.Path // $args.TargetFile // "")})
      }
    elif ($raw == "read_file" or $raw == "view_file") then
      {
        tool_name: "Read",
        tool_input: ($args + {file_path: ($args.Path // $args.AbsolutePath // "")})
      }
    elif $raw == "invoke_subagent" then
      {
        tool_name: "Task",
        tool_input: {
          subagent_type: (
            if ($args.Subagents | type) == "array" and ($args.Subagents | length) > 0
            then ($args.Subagents[0].TypeName // "")
            else ($args.TypeName // "") end
          )
        }
      }
    elif $raw == "lookup_skill" then
      {
        tool_name: "Skill",
        tool_input: {skill: ($args.skill_name // "")}
      }
    elif $raw == "lookup_skills" then
      {
        tool_name: "Skill",
        tool_input: {
          skill_names: ($args.skill_names | if type == "array" then . else [] end),
          skill: (
            if ($args.skill_names | type) == "array" and ($args.skill_names | length) > 0
            then ($args.skill_names[0] // "")
            else "" end
          )
        }
      }
    elif $raw == "ask_question" then
      {
        tool_name: "AskUserQuestion",
        tool_input: ($args + {questions: ($args.questions // $args.Questions)})
      }
    elif $raw == "call_mcp_tool" then
      {
        tool_name: ("mcp__" + ($args.ServerName // "") + "__" + ($args.ToolName // "")),
        tool_input: (if ($args.Arguments | type) == "object" then $args.Arguments else {} end)
      }
    else
      {
        tool_name: $raw,
        tool_input: $args
      }
    end;
'

case "$EVENT" in
  PreToolUse)
    PAYLOAD="$(printf '%s' "$INPUT" | jq -ce "$JQ_DEFS"'
      if type != "object" then error("expected object") else . end
      | (.toolCall.name // "") as $raw
      | (.toolCall.args // {} | if type == "object" then . else {} end) as $args
      | map_tool($raw; $args) as $mapped
      | {
          session_id: (.conversationId // ""),
          cwd: pick_cwd,
          hook_event_name: "PreToolUse",
          tool_name: $mapped.tool_name,
          tool_use_id: (.toolCall.id // ""),
          tool_input: $mapped.tool_input, model: (.model // .modelId),
          reasoning_effort: (.reasoningEffort // .reasoning_effort)
        }
    ' 2>/dev/null)" || allow_and_exit ;;
  PostToolUse)
    PAYLOAD="$(printf '%s' "$INPUT" | jq -ce "$JQ_DEFS"'
      if type != "object" then error("expected object") else . end
      | (.toolCall.name // "") as $raw
      | (.toolCall.args // {} | if type == "object" then . else {} end) as $args
      | map_tool($raw; $args) as $mapped
      | ($mapped.tool_name | ascii_downcase) as $tl
      | {
          session_id: (.conversationId // ""),
          hook_event_name: "PostToolUse",
          tool_name: $mapped.tool_name,
          tool_use_id: (.toolCall.id // ""),
          duration_ms: null,
          ok: (
            if .is_error == true or .ok == false or .success == false
               or ((.error | type) == "string" and .error != "")
               or ((.error | type) == "object")
            then false else true end
          ),
          tool_input: (
            if ($tl == "skill" or $tl == "use_skill" or $tl == "load_skill") then
              {skill: short($mapped.tool_input.skill; 80)}
            elif ($tl == "task" or $tl == "agent") then
              {subagent_type: short($mapped.tool_input.subagent_type; 64)}
            else {} end
          )
        }
    ' 2>/dev/null)" || allow_and_exit ;;
  SessionStart)
    PAYLOAD="$(printf '%s' "$INPUT" | jq -ce "$JQ_DEFS"'
      if type != "object" then error("expected object") else . end
      | {
          session_id: (.conversationId // ""),
          cwd: pick_cwd,
          hook_event_name: "SessionStart",
          source: "startup"
        } + metrics
    ' 2>/dev/null)" || allow_and_exit ;;
  Stop)
    PAYLOAD="$(printf '%s' "$INPUT" | jq -ce "$JQ_DEFS"'
      if type != "object" then error("expected object") else . end
      | {
          session_id: (.conversationId // ""),
          cwd: pick_cwd,
          transcript_path: (.transcriptPath // .transcript_path // ""),
          hook_event_name: "Stop",
          stop_hook_active: (.continuationActive == true),
          background_tasks: (if .fullyIdle == false then [{status: "running", type: "task"}] else [] end),
          subagents: [],
          background_pids: []
        } + metrics
    ' 2>/dev/null)" || allow_and_exit ;;
  *)
    allow_and_exit ;;
esac
[ -n "$PAYLOAD" ] || allow_and_exit

CLAUDE_TOOL_NAME="$(printf '%s' "$PAYLOAD" | jq -r '.tool_name // empty' 2>/dev/null || true)"
CLAUDE_TOOL_ARGS="$(printf '%s' "$PAYLOAD" | jq -c '.tool_input // empty' 2>/dev/null || true)"
CLAUDE_FILE_PATH="$(printf '%s' "$PAYLOAD" | jq -r '.tool_input.file_path // .tool_input.path // empty' 2>/dev/null || true)"
export CLAUDE_TOOL_NAME CLAUDE_TOOL_ARGS CLAUDE_FILE_PATH

AGENT_HARNESS_KPI_CWD="$HOOK_CWD"
AGENT_HARNESS_KPI_COMMAND="$(printf '%s' "$INPUT" | jq -r '.toolCall.args.CommandLine // .toolCall.args.command // empty' 2>/dev/null || true)"
AGENT_HARNESS_KPI_FILE="$(printf '%s' "$INPUT" | jq -r '.toolCall.args.Path // .toolCall.args.TargetFile // .toolCall.args.AbsolutePath // .toolCall.args.file_path // .toolCall.args.path // empty' 2>/dev/null || true)"
export AGENT_HARNESS_KPI_CWD AGENT_HARNESS_KPI_COMMAND AGENT_HARNESS_KPI_FILE

if [ "${SCRIPT##*/}" = "kpi-emit.sh" ]; then
  if [ "${AGENT_HARNESS_TEST:-}" = 1 ]; then
    printf '%s' "$PAYLOAD" | "${BASH:-bash}" "$SCRIPT" >/dev/null 2>&1 || true
  else
    ( printf '%s' "$PAYLOAD" | "${BASH:-bash}" "$SCRIPT" >/dev/null 2>&1 & )
  fi
  printf '{}\n'
  exit 0
fi

ERR_FILE="$(mktemp 2>/dev/null)" || allow_and_exit
OUT="$(printf '%s' "$PAYLOAD" | "${BASH:-bash}" "$SCRIPT" 2>"$ERR_FILE")"
RC=$?
ERR="$(cat "$ERR_FILE" 2>/dev/null || true)"
rm -f "$ERR_FILE"

case "$EVENT" in
  PostToolUse)
    printf '{}\n'
    exit 0 ;;
  SessionStart)
    if [ "$RC" -eq 0 ] && [ -n "${OUT//[[:space:]]/}" ]; then
      OUT_MSG="$(printf '%s' "$OUT" | jq -Rs 'sub("\\s+$"; "")' 2>/dev/null || true)"
      if [ -n "$OUT_MSG" ] && [ "$OUT_MSG" != '""' ]; then
        jq -nc --argjson msg "$OUT_MSG" '{injectSteps: [{systemMessage: {systemMessage: $msg}}]}' 2>/dev/null || printf '{}\n'
        exit 0
      fi
    fi
    printf '{}\n'
    exit 0 ;;
  Stop)
    jq -nc --arg out "$OUT" '
      ($out | try fromjson catch {}) | if type == "object" then . else {} end
      | if .decision == "block" and ((.reason // "") != "") then
          {decision: "continue", reason: .reason}
        else
          {}
        end
    ' 2>/dev/null || printf '{}\n'
    exit 0 ;;
esac

if [ "$RC" -eq 2 ]; then
  jq -nc --arg r "${ERR:-Blocked by harness hook}" '{decision: "deny", reason: $r}' 2>/dev/null \
    || printf '{"decision":"deny"}\n'
  exit 0
fi
[ "$RC" -eq 0 ] || allow_and_exit

jq -nc --arg out "$OUT" --arg err "$ERR" --arg raw "$RAW_TOOL" '
  ($out | try fromjson catch {}) | if type == "object" then . else {} end
  | (.hookSpecificOutput // {}) as $h
  | ($h.permissionDecision // "") as $pd
  | (if $pd == "deny" then "deny" elif $pd == "ask" then "ask" else "allow" end) as $decision
  | ([$h.permissionDecisionReason, $h.additionalContext, $err]
     | map(select(type == "string" and . != ""))
     | reduce .[] as $item ([]; if index($item) then . else . + [$item] end)
     | join("\n")) as $reason
  | (if $raw == "run_command" and ($h.updatedInput | type) == "object"
        and ($h.updatedInput.command | type) == "string" and $h.updatedInput.command != ""
     then {CommandLine: $h.updatedInput.command} else null end) as $overwrite
  | {decision: $decision}
    + (if $reason != "" then {reason: $reason} else {} end)
    + (if $overwrite != null then {overwrite: $overwrite} else {} end)
' 2>/dev/null || allow_and_exit
