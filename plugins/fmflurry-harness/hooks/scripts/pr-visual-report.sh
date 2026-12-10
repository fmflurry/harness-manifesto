#!/usr/bin/env bash
# PreToolUse (Bash): block a gh or az pull-request body that has no ## Visual report section.
# Check mode: pr-visual-report.sh --check [--body-file path]
# Hook mode reads the PreToolUse JSON on stdin. Allow prints nothing. Deny prints hook JSON.
# A docs typo or a version bump only may pass with a checked Skip line and a reason.
# A PR create (and --check) also needs a fresh cop review of HEAD: see cop-review-gate.sh.
set -f
VISUAL_ALLOW_RELATIVE=0
_hook_src="${BASH_SOURCE[0]//\\//}"
case "$_hook_src" in */*) _hook_dir="${_hook_src%/*}" ;; *) _hook_dir=. ;; esac
# shellcheck source=goal-state.sh
. "$_hook_dir/goal-state.sh" 2>/dev/null || true

say() { REASON="$1"; printf '%s\n' "$1" >&2; }

visual_ok() {
  local body="$1" section skip_line reason
  body="${body//$'\r'/}"
  section="$(printf '%s\n' "$body" | awk '
    /^## Visual report[[:space:]]*$/ { found=1; next }
    found && /^##[^#]/ { exit }
    found { print }
  ')"
  if ! printf '%s\n' "$body" | grep -Eq '^## Visual report[[:space:]]*$'; then
    say "pr-visual-report: PR body is missing a ## Visual report section"
    return 1
  fi
  # GitHub resolves a relative link in a PR body against /pull/<n> or /compare/, so it opens a compare page.
  # Azure DevOps PRs (inspect sets VISUAL_ALLOW_RELATIVE=1) keep relative links: pr-report-links only knows GitHub URLs.
  if [ "${VISUAL_ALLOW_RELATIVE:-0}" != 1 ] \
    && printf '%s\n' "$section" | grep -Eq "(\]\(<?|(src|href)=[\"']?)[[:space:]]*(\.{0,2}/)?docs/pr-reports/"; then
    say "pr-visual-report: report links must be absolute URLs pinned to a commit (relative links open GitHub's compare page). Run agent-harness pr-report-links after committing the report."
    return 1
  fi
  if printf '%s\n' "$section" | grep -Eq '^[[:space:]]*[-*] \[[xX]\][[:space:]]+Report([^[:alnum:]]|$)' \
    && printf '%s\n' "$section" | grep -Eq 'docs/pr-reports/[A-Za-z0-9._-]+\.html' \
    && printf '%s\n' "$section" | grep -Eq '!\[[^]]*\]\(|<img[[:space:]]'; then
    return 0
  fi
  skip_line="$(printf '%s\n' "$section" | grep -E '^[[:space:]]*[-*] \[[xX]\][[:space:]]+Skip([^[:alnum:]]|$)' | head -n 1 || true)"
  if [ -n "$skip_line" ]; then
    reason="${skip_line#*Reason:}"
    if [ "$reason" = "$skip_line" ]; then
      say "pr-visual-report: skip needs a reason after Reason:"
      return 1
    fi
    reason="${reason#"${reason%%[![:space:]]*}"}"
    reason="${reason%"${reason##*[![:space:]]}"}"
    if [ "${#reason}" -lt 8 ]; then
      say "pr-visual-report: skip reason must say why this PR is a docs typo or a version bump"
      return 1
    fi
    say "pr-visual-report: skip recorded; only a docs typo or a version bump may skip"
    return 0
  fi
  say "pr-visual-report: ## Visual report needs a checked Report line, a docs/pr-reports/<slug>.html link, and an embedded PNG, or a checked Skip line with a reason"
  return 1
}

memory_ok() {
  local lint="$_hook_dir/memory-lint.sh" out
  [ -f "$lint" ] || return 0
  out="$(printf '%s\n' "$1" | bash "$lint" --body - "$2" 2>&1 >/dev/null)" && return 0
  say "$(printf '%s\n' "$out" | grep -v 'warning:' | head -n 5)"
  return 1
}

cop_ok() {
  local gate="$_hook_dir/cop-review-gate.sh" out head="${PR_SOURCE:-${PR_HEAD:-}}"
  if [ ! -f "$gate" ]; then
    [ "${FMFLURRY_COP_GATE:-on}" = off ] && return 0
    say "pr-visual-report: cop-review-gate.sh is missing next to this hook; reinstall the harness"
    return 1
  fi
  [ "$CMD_DIR" = "${2:-}" ] || [ -z "${PR_HEAD:-}" ] || head=""
  out="$(printf '%s\n' "$1" | bash "$gate" gate --dir "$2" --host "${PR_HOST:-}" --op "${PR_OP:-check}" \
    --draft "${PR_DRAFT:-0}" --base "${COP_BASE:-}" --title "${PR_TITLE:-}" --head "${head#*:}" 2>&1 >/dev/null)" && {
    [ -z "$out" ] || printf '%s\n' "$out" >&2
    return 0
  }
  say "$(printf '%s\n' "$out" | grep -v '^warning:' | head -n 8)"
  return 1
}

provenance_helper() {
  local candidate
  for candidate in "$_hook_dir/../../scripts/agent-harness/pr-provenance.mjs" "$_hook_dir/../scripts/agent-harness/pr-provenance.mjs" "${HOME:-}/.config/opencode/scripts/agent-harness/pr-provenance.mjs" "${HOME:-}/.local/share/fmflurry-harness/pr-provenance.mjs"; do
    if [ -f "$candidate" ]; then printf '%s' "$candidate"; return; fi
  done
}

provenance_merge_ok() {
  local helper ref="" a output expected="" next=0 method=""
  helper="$(provenance_helper)"
  [ -n "$helper" ] || { say "pr-provenance: helper missing; reinstall the harness"; return 1; }
  for a in "$@"; do
    if [ "$next" = 1 ]; then expected="$a"; next=0; continue; fi
    case "$a" in
      --squash) say "pr-provenance: use agent-harness ship-merge for squash merges"; return 1 ;;
      --rebase|--merge) method="$a" ;;
      --match-head-commit) next=1 ;;
      --match-head-commit=*) expected="${a#*=}" ;;
      [0-9]*|https://github.com/*/pull/[0-9]*) [ -z "$ref" ] || { say "pr-provenance: ambiguous PR reference"; return 1; }; ref="$a" ;;
      --subject|--body|--body-file|-s|-b|-F|--repo|-R|--repo=*|-R*) say "pr-provenance: merge from the target checkout with a PR number or URL and standard flags"; return 1 ;;
      -*) ;;
      *) say "pr-provenance: merge with a PR number or GitHub URL"; return 1 ;;
    esac
  done
  [ -n "$method" ] || { say "pr-provenance: choose --rebase or --merge, or use agent-harness ship-merge for squash"; return 1; }
  [ "$next" = 0 ] && [[ "$expected" =~ ^[a-f0-9]{40,64}$ ]] || { say "pr-provenance: merge requires --match-head-commit with the current PR head SHA"; return 1; }
  [ "${CMD_DIR:-}" != "?" ] || { say "pr-provenance: cannot tell which checkout this merge runs in"; return 1; }
  output="$(cd "${CMD_DIR:-$HOOK_CWD}" && HARNESS_GH_COMMAND="$PROVENANCE_GH" node "$helper" merge "$ref" "$expected" 2>&1)" && return 0
  say "$output"
  return 1
}

provenance_ok() {
  local body="$1" dir="$2" base="${PR_PROVENANCE_BASE:-}" helper candidate output
  git -C "$dir" remote get-url origin >/dev/null 2>&1 || return 0
  if [ -n "$base" ]; then
    base="origin/${base#origin/}"
  else
    base="$(git -C "$dir" symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null || true)"
    if [ -z "$base" ]; then
      for candidate in origin/main origin/master; do
        if git -C "$dir" rev-parse --verify "$candidate^{commit}" >/dev/null 2>&1; then base="$candidate"; break; fi
      done
    fi
  fi
  [ -n "$base" ] || { say "pr-provenance: fetch the origin base branch before checking the PR body"; return 1; }
  helper="$(provenance_helper)"
  [ -n "$helper" ] || { say "pr-provenance: helper missing; reinstall the harness"; return 1; }
  output="$(cd "$dir" && printf '%s\n' "$body" | node "$helper" check "$base" HEAD - 2>&1)" && return 0
  say "$output"
  return 1
}

section_between() {
  local heading="$1"
  printf '%s\n' "$2" | awk -v heading="$heading" '
    $0 ~ ("^" heading "[[:space:]]*$") { found=1; next }
    found && /^##[^#]/ { exit }
    found { print }
  '
}

metrics_warn() {
  local body="$1" section visual skip_line missing="" label wall_line active_line
  body="${body//$'\r'/}"
  section="$(section_between "## Metrics" "$body")"
  visual="$(section_between "## Visual report" "$body")"
  if [ -z "$section" ]; then
    skip_line="$(printf '%s\n' "$visual" | grep -E '^[[:space:]]*[-*] \[[xX]\][[:space:]]+Skip([^[:alnum:]]|$)' | head -n 1 || true)"
    if [ -n "$skip_line" ]; then
      return 0
    fi
    if printf '%s\n' "$visual" | grep -Eq '\|[[:space:]]*Wall[[:space:]]*\|'; then
      section="$visual"
    fi
  fi
  if [ -z "$section" ]; then
    say "pr-report-check: warning: metrics missing"
    return 0
  fi
  for label in Wall Active Sessions Tokens; do
    printf '%s\n' "$section" | grep -Eq "\\|[[:space:]]*${label}[[:space:]]*\\|" || missing="${missing}${label} "
  done
  if [ -n "$missing" ]; then
    say "pr-report-check: warning: metrics partial (missing ${missing% })"
    return 0
  fi
  wall_line="$(printf '%s\n' "$section" | grep -Ei '^[[:space:]]*\|[[:space:]]*Wall[[:space:]]*\|' | head -n 1 || true)"
  active_line="$(printf '%s\n' "$section" | grep -Ei '^[[:space:]]*\|[[:space:]]*Active[[:space:]]*\|' | head -n 1 || true)"
  if printf '%s\n' "$section" | grep -Eq 'Status:[[:space:]]*partial' \
    || printf '%s\n' "$wall_line" | grep -Eiq '[[:space:]]n/a[[:space:]]*\|' \
    || printf '%s\n' "$active_line" | grep -Eiq '[[:space:]]n/a[[:space:]]*\|'; then
    say "pr-report-check: warning: metrics partial"
  fi
  return 0
}

read_body_file() {
  local f="$1" dir="$2" path
  case "$f" in
    ''|'-'|*'..'*) say "pr-visual-report: body file must be a literal path inside the work tree"; return 1 ;;
  esac
  case "$f" in
    /*|[A-Za-z]:/*|[A-Za-z]:\\*) path="$f" ;;
    *) path="$dir/$f" ;;
  esac
  [ -f "$path" ] || { say "pr-visual-report: cannot read body file $f"; return 1; }
  BODY="$(cat -- "$path")" || { say "pr-visual-report: cannot read body file $f"; return 1; }
}

# Sets TOKENS. Returns 1 when the command has a substitution the hook will not expand.
tokenize() {
  local s="$1"
  local i=0 n=${#s} c state=none cur="" nxt
  TOKENS=()
  while [ "$i" -lt "$n" ]; do
    c="${s:i:1}"
    case "$state" in
      none|raw)
        case "$c" in
          [[:space:]])
            if [ "$state" = raw ]; then TOKENS+=("$cur"); cur=""; state=none; fi
            ;;
          '|'|'&'|';')
            if [ "$state" = raw ]; then TOKENS+=("$cur"); cur=""; state=none; fi
            nxt="${s:i+1:1}"
            if [ "$c" = "|" ] && [ "$nxt" = "|" ]; then TOKENS+=("||"); i=$((i + 1))
            elif [ "$c" = "&" ] && [ "$nxt" = "&" ]; then TOKENS+=("&&"); i=$((i + 1))
            else TOKENS+=("$c"); fi
            ;;
          '('|')'|'\\'|'$'|'`') return 1 ;;
          "'") state=single ;;
          '"') state=double ;;
          '#')
            if [ "$state" = none ]; then break; fi
            cur+="$c"; state=raw
            ;;
          *) cur+="$c"; state=raw ;;
        esac
        ;;
      single)
        if [ "$c" = "'" ]; then state=raw; else cur+="$c"; fi
        ;;
      double)
        if [ "$c" = "\\" ]; then
          nxt="${s:i+1:1}"
          case "$nxt" in
            '$'|'`'|'"'|'\\') return 1 ;;
            *) cur+="$nxt"; i=$((i + 1)) ;;
          esac
        elif [ "$c" = '$' ] || [ "$c" = '`' ]; then
          return 1
        elif [ "$c" = '"' ]; then
          state=raw
        else
          cur+="$c"
        fi
        ;;
    esac
    i=$((i + 1))
  done
  if [ "$state" = single ] || [ "$state" = double ]; then return 1; fi
  if [ "$state" = raw ]; then TOKENS+=("$cur"); fi
  return 0
}

is_sep() {
  case "$1" in
    '&&'|'||'|'|'|';'|'&') return 0 ;;
    *) return 1 ;;
  esac
}

# Last matching flag wins. mode is required or optional.
take_body_flags() {
  local mode="$1" i=0 a check_dir
  shift
  PR_PROVENANCE_BASE=""
  PR_HEAD=""
  KIND=""
  PAYLOAD=""
  PR_DRAFT=0
  PR_TITLE=""
  PR_SOURCE=""
  COP_BASE=""
  while [ "$i" -lt "$#" ]; do
    a="${*:$((i + 1)):1}"
    case "$a" in
      --base|-B)
        i=$((i + 1)); PR_PROVENANCE_BASE="${*:$((i + 1)):1}"; COP_BASE="$PR_PROVENANCE_BASE" ;;
      --base=*) PR_PROVENANCE_BASE="${a#*=}"; COP_BASE="$PR_PROVENANCE_BASE" ;;
      -B?*) PR_PROVENANCE_BASE="${a#-B}"; COP_BASE="$PR_PROVENANCE_BASE" ;;
      --target-branch)
        i=$((i + 1)); COP_BASE="${*:$((i + 1)):1}" ;;
      --target-branch=*) COP_BASE="${a#*=}" ;;
      -t)
        i=$((i + 1))
        if [ "${PR_HOST:-}" = az ]; then COP_BASE="${*:$((i + 1)):1}"; else PR_TITLE="${*:$((i + 1)):1}"; fi ;;
      -t?*)
        if [ "${PR_HOST:-}" = az ]; then COP_BASE="${a#-t}"; else PR_TITLE="${a#-t}"; fi ;;
      --title)
        i=$((i + 1)); PR_TITLE="${*:$((i + 1)):1}" ;;
      --title=*) PR_TITLE="${a#*=}" ;;
      --draft|-d)
        if [ "$a" = -d ] && [ "${PR_HOST:-}" = az ]; then
          # az: -d is --description.
          i=$((i + 1)); KIND=text; PAYLOAD="${*:$((i + 1)):1}"
        else
          # A bare flag is a draft; a following boolean word sets it. Anything unknown is not a draft (fail closed).
          PR_DRAFT=1
          case "$(printf '%s' "${*:$((i + 2)):1}" | tr '[:upper:]' '[:lower:]')" in
            true|yes|on|y|1) i=$((i + 1)) ;;
            false|no|off|n|0) PR_DRAFT=0; i=$((i + 1)) ;;
            -*|'') ;;
            *) [ "${PR_HOST:-}" = az ] && { PR_DRAFT=0; i=$((i + 1)); } ;;
          esac
        fi ;;
      --draft=*)
        case "$(printf '%s' "${a#*=}" | tr '[:upper:]' '[:lower:]')" in true|yes|on|y|1) PR_DRAFT=1 ;; *) PR_DRAFT=0 ;; esac ;;
      --head|-H)
        i=$((i + 1)); PR_HEAD="${*:$((i + 1)):1}" ;;
      --head=*) PR_HEAD="${a#*=}" ;;
      -H?*) PR_HEAD="${a#-H}" ;;
      --source-branch|-s)
        if [ "${PR_HOST:-}" = az ]; then i=$((i + 1)); PR_SOURCE="${*:$((i + 1)):1}"; fi ;;
      --source-branch=*) PR_SOURCE="${a#*=}" ;;
      --body-file|-F|--description-file)
        i=$((i + 1))
        a="${*:$((i + 1)):1}"
        [ -n "$a" ] || { say "pr-visual-report: body file flag needs a path"; return 1; }
        KIND=file
        PAYLOAD="$a"
        ;;
      --body-file=*|--description-file=*)
        KIND=file
        PAYLOAD="${a#*=}"
        ;;
      --body|-b|--description)
        i=$((i + 1))
        a="${*:$((i + 1)):1}"
        [ -n "$a" ] || { say "pr-visual-report: body flag needs a value"; return 1; }
        KIND=text
        PAYLOAD="$a"
        ;;
      --body=*|--description=*)
        KIND=text
        PAYLOAD="${a#*=}"
        ;;
    esac
    i=$((i + 1))
  done
  if [ -z "$KIND" ]; then
    # A title-only az update still gets the Azure DevOps reference lint.
    if [ "$mode" = optional ]; then
      [ -n "$PR_TITLE" ] && [ "${PR_HOST:-}" = az ] && { cop_ok "" "$CMD_DIR" || return 1; }
      return 0
    fi
    say "pr-visual-report: pass the PR body with --body-file or a single quoted --body (or --description)"
    return 1
  fi
  # The body file is read where the command runs; the checks read the PR head's registered worktree when --head names one.
  [ "$CMD_DIR" != "?" ] || { say "pr-visual-report: cannot tell which checkout this PR command runs in; run it from the checkout, or prefix exactly one cd <absolute path> && (no CDPATH, pushd, popd, cd -, ~, || or bare relative path)"; return 1; }
  check_dir="$CMD_DIR"
  if [ -n "$PR_HEAD" ]; then check_dir="$(goal_branch_worktree "$CMD_DIR" "${PR_HEAD#*:}" 2>/dev/null)" || check_dir="$CMD_DIR"; fi
  if [ "$KIND" = file ]; then
    read_body_file "$PAYLOAD" "$CMD_DIR" || return 1
  else
    BODY="$PAYLOAD"
  fi
  visual_ok "$BODY" || return 1
  memory_ok "$BODY" "$check_dir" || return 1
  provenance_ok "$BODY" "$check_dir" || return 1
  cop_ok "$BODY" "$check_dir" || return 1
  metrics_warn "$BODY"
}

skip_flags() {
  local j="$1" t
  while [ "$j" -lt "${#TOKENS[@]}" ]; do
    t="${TOKENS[$j]}"
    is_sep "$t" && break
    case "$t" in
      --repo|--hostname|--jq|--output|--query|--subscription|-R|-o)
        j=$((j + 2)); continue ;;
      --repo=*|--hostname=*|--jq=*|--output=*|--query=*|--subscription=*)
        j=$((j + 1)); continue ;;
      -*) j=$((j + 1)); continue ;;
      *) break ;;
    esac
  done
  SKIP_AT="$j"
}

args_until_sep() {
  local j="$1"
  ARGS=()
  while [ "$j" -lt "${#TOKENS[@]}" ]; do
    is_sep "${TOKENS[$j]}" && break
    ARGS+=("${TOKENS[$j]}")
    j=$((j + 1))
  done
}

# Sets CMD_DIR, the checkout the PR command runs in. Allow-list: the session cwd, or exactly one leading
# `[VAR=...] cd <dir> && gh ...`. Any other cd, or a word that can change directory out of sight
# (eval, exec, source, builtin, pushd, popd; a \cd already fails tokenize), makes it unknown ("?").
resolve_cmd_dir() {
  local i=0 j=0 n=${#TOKENS[@]} t cds=0 d
  CMD_DIR="$HOOK_CWD"
  for ((i = 0; i < n; i++)); do
    t="${TOKENS[$i]}"
    case "${t##*/}" in
      cd) cds=$((cds + 1)) ;;
      eval | exec | source | builtin | pushd | popd) CMD_DIR="?"; return 0 ;;
      .) if [ "$i" -eq 0 ] || is_sep "${TOKENS[$((i - 1))]}"; then CMD_DIR="?"; return 0; fi ;;
    esac
  done
  [ "$cds" -gt 0 ] || return 0
  while [ "$j" -lt "$n" ] && [[ "${TOKENS[$j]}" =~ ^[A-Za-z_][A-Za-z0-9_]*= ]]; do
    [[ "${TOKENS[$j]}" != CDPATH=* ]] || { CMD_DIR="?"; return 0; }
    j=$((j + 1))
  done
  d="${TOKENS[$((j + 1))]:-}" t="${TOKENS[$((j + 3))]:-}"
  CMD_DIR="?"
  [ "$cds" -eq 1 ] && [ "${TOKENS[$j]}" = cd ] && [ "${TOKENS[$((j + 2))]:-}" = "&&" ] || return 0
  [ "${t##*/}" = gh ] || [[ "${t##*/}" == gh-* ]] || return 0
  # bash resolves any other relative target through CDPATH (possibly exported), which the hook cannot see.
  case "$d" in *'$'*) return 0 ;; /*|[A-Za-z]:/*|[A-Za-z]:\\*) ;; ./* | ../* | . | ..) d="$HOOK_CWD/$d" ;; *) return 0 ;; esac
  d="$(cd "$d" 2>/dev/null && pwd -P)" && [ -n "$d" ] && CMD_DIR="$d"
  return 0
}

inspect() {
  local i=0 n=${#TOKENS[@]} cmdpos=1 t base
  REACHED=0
  resolve_cmd_dir
  while [ "$i" -lt "$n" ]; do
    t="${TOKENS[$i]}"
    if is_sep "$t"; then cmdpos=1; i=$((i + 1)); continue; fi
    if [ "$cmdpos" -eq 1 ]; then
      if [[ "$t" =~ ^[A-Za-z_][A-Za-z0-9_]*= ]]; then i=$((i + 1)); continue; fi
      base="${t##*/}"
      if [ "$base" = "command" ] || [ "$base" = "env" ] || [ "$base" = "time" ]; then
        i=$((i + 1)); continue
      fi
      # gh-* covers token wrappers such as gh-isag that exec gh.
      if [ "$base" = "gh" ] || [[ "$base" == gh-* ]]; then
        PROVENANCE_GH="$t"
        skip_flags $((i + 1))
        if [ "${TOKENS[$SKIP_AT]:-}" = "pr" ]; then
          case "${TOKENS[$((SKIP_AT + 1))]:-}" in create | new | edit) REACHED=$((REACHED + 1)) ;; esac
          case "${TOKENS[$((SKIP_AT + 1))]:-}" in
            create|new)
              PR_HOST=gh PR_OP=create
              args_until_sep $((SKIP_AT + 2))
              take_body_flags required ${ARGS[@]+"${ARGS[@]}"} || return 1
              ;;
            edit)
              PR_HOST=gh PR_OP=edit
              args_until_sep $((SKIP_AT + 2))
              take_body_flags optional ${ARGS[@]+"${ARGS[@]}"} || return 1
              ;;
            merge)
              for ((k=i+1; k<SKIP_AT; k++)); do
                case "${TOKENS[$k]}" in --repo|-R|--repo=*|-R*) say "pr-provenance: run merge from the target checkout without --repo"; return 1 ;; esac
              done
              args_until_sep $((SKIP_AT + 2))
              provenance_merge_ok ${ARGS[@]+"${ARGS[@]}"} || return 1
              ;;
          esac
        fi
      elif [ "$base" = "az" ]; then
        VISUAL_ALLOW_RELATIVE=1
        skip_flags $((i + 1))
        if [ "${TOKENS[$SKIP_AT]:-}" = "repos" ] && [ "${TOKENS[$((SKIP_AT + 1))]:-}" = "pr" ]; then
          case "${TOKENS[$((SKIP_AT + 2))]:-}" in
            create)
              PR_HOST=az PR_OP=create
              args_until_sep $((SKIP_AT + 3))
              take_body_flags required ${ARGS[@]+"${ARGS[@]}"} || return 1
              ;;
            update)
              PR_HOST=az PR_OP=update
              args_until_sep $((SKIP_AT + 3))
              take_body_flags optional ${ARGS[@]+"${ARGS[@]}"} || return 1
              ;;
          esac
        fi
      fi
      cmdpos=0
    fi
    i=$((i + 1))
  done
  return 0
}

looks_like_pr() {
  local skeleton
  skeleton="$(printf '%s\n' "$1" | sed -e "s/'[^']*'//g" -e 's/"[^"]*"//g')"
  printf '%s\n' "$skeleton" | grep -Eq '(^|[^[:alnum:]_.-])(gh(-[[:alnum:]_-]+)?[[:space:]]+pr[[:space:]]+(create|edit|new|merge)|az[[:space:]]+repos[[:space:]]+pr[[:space:]]+(create|update))([^[:alnum:]_]|$)'
}

emit_deny() {
  local r="${1:-${REASON:-pr-visual-report: PR body failed the Visual report check}}"
  local kpi="$_hook_dir/kpi-emit.sh"
  [ -f "$kpi" ] && "$kpi" guard_block "guard=pr-visual-report" >/dev/null 2>&1 || true
  [ -n "${REASON:-}" ] || printf '%s\n' "$r" >&2
  if command -v jq >/dev/null 2>&1; then
    jq -n --arg r "$r" '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:$r}}'
  fi
  exit 0
}

if [ "${1:-}" = "--check" ]; then
  shift
  HOOK_CWD="${PWD}"
  case "${1:-}" in
    --body-file)
      [ -n "${2:-}" ] || { say "usage: pr-visual-report.sh --check [--body-file path]"; exit 2; }
      read_body_file "$2" "$HOOK_CWD" || exit 1
      ;;
    --body-file=*)
      read_body_file "${1#--body-file=}" "$HOOK_CWD" || exit 1
      ;;
    '')
      BODY="$(cat)"
      ;;
    *)
      say "usage: pr-visual-report.sh --check [--body-file path]"
      exit 2
      ;;
  esac
  if visual_ok "$BODY" && memory_ok "$BODY" "$HOOK_CWD" && provenance_ok "$BODY" "$HOOK_CWD" \
    && PR_OP=check cop_ok "$BODY" "$HOOK_CWD"; then
    metrics_warn "$BODY"
    exit 0
  fi
  exit 1
fi

input="$(cat 2>/dev/null || true)"
command -v jq >/dev/null 2>&1 || exit 0
cmd="$(printf '%s' "$input" | jq -r '.tool_input.command // empty' 2>/dev/null || true)"
[ -n "$cmd" ] || exit 0
HOOK_CWD="$(printf '%s' "$input" | jq -r '.cwd // empty' 2>/dev/null || true)"
[ -n "$HOOK_CWD" ] || HOOK_CWD="${PWD}"

count_prs() { grep -oE '(^|[^[:alnum:]_.-])gh(-[[:alnum:]_-]+)?[[:space:]]+pr[[:space:]]+(create|new|edit)([^[:alnum:]_]|$)' | wc -l | tr -d ' '; }
# Unquoted mentions always count; quoted ones count when a word in the line can run a string as a command.
RAW_PRS="$(printf '%s\n' "$cmd" | sed -e "s/'[^']*'//g" -e 's/"[^"]*"//g' | count_prs)"
if printf '%s\n' "$cmd" | grep -Eq '(^|[^[:alnum:]_.-])(sh|bash|zsh|dash|ksh|fish|eval|exec|xargs|env|sudo|su|nohup|timeout|ssh|script|watch|parallel)([^[:alnum:]_.-]|$)'; then
  RAW_PRS="$(printf '%s\n' "$cmd" | count_prs)"
fi
if ! tokenize "$cmd"; then
  if looks_like_pr "$cmd" || [ "${RAW_PRS:-0}" -gt 0 ]; then
    emit_deny "pr-visual-report: cannot read the PR body (substitution or expansion). Pass --body-file or a single quoted --body."
  fi
  exit 0
fi
if ! inspect; then
  emit_deny "${REASON:-pr-visual-report: PR body failed the Visual report check}"
fi
# A gh pr create/new/edit the parser did not reach in command position (sh -c, env -C, xargs, if/then, a brace
# group, a newline-separated script) escapes the checks above: fail closed.
if [ "${RAW_PRS:-0}" -gt "${REACHED:-0}" ]; then
  emit_deny "pr-visual-report: run gh pr create/edit directly (optionally after one cd <dir> &&), not through sh -c, env, xargs, exec, if/then, a brace group or a multi-line script."
fi
exit 0
