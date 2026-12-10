---
paths:
  - ".claude/hooks/**"
  - ".opencode/**"
  - "scripts/**"
  - ".github/workflows/**"
  - "**/*.sh"
  - "**/*.mjs"
  - "**/*.cjs"
  - "**/*.js"
  - "**/*.ts"
  - "**/*.mts"
  - "**/*.ps1"
---
# Windows & Cross-Platform Harness Guards

Harness hooks, scripts, and tests run on Linux, macOS, and Windows (Git Bash / MSYS2 + native Node.js). Every change touching hooks, scripts, workflows, or tooling MUST uphold these invariants.

## Paths (Important)

- **JS/TS:** Build and resolve filesystem paths with `path.join` / `path.resolve` / `os.tmpdir()` / `os.devNull`. Never hardcode `/`, `/tmp`, or `/dev/null`, and never assume POSIX separators. To disable global git config cross-platform, pass `GIT_CONFIG_GLOBAL: ""` (Git for Windows rejects `\\.\nul`).
- **Bash hooks & scripts:** Match absolute paths with `/*|[A-Za-z]:/*|[A-Za-z]:\\*`, never `/*` alone. Normalize `BASH_SOURCE[0]` backslashes (`_src="${BASH_SOURCE[0]//\\//}"`) before `${_src%/*}`, because Node `spawnSync` passes Windows backslash paths as `$0`. Convert Windows paths with `cygpath -u` before passing them to POSIX utilities or `cd`.
- **Hook registration:** Anchor repo-local Claude hooks on `"$CLAUDE_PROJECT_DIR/.claude/..."`, never `./.claude/...` or `.claude/...`.
- **Symlinks:** Never commit tracked symlinks with absolute targets, and guard symlink creation in tests when running on Windows runners without Developer Mode.

## Line Endings (Important)

- Keep `.gitattributes` enforcing `* text=auto eol=lf` and `*.sh text eol=lf`, with `eol=crlf` reserved strictly for `*.bat` and `*.cmd`.
- Strip trailing `\r` when reading values from git, `jq`, `/proc/*/winpid`, or key-value markers in bash (`v="${v%$'\r'}"`, `body="${body//$'\r'/}"`).
- Normalize `\r\n` to `\n` in cross-platform tests before splitting lines or comparing text output.

## Processes, Shells & Signals (Important)

- Prefer cross-platform Node APIs (`fs.rmSync`, `fs.mkdirSync`, `execFileSync`, `spawnSync`) over POSIX shell commands (`sh -c`, `rm -rf`, `ps -e -o`).
- In Git Bash hooks, never rely on a plain `kill "$pid"` alone to abort native Windows executables (`git.exe` outlives the MSYS shell handle and accumulates orphan processes). Use `kill_tree` (`taskkill //F //T //PID "$winpid"` via `/proc/$1/winpid`, falling back to `kill "$1"`).
- Give background `git` calls realistic timeouts (`>= 5s`, not `1s`) so cold Windows filesystem/defender scans do not prematurely kill valid queries.

## File Locks & Script Modes (Important)

- Close all file descriptors, streams, and child handles before renaming or deleting temp files or directories (`EBUSY` / `EPERM` on Windows).
- Commit every `.sh` file with a `#!` shebang as executable (`100755` via `git update-index --chmod=+x <file>`), because Windows checkouts do not record the POSIX execute bit.
