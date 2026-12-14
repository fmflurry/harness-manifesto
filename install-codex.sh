#!/usr/bin/env bash
# Install the native Codex plugin without replacing any host's agent-harness wrapper.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
exec node "$here/scripts/codex/install.mjs" "$@"
