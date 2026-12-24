#!/usr/bin/env bash
# Common Claude settings merger for install.sh and bootstrap.ps1.
# shellcheck disable=SC2088 # Claude expands the literal tilde in installed commands.
merge_agent_harness_settings() {
    [ "$CLAUDE_TARGET_READY" = "1" ] || return 0
    local settings="$TARGET_CLAUDE/settings.json"
    [ -f "$settings" ] || return 0

    if ! command -v jq >/dev/null 2>&1; then
        warn "jq not found — skipping agent-harness settings merge into $settings"
        return 0
    fi

    local hook_name
    for hook_name in worktree-guard autonomy-context autonomy-ask-guard autonomy-git-guard pr-visual-report orca-notify ship-stop-gate domain-rules cloud-session-bootstrap; do
        if [ ! -f "$TARGET_CLAUDE/hooks/$hook_name.sh" ]; then
            err "registered hook script is missing: $TARGET_CLAUDE/hooks/$hook_name.sh"
            exit 1
        fi
        chmod +x "$TARGET_CLAUDE/hooks/$hook_name.sh" 2>/dev/null || true
    done

    local hooks_dir="~/.claude/hooks"
    local mod_dir="$TARGET_CLAUDE/mods/autonomy-status"
    local mod_abs="$mod_dir"
    local mod_mode="global"
    if [ "$LOCAL_MODE" = "1" ]; then
        # Literal $CLAUDE_PROJECT_DIR: Claude expands it when the hook runs.
        hooks_dir='$CLAUDE_PROJECT_DIR/.claude/hooks'
        mod_dir="./.claude/mods/autonomy-status"
        mod_mode="local"
    fi

    local tmp
    tmp="$(mktemp "$settings.XXXXXX")"
    cp -p "$settings" "$tmp"
    local managed_hooks f managed_env
    managed_hooks="$(for f in "$REPO_DIR"/.claude/hooks/*.sh; do basename "$f" .sh; done | jq -Rsc 'split("\n") | map(select(. != ""))')"
    managed_env="$(jq -c '(.env // {}) | with_entries(select(.key == "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE" or .key == "CLAUDE_CODE_AUTO_COMPACT_WINDOW"))' "$REPO_DIR/.claude/settings.json" 2>/dev/null)" || managed_env='{}'
    [ -n "$managed_env" ] || managed_env='{}'
    if ! jq --argjson managed "$managed_hooks" --argjson managedEnv "$managed_env" --arg h "$hooks_dir" --arg mod "$mod_dir" --arg modAbs "$mod_abs" --arg modTilde "~/.claude/mods/autonomy-status" --arg mode "$mod_mode" '
        # Restrict rewriting to exact harness invocations. Compound commands,
        # arguments, and custom scripts belong to the user.
        def managed_name($c):
          if ($c | type) != "string" then null
          elif ($c | test("^(bash )?(~|\\.|\"\\$CLAUDE_PROJECT_DIR)/\\.claude/hooks/(dispatch\\.sh )?[A-Za-z0-9_.-]+\\.sh\"?$")) then
            ($c | capture("(?<name>[A-Za-z0-9_.-]+)\\.sh\"?$").name) as $name
            | if ($managed | index($name)) != null then $name else null end
          else null end;
        def project_command($name): "bash \"" + $h + "/" + $name + ".sh\"";
        def global_command($name): "bash ~/.claude/hooks/dispatch.sh " + $name + ".sh";
        def canon($c):
          managed_name($c) as $name
          | if $name == null then $c
            elif $mode == "local" then project_command($name)
            else global_command($name) end;
        def quoted($cmd):
          if $mode == "local" and ($cmd | startswith("bash ")) and (($cmd | contains("\"")) | not) then
            "bash \"" + ($cmd | sub("^bash "; "")) + "\""
          else $cmd end;
        # Claude treats "*", "", and a missing matcher as the same match-all.
        def match_key($m): if ($m == "*" or $m == "") then "" else $m end;
        def rewrite_groups($groups):
          reduce $groups[] as $group ({seen: {}, acc: []};
            (match_key($group.matcher // "")) as $m
            | .bucket = []
            | reduce ($group.hooks // [])[] as $hook (.;
                (canon($hook.command // "")) as $cmd
                | (managed_name($cmd)) as $name
                | if $name != null and .seen[$m + "\u0000" + $name] then .
                  else
                    (if $name != null then .seen[$m + "\u0000" + $name] = true else . end)
                    | .bucket += [($hook | .command = $cmd)]
                  end
              )
            | if (.bucket | length) == 0 then del(.bucket)
              else (.bucket) as $kept | .acc += [($group | .hooks = $kept)] | del(.bucket)
              end
          ) | .acc;
        def has_managed($ev; $m; $name):
          any(.hooks[$ev][]?; (match_key(.matcher // "") == match_key($m)) and any(.hooks[]?;
            managed_name(.command // "") == $name or
            # Preserve a pre-existing conditional wrapper and avoid double registration.
            ((.command // "") | startswith("if ") and endswith("; bash ~/.claude/hooks/" + $name + ".sh"))));
        def addhook($ev; $m; $cmd):
          (canon(quoted($cmd))) as $final
          | (managed_name($final)) as $name
          | if $name != null and has_managed($ev; $m; $name) then .
            elif ([.hooks[$ev][]?.hooks[]?.command] | index($final)) != null then .
            else .hooks[$ev] = ((.hooks[$ev] // []) + [
              (if $m == "" then {} else {matcher: $m} end) + {hooks: [{type: "command", command: $final}]}
            ]) end;
        .hooks = ((.hooks // {}) | with_entries(if (.value | type) == "array" then .value = rewrite_groups(.value) else . end))
        | addhook("SessionStart"; ""; "bash " + $h + "/commit-provenance.sh")
        | addhook("SessionStart"; ""; "bash " + $h + "/cloud-session-bootstrap.sh")
        | addhook("SessionStart"; ""; "bash " + $h + "/autonomy-context.sh")
        | addhook("SessionStart"; ""; "bash " + $h + "/kpi-emit.sh")
        | addhook("UserPromptSubmit"; ""; "bash " + $h + "/kpi-emit.sh")
        | if has_managed("PreToolUse"; "*"; "pre-tool-use") then .
          else addhook("PreToolUse"; "*"; "bash " + $h + "/kpi-emit.sh") end
        | if has_managed("Stop"; ""; "stop") then .
          else addhook("Stop"; ""; "bash " + $h + "/kpi-emit.sh") end
        | if has_managed("SubagentStop"; ""; "subagent-stop") then .
          else addhook("SubagentStop"; ""; "bash " + $h + "/kpi-emit.sh") end
        | addhook("PostToolUse"; ""; "bash " + $h + "/kpi-emit.sh")
        | addhook("UserPromptSubmit"; ""; "bash " + $h + "/autonomy-context.sh")
        | addhook("UserPromptSubmit"; ""; "bash " + $h + "/worktree-guard.sh")
        | addhook("Stop"; ""; "bash " + $h + "/worktree-guard.sh")
        | addhook("PreToolUse"; "*"; "bash " + $h + "/worktree-guard.sh")
        | addhook("PreToolUse"; "AskUserQuestion"; "bash " + $h + "/autonomy-ask-guard.sh")
        | addhook("PreToolUse"; "Bash"; "bash " + $h + "/autonomy-git-guard.sh")
        | addhook("PreToolUse"; "Bash"; "bash " + $h + "/pr-visual-report.sh")
        | addhook("PreToolUse"; "Edit|Write|MultiEdit"; "bash " + $h + "/domain-rules.sh")
        | addhook("Notification"; "permission_prompt|idle_prompt"; "bash " + $h + "/orca-notify.sh")
        | addhook("Stop"; ""; "bash " + $h + "/ship-stop-gate.sh")
        | .permissions.allow = (if ((.permissions.allow // []) | index("Bash(agent-harness *)")) then .permissions.allow else ((.permissions.allow // []) + ["Bash(agent-harness *)"]) end)
        | .env = ((.env // {}) + $managedEnv)
        | if $mode == "local" then .env.AGENT_HARNESS_PROJECT_HOOKS = "1" else . end
        | .env.CLAUDE_CODE_PLUGIN_DIRS = (
            (.env.CLAUDE_CODE_PLUGIN_DIRS // "") as $cur
            # Git Bash can pass native drive paths to jq.exe. Keep their drive
            # letter with the directory when splitting the colon-delimited list.
            | ([$cur | scan("[A-Za-z]:(?:[/\\\\][^:]*|$)|[^:]+")]) as $parts
            | if $mode == "local" then
                ($parts | map(select(
                    . != $mod and . != $modTilde and . != $modAbs
                    and ((test("^/|^[A-Za-z]:") and test("[/\\\\]\\.claude[/\\\\]mods[/\\\\]autonomy-status$")) | not)
                ))) as $kept
                | ([$mod] + $kept | join(":"))
              else
                if ($parts | index($mod)) or ($parts | index($modTilde)) then $cur
                elif $cur == "" then $mod
                else $cur + ":" + $mod end
              end)
        | if ((.model | type) == "string" and (.model | length) > 0) then .
          else .model = "opus"
          end
    ' "$settings" > "$tmp"; then
        rm -f "$tmp"
        warn "could not merge agent-harness entries into $settings (invalid JSON?) — left unchanged"
        return 0
    fi

    if cmp -s "$settings" "$tmp"; then
        rm -f "$tmp"
        ok "agent-harness settings already present in $settings"
        return 0
    fi

    cp -p "$settings" "$settings.agent-harness.bak"
    mv "$tmp" "$settings"
    ok "merged agent-harness hooks, permission, plugin dir and compaction env into $settings (backup: $settings.agent-harness.bak)"
}
