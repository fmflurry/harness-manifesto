#!/usr/bin/env bash
# Pre-PR cop-review gate. pr-visual-report.sh runs `gate` on every gh pr create/new and az repos pr create/update.
#   cop-review-gate.sh mark --verdict approve|block [--base <ref>] [--findings <n>] [--unverified "<what>"] [--dir <d>]
#   cop-review-gate.sh status [--dir <d>]
#   cop-review-gate.sh eol [--base <ref>] [--dir <d>]
#   cop-review-gate.sh gate --dir <d> --host gh|az --op create|edit|update|check [--draft 0|1] [--base <ref>] [--title <t>]
#     (PR body on stdin)
# Exit 0 passes, 1 fails with the reasons on stderr, 2 is a usage error. Lines starting with "warning:" never fail.
# FMFLURRY_COP_GATE=off in the harness environment turns the gate off.
set -f
_src="${BASH_SOURCE[0]//\\//}"
case "$_src" in */*) _dir="${_src%/*}" ;; *) _dir=. ;; esac
# shellcheck source=.claude/hooks/goal-state.sh
[ ! -f "$_dir/goal-state.sh" ] || . "$_dir/goal-state.sh"

fail() { printf '%s\n' "cop-review-gate: $1" >&2; FAILED=1; }
warn() { printf '%s\n' "warning: cop-review-gate: $1" >&2; }
usage() { printf '%s\n' "usage: cop-review-gate.sh mark|status|eol|gate [options]; see the script header" >&2; exit 2; }

# Per worktree: --git-path resolves inside the worktree's own git dir.
marker_path() {
  local p
  p="$(git -C "$1" rev-parse --git-path fmflurry/cop-review 2>/dev/null)" || return 1
  p="${p%$'\r'}"
  case "$p" in /*|[A-Za-z]:/*|[A-Za-z]:\\*) printf '%s' "$p" ;; *) printf '%s/%s' "$1" "$p" ;; esac
}

# Prints the ref to diff against: origin/<b>, then <b>, then the remote default, then main or master.
resolve_base() {
  local dir="$1" b="${2#refs/heads/}" c
  b="${b#origin/}"
  if [ -n "$b" ]; then
    for c in "origin/$b" "$b"; do
      git -C "$dir" rev-parse --verify --quiet "$c^{commit}" >/dev/null && { printf '%s' "$c"; return 0; }
    done
    return 1
  fi
  c="$(git -C "$dir" symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null)" && { printf '%s' "$c"; return 0; }
  for c in origin/main origin/master main master; do
    git -C "$dir" rev-parse --verify --quiet "$c^{commit}" >/dev/null && { printf '%s' "$c"; return 0; }
  done
  return 1
}

# Prints the files whose numstat changes when CR at end of line is ignored: a line-ending rewrite.
eol_gap() {
  local dir="$1" base="$2" mb
  mb="$(git -C "$dir" merge-base "$base" HEAD 2>/dev/null)" || return 1
  awk -F'\t' '
    FNR == NR { plain[$3] = $1 "\t" $2; next }
    { strict[$3] = $1 "\t" $2 }
    END {
      for (f in plain) {
        s = (f in strict) ? strict[f] : "0\t0"
        if (plain[f] != s && plain[f] != "-\t-") print f
      }
    }
  ' <(git -C "$dir" -c core.quotepath=off diff --numstat --no-renames "$mb" HEAD) \
    <(git -C "$dir" -c core.quotepath=off diff --ignore-cr-at-eol --numstat --no-renames "$mb" HEAD) | sort
}

eol_policy_ok() {
  git -C "$1" cat-file -e HEAD:.gitattributes 2>/dev/null || return 1
  git -C "$1" show HEAD:.gitattributes 2>/dev/null | grep -Eq '(^|[[:space:]])(eol=|-?text([[:space:]=]|$))'
}

read_marker() {
  M_HEAD="" M_BASE="" M_VERDICT="" M_FINDINGS="" M_UNVERIFIED=""
  local f="$1" k v
  [ -f "$f" ] || return 1
  while IFS='=' read -r k v; do
    v="${v%$'\r'}"
    case "$k" in
      head) M_HEAD="$v" ;; base) M_BASE="$v" ;; verdict) M_VERDICT="$v" ;;
      findings) M_FINDINGS="$v" ;; unverified) M_UNVERIFIED="$v" ;;
    esac
  done <"$f"
  [ -n "$M_HEAD" ] && [ -n "$M_VERDICT" ]
}

section() {
  printf '%s\n' "$2" | awk -v h="$1" '
    $0 ~ ("^" h "[[:space:]]*$") { found = 1; next }
    found && /^##[^#]/ { exit }
    found { print }
  '
}

# Prints the lines of $2 that start with label $1 (after an optional list marker) and carry at least 8 characters.
reasoned_lines() {
  printf '%s\n' "$2" | sed -nE "s/^[[:space:]]*([-*][[:space:]]+(\[[ xX]\][[:space:]]+)?)?$1[[:space:]]*:[[:space:]]*(.*)$/\3/p" \
    | awk 'length($0) >= 8'
}

# Azure DevOps links #<n> to a work item and !<n> to a pull request.
ado_pr_refs() {
  printf '%s\n' "$1" | grep -Eio '(^|[^[:alnum:]_])(PRs?|pull[ -]?requests?|merge[ -]?requests?)[[:space:]]*:?[[:space:]]*#[0-9]+' \
    | sed -E 's/^[^[:alnum:]]//'
}

cmd_mark() {
  local dir="$PWD" verdict="" base="" findings="" unverified="" head f
  while [ $# -gt 0 ]; do
    case "$1" in
      --verdict) verdict="${2:-}"; shift 2 ;;
      --base) base="${2:-}"; shift 2 ;;
      --findings) findings="${2:-}"; shift 2 ;;
      --unverified) unverified="${2:-}"; shift 2 ;;
      --dir) dir="${2:-}"; shift 2 ;;
      *) usage ;;
    esac
  done
  case "$verdict" in approve | block) ;; *) printf '%s\n' "cop-review-gate: --verdict must be approve or block" >&2; exit 2 ;; esac
  case "$findings" in '' | *[!0-9]*) [ -z "$findings" ] || { printf '%s\n' "cop-review-gate: --findings takes a number" >&2; exit 2; } ;; esac
  if [ -n "$unverified" ] && [ "${#unverified}" -lt 8 ]; then
    printf '%s\n' "cop-review-gate: --unverified must say what could not be built or run locally" >&2; exit 2
  fi
  unverified="${unverified//$'\n'/ }"
  head="$(git -C "$dir" rev-parse HEAD 2>/dev/null)" || { printf '%s\n' "cop-review-gate: $dir is not a git checkout" >&2; exit 2; }
  head="${head%$'\r'}"
  base="$(resolve_base "$dir" "$base")" || { printf '%s\n' "cop-review-gate: cannot resolve the base branch; pass --base <target>" >&2; exit 2; }
  f="$(marker_path "$dir")"
  mkdir -p "${f%/*}"
  {
    printf 'head=%s\n' "$head"
    printf 'base=%s\n' "${base#origin/}"
    printf 'verdict=%s\n' "$verdict"
    printf 'findings=%s\n' "${findings:-0}"
    printf 'unverified=%s\n' "$unverified"
    printf 'date=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  } >"$f"
  printf '%s\n' "cop-review-gate: recorded $verdict for ${head:0:12} against ${base#origin/}"
}

cmd_status() {
  local dir="$PWD"
  while [ $# -gt 0 ]; do
    case "$1" in --dir) dir="${2:-}"; shift 2 ;; *) usage ;; esac
  done
  local f; f="$(marker_path "$dir")"
  [ -f "$f" ] || { printf '%s\n' "cop-review-gate: no cop review recorded for this checkout"; exit 1; }
  cat "$f"
  read_marker "$f" && [ "$M_HEAD" = "$(git -C "$dir" rev-parse HEAD 2>/dev/null)" ] && exit 0
  printf '%s\n' "cop-review-gate: the recorded review is stale (HEAD moved)"; exit 1
}

cmd_eol() {
  local dir="$PWD" base="" ref files
  while [ $# -gt 0 ]; do
    case "$1" in
      --base) base="${2:-}"; shift 2 ;;
      --dir) dir="${2:-}"; shift 2 ;;
      *) usage ;;
    esac
  done
  ref="$(resolve_base "$dir" "$base")" || { printf '%s\n' "cop-review-gate: cannot resolve the base branch; pass --base <target>" >&2; exit 2; }
  eol_policy_ok "$dir" || warn "no .gitattributes line-ending policy (add e.g. '* text=auto eol=lf' or per-type eol= rules)"
  files="$(eol_gap "$dir" "$ref")" || { printf '%s\n' "cop-review-gate: no merge base with $ref" >&2; exit 2; }
  [ -z "$files" ] && exit 0
  printf '%s\n' "cop-review-gate: line-ending rewrite against $ref (git diff --numstat differs from --ignore-cr-at-eol):" >&2
  printf '%s\n' "$files" | sed 's/^/  /' >&2
  exit 1
}

cmd_gate() {
  local dir="" host="" op="" draft=0 base="" title="" pr_head="" body cop head ref files waivers refs pr_base
  local finding_waivers head_ref f missing top local_ci
  while [ $# -gt 0 ]; do
    case "$1" in
      --dir) dir="${2:-}"; shift 2 ;;
      --host) host="${2:-}"; shift 2 ;;
      --op) op="${2:-}"; shift 2 ;;
      --draft) draft="${2:-0}"; shift 2 ;;
      --base) base="${2:-}"; shift 2 ;;
      --title) title="${2:-}"; shift 2 ;;
      --head) pr_head="${2:-}"; shift 2 ;;
      *) usage ;;
    esac
  done
  [ -n "$dir" ] && [ -n "$op" ] || usage
  [ "${FMFLURRY_COP_GATE:-on}" != off ] || exit 0
  git -C "$dir" rev-parse --git-dir >/dev/null 2>&1 || exit 0
  body="$(cat)"; body="${body//$'\r'/}"
  if [ -z "$host" ]; then
    host=gh
    git -C "$dir" remote get-url origin 2>/dev/null | grep -Eq 'dev\.azure\.com|visualstudio\.com' && host=az
  fi
  FAILED=0

  if [ "$host" = az ]; then
    refs="$(ado_pr_refs "$body"$'\n'"$title")"
    if [ -n "$refs" ]; then
      fail "Azure DevOps links #<n> to a work item; write !<n> for a pull request: $(printf '%s' "$refs" | tr '\n' ';' | sed 's/;$//')"
    fi
  fi
  case "$op" in create | check) ;; *) exit "$FAILED" ;; esac

  cop="$(section "## Cop review" "$body")"
  waivers="$(reasoned_lines 'Waiver' "$cop")"
  head="$(git -C "$dir" rev-parse HEAD 2>/dev/null)"
  head="${head%$'\r'}"
  if ! read_marker "$(marker_path "$dir")"; then
    fail "no cop review recorded for this checkout. Run /cop-review <base> on the full branch diff (git diff <base>...HEAD), fix the Important findings, then record it: agent-harness cop-gate mark --verdict approve|block --base <base>"
  elif [ "$M_HEAD" != "$head" ]; then
    fail "the cop review covers ${M_HEAD:0:12} but HEAD is ${head:0:12}; review the new commits and record the verdict again"
  elif [ -n "$pr_head" ] && {
      pr_head="${pr_head#refs/heads/}"
      head_ref="$(git -C "$dir" rev-parse --verify --quiet "refs/heads/$pr_head^{commit}" 2>/dev/null \
        || git -C "$dir" rev-parse --verify --quiet "refs/remotes/origin/$pr_head^{commit}" 2>/dev/null)"
      [ "$head_ref" != "$head" ]
    }; then
    fail "the PR head $pr_head is not the reviewed HEAD of this checkout; run the PR command from that branch's checkout after its own cop review"
  else
    pr_base="${base#refs/heads/}"; pr_base="${pr_base#origin/}"
    # A create without a base flag targets the remote default branch; a check without one trusts the record.
    if [ -z "$pr_base" ] && [ "$op" = create ]; then
      pr_base="$(resolve_base "$dir" "")" || pr_base=""
      pr_base="${pr_base#origin/}"
    fi
    if [ -n "$pr_base" ] && [ "$pr_base" != "$M_BASE" ]; then
      fail "the cop review was against $M_BASE but the PR targets $pr_base; review the full diff against $pr_base"
    fi
    finding_waivers="$(printf '%s\n' "$waivers" | grep -Eiv '^(eol|line[- ]ending|crlf)' | grep -c . || true)"
    if [ "$M_VERDICT" = block ] && [ "${finding_waivers:-0}" -lt "$(( ${M_FINDINGS:-0} > 0 ? ${M_FINDINGS:-0} : 1 ))" ]; then
      fail "the cop review verdict is block (${M_FINDINGS:-?} finding(s), ${finding_waivers:-0} waived). Fix them and review again, or waive each one in the PR body under ## Cop review with a line 'Waiver: <finding> - <reason>'"
    fi
    if [ -n "$M_UNVERIFIED" ]; then
      if [ "$op" = create ] && [ "$draft" != 1 ]; then
        fail "the change could not be built or run locally ($M_UNVERIFIED); open the PR as a draft (gh: --draft, az: --draft true)"
      fi
      [ -n "$(reasoned_lines 'Not verified locally' "$body")" ] \
        || fail "the PR body must say what could not be verified, on a line 'Not verified locally: <what and why>'"
    fi
  fi

  top="$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null)"; top="${top%$'\r'}"
  if [ -n "$top" ] && local_ci="$(local_ci_command "$top" 2>/dev/null)" \
    && [ "$(CLAUDE_PROJECT_DIR="$top" verification_policy)" = local ] && [ -z "$(local_ci_result "$top" "$head")" ]; then
    fail "this project has a local CI ($local_ci) that has not run on ${head:0:12}; run it before opening the PR: agent-harness local-ci run (unknown command: reinstall the harness CLI)"
  fi

  ref="$(resolve_base "$dir" "${pr_base:-${base:-$M_BASE}}")" || ref=""
  if [ -n "$ref" ]; then
    eol_policy_ok "$dir" || warn "no .gitattributes line-ending policy in the repository"
    if ! files="$(eol_gap "$dir" "$ref")"; then
      files=""
      warn "no merge base with $ref; the line-ending check did not run"
    fi
    if [ -n "$files" ]; then
      # Each rewritten file needs its own EOL waiver line naming it.
      missing=""
      while IFS= read -r f; do
        [ -n "$f" ] || continue
        printf '%s\n' "$waivers" | grep -Ei '^(eol|line[- ]ending|crlf)' | grep -Fq -- "$f" || missing="$missing $f"
      done <<<"$files"
      [ -z "$missing" ] \
        || fail "line-ending rewrite against $ref (restore the original endings, or waive each file under ## Cop review with 'Waiver: EOL <file> - <reason>'):$missing"
    fi
  else
    warn "cannot resolve the base branch; the line-ending check did not run"
  fi
  exit "$FAILED"
}

sub="${1:-}"; [ $# -gt 0 ] && shift
case "$sub" in
  mark) cmd_mark "$@" ;;
  status) cmd_status "$@" ;;
  eol) cmd_eol "$@" ;;
  gate) cmd_gate "$@" ;;
  *) usage ;;
esac
