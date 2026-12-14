#!/bin/bash -p
set -euo pipefail
src="${BASH_SOURCE[0]//\\//}"
# shellcheck source=scripts/agent-harness/goal-state.sh
. "${src%/*}/goal-state.sh"
verification_policy
