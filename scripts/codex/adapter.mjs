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
// Windows' system bash.exe can be a WSL launcher. Prefer the Git Bash next to git.exe.
function bashPath() {
  if (process.platform !== 'win32') return '/bin/bash';
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(dir) || !fs.existsSync(path.join(dir, 'git.exe'))) continue;
    const candidate = path.resolve(dir, '..', 'bin', 'bash.exe');
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'bash.exe';
}
const bash = bashPath();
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
  const result = spawnSync(bash, ['-p', path.join(here, script + '.sh').replaceAll(path.sep, '/')], {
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

// A Codex Stop is a usage snapshot. Only SessionEnd closes the thread.
if (['SessionStart','UserPromptSubmit','Stop','SessionEnd','PreToolUse','PostToolUse','SubagentStop'].includes(event) && env.AGENT_HARNESS_KPI !== '0') {
  try {
    let args = input.tool_input;
    if (typeof args === 'string') {
      try { args = JSON.parse(args); } catch { args = {}; }
    }
    const skill = /^(skill|lookup_skill|use_skill|load_skill)$/i.test(tool)
      ? args?.skill ?? args?.skill_name ?? args?.name ?? args?.id : undefined;
    const questions = /^(request_user_input(_async)?|ask_user(_question)?|AskUserQuestion|AskQuestion|question)$/i.test(tool)
      && Array.isArray(args?.questions) ? args.questions.length : undefined;
    run('kpi-emit', {
      ...payload,
      hook_event_name: event === 'SessionEnd' ? 'Stop' : event === 'Stop' ? 'TurnEnd' : event,
      tool_name: tool === 'spawn_agent' ? 'Agent' : tool,
      tool_input: { skill, agent_type: args?.agent_type ?? args?.subagent_type },
      tool_response: { is_error: input.tool_response?.is_error },
      model: input.model, reasoning_effort: input.reasoning_effort ?? input.effort ?? input.reasoning?.effort,
      questions, iterations: input.iterations, user_turns: input.user_turns,
      usage: input.usage ?? input.total_token_usage, tokens: input.tokens, token_count: input.token_count,
      input_tokens: input.input_tokens, output_tokens: input.output_tokens,
      cached_input_tokens: input.cached_input_tokens, reasoning_output_tokens: input.reasoning_output_tokens,
      agent_id: input.agent_id, agent_type: input.agent_type, thinking: { type: input.thinking?.type },
      transcript_path: input.transcript_path, agent_transcript_path: input.agent_transcript_path,
    });
  } catch { /* Optional metrics must not affect a guard decision. */ }
}
try {
  const response = handle();
  if (response) console.log(JSON.stringify(response));
} catch (error) {
  if (event !== 'PreToolUse') throw error;
  console.log(JSON.stringify(deny('Harness check failed. Verify the plugin installation, Bash and jq.')));
}
