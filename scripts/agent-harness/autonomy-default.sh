#!/bin/bash -p
# Sourced by the CLI. Never read a project setting to grant consent.
autonomy_private_path() {
  local mode
  [ -O "$1" ] && [ ! -L "$1" ] || return 1
  case "${OSTYPE:-}" in
    msys*|cygwin*|win32*) return 0 ;;
    darwin*|*bsd*) mode="$(stat -f %Lp "$1")" || return 1 ;;
    *) mode="$(stat -c %a "$1")" || return 1 ;;
  esac
  [[ "$mode" =~ ^[0-7]+$ ]] && (( (8#$mode & 0022) == 0 ))
}

autonomy_default_on() {
  local dir="${HOME:-}/.agent-harness" file="${HOME:-}/.agent-harness/autonomy-default"
  [[ "${HOME:-}" == /* ]] && [ -d "$dir" ] && autonomy_private_path "$dir" &&
    [ -f "$file" ] && autonomy_private_path "$file" &&
    printf 'on\n' | cmp -s - "$file"
}

autonomy_default_command() {
  local dir="${HOME:-}/.agent-harness" file="${HOME:-}/.agent-harness/autonomy-default" tmp
  if [ "$#" -gt 1 ]; then echo "usage: autonomy default [on|off|status]" >&2; return 2; fi
  case "${1-status}" in
    on|off)
      if [[ "${HOME:-}" != /* ]] || [ -L "$dir" ] ||
         ! (umask 077; mkdir -p "$dir") || ! autonomy_private_path "$dir" ||
         [ -L "$file" ] || { [ -e "$file" ] && { [ ! -f "$file" ] || [ ! -O "$file" ]; }; }; then
        echo "Unsafe autonomy preference path" >&2
        return 1
      fi
      tmp="$(mktemp "$dir/.autonomy-default.XXXXXX")" || return 1
      if ! printf '%s\n' "$1" >"$tmp" || ! mv -f "$tmp" "$file"; then
        rm -f "$tmp"
        return 1
      fi ;;
    status) ;;
    *) echo "usage: autonomy default [on|off|status]" >&2; return 2 ;;
  esac
  if autonomy_default_on; then echo "autonomy default: on"; else echo "autonomy default: off"; fi
}

# Apply only while creating a goal. Reading status, resuming, or updating criteria
# must never start another four-hour window.
new_goal_autonomy() {
  local goal="$1" session="${autonomy_session:-}"
  if [ "$GS_KIND" != branch ] || [[ ! "$session" =~ ^[A-Za-z0-9._:-]{1,200}$ ]] ||
     [[ ! "$goal" =~ [^[:space:]] ]]; then
    echo null
    return
  fi
  if [ -f "$GOAL_FILE" ] && jq -e --arg goal "$goal" '.goal == $goal and .status != "done"' "$GOAL_FILE" >/dev/null; then
    if goal_is_autonomous "$session"; then jq -c '.autonomy' "$GOAL_FILE"; else echo null; fi
    return
  fi
  if autonomy_default_on; then autonomy_grant; else echo null; fi
}
