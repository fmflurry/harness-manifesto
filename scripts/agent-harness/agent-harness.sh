#!/bin/bash -p
# Usage: agent-harness.sh verification-policy|local-ci|autonomy|goal|notify|ship-init|ship-merge|cleanup|prune-backups|prune-branches|teardown-merged-worktree|worktree-rm|report|pr-report|pr-report-check|pr-report-links|memory-lint|cop-gate|ado-state|kpi|eval|eval-create [args...]
for _fn in $(builtin compgen -A function); do builtin unset -f "$_fn"; done
builtin unset _fn
builtin set -euo pipefail
_src="${BASH_SOURCE[0]//\\//}"
case "$_src" in */*) _dir="${_src%/*}" ;; *) _dir=. ;; esac
dir="$(builtin cd -P "$_dir" && builtin pwd -P)"
# local-ci runs the project's own script, which needs the caller's toolchain.
[ "${1:-}" != local-ci ] || export AGENT_HARNESS_CALLER_PATH="$PATH"
if [ -f "$dir/.installed" ]; then
  PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
  # Node and jq can be outside the fixed CLI search path, especially on Git Bash.
  # Only use absolute locations recorded by the installer, never the caller's PATH.
  case "${1:-}" in
    kpi|eval|pr-report-check|local-ci)
      while IFS='=' read -r key exe; do
        case "$key" in NODE|JQ) ;; *) continue ;; esac
        if [[ "$exe" =~ ^[A-Za-z]: ]] && command -v cygpath >/dev/null; then
          exe="$(cygpath -u "$exe")" || continue
        fi
        if [[ "$exe" == /* && "$exe" != *:* && -x "$exe" ]]; then
          PATH="$PATH:${exe%/*}"
        fi
      done < "$dir/.installed" ;;
  esac
fi
case "${1:-}" in
  eval-create) shift; builtin exec node "$dir/eval-create.mjs" "$@" ;;
  pr-provenance) shift; builtin exec node "$dir/pr-provenance.mjs" "$@" ;;
  verification-policy | local-ci | autonomy | goal | notify | ship-init | ship-merge | cleanup | prune-backups | prune-branches | teardown-merged-worktree | worktree-rm | report | pr-report | pr-report-check | pr-report-links | memory-lint | cop-gate | ado-state | kpi | eval)
    sub="$1"; shift
    case "$sub" in ship-init | ship-merge | cleanup | teardown-merged-worktree | worktree-rm | goal) takes_repo=1 ;; *) takes_repo="" ;; esac
    args=("$@")
    if [ -z "$takes_repo" ] && [ "$#" -ge 2 ] && [ "${args[$# - 2]}" = --repo ]; then
      echo "agent-harness: $sub does not take --repo" >&2; exit 2
    fi
    if [ -n "$takes_repo" ] && [ "$#" -ge 2 ] && [ "${args[$# - 2]}" = --repo ]; then
      repo="${args[$# - 1]}"
      set -- "${args[@]:0:$# - 2}"
      [[ "$repo" == /* ]] || { echo "agent-harness: --repo needs an absolute path: $repo" >&2; exit 2; }
      real="$(builtin cd -P "$repo" 2>/dev/null && builtin pwd -P)" || { echo "agent-harness: --repo $repo is not a directory" >&2; exit 2; }
      top="$(git -C "$real" rev-parse --show-toplevel 2>/dev/null)" || { echo "agent-harness: --repo $repo is not a git checkout" >&2; exit 2; }
      top="$(builtin cd -P "$top" && builtin pwd -P)"
      [ "$top" = "$real" ] || { echo "agent-harness: --repo $repo is not the top level of a git checkout ($top is)" >&2; exit 2; }
      # Every session's guard reads this per-user list, so a push into the target repo's goal worktrees from any other
      # session takes the full check while that repo keeps goal files.
      if [ "$sub" = ship-init ]; then
        target="$(git -C "$real" worktree list --porcelain 2>/dev/null | sed -n '1s/^worktree //p')" || target=""
        if [ -n "$target" ]; then
          mkdir -p "$HOME/.agent-harness/goals-foreign"
          printf '%s\n' "$target" >"$HOME/.agent-harness/goals-foreign/$(printf '%s' "$target" | git hash-object --stdin)"
        fi
      fi
      builtin cd "$real"
      export CLAUDE_PROJECT_DIR="$real"
    fi
    [ -z "$takes_repo" ] || for a in "$@"; do
      case "$a" in --repo | --repo=*) echo "agent-harness: --repo goes last, as --repo <absolute path>" >&2; exit 2 ;; esac
    done
    builtin exec /bin/bash -p "$dir/$sub.sh" "$@" ;;
  *) echo "usage: agent-harness.sh verification-policy|local-ci|autonomy|goal|notify|ship-init|ship-merge|cleanup|prune-backups|prune-branches|teardown-merged-worktree|worktree-rm|report|pr-report|pr-report-check|pr-report-links|memory-lint|cop-gate|ado-state|kpi|eval|eval-create [args...]" >&2; exit 2 ;;
esac
