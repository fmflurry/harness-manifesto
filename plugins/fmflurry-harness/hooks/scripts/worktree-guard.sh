#!/usr/bin/env bash
node "$(dirname "$0")/worktree-guard.mjs" || {
  echo 'Cannot verify the worktree. Check the harness installation and Node.' >&2
  exit 2
}
