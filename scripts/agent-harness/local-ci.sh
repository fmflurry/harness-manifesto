#!/bin/bash -p
# local-ci.sh run|status: run the project's own ci:local on the committed HEAD before its PR opens.
# Exit 0: green on this exact HEAD, no GitHub Actions wait. 1: red, not run, or ci-first, so wait for GitHub CI as usual.
# 2: usage error or uncommitted files. 3: the project has no local CI.
set -euo pipefail
src="${BASH_SOURCE[0]//\\//}"
# shellcheck source=scripts/agent-harness/goal-state.sh
. "${src%/*}/goal-state.sh"

case "${1:-}" in run | status) [ $# -eq 1 ] ;; *) false ;; esac || { echo "usage: agent-harness local-ci run|status" >&2; exit 2; }
top="$(git rev-parse --show-toplevel 2>/dev/null)" || { echo "local-ci: not a git checkout" >&2; exit 2; }
top="${top%$'\r'}"
command="$(local_ci_command "$top")" || { echo "local-ci: this project has no ci:local script; wait for GitHub CI as usual"; exit 3; }
if [ "$(CLAUDE_PROJECT_DIR="$top" verification_policy)" = ci-first ]; then
  echo "local-ci: verificationPolicy is ci-first; '$command' is left to CI, wait for GitHub CI"; exit 1
fi
head="$(git -C "$top" rev-parse HEAD)"; head="${head%$'\r'}"
record="$(local_ci_record "$top" "$head")"

green() { echo "local-ci: '$command' is green on ${head:0:12}; do not wait for GitHub Actions"; exit 0; }
red() { echo "local-ci: $1; wait for GitHub CI"; exit 1; }

if [ "$1" = status ]; then
  case "$(local_ci_result "$top" "$head")" in
    pass) green ;;
    fail) red "'$command' failed on ${head:0:12}" ;;
    *) red "'$command' has not run on ${head:0:12}; run agent-harness local-ci run" ;;
  esac
fi

dirty="$(git -C "$top" status --porcelain -- . ':(exclude).reviews')"
[ -z "$dirty" ] || { printf 'local-ci: commit, stash or move these files first; the result must describe the commit:\n%s\n' "$dirty" >&2; exit 2; }

mkdir -p "${record%/*}"
# An interrupted rerun must not leave an earlier pass behind.
rm -f "$record"
save() { printf 'result=%s\ncommand=%s\ndate=%s\n' "$1" "$command" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$record"; }

read -r -a argv <<<"$command"
rc=0
# The installed dispatcher pins PATH; the project's toolchain is on the caller's.
( cd "$top" && PATH="${AGENT_HARNESS_CALLER_PATH:-$PATH}" exec "${argv[@]}" ) </dev/null || rc=$?
if [ "$rc" != 0 ]; then
  save fail; red "'$command' failed (exit $rc) on ${head:0:12}"
fi
if [ "$(git -C "$top" rev-parse HEAD | tr -d '\r')" != "$head" ] || [ -n "$(git -C "$top" status --porcelain --untracked-files=no)" ]; then
  save fail; red "'$command' passed but changed tracked files or HEAD, so it did not test ${head:0:12}"
fi
save pass
green
