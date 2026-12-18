#!/bin/bash -p
# shellcheck disable=SC2016
# ship-init.sh <type> <scope> <desc> [--goal "<text>"] | --adopt <pr> [--goal "<text>"]: create the goal's worktree from the
# default branch (or the PR head), record it in the goal registry and print its path.
set -euo pipefail
# shellcheck source=scripts/agent-harness/lib.sh
_here="${BASH_SOURCE[0]//\\//}"
. "${_here%/*}/lib.sh"
usage='usage: ship-init.sh <type> <scope> <desc> [--goal "<text>"] | --adopt <pr> [--goal "<text>"]'
die() { echo "ship-init: $1" >&2; exit 1; }

adopt="" goal="" pos=()
while [ $# -gt 0 ]; do
  case "$1" in
    --goal) [ $# -ge 2 ] || { echo "$usage" >&2; exit 2; }; goal="$2"; shift ;;
    --adopt) [ $# -ge 2 ] && [[ "$2" =~ ^[0-9]+$ ]] || { echo "$usage" >&2; exit 2; }; adopt="$2"; shift ;;
    -*) echo "$usage" >&2; exit 2 ;;
    *) pos+=("$1") ;;
  esac
  shift
done
if [ -n "$adopt" ]; then
  [ "${#pos[@]}" -eq 0 ] || { echo "$usage" >&2; exit 2; }
else
  [ "${#pos[@]}" -eq 3 ] || { echo "$usage" >&2; exit 2; }
  [[ "${pos[0]}" =~ ^(feat|fix|refactor|docs|test|chore|perf|ci)$ ]] || die "bad type '${pos[0]}'"
  [[ "${pos[1]}" =~ ^[a-z0-9]+$ ]] || die "bad scope '${pos[1]}'"
  [[ "${pos[2]}" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]] || die "bad description '${pos[2]}'"
  branch="${pos[0]}/${pos[1]}-${pos[2]}"
fi

M="$(main_checkout)" || die "not inside a git repository"
g() { git -C "$M" "$@"; }
common="$(g rev-parse --path-format=absolute --git-common-dir)" || die "cannot resolve the git dir"

base="$(cfg_get '.base // empty')"
[ -n "$base" ] || base="$(g symbolic-ref --short -q refs/remotes/origin/HEAD 2>/dev/null | sed 's@^origin/@@' || true)"
[ -n "$base" ] || base="$(base_branch)" || die "cannot resolve the default branch"

pr=null
merged_oid=""
if [ -n "$adopt" ]; then
  view="$(gh_pr_view "$adopt" state,headRefName,headRefOid,isCrossRepository,baseRefName)" || die "cannot read PR #$adopt"
  [ "$(jq -r '.isCrossRepository' <<<"$view")" = false ] || die "PR #$adopt comes from a fork"
  branch="$(jq -r '.headRefName // empty' <<<"$view")"
  { [ -n "$branch" ] && [ "$branch" != "$base" ]; } || die "PR #$adopt head branch is '${branch:-empty}'"
  pr="$adopt"
  if [ "$(jq -r .state <<<"$view")" = MERGED ]; then
    [ "$(jq -r .baseRefName <<<"$view")" = "$base" ] || die "PR #$pr was not merged into $base"
    merged_oid="$(jq -er '.headRefOid | select(length > 0)' <<<"$view")" || die "missing merged head"
  else
    g fetch origin "$branch" >/dev/null 2>&1 || die "cannot fetch $branch"
    if g worktree list --porcelain | grep -qx "branch refs/heads/$branch"; then die "$branch is checked out in another checkout"; fi
    start="origin/$branch"
  fi
else
  g fetch origin "$base" >/dev/null 2>&1 || die "cannot fetch origin $base"
  start="origin/$base"
fi

slug="$(reg_slug "$branch")"
[[ "$slug" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || die "branch '$branch' does not give a safe registry name"
reg="$(reg_path "$slug")"
if [ -f "$reg" ]; then
  existing="$(jq -r '.path // empty' "$reg" 2>/dev/null || true)"
  [ "$(jq -r '.status // empty' "$reg" 2>/dev/null || true)" != active ] || die "goal $slug is already active ($existing)"
  { [ -z "$existing" ] || [ ! -d "$existing" ]; } || die "goal $slug still records worktree $existing"
fi

if [ -n "$merged_oid" ]; then
  [ ! -e "$reg" ] && ! reg_find_by_pr "$pr" >/dev/null || die "PR #$pr already registered"
  via=git
  path="$(g worktree list --porcelain | awk -v ref="refs/heads/$branch" '/^worktree / {p=substr($0,10)} $1=="branch" && $2==ref {print p}')"
  case "$path" in
    "$HOME"/.codex/worktrees/[0-9a-f][0-9a-f][0-9a-f][0-9a-f]/"${M##*/}") ;;
    *) die "no unique Codex checkout for merged PR #$pr" ;;
  esac
  [ "$(cd "$path" && pwd -P)" = "$path" ] || die "cannot verify $path"
  goal_scope_resolve "$path"
  [ "$GS_REPO" = "$common" ] && [ "$GS_BRANCH" = "$branch" ] || die "checkout does not match PR #$pr"
  goal_bind_file "$STATE_DIR" read || die "cannot check existing goal"
  [ ! -e "$GOAL_FILE" ] || die "checkout already has a goal"
  [ "$(git -C "$path" rev-parse HEAD)" = "$merged_oid" ] || die "checkout moved since merge"
  changes="$(git -C "$path" status --porcelain --untracked-files=all)" || die "cannot inspect checkout"
  [ -z "$changes" ] || die "uncommitted or untracked content in $path"
elif orca_managed; then
  via=orca
  "$ORCA" worktree create --repo "path:$M" --name "$slug" --base-branch "$start" --setup skip --json >/dev/null || die "orca worktree create failed"
  listing="$(orca_worktrees)" || die "cannot list orca worktrees"
  cands="$(jq -r --arg n "$slug" --arg r "$M" '
    .result.worktrees[]? | select(.isMainWorktree != true and .path != $r)
      | select((.path | endswith("/" + $n)) or ((.branch // "") | sub("^refs/heads/"; "") | (. == $n or endswith("/" + $n))))
      | .path' <<<"$listing")"
  path="$cands"
  if [ -z "$cands" ] || [ "$(wc -l <<<"$cands")" -ne 1 ] || [ ! -d "$path" ]; then
    while IFS= read -r p; do [ -z "$p" ] || echo "ship-init: orphan worktree, not recorded: $p" >&2; done <<<"$cands"
    die "orca does not list exactly one worktree named $slug"
  fi
  [ "$(git -C "$path" rev-parse --path-format=absolute --git-common-dir)" = "$common" ] || die "$path is not a worktree of $M"
  git -C "$path" branch -m "$branch" || die "cannot rename branch in $path to $branch"
  [ -z "$adopt" ] || git -C "$path" branch --set-upstream-to="origin/$branch" "$branch" >/dev/null
else
  via=git
  path="$M-wt/$slug"
  mkdir -p "$(dirname "$path")"
  if [ -n "$adopt" ]; then
    if g show-ref --verify --quiet "refs/heads/$branch"; then
      g worktree add "$path" "$branch" >/dev/null 2>&1 || die "git worktree add failed"
      git -C "$path" merge --ff-only "origin/$branch" >/dev/null 2>&1 || die "local $branch diverges from origin/$branch (worktree left at $path)"
    else
      g worktree add --track -b "$branch" "$path" "origin/$branch" >/dev/null 2>&1 || die "git worktree add failed"
    fi
  else
    g worktree add "$path" -b "$branch" "$start" >/dev/null 2>&1 || die "git worktree add failed"
  fi
fi

path="$(cd "$path" && pwd -P)" || die "cannot resolve $path"
mkdir -p "$(dirname "$reg")"
tmp="$(mktemp "$reg.XXXXXX")"
jq -n --arg goal "${goal:-$branch}" --arg branch "$branch" --arg slug "$slug" --arg path "$path" --arg base "$base" --arg via "$via" \
  --argjson pr "$pr" --arg oid "$merged_oid" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  '{v:1, goal:$goal, slug:$slug, branch:$branch, path:$path, base:$base, via:$via, pr:$pr, head_oid:$oid, status:(if $oid == "" then "active" else "merged" end), reason:"", report:"", created_at:$at}' \
  >"$tmp" || { rm -f "$tmp"; die "cannot write the registry entry $reg"; }
if [ -n "$merged_oid" ]; then
  ln "$tmp" "$reg" || { rm -f "$tmp"; die "cannot register $slug"; }
  rm -f "$tmp"
  echo "$path"
  exit 0
fi
mv "$tmp" "$reg"

mkdir -p "$STATE_DIR"
goal_scope_resolve "$path"
[ "$GS_KIND" != none ] || die "cannot key goal state for $path"
goal_bind_file "$STATE_DIR"
if [ -f "$GOAL_FILE" ] && [ "$(jq -r '.status // empty' "$GOAL_FILE" 2>/dev/null)" = active ]; then
  die "goal state for $branch at $path is already active"
fi
# shellcheck source=scripts/agent-harness/autonomy-default.sh
. "$HARNESS_DIR/autonomy-default.sh"
grant="$(new_goal_autonomy "${goal:-$branch}")"
jq -n --argjson grant "$grant" --arg goal "${goal:-$branch}" --arg branch "$branch" --arg slug "$slug" --argjson pr "$pr" --arg base "$base" \
  '{goal:$goal, criteria:[], branch:$branch, slug:$slug, pr:$pr, base:$base, head_sha:"",
    fix_iterations:0, max_fix_iterations:10, last_fingerprint:"", reviews:{}, stop_blocks:0, total_blocks:0, status:"active", reason:"", backup_branches:[]}
    | if $grant then .autonomy = $grant else . end' >"$GOAL_FILE"
exclude_state_dir
log="$(goal_decisions_path "$STATE_DIR")"
mkdir -p "$(dirname "$log")"
# The slug was free (checked above), so a log left under it belongs to an earlier goal: keep that trail in the archive.
[ ! -s "$log" ] || decisions_archive "$slug" >&2 || true
[ -s "$log" ] || printf 'ts\tphase\tdecision\twhy\tevidence\tresult\n' >"$log"
bash -p "$HARNESS_DIR/ado-state.sh" start "$branch" "$goal" || true
AGENT_HARNESS_KPI_CWD="$path" kpi_emit session_bind || true
echo "$path"
echo "slug=$slug" >&2
