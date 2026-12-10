#!/bin/bash -p
# memory-lint.sh [--body FILE|-] [ROOT]: run the memory-lint hook on the project's docs/memory.
set -euo pipefail
_src="${BASH_SOURCE[0]//\\//}"
case "$_src" in */*) _dir="${_src%/*}" ;; *) _dir=. ;; esac
here="$(CDPATH= cd -P -- "$_dir" && builtin pwd -P)"
hook=""
for c in \
  "$here/../../.claude/hooks/memory-lint.sh" \
  "$here/hooks/memory-lint.sh" \
  "${HOME:-}/.claude/hooks/memory-lint.sh"
do
  [ -f "$c" ] || continue
  hook="$c"
  break
done
[ -n "$hook" ] || { printf '%s\n' "memory-lint: memory-lint.sh not found" >&2; exit 1; }
builtin exec /bin/bash "$hook" "$@"
