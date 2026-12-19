// Codex hook payloads are passed on stdin. Never interpolate shell text into a command.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
const event = input.hook_event_name;
const cwd = input.cwd || process.cwd();
const env = { ...process.env, AGENT_HARNESS_TOOL: 'codex',
  AGENT_HARNESS_VARIANT: fs.readFileSync(path.join(root, '.harness-variant'), 'utf8').trim(),
  CLAUDE_PROJECT_DIR: cwd, HARNESS_SESSION_ID: input.session_id || '' };
delete env.OPENCODE_SESSION_ID;
const tool = input.tool_name;
const command = typeof input.tool_input === 'string' ? input.tool_input : input.tool_input?.command ?? input.tool_input?.cmd ?? input.tool_input?.input ?? input.tool_input?.patchText ?? input.tool_input?.patch ?? '';
const payload = {
  hook_event_name: event,
  session_id: input.session_id, cwd, tool_name: tool, tool_use_id: input.tool_use_id ?? input.call_id,
  tool_input: { command }, stop_hook_active: input.stop_hook_active,
};
function run(script, data = payload) {
  const result = spawnSync('/bin/bash', ['-p', path.join(here, script + '.sh')], {
    cwd, env, input: JSON.stringify(data), encoding: 'utf8', timeout: 20000,
  });
  if (result.status !== 0) throw new Error(script + ' failed');
  return result.stdout.trim();
}
function deny(reason) {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
}
function guard() {
  if (tool === 'apply_patch') {
    // All file headers matter, including secondary files and rename destinations.
    for (const [, file] of command.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)) {
      const base = path.basename(file.trim().replaceAll('\\', '/'));
      if (/^(?:\.env(?:\..*)?|id_rsa|id_ed25519|.*\.(?:key|pem|p12|pfx))$/i.test(base) &&
          !/^\.env\.(?:example|sample|template)$/i.test(base)) return deny('Edit private credentials outside the agent.');
    }
  }
  const guards = ['Bash', 'exec_command', 'shell'].includes(tool)
    ? ['autonomy-git-guard', 'pr-visual-report', 'worktree-guard']
    : ['worktree-guard'];
  for (const script of guards) {
    const response = run(script, script === 'worktree-guard' ? input : payload);
    if (!response) continue;
    const output = JSON.parse(response).hookSpecificOutput;
    // Codex does not implement "ask" and would proceed with the tool call.
    if (output?.permissionDecision === 'ask') return deny(output.permissionDecisionReason + ' Run this confirmation in your terminal.');
    if (output?.permissionDecision === 'deny') return { hookSpecificOutput: output };
  }
}
function handle() {
  if (['SessionStart','UserPromptSubmit','Stop','SessionEnd'].includes(event)) run('worktree-guard', input);
  if (event === 'SessionStart' || event === 'UserPromptSubmit') {
    const context = run('autonomy-context');
    const file = event === 'SessionStart' ? 'guidance.md' : 'library/codex-comments.md';
    const intro = fs.readFileSync(path.join(root, file), 'utf8').trim();
    const source = event === 'UserPromptSubmit' ? path.join(root, file) : '';
    const additionalContext = [source, intro, context].filter(Boolean).join('\n');
    if (additionalContext) return { hookSpecificOutput: { hookEventName: event, additionalContext } };
  }
  if (event === 'PreToolUse') return guard();
  if (event === 'Stop') {
    const response = run('ship-stop-gate');
    if (response) return JSON.parse(response);
  }
}

// Only forward event metadata to the shared emitter. Stop ends a turn, not the session.
if (['SessionStart','SessionEnd','PreToolUse','PostToolUse','SubagentStop'].includes(event) && env.AGENT_HARNESS_KPI !== '0') {
  try {
    run('kpi-emit', { ...payload, tool_input: {}, tool_response: { is_error: input.tool_response?.is_error },
      tool_name: tool === 'spawn_agent' ? 'Agent' : tool, hook_event_name: event === 'SessionEnd' ? 'Stop' : event });
  } catch { /* Optional metrics must not affect a guard decision. */ }
}
try {
  const response = handle();
  if (response) console.log(JSON.stringify(response));
} catch (error) {
  if (event !== 'PreToolUse') throw error;
  console.log(JSON.stringify(deny('Harness check failed. Verify the plugin installation, Bash and jq.')));
}
