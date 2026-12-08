#!/bin/bash -p
# cop-gate.sh mark|status|eol [options]: record or check the pre-PR cop review (see cop-review-gate.sh).
set -euo pipefail
here="$(CDPATH= cd -P -- "${BASH_SOURCE[0]%/*}" && builtin pwd -P)"
hook=""
for c in \
  "$here/../../.claude/hooks/cop-review-gate.sh" \
  "$here/hooks/cop-review-gate.sh" \
  "${HOME:-}/.claude/hooks/cop-review-gate.sh"
do
  [ -f "$c" ] || continue
  hook="$c"
  break
done
[ -n "$hook" ] || { printf '%s\n' "cop-gate: cop-review-gate.sh not found" >&2; exit 1; }
case "${1:-}" in
  mark | status | eol) ;;
  *) printf '%s\n' "usage: agent-harness cop-gate mark --verdict approve|block [--base <ref>] [--findings <n>] [--unverified \"<what>\"] | status | eol [--base <ref>]" >&2; exit 2 ;;
esac
builtin exec /bin/bash "$hook" "$@"
