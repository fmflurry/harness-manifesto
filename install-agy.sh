#!/usr/bin/env bash
#
# install-agy.sh — build the harness plugin for Google Antigravity and install it
#
# Builds the Antigravity plugin from the repo and installs it into
# ~/.gemini/config/plugins/fmflurry-harness (or ./.agents/plugins/fmflurry-harness with --local).
#
# Flags:
#   --variant NAME     monolith (default) or conductor. orchestration is an alias.
#   --local            Install into ./.agents/plugins/fmflurry-harness (workspace scope)
#   --no-backup        Skip the backup of an existing installed plugin
#   --uninstall        Remove the installed Antigravity plugin
#   --status           Print the installed variant and exit
#   --help, -h
#
set -euo pipefail

_src="${BASH_SOURCE[0]:-$0}"
_src="${_src//\\//}"
REPO_DIR="$( cd "$( dirname "$_src" )" && pwd )"
PLUGIN_NAME="fmflurry-harness"
AGY_CONFIG_DIR="${AGY_CONFIG_DIR:-$HOME/.gemini/config}"

VARIANT_ARG=""
POSITIONAL_VARIANT=""
DO_LOCAL=0
NO_BACKUP=0
DO_UNINSTALL=0
DO_STATUS=0

step() { printf "\n==> %s\n" "$*"; }
info() { printf "    %s\n" "$*"; }
ok()   { printf "    OK   %s\n" "$*"; }
err()  { printf "    ERR  %s\n" "$*" >&2; }

print_help() { sed -n '3,15p' "$0" | sed 's/^# \{0,1\}//'; }

normalize_variant() {
    local value
    value="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
    case "$value" in
        conductor|orchestration|1) printf 'conductor' ;;
        monolith|2) printf 'monolith' ;;
        *) return 1 ;;
    esac
}

while [ $# -gt 0 ]; do
    case "$1" in
        --variant)
            if [ $# -lt 2 ] || [ -z "${2:-}" ]; then
                err "--variant needs conductor or monolith"
                exit 2
            fi
            VARIANT_ARG="$2"
            shift
            ;;
        --variant=*) VARIANT_ARG="${1#--variant=}" ;;
        --local)     DO_LOCAL=1 ;;
        --no-backup) NO_BACKUP=1 ;;
        --uninstall) DO_UNINSTALL=1 ;;
        --status)    DO_STATUS=1 ;;
        conductor|Conductor|CONDUCTOR|monolith|Monolith|MONOLITH|orchestration|Orchestration|ORCHESTRATION|1|2)
            if [ -n "$POSITIONAL_VARIANT" ]; then
                err "only one variant name is allowed"
                exit 2
            fi
            POSITIONAL_VARIANT="$1"
            ;;
        --help|-h)   print_help; exit 0 ;;
        *) err "unknown flag: $1"; print_help; exit 2 ;;
    esac
    shift
done

if [ "$DO_LOCAL" = "1" ]; then
    BASE_DIR="$PWD/.agents"
else
    BASE_DIR="$AGY_CONFIG_DIR"
fi
PLUGINS_DIR="$BASE_DIR/plugins"
PLUGIN_DST="$PLUGINS_DIR/$PLUGIN_NAME"
BACKUP_ROOT="$BASE_DIR/_pre_install_backups"

print_agy_variant() {
    local marker raw
    if [ ! -e "$PLUGIN_DST" ] && [ ! -L "$PLUGIN_DST" ]; then
        printf 'agy: %s (not installed)\n' "$PLUGIN_DST"
        return 0
    fi
    marker="$PLUGIN_DST/.harness-variant"
    if [ ! -f "$marker" ]; then
        printf 'agy: %s (not recorded)\n' "$PLUGIN_DST"
        return 0
    fi
    raw="$(tr '[:upper:]' '[:lower:]' < "$marker" | tr -d '[:space:]')"
    case "$raw" in
        conductor|orchestration) printf 'agy: %s Conductor\n' "$PLUGIN_DST" ;;
        monolith) printf 'agy: %s Monolith\n' "$PLUGIN_DST" ;;
        "") printf 'agy: %s (not recorded)\n' "$PLUGIN_DST" ;;
        *) printf 'agy: %s unknown (%s)\n' "$PLUGIN_DST" "$raw" ;;
    esac
}

if [ "$DO_STATUS" = "1" ]; then
    print_agy_variant
    exit 0
fi

if [ "$DO_LOCAL" = "1" ]; then
    repo_real="$(cd "$REPO_DIR" && pwd -P)"
    pwd_real="$(pwd -P)"
    if [ "$pwd_real" = "$repo_real" ]; then
        err "refusing --local install inside the harness repository checkout"
        exit 1
    fi
fi

if [ -L "$PLUGINS_DIR" ]; then
    err "$PLUGINS_DIR is a symlink; refusing to write through it"
    exit 1
fi
if [ -L "$PLUGIN_DST" ]; then
    err "$PLUGIN_DST is a symlink; refusing to remove or overwrite it"
    exit 1
fi

backup_existing() {
    [ "$NO_BACKUP" = "1" ] && { info "backup skipped (--no-backup)"; return 0; }
    [ -e "$PLUGIN_DST" ] || return 0
    local dest
    mkdir -p "$BACKUP_ROOT"
    dest="$(mktemp -d "$BACKUP_ROOT/$(date +%Y%m%d-%H%M%S)-XXXXXX")"
    cp -pR "$PLUGIN_DST" "$dest/$PLUGIN_NAME"
    ok "backup at $dest/$PLUGIN_NAME"
}

if [ "$DO_UNINSTALL" = "1" ]; then
    step "Uninstall $PLUGIN_DST"
    if [ ! -e "$PLUGIN_DST" ]; then
        info "nothing to remove"
        exit 0
    fi
    backup_existing
    rm -rf "$PLUGIN_DST"
    ok "removed"
    exit 0
fi

if [ -n "$POSITIONAL_VARIANT" ] && [ -n "$VARIANT_ARG" ]; then
    pos_norm="$(normalize_variant "$POSITIONAL_VARIANT")" || {
        err "unknown variant '${POSITIONAL_VARIANT}': use conductor or monolith"
        exit 2
    }
    flag_norm="$(normalize_variant "$VARIANT_ARG")" || {
        err "unknown variant '${VARIANT_ARG}': use conductor or monolith"
        exit 2
    }
    if [ "$pos_norm" != "$flag_norm" ]; then
        err "variant '${POSITIONAL_VARIANT}' conflicts with --variant '${VARIANT_ARG}'"
        exit 2
    fi
    VARIANT="$pos_norm"
elif [ -n "$VARIANT_ARG" ]; then
    VARIANT="$(normalize_variant "$VARIANT_ARG")" || {
        err "unknown variant '${VARIANT_ARG}': use conductor or monolith (orchestration is an alias of conductor)"
        exit 2
    }
elif [ -n "$POSITIONAL_VARIANT" ]; then
    VARIANT="$(normalize_variant "$POSITIONAL_VARIANT")" || {
        err "unknown variant '${POSITIONAL_VARIANT}': use conductor or monolith"
        exit 2
    }
elif [ -n "${HARNESS_VARIANT:-}" ]; then
    VARIANT="$(normalize_variant "$HARNESS_VARIANT")" || {
        err "unknown variant '${HARNESS_VARIANT}': use conductor or monolith (orchestration is an alias of conductor)"
        exit 2
    }
else
    VARIANT="monolith"
fi

command -v node >/dev/null 2>&1 || { err "node is required"; exit 1; }

BUILD="$(mktemp -d)"
trap 'rm -rf "$BUILD"' EXIT

step "Build Antigravity plugin ($VARIANT)"
node "$REPO_DIR/scripts/build-agy.mjs" --out "$BUILD/$PLUGIN_NAME" --variant "$VARIANT"
[ -f "$BUILD/$PLUGIN_NAME/plugin.json" ] || { err "build produced no plugin.json"; exit 1; }

step "Install -> $PLUGIN_DST"
mkdir -p "$PLUGINS_DIR"
backup_existing
rm -rf "$PLUGIN_DST"
cp -R "$BUILD/$PLUGIN_NAME" "$PLUGIN_DST"
ok "installed $(tr -d '[:space:]' < "$PLUGIN_DST/.harness-variant")"

if [ "$DO_LOCAL" != "1" ]; then
    # shellcheck disable=SC1091
    source "$REPO_DIR/scripts/lib/install-agent-harness.sh"
    root="$(agent_harness_cursor_root)"
    install_agent_harness_tree "$root/scripts/agent-harness"
    install_agent_harness_wrapper "$root"
    info "Use agent-harness from ${AGENT_HARNESS_BIN_DIR:-$HOME/.local/bin} (add that directory to PATH if the command is not found)."
fi

if command -v agy >/dev/null 2>&1; then
    step "Next steps"
    info "agy plugin validate \"$PLUGIN_DST\""
    info "agy plugin list"
    info "agy agents"
fi
