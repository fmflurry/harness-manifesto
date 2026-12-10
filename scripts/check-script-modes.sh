#!/usr/bin/env bash
# Gate: a .sh file added or modified since the base ref, starting with a shebang, must be committed executable (100755).
# Windows checkouts do not record the exec bit, so such scripts otherwise fail on Linux/macOS with "Permission denied".
# Usage: check-script-modes.sh   (diffs HEAD against ${SCRIPT_MODES_BASE:-origin/master})
set -uo pipefail

ROOT="$(git rev-parse --show-toplevel)" || { echo "check-script-modes: not inside a git work tree" >&2; exit 1; }
cd "$ROOT" || { echo "check-script-modes: cannot cd to $ROOT" >&2; exit 1; }
BASE_REF="${SCRIPT_MODES_BASE:-origin/master}"
if ! BASE="$(git rev-parse --verify --quiet "$BASE_REF^{commit}")"; then
  echo "check-script-modes: base ref '$BASE_REF' not found" >&2
  exit 1
fi
BASE="$(git merge-base "$BASE" HEAD)" || { echo "check-script-modes: no merge base with HEAD" >&2; exit 1; }

BAD=()
while IFS= read -r file; do
  [[ "$(git show "HEAD:$file" 2>/dev/null | head -c 2)" == "#!" ]] || continue
  mode="$(git ls-tree HEAD -- "$file" | cut -d' ' -f1)"
  [[ "$mode" == "100755" ]] || BAD+=("$file")
done < <(git diff --name-only --diff-filter=AMR "$BASE" HEAD -- '*.sh')

if [[ ${#BAD[@]} -eq 0 ]]; then
  echo "check-script-modes: OK"
  exit 0
fi
for file in "${BAD[@]}"; do
  echo "$file: shell script with a shebang is not executable"
done
echo "Fix: git update-index --chmod=+x ${BAD[*]}"
exit 1
