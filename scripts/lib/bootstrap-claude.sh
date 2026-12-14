#!/usr/bin/env bash
# PowerShell has already copied Claude's allowlist and applied the variant.
# Reuse the Unix installer for managed hooks and the scripts they invoke.
set -euo pipefail
REPO_DIR="$(cd "$(dirname "$0")/../.." && pwd -P)"
TARGET_CLAUDE="$(cd "${1:?missing Claude target}" && pwd -P)"
LOCAL_MODE="${2:?missing install mode}"
CLAUDE_TARGET_READY=1
case "$LOCAL_MODE" in 0|1) ;; *) exit 2 ;; esac
[ "$TARGET_CLAUDE" != "$REPO_DIR/.claude" ] || exit 2
ok() { printf 'OK   %s\n' "$*"; }
warn() { printf 'WARN %s\n' "$*" >&2; }
err() { printf 'ERROR %s\n' "$*" >&2; }
# shellcheck source=scripts/lib/install-agent-harness.sh
. "$REPO_DIR/scripts/lib/install-agent-harness.sh"
# shellcheck source=scripts/lib/claude-settings.sh
. "$REPO_DIR/scripts/lib/claude-settings.sh"
install_agent_harness_tree "$TARGET_CLAUDE/scripts/agent-harness"
merge_agent_harness_settings
if [ "$LOCAL_MODE" = 0 ]; then
  install_agent_harness_wrapper "$TARGET_CLAUDE"
fi
