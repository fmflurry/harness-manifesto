#!/bin/bash -p
# shellcheck disable=SC2016
# ship-merge.sh <pr> [--confirmed] [--method squash|rebase|merge] [--keep-branch]: merges only when GitHub-side rails pass; not a security boundary without branch protection.
set -euo pipefail
# shellcheck source=scripts/agent-harness/lib.sh
. "${BASH_SOURCE[0]%/*}/lib.sh"
usage="usage: ship-merge.sh <pr> [--confirmed] [--method squash|rebase|merge] [--keep-branch]"
pr="" confirmed="" method="" keep=""
while [ $# -gt 0 ]; do
  case "$1" in
    --confirmed) confirmed=--confirmed ;;
    --keep-branch) keep=1 ;;
    --method) [ $# -ge 2 ] || { echo "$usage" >&2; exit 2; }; method="$2"; shift ;;
    --method=*) method="${1#--method=}" ;;
    -*) echo "$usage" >&2; exit 2 ;;
    *) [ -z "$pr" ] || { echo "$usage" >&2; exit 2; }; pr="$1" ;;
  esac
  shift
done
[ -n "$pr" ] || { echo "$usage" >&2; exit 2; }

refuse() { echo "ship-merge refused: $1" >&2; exit 1; }

# Unset falls back to the repo's first allowed method. An explicit choice (flag or config) the repo does not allow falls back
# too, with a warning: a refusal there made an autonomous run retry the same rejected merge.
resolve_merge_method() {
  local want="$1" repo flags s r c allowed=() m
  case "$want" in "" | squash | rebase | merge) ;; *) refuse "unknown merge method '$want'; use squash, rebase or merge" ;; esac
  repo="$(gh_repo_name)" || refuse "cannot read repository for merge settings"
  flags="$(gh_cmd api "repos/$repo" --jq '"\(.allow_squash_merge) \(.allow_rebase_merge) \(.allow_merge_commit)"')" || refuse "cannot read merge settings of $repo"
  read -r s r c <<<"$flags"
  [ "$s" != true ] || allowed+=(squash)
  [ "$r" != true ] || allowed+=(rebase)
  [ "$c" != true ] || allowed+=(merge)
  [ "${#allowed[@]}" -gt 0 ] || refuse "$repo allows no merge method"
  [ -n "$want" ] || { echo "${allowed[0]}"; return 0; }
  for m in "${allowed[@]}"; do [ "$m" != "$want" ] || { echo "$want"; return 0; }; done
  echo "ship-merge: merge method '$want' is not allowed by $repo; using ${allowed[0]} (allowed: ${allowed[*]})" >&2
  echo "${allowed[0]}"
}

autonomous=0
if autonomy_on; then
  autonomous=1
  [ "$(goal_get '.pr // empty')" = "$pr" ] || refuse "the current goal is not bound to PR #$pr"
elif [ "$confirmed" != "--confirmed" ]; then
  refuse "autonomy is off and --confirmed was not given"
fi
view="$(gh_pr_view "$pr" state,baseRefName,isDraft,headRefOid,headRefName,isCrossRepository,files,body)" || refuse "cannot read PR #$pr"
base="$(base_branch)" || refuse "cannot resolve the base branch"
head="$(jq -r .headRefOid <<<"$view")"
branch="$(jq -r .headRefName <<<"$view")"
[ "$(jq -r .state <<<"$view")" = OPEN ] || refuse "PR #$pr is not OPEN"
[ "$(jq -r .isDraft <<<"$view")" = false ] || refuse "PR #$pr is draft; run gh pr ready after review"
[ "$(jq -r .baseRefName <<<"$view")" = "$base" ] || refuse "PR #$pr base is not $base"
[ "$(jq -r .isCrossRepository <<<"$view")" = false ] || refuse "PR #$pr comes from a fork"
[ "$branch" != "$base" ] || refuse "PR #$pr head branch is the base branch"

re="$(protected_regex)"
if [ -n "$re" ] && { autonomy_on || [ "$confirmed" != "--confirmed" ]; }; then
  hit="$(jq -r '.files[]?.path' <<<"$view" | grep -E -m1 -- "$re" || true)"
  [ -z "$hit" ] || refuse "PR #$pr touches protected path $hit; merge it by hand"
fi

problems="$(pr_problems "$pr" "$head" "$base")" || refuse "cannot query GitHub for PR #$pr"
budget_checks="$(sed -n 's/^ci-budget: //p' <<<"$problems")"
local_checks="$(sed -n 's/^ci-local: //p' <<<"$problems")"
problems="$(grep -vE '^ci-(budget|local): ' <<<"$problems" || true)"
[ -z "$problems" ] || refuse "$(tr '\n' ';' <<<"$problems")"
# A job GitHub refused to start for budget tested nothing. The owner trusts the local verification instead, and the
# passing code and security reviews the goal recorded for this exact head are its proof.
if [ -n "$budget_checks" ]; then
  [ "$(verification_policy)" != ci-first ] || refuse "ci-first requires CI on the PR head; budget prevented $budget_checks"
  local_reviews_pass "$pr" "$head" \
    || refuse "GitHub Actions did not start $budget_checks (account out of budget), and the goal records no passing code and security review of head ${head:0:8}; verify locally, then record both reviews"
  echo "ship-merge: CI did not run: GitHub Actions refused $budget_checks (account out of budget). Merging on the local verification and reviews of ${head:0:8}." >&2
fi
[ -z "$local_checks" ] \
  || echo "ship-merge: not waiting for GitHub Actions ($local_checks): ci:local is green on ${head:0:8}." >&2

merge_rc=0
method="$(resolve_merge_method "${method:-$(cfg_get '.mergeMethod // empty')}")" || exit 1
provenance_repo="$(gh_repo_name)" || refuse "cannot resolve PR repository"
provenance_view="$(gh_cmd api "repos/$provenance_repo/pulls/$pr" | jq -ce '{baseRefOid:.base.sha,headRefOid:.head.sha,body:(.body // "")}')" || refuse "cannot read PR provenance"
printf '%s\n' "$provenance_view" | node "$HARNESS_DIR/pr-provenance.mjs" merge-json "$pr" "$head" || refuse "commit provenance check failed"
if [ "$autonomous" = 1 ]; then
  # The checkout or session may have changed during the GitHub round trips.
  goal_scope_select "${CLAUDE_PROJECT_DIR:-$PWD}" "$PWD"
  goal_bind_file "$STATE_DIR" read || refuse "cannot resolve the current goal"
  autonomy_on && [ "$(goal_get '.pr // empty')" = "$pr" ] && [ "$GS_BRANCH" = "$branch" ] \
    || refuse "the current session has no active goal for this PR and branch"
fi
if [ "$method" = squash ] && jq -e '.body | contains("## Commit provenance")' <<<"$provenance_view" >/dev/null; then
  squash_body="$(jq -r .body <<<"$provenance_view")"
  gh_pr_merge "$pr" "$method" "$head" "$squash_body" || merge_rc=$?
else
  gh_pr_merge "$pr" "$method" "$head" || merge_rc=$?
fi
state="$(gh_pr_view "$pr" state | jq -r .state)" || state=unknown
[ "$state" = MERGED ] || refuse "merge failed (exit $merge_rc); PR state is $state"
if [ -n "$budget_checks" ]; then
  notice="⚠️ **Merged without CI.** GitHub Actions did not start \`$budget_checks\` on ${head:0:8}: the account is out of Actions budget (a failed payment or the spending limit). The merge relied on the local verification and the passing code and security reviews recorded for this head. Fix billing in Settings › Billing and plans, then re-run CI on $base to confirm."
  gh_cmd pr comment "$pr" --body "$notice" >/dev/null 2>&1 || echo "ship-merge: could not post the CI budget notice on PR #$pr" >&2
  goal_update --arg c "$budget_checks" '.ci_budget = $c' || true
  kpi_emit ship ci_budget=skipped "pr=$pr"
fi
if [ -n "$local_checks" ]; then
  notice="**Merged on local CI.** The project's \`ci:local\` passed on ${head:0:8}, so the merge did not wait for GitHub Actions: \`$local_checks\`. If one of them fails later, fix it on $base."
  gh_cmd pr comment "$pr" --body "$notice" >/dev/null 2>&1 || echo "ship-merge: could not post the local CI notice on PR #$pr" >&2
  goal_update --arg c "$local_checks" '.ci_local = $c' || true
  kpi_emit ship ci_local=pass "pr=$pr"
fi

bash -p "$HARNESS_DIR/ado-state.sh" merged "$branch" "$(jq -r '.body // ""' <<<"$view")" || true
kpi_emit ship outcome=merged "pr=$pr"
if slug="$(reg_find_by_pr "$pr" 2>/dev/null)"; then
  reg_update "$slug" '.status = "merged" | .reason = "teardown pending"'
  if goal_bind_registered_pr "$pr" && [ "$(goal_get '.pr // empty')" = "$pr" ]; then
    goal_update '.status = "merged" | .reason = "teardown pending" | del(.autonomy, .gate, .gate_reason)'
  fi
  cd "$(main_checkout)"
  action=teardown-merged-worktree
else
  action=cleanup
fi
if ! bash -p "$HARNESS_DIR/$action.sh" "$pr" ${keep:+--keep-branch}; then
  msg="PR #$pr merged; $action incomplete; rerun: agent-harness $action $pr${keep:+ --keep-branch}"
  echo "$msg" >&2
  bash -p "$NOTIFY" waiting "$msg" "$pr"
  exit 3
fi
if [ "$action" = cleanup ] && [ "$(goal_get '.pr // empty')" = "$pr" ]; then
  goal_update '.status = "done" | del(.autonomy, .gate, .gate_reason)'
fi
bash -p "$NOTIFY" "done" "PR #$pr merged" "$pr"
