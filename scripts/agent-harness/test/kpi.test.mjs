import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { matchSkill, readSkills, runEval } from '../eval-run.mjs';
import { buildHooks } from '../../cursor-plugin/lib.mjs';
import {
  aggregate, formatHtml, formatText, outcomeFromGh, parseSince, readEvents, reportMain,
} from '../kpi-report.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const emit = path.join(repo, '.claude/hooks/kpi-emit.sh');
const configVersion = JSON.parse(
  fs.readFileSync(path.join(repo, 'scripts/cursor-plugin/config.json'), 'utf8'),
).version;

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'kpi-'));
}

function emitEnv(home, log) {
  return {
    ...process.env,
    HOME: home,
    AGENT_HARNESS_KPI: '1',
    AGENT_HARNESS_KPI_LOG: log,
    AGENT_HARNESS_TEST: '1',
    AGENT_HARNESS_TOOL: 'cursor',
    AGENT_HARNESS_VARIANT: 'orchestration',
  };
}

test('kpi-emit appends a stamped event and drops prompt text', () => {
  const home = tmpdir();
  const log = path.join(home, 'events.jsonl');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', '.harness-variant'), 'orchestration\n');
  const payload = JSON.stringify({
    hook_event_name: 'PreToolUse',
    session_id: 'sess-1',
    tool_name: 'Bash',
    tool_input: { command: 'cat super-secret-token' },
  });
  const ran = spawnSync('bash', [emit], { encoding: 'utf8', input: payload, env: emitEnv(home, log) });
  assert.equal(ran.status, 0, ran.stderr);
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].kind, 'tool_call');
  assert.equal(lines[0].variant, 'conductor');
  assert.equal(lines[0].tool, 'cursor');
  assert.equal(lines[0].tool_name, 'Bash');
  assert.equal(lines[0].session_id, 'sess-1');
  assert.equal(lines[0].tokens, null);
  assert.equal(lines[0].harness_version, configVersion);
  assert.match(lines[0].ts, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(JSON.stringify(lines[0]).includes('super-secret-token'), false);
  assert.equal(JSON.stringify(lines[0]).includes('tool_input'), false);
});

test('kpi-emit records Claude and Cursor token totals', () => {
  const home = tmpdir();
  const log = path.join(home, 'events.jsonl');
  const payload = JSON.stringify({
    hook_event_name: 'SessionStart',
    session_id: 'sess-2',
    source: 'startup',
    usage: { input_tokens: 3, output_tokens: 4 },
  });
  const claude = spawnSync('bash', [emit], {
    encoding: 'utf8',
    input: payload,
    env: { ...emitEnv(home, log), AGENT_HARNESS_TOOL: 'claude' },
  });
  assert.equal(claude.status, 0, claude.stderr);
  const event = JSON.parse(fs.readFileSync(log, 'utf8'));
  assert.equal(event.kind, 'session_start');
  assert.equal(event.tool, 'claude');
  assert.equal(event.tokens, 7);
  assert.equal(event.source, 'startup');

  const cursorLog = path.join(home, 'cursor.jsonl');
  const cursor = spawnSync('bash', [emit], {
    encoding: 'utf8',
    input: payload,
    env: emitEnv(home, cursorLog),
  });
  assert.equal(cursor.status, 0, cursor.stderr);
  assert.equal(JSON.parse(fs.readFileSync(cursorLog, 'utf8')).tokens, 7);

  const quiet = tmpdir();
  const skipped = spawnSync('bash', [emit, 'tool_call', 'tool_name=Read'], {
    encoding: 'utf8',
    env: { ...process.env, HOME: quiet, AGENT_HARNESS_TEST: '1', AGENT_HARNESS_KPI: '1' },
  });
  assert.equal(skipped.status, 0);
  assert.equal(fs.existsSync(path.join(quiet, '.agent-harness', 'kpi', 'events.jsonl')), false);
});

test('version stamp matches the cursor plugin', () => {
  const script = fs.readFileSync(emit, 'utf8');
  assert.match(script, new RegExp(`AGENT_HARNESS_VERSION:-${configVersion.replaceAll('.', '\\.')}`));
});

test('report aggregates fixtures and flags a small sample', () => {
  const base = {
    variant: 'conductor', tool: 'cursor', repo: 'o/r', branch: 'feat', tokens: null, harness_version: '0.4.17',
  };
  const events = [];
  for (let i = 0; i < 2; i += 1) {
    events.push({ ...base, ts: '2026-10-20T00:00:00Z', kind: 'session_start', session_id: `c${i}` });
    events.push({ ...base, ts: '2026-10-20T00:01:00Z', kind: 'session_end', session_id: `c${i}`, tokens: 50 });
    events.push({ ...base, ts: '2026-10-20T00:00:30Z', kind: 'tool_call', session_id: `c${i}`, tool_name: 'Read' });
  }
  events.push({ ...base, ts: '2026-10-20T00:02:00Z', kind: 'guard_block', guard: 'git', session_id: 'c0' });
  events.push({ ...base, ts: '2026-10-20T00:03:00Z', kind: 'review_round', pr: 7, review: 'code', verdict: 'fail', important: 2, nit: 1, pre_existing: 0, session_id: 'c0' });
  events.push({ ...base, ts: '2026-10-20T00:04:00Z', kind: 'pr_outcome', pr: 7, ci_first_pass: false, reverted_within_7d: true, time_to_merge_ms: 60000, session_id: 'c0' });
  events.push({ ...base, variant: 'monolith', ts: '2020-01-01T00:00:00Z', kind: 'session_start', session_id: 'old' });

  const report = aggregate(events, { since: parseSince('30d', Date.parse('2026-10-26T00:00:00Z')) });
  assert.equal(report.variants.conductor.tasks, 2);
  assert.equal(report.variants.conductor.tokens_per_task, 50);
  assert.equal(report.variants.conductor.wall_ms_per_task, 60000);
  assert.equal(report.variants.conductor.tool_calls_per_task, 1);
  assert.equal(report.variants.conductor.guard_blocks, 1);
  assert.equal(report.variants.conductor.important_per_pr, 2);
  assert.equal(report.variants.conductor.ci_first_pass_pct, 0);
  assert.equal(report.variants.conductor.revert_rate, 1);
  assert.equal(report.variants.conductor.n_pr, 1);
  assert.equal(report.variants.monolith.tasks, 0);
  assert.equal(report.small_n, true);
  assert.match(report.small_n_reasons.join('\n'), /conductor tasks 2 < 5/);
  assert.match(report.small_n_reasons.join('\n'), /PRs 1 < 3/);

  const text = formatText(report);
  assert.match(text, /too small to conclude/);
  assert.match(text, /conductor/);
  assert.match(text, /monolith/);
  const html = formatHtml(report);
  assert.equal(/https?:/.test(html), false);
  assert.match(html, /too small to conclude/);

  const wide = [];
  for (const variant of ['conductor', 'monolith']) {
    for (let i = 0; i < 6; i += 1) {
      wide.push({ ...base, variant, ts: '2026-10-20T00:00:00Z', kind: 'session_start', session_id: `${variant}-${i}` });
    }
    for (const pr of [1, 2, 3]) {
      wide.push({
        ...base, variant, ts: '2026-10-20T00:05:00Z', kind: 'pr_outcome', pr, session_id: `${variant}-0`,
        ci_first_pass: pr !== 3, reverted_within_7d: false, review_rounds: 1, important: 0,
      });
    }
  }
  const enough = aggregate(wide);
  assert.equal(enough.small_n, false);
  assert.equal(enough.variants.conductor.tasks, 6);
  assert.equal(enough.variants.conductor.n_pr, 3);
  assert.equal(Math.round(enough.variants.conductor.ci_first_pass_pct), 67);
});

test('gh outcome mapping does not invent missing checks or tokens', () => {
  const merged = outcomeFromGh({
    pr: 9,
    view: { createdAt: '2026-10-01T00:00:00Z', mergedAt: '2026-10-01T01:00:00Z' },
    checkRuns: [{ status: 'completed', conclusion: 'success' }],
    laterCommits: [{ date: '2026-10-02T00:00:00Z', message: 'fix follow-up for #9' }],
  });
  assert.equal(merged.ci_first_pass, true);
  assert.equal(merged.time_to_merge_ms, 3600000);
  assert.equal(merged.reverted_within_7d, true);
  const unknown = outcomeFromGh({
    pr: 9,
    view: { createdAt: '2026-10-01T00:00:00Z', mergedAt: null },
    checkRuns: [],
    laterCommits: null,
  });
  assert.equal(unknown.ci_first_pass, null);
  assert.equal(unknown.reverted_within_7d, null);
  assert.equal(unknown.tokens, undefined);
});

test('report command reads a fixture log offline', () => {
  const home = tmpdir();
  const log = path.join(home, 'events.jsonl');
  const recentTs = new Date(Date.now() - 86_400_000).toISOString().replace('.000Z', 'Z');
  fs.writeFileSync(log, `${JSON.stringify({
    ts: recentTs, kind: 'session_start', variant: 'monolith', tool: 'claude',
    repo: 'o/r', branch: 'm', session_id: 'm1', tokens: null, harness_version: '0.4.17',
  })}\n`);
  let out = '';
  const code = reportMain(['--log', log, '--no-live', '--json', '--since', '30d'], {
    stdout: (text) => { out += text; },
    stderr: () => {},
  });
  assert.equal(code, 0);
  const report = JSON.parse(out);
  assert.equal(report.variants.monolith.tasks, 1);
  assert.equal(report.small_n, true);
  assert.equal(readEvents(fs.readFileSync(log, 'utf8')).length, 1);
  assert.equal(readEvents('not json\n').length, 0);
});

test('fix CI prompt selects the fix-ci skill', () => {
  const skills = readSkills(path.join(repo, 'skills'));
  const matched = matchSkill('fix CI', skills);
  assert.equal(matched.skill, 'fix-ci');
  assert.equal(matchSkill('rename this helper', skills).skill === 'fix-ci', false);
});

test('eval checkers pass under both variants', { timeout: 120000 }, () => {
  const home = tmpdir();
  const log = path.join(home, 'events.jsonl');
  const summary = runEval({ log });
  const failed = summary.results.filter((item) => !item.pass).map((item) => `${item.variant}:${item.task}`);
  assert.deepEqual(failed, []);
  const tasks = fs.readdirSync(path.join(repo, 'evals/tasks')).filter(name => name.endsWith('.yaml')).length;
  assert.equal(summary.results.length, tasks * 2);
  const events = readEvents(fs.readFileSync(log, 'utf8'));
  assert.equal(events.length, tasks * 2);
  assert.equal(events.every((event) => event.kind === 'eval_result' && event.tokens === null), true);
  assert.equal(events.some((event) => event.variant === 'conductor' && event.task === 'skill-trigger-fix-ci' && event.pass === true), true);
  assert.equal(events.some((event) => event.variant === 'monolith' && event.task === 'bugfix-add' && event.pass === true), true);
  const report = aggregate(events);
  assert.equal(report.variants.conductor.tasks, tasks);
  assert.equal(report.variants.monolith.tasks, tasks);
  assert.equal(report.small_n, true);
  assert.match(formatText(report), /PRs 0 < 3/);
});

function linesOf(log) {
  return fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function runEmit(home, log, payload, extra = {}) {
  return spawnSync('bash', [emit], {
    encoding: 'utf8',
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    env: { ...emitEnv(home, log), ...extra },
  });
}

test('skill and task calls record sanitised names and drop prompts', () => {
  const home = tmpdir();
  const log = path.join(home, 'events.jsonl');
  const pre = path.join(repo, '.claude/hooks/pre-tool-use.sh');
  const skill = spawnSync('bash', [pre], {
    encoding: 'utf8',
    input: JSON.stringify({
      hook_event_name: 'PreToolUse',
      session_id: 'sess-skill',
      tool_name: 'Skill',
      tool_input: { skill: 'Fix-CI', args: 'SUPER_SECRET_PROMPT /var/secret/abs' },
    }),
    env: emitEnv(home, log),
  });
  assert.equal(skill.status, 0, skill.stderr);
  const skillLines = linesOf(log);
  assert.equal(skillLines.length, 1);
  assert.equal(skillLines[0].kind, 'tool_call');
  assert.equal(skillLines[0].tool_name, 'Skill');
  assert.equal(skillLines[0].skill, 'fix-ci');
  assert.equal(JSON.stringify(skillLines[0]).includes('SUPER_SECRET_PROMPT'), false);
  assert.equal(JSON.stringify(skillLines[0]).includes('/var/secret'), false);

  const taskLog = path.join(home, 'task.jsonl');
  const task = spawnSync('bash', [pre], {
    encoding: 'utf8',
    input: JSON.stringify({
      hook_event_name: 'PreToolUse',
      session_id: 'sess-task',
      tool_name: 'Task',
      tool_input: { subagent_type: 'code-reviewer', prompt: 'SUPER_SECRET_PROMPT', description: '/var/secret/abs' },
    }),
    env: emitEnv(home, taskLog),
  });
  assert.equal(task.status, 0, task.stderr);
  const taskLines = linesOf(taskLog);
  assert.deepEqual(taskLines.map((line) => line.kind), ['tool_call', 'subagent_spawn']);
  assert.equal(taskLines.every((line) => line.agent === 'code-reviewer' && line.tool_name === 'Task'), true);
  assert.equal(JSON.stringify(taskLines).includes('SUPER_SECRET_PROMPT'), false);
  assert.equal(JSON.stringify(taskLines).includes('/var/secret'), false);

  const bad = runEmit(home, path.join(home, 'bad.jsonl'), {
    hook_event_name: 'PreToolUse',
    session_id: 'sess-bad',
    tool_name: 'Skill',
    tool_input: { skill: '../etc/passwd', command: 'SUPER_SECRET_PROMPT' },
  }, { AGENT_HARNESS_TOOL: 'claude' });
  assert.equal(bad.status, 0, bad.stderr);
  const badEvent = linesOf(path.join(home, 'bad.jsonl'))[0];
  assert.equal(badEvent.skill, undefined);
  assert.equal(JSON.stringify(badEvent).includes('passwd'), false);
  assert.equal(JSON.stringify(badEvent).includes('SUPER_SECRET_PROMPT'), false);
});

test('post tool use records tool_result and never blocks', () => {
  const home = tmpdir();
  const log = path.join(home, 'events.jsonl');
  const started = Date.now();
  const ran = runEmit(home, log, {
    hook_event_name: 'PostToolUse',
    session_id: 'sess-r',
    tool_name: 'Bash',
    duration_ms: 18.9,
    tool_input: { command: 'cat /var/secret/abs' },
    tool_response: { stdout: 'SUPER_SECRET_OUTPUT', is_error: false },
  }, { AGENT_HARNESS_TOOL: 'claude' });
  assert.equal(ran.status, 0, ran.stderr);
  assert.ok(Date.now() - started < 2000);
  const event = linesOf(log)[0];
  assert.equal(event.kind, 'tool_result');
  assert.equal(event.tool_name, 'Bash');
  assert.equal(event.duration_ms, 18);
  assert.equal(event.ok, true);
  assert.equal(JSON.stringify(event).includes('SUPER_SECRET_OUTPUT'), false);
  assert.equal(JSON.stringify(event).includes('/var/secret'), false);

  const failed = runEmit(home, path.join(home, 'fail.jsonl'), {
    hook_event_name: 'PostToolUse',
    session_id: 'sess-f',
    tool_name: 'Bash',
    tool_response: { is_error: true, output: 'SUPER_SECRET_OUTPUT' },
    error: 'do not log this failure',
  }, { AGENT_HARNESS_TOOL: 'claude' });
  assert.equal(failed.status, 0, failed.stderr);
  const failEvent = linesOf(path.join(home, 'fail.jsonl'))[0];
  assert.equal(failEvent.ok, false);
  assert.equal(failEvent.duration_ms, null);
  assert.equal(JSON.stringify(failEvent).includes('SUPER_SECRET_OUTPUT'), false);
  assert.equal(JSON.stringify(failEvent).includes('do not log'), false);
});

test('Claude stop sums the transcript and SubagentStop derives the agent', () => {
  const home = tmpdir();
  const transcript = path.join(home, 'transcript.jsonl');
  fs.writeFileSync(transcript, [
    JSON.stringify({ type: 'user', message: { content: 'SUPER_SECRET_PROMPT' } }),
    JSON.stringify({
      type: 'assistant',
      message: {
        content: [{ type: 'tool_use', name: 'Agent', input: { subagent_type: 'coder', prompt: 'SUPER_SECRET_PROMPT' } }],
        usage: { input_tokens: 2, output_tokens: 3 },
      },
    }),
    JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 4, output_tokens: 1 } } }),
  ].join('\n'));
  const log = path.join(home, 'stop.jsonl');
  const stop = runEmit(home, log, {
    hook_event_name: 'Stop',
    session_id: 'sess-stop',
    transcript_path: transcript,
    usage: { input_tokens: 99, output_tokens: 1 },
    cwd: '/var/secret/abs',
  }, { AGENT_HARNESS_TOOL: 'claude' });
  assert.equal(stop.status, 0, stop.stderr);
  const ended = linesOf(log)[0];
  assert.equal(ended.kind, 'session_end');
  assert.equal(ended.tokens, 10);
  assert.equal(JSON.stringify(ended).includes('SUPER_SECRET_PROMPT'), false);
  assert.equal(JSON.stringify(ended).includes(transcript), false);
  assert.equal(JSON.stringify(ended).includes('/var/secret'), false);

  const subLog = path.join(home, 'sub.jsonl');
  const sub = runEmit(home, subLog, {
    hook_event_name: 'SubagentStop',
    session_id: 'sess-sub',
    transcript_path: transcript,
  }, { AGENT_HARNESS_TOOL: 'claude' });
  assert.equal(sub.status, 0, sub.stderr);
  const stopped = linesOf(subLog)[0];
  assert.equal(stopped.kind, 'subagent_stop');
  assert.equal(stopped.agent, 'coder');
  assert.equal(stopped.tokens, null);
  assert.equal(JSON.stringify(stopped).includes('SUPER_SECRET_PROMPT'), false);
  assert.equal(JSON.stringify(stopped).includes(transcript), false);

  const cursorLog = path.join(home, 'cursor-stop.jsonl');
  const cursor = runEmit(home, cursorLog, {
    hook_event_name: 'Stop',
    session_id: 'sess-cursor',
    transcript_path: transcript,
    usage: { input_tokens: 8, output_tokens: 8 },
  });
  assert.equal(cursor.status, 0, cursor.stderr);
  assert.equal(linesOf(cursorLog)[0].tokens, 10);
  assert.equal(JSON.stringify(linesOf(cursorLog)[0]).includes(transcript), false);
});

test('an oversized transcript is skipped and a missing jq stays silent', () => {
  const home = tmpdir();
  const file = path.join(home, 'big.jsonl');
  const fd = fs.openSync(file, 'w');
  fs.ftruncateSync(fd, 65 * 1024 * 1024);
  fs.writeSync(fd, Buffer.from('{"message":{"usage":{"input_tokens":5,"output_tokens":5}}}\n'));
  fs.closeSync(fd);
  const log = path.join(home, 'events.jsonl');
  const started = Date.now();
  const ran = runEmit(home, log, {
    hook_event_name: 'Stop',
    session_id: 'sess-big',
    transcript_path: file,
  }, { AGENT_HARNESS_TOOL: 'claude' });
  assert.equal(ran.status, 0, ran.stderr);
  assert.ok(Date.now() - started < 2000);
  assert.equal(linesOf(log)[0].tokens, null);
  assert.equal(JSON.stringify(linesOf(log)[0]).includes(file), false);

  const quiet = path.join(home, 'no-jq.jsonl');
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  fs.symlinkSync('/bin/bash', path.join(bin, 'bash'));
  const hidden = spawnSync(path.join(bin, 'bash'), [emit], {
    encoding: 'utf8',
    input: JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Read', session_id: 's' }),
    env: { ...emitEnv(home, quiet), PATH: bin },
  });
  assert.equal(hidden.status, 0);
  assert.equal(fs.existsSync(quiet), false);

  const off = path.join(home, 'off.jsonl');
  const disabled = runEmit(home, off, { hook_event_name: 'PostToolUse', tool_name: 'Read', session_id: 's' }, {
    AGENT_HARNESS_KPI: '0',
  });
  assert.equal(disabled.status, 0);
  assert.equal(fs.existsSync(off), false);
});

test('cursor adapter records postToolUse and subagent type without secrets', () => {
  const home = tmpdir();
  const log = path.join(home, 'events.jsonl');
  const adapter = path.join(repo, 'scripts/cursor-plugin/cursor-adapter.sh');
  const ran = spawnSync('bash', [adapter, emit, 'postToolUse'], {
    encoding: 'utf8',
    input: JSON.stringify({
      tool_name: 'Skill',
      tool_input: { skill: 'pr-visual-report', args: 'SUPER_SECRET_PROMPT' },
      tool_output: 'SUPER_SECRET_OUTPUT',
      duration_ms: 20,
      conversation_id: 'conv-9',
      hook_event_name: 'postToolUse',
      transcript_path: '/var/secret/abs.jsonl',
      error: null,
    }),
    env: emitEnv(home, log),
  });
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(JSON.parse(ran.stdout), {});
  const event = linesOf(log)[0];
  assert.equal(event.kind, 'tool_result');
  assert.equal(event.tool, 'cursor');
  assert.equal(event.tool_name, 'Skill');
  assert.equal(event.skill, 'pr-visual-report');
  assert.equal(event.duration_ms, 20);
  assert.equal(event.ok, true);
  assert.equal(event.tokens, null);
  assert.equal(JSON.stringify(event).includes('SUPER_SECRET'), false);
  assert.equal(JSON.stringify(event).includes('/var/secret'), false);

  const failLog = path.join(home, 'fail.jsonl');
  const failed = spawnSync('bash', [adapter, emit, 'postToolUse'], {
    encoding: 'utf8',
    input: JSON.stringify({
      tool_name: 'Shell',
      tool_input: { command: 'SUPER_SECRET_PROMPT' },
      tool_output: 'SUPER_SECRET_OUTPUT',
      error: 'secret failure text',
      duration: 4,
      conversation_id: 'conv-9',
    }),
    env: emitEnv(home, failLog),
  });
  assert.equal(failed.status, 0, failed.stderr);
  assert.deepEqual(JSON.parse(failed.stdout), {});
  const failEvent = linesOf(failLog)[0];
  assert.equal(failEvent.tool_name, 'Bash');
  assert.equal(failEvent.ok, false);
  assert.equal(failEvent.duration_ms, 4);
  assert.equal(JSON.stringify(failEvent).includes('SUPER_SECRET'), false);
  assert.equal(JSON.stringify(failEvent).includes('secret failure'), false);

  const subLog = path.join(home, 'sub.jsonl');
  const fixture = JSON.parse(fs.readFileSync(path.join(repo, 'scripts/cursor-plugin/fixtures/subagent-stop.json'), 'utf8'));
  const sub = spawnSync('bash', [adapter, path.join(repo, '.claude/hooks/subagent-stop.sh'), 'subagentStop'], {
    encoding: 'utf8',
    input: JSON.stringify(fixture),
    env: emitEnv(home, subLog),
  });
  assert.equal(sub.status, 0, sub.stderr);
  assert.deepEqual(JSON.parse(sub.stdout), {});
  const stopped = linesOf(subLog)[0];
  assert.equal(stopped.kind, 'subagent_stop');
  assert.equal(stopped.agent, 'generalPurpose');
  assert.equal(stopped.tokens, null);
  assert.equal(JSON.stringify(stopped).includes('Explore the authentication'), false);
  assert.equal(JSON.stringify(stopped).includes('/path/to/subagent'), false);
});

test('hooks are registered for Claude, Cursor, OpenCode, and project installs', () => {
  const settings = JSON.parse(fs.readFileSync(path.join(repo, '.claude/settings.json'), 'utf8'));
  const post = settings.hooks.PostToolUse.flatMap((entry) => entry.hooks.map((hook) => hook.command));
  assert.equal(post.includes('bash ~/.claude/hooks/kpi-emit.sh'), true);
  const install = fs.readFileSync(path.join(repo, 'scripts/lib/claude-settings.sh'), 'utf8');
  assert.match(install, /addhook\("PostToolUse"; ""; "bash " \+ \$h \+ "\/kpi-emit\.sh"\)/);
  const config = JSON.parse(fs.readFileSync(path.join(repo, 'scripts/cursor-plugin/config.json'), 'utf8'));
  const built = buildHooks(settings, config.hooks.include);
  const commands = JSON.stringify(built.json.hooks);
  assert.match(commands, /kpi-emit\.sh postToolUse/);
  assert.match(commands, /kpi-emit\.sh sessionEnd/);
  assert.match(commands, /kpi-emit\.sh sessionStart/);
  const plugin = fs.readFileSync(path.join(repo, 'plugins/kpi/index.ts'), 'utf8');
  assert.match(plugin, /tool\.hook\("execute\.before"/);
  assert.match(plugin, /tool\.hook\("execute\.after"/);
  assert.match(plugin, /message\.updated/);
});

test('report tolerates skill, agent, and tool_result fields', () => {
  const base = {
    variant: 'conductor', tool: 'cursor', repo: 'o/r', branch: 'feat', tokens: null, harness_version: '0.4.23',
  };
  const events = [
    { ...base, ts: '2026-10-20T00:00:00Z', kind: 'session_start', session_id: 's', skill: 'fix-ci' },
    { ...base, ts: '2026-10-20T00:00:01Z', kind: 'tool_call', session_id: 's', tool_name: 'Skill', skill: 'fix-ci' },
    { ...base, ts: '2026-10-20T00:00:02Z', kind: 'tool_result', session_id: 's', tool_name: 'Skill', skill: 'fix-ci', duration_ms: 12, ok: true },
    { ...base, ts: '2026-10-20T00:00:03Z', kind: 'tool_call', session_id: 's', tool_name: 'Task', agent: 'coder' },
    { ...base, ts: '2026-10-20T00:00:04Z', kind: 'subagent_spawn', session_id: 's', agent: 'coder' },
    { ...base, ts: '2026-10-20T00:00:05Z', kind: 'subagent_stop', session_id: 'child', agent: 'coder', tokens: 9 },
    { ...base, ts: '2026-10-20T00:00:06Z', kind: 'tool_result', session_id: 's', tool_name: 'Bash', duration_ms: null, ok: false },
    { ...base, ts: '2026-10-20T00:01:00Z', kind: 'session_end', session_id: 's', tokens: 4 },
  ];
  const report = aggregate(events);
  assert.equal(report.variants.conductor.tasks, 1);
  assert.equal(report.variants.conductor.tool_calls_per_task, 2);
  assert.equal(report.variants.conductor.tokens_per_task, 4);
  assert.equal(readEvents(`${JSON.stringify(events[2])}\nnot json\n`).length, 1);
  assert.match(formatText(report), /conductor/);
  assert.match(formatHtml(report), /conductor/);
});

test('guard name pr-visual-report is stored', () => {
  const home = tmpdir();
  const log = path.join(home, 'events.jsonl');
  const ran = spawnSync('bash', [emit, 'guard_block', 'guard=pr-visual-report'], {
    encoding: 'utf8',
    env: { ...emitEnv(home, log), AGENT_HARNESS_KPI_TS: '2026-10-28T00:00:00Z' },
  });
  assert.equal(ran.status, 0, ran.stderr);
  const lines = linesOf(log);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].guard, 'pr-visual-report');
  assert.equal(lines[0].kind, 'guard_block');
});

test('a repeated guard block in the same second is written once', () => {
  const home = tmpdir();
  const log = path.join(home, 'events.jsonl');
  const env = { ...emitEnv(home, log), AGENT_HARNESS_KPI_TS: '2026-10-28T00:00:01Z' };
  const first = spawnSync('bash', [emit, 'guard_block', 'guard=git'], { encoding: 'utf8', env });
  const second = spawnSync('bash', [emit, 'guard_block', 'guard=git'], { encoding: 'utf8', env });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(second.status, 0, second.stderr);
  const lines = linesOf(log);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].guard, 'git');
});

test('two guards in the same second both stay', () => {
  const home = tmpdir();
  const log = path.join(home, 'events.jsonl');
  const env = { ...emitEnv(home, log), AGENT_HARNESS_KPI_TS: '2026-10-28T00:00:02Z' };
  spawnSync('bash', [emit, 'guard_block', 'guard=git'], { encoding: 'utf8', env });
  spawnSync('bash', [emit, 'guard_block', 'guard=ask'], { encoding: 'utf8', env });
  const lines = linesOf(log);
  assert.deepEqual(lines.map((line) => line.guard).sort(), ['ask', 'git']);
});

test('kpi-emit does not embed a Claude home path the Cursor plugin check rejects', () => {
  const text = fs.readFileSync(emit, 'utf8');
  assert.doesNotMatch(text, /(\$HOME|~)\/\.claude/);
});

test('the global hook records a session when settings only call the user-level script', () => {
  const commands = [
    'bash ~/.claude/hooks/kpi-emit.sh',
    'bash $HOME/.claude/hooks/kpi-emit.sh',
    'bash "$HOME/.claude/hooks/kpi-emit.sh"',
    'bash ${HOME}/.claude/hooks/kpi-emit.sh',
    'bash "${HOME}/.claude/hooks/kpi-emit.sh"',
  ];
  for (const command of commands) {
    const home = tmpdir();
    const repoDir = path.join(home, 'repo');
    fs.mkdirSync(path.join(repoDir, '.claude/hooks'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, '.claude/hooks/kpi-emit.sh'), '#!/bin/bash\nexit 0\n');
    fs.writeFileSync(path.join(repoDir, '.claude/settings.json'), `${JSON.stringify({
      hooks: {
        PostToolUse: [{ hooks: [{ type: 'command', command }] }],
        SessionStart: [{ hooks: [{ type: 'command', command }] }],
      },
    })}\n`);
    fs.mkdirSync(path.join(home, '.claude/hooks'), { recursive: true });
    const globalEmit = path.join(home, '.claude/hooks/kpi-emit.sh');
    fs.copyFileSync(emit, globalEmit);
    fs.chmodSync(globalEmit, 0o755);
    const log = path.join(home, 'events.jsonl');
    const init = spawnSync('git', ['init', '-q', '-b', 'feat'], { cwd: repoDir });
    assert.equal(init.status, 0, init.stderr);
    const ran = spawnSync('bash', [
      globalEmit, 'tool_call', 'tool_name=Read', 'session=ses_01ARZ3NDEKTSV4RRFFQ69G5FAV',
    ], {
      encoding: 'utf8',
      cwd: repoDir,
      env: {
        ...emitEnv(home, log),
        AGENT_HARNESS_KPI_TS: '2026-11-14T12:00:00Z',
        AGENT_HARNESS_TOOL: 'claude',
      },
    });
    assert.equal(ran.status, 0, `${command}\n${ran.stderr}`);
    assert.equal(fs.existsSync(log), true, `${command}\n${ran.stderr}`);
    const line = JSON.parse(fs.readFileSync(log, 'utf8'));
    assert.equal(line.kind, 'tool_call', command);
    assert.equal(line.tool_name, 'Read', command);
    assert.equal(line.session_id, 'ses_01ARZ3NDEKTSV4RRFFQ69G5FAV', command);
    assert.equal(line.tool, 'claude', command);
  }
});

test('the same tool use is written once and a second use is kept', () => {
  const home = tmpdir();
  const log = path.join(home, 'events.jsonl');
  const payload = (id) => JSON.stringify({
    hook_event_name: 'PostToolUse',
    session_id: 'sess-dup',
    tool_name: 'Read',
    tool_use_id: id,
    duration_ms: 12,
    cwd: repo,
  });
  const env = { ...emitEnv(home, log), AGENT_HARNESS_KPI_TS: '2026-11-14T12:00:03Z', AGENT_HARNESS_TOOL: 'claude' };
  const first = spawnSync('bash', [emit], { encoding: 'utf8', input: payload('toolu_01READAAAA'), cwd: repo, env });
  const second = spawnSync('bash', [emit], { encoding: 'utf8', input: payload('toolu_01READAAAA'), cwd: repo, env });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(second.status, 0, second.stderr);
  const same = fs.readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(same.length, 1);
  const other = spawnSync('bash', [emit], {
    encoding: 'utf8',
    input: payload('toolu_01READBBBB'),
    cwd: repo,
    env,
  });
  assert.equal(other.status, 0, other.stderr);
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(lines.length, 2);
  assert.deepEqual(lines.map((line) => line.call_id).sort(), ['toolu_01READAAAA', 'toolu_01READBBBB']);
});

test('a realistic OpenCode session through the user-level hook is not all N/A', () => {
  const home = tmpdir();
  const repoDir = path.join(home, 'widget');
  fs.mkdirSync(repoDir, { recursive: true });
  const git = (args) => {
    const ran = spawnSync('git', args, { cwd: repoDir, encoding: 'utf8' });
    assert.equal(ran.status, 0, `${args.join(' ')}\n${ran.stderr}`);
  };
  git(['init', '-q', '-b', 'feat/widget']);
  git(['config', 'user.email', 't@example.com']);
  git(['config', 'user.name', 't']);
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hi\n');
  git(['add', 'README.md']);
  git(['commit', '-qm', 'init']);
  git(['remote', 'add', 'origin', 'https://github.com/fmflurry/widget.git']);
  fs.mkdirSync(path.join(repoDir, '.claude/hooks'), { recursive: true });
  fs.writeFileSync(path.join(repoDir, '.claude/hooks/kpi-emit.sh'), '#!/bin/bash\nexit 0\n');
  fs.writeFileSync(path.join(repoDir, '.claude/settings.json'), `${JSON.stringify({
    hooks: { PostToolUse: [{ hooks: [{ type: 'command', command: 'bash ~/.claude/hooks/kpi-emit.sh' }] }] },
  })}\n`);
  fs.mkdirSync(path.join(home, '.claude/hooks'), { recursive: true });
  const globalEmit = path.join(home, '.claude/hooks/kpi-emit.sh');
  fs.copyFileSync(emit, globalEmit);
  fs.chmodSync(globalEmit, 0o755);
  const log = path.join(home, 'events.jsonl');
  const session = 'ses_01ARZ3NDEKTSV4RRFFQ69G5FAV';
  const fire = (ts, args, extra = {}) => {
    const ran = spawnSync('bash', [globalEmit, ...args], {
      encoding: 'utf8',
      cwd: repoDir,
      env: {
        ...emitEnv(home, log),
        AGENT_HARNESS_KPI_TS: ts,
        AGENT_HARNESS_TOOL: 'opencode',
        ...extra,
      },
    });
    assert.equal(ran.status, 0, ran.stderr);
  };
  fire('2026-11-14T12:00:00Z', ['session_start', `session=${session}`]);
  fire('2026-11-14T12:00:01Z', ['tool_call', 'tool_name=read', `session=${session}`], {
    AGENT_HARNESS_KPI_FILE: path.join(repoDir, 'README.md'),
  });
  fire('2026-11-14T12:00:02Z', [
    'tool_result', 'tool_name=read', `session=${session}`, 'ok=true', 'duration_ms=18',
  ], { AGENT_HARNESS_KPI_FILE: path.join(repoDir, 'README.md') });
  fire('2026-11-14T12:00:03Z', ['tool_call', 'tool_name=skill', `session=${session}`, 'skill=why']);
  fire('2026-11-14T12:00:04Z', [
    'tool_result', 'tool_name=skill', `session=${session}`, 'skill=why', 'ok=false', 'duration_ms=7',
  ]);
  fire('2026-11-14T12:01:00Z', ['session_end', `session=${session}`, 'tokens=11']);
  const report = spawnSync(process.execPath, [
    path.join(repo, 'scripts/agent-harness/kpi-feature.mjs'),
    '--json', '--no-metrics', '--log', log, '--repo', 'fmflurry/widget', '--branch', 'feat/widget',
  ], { encoding: 'utf8', cwd: repoDir });
  assert.equal(report.status, 0, report.stderr);
  const body = JSON.parse(report.stdout);
  assert.equal(body.coverage.collected, true, `${report.stderr}\n${report.stdout}`);
  assert.equal(body.coverage.reason, null);
  assert.equal(body.sessions.opencode, 1);
  assert.equal(body.sessions.claude, 0);
  assert.equal(body.sessions.cursor, 0);
  assert.equal(body.tokens, 11);
  assert.equal(body.tool_failures, 1);
  assert.equal(body.guard_blocks, 0);
  assert.equal(body.review_rounds, 0);
  assert.equal(body.fix_rounds, 0);
  assert.equal(body.duration_ms.n, 2);
  assert.deepEqual(body.tools.map((row) => row.name).sort(), ['read', 'skill']);
  assert.deepEqual(body.skills, [{ name: 'why', count: 1 }]);
  const text = spawnSync(process.execPath, [
    path.join(repo, 'scripts/agent-harness/kpi-feature.mjs'),
    '--no-metrics', '--log', log, '--repo', 'fmflurry/widget', '--branch', 'feat/widget',
  ], { encoding: 'utf8', cwd: repoDir });
  assert.equal(text.status, 0, text.stderr);
  assert.doesNotMatch(text.stdout, /sessions N\/A/);
  assert.doesNotMatch(text.stdout, /tools\s+N\/A/);
  assert.match(text.stdout, /opencode 1/);
  assert.match(text.stdout, /tokens\s+11/);
  assert.match(text.stdout, /why 1/);
  assert.match(text.stdout, /durations mean/);
  assert.match(text.stderr, /^(?![\s\S]*kpi feature: warning:)/);
});

test('the global hook skips when settings run the project script', () => {
  const home = tmpdir();
  const repoDir = path.join(home, 'repo');
  fs.mkdirSync(path.join(repoDir, '.claude/hooks'), { recursive: true });
  fs.writeFileSync(path.join(repoDir, '.claude/hooks/kpi-emit.sh'), '#!/bin/bash\nexit 0\n');
  fs.writeFileSync(path.join(repoDir, '.claude/settings.json'), `${JSON.stringify({
    hooks: {
      PostToolUse: [{
        hooks: [{ type: 'command', command: 'bash "$CLAUDE_PROJECT_DIR/.claude/hooks/kpi-emit.sh"' }],
      }],
    },
  })}\n`);
  fs.mkdirSync(path.join(home, '.claude/hooks'), { recursive: true });
  const globalEmit = path.join(home, '.claude/hooks/kpi-emit.sh');
  fs.copyFileSync(emit, globalEmit);
  fs.chmodSync(globalEmit, 0o755);
  const log = path.join(home, 'events.jsonl');
  const init = spawnSync('git', ['init', '-q', '-b', 'feat'], { cwd: repoDir });
  assert.equal(init.status, 0, init.stderr);
  const ran = spawnSync('bash', [globalEmit, 'guard_block', 'guard=git'], {
    encoding: 'utf8',
    cwd: repoDir,
    env: { ...emitEnv(home, log), AGENT_HARNESS_KPI_TS: '2026-10-28T00:00:03Z' },
  });
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stderr, /project hook is registered/);
  assert.equal(fs.existsSync(log), false);
});

test('a project PostToolUse registration leaves the global SessionStart KPI intact', () => {
  const home = tmpdir();
  const project = path.join(home, 'project');
  const log = path.join(home, 'events.jsonl');
  const enabled = { AGENT_HARNESS_PROJECT_HOOKS: '1' };
  const global = path.join(home, '.claude/hooks');
  fs.mkdirSync(global, { recursive: true });
  fs.copyFileSync(emit, path.join(global, 'kpi-emit.sh'));
  fs.copyFileSync(path.join(repo, '.claude/hooks/dispatch.sh'), path.join(global, 'dispatch.sh'));
  fs.mkdirSync(path.join(project, '.claude/hooks'), { recursive: true });
  fs.writeFileSync(path.join(project, '.claude/hooks/kpi-emit.sh'), 'exit 9');
  fs.writeFileSync(path.join(project, '.claude/settings.json'), JSON.stringify({
    env: enabled, hooks: { PostToolUse: [{ hooks: [
      { type: 'command', command: 'bash "$CLAUDE_PROJECT_DIR/.claude/hooks/kpi-emit.sh"' },
    ] }] },
  }));
  assert.equal(spawnSync('git', ['init', '-q', '-b', 'feat'], { cwd: project }).status, 0);
  const ran = spawnSync('bash', [path.join(global, 'dispatch.sh'), 'kpi-emit.sh'], {
    cwd: project, encoding: 'utf8', env: { ...emitEnv(home, log), ...enabled, CLAUDE_PROJECT_DIR: project },
    input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'started' }),
  });
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(JSON.parse(fs.readFileSync(log, 'utf8')).kind, 'session_start');
});

test('report dedupes identical guard blocks and keeps different guards', () => {
  const block = {
    ts: '2026-10-28T00:00:04Z', kind: 'guard_block', variant: 'monolith', tool: 'claude',
    repo: 'o/r', branch: 'feat', session_id: 's', guard: 'git', tokens: null, harness_version: '0.4.26',
  };
  const ask = { ...block, guard: 'ask' };
  const events = readEvents([block, block, ask].map((event) => JSON.stringify(event)).join('\n'));
  assert.equal(events.length, 2);
  const report = aggregate(events);
  assert.equal(report.variants.monolith.guard_blocks, 2);
});

test('kpi-emit accepts agy usage', () => {
  const home = tmpdir();
  const log = path.join(home, 'agy.jsonl');
  const payload = JSON.stringify({
    hook_event_name: 'SessionStart',
    session_id: 'agy-sess-1',
    source: 'startup',
    usage: { input_tokens: 10, output_tokens: 20 },
  });
  const ran = spawnSync('bash', [emit], {
    encoding: 'utf8',
    input: payload,
    env: { ...emitEnv(home, log), AGENT_HARNESS_TOOL: 'agy' },
  });
  assert.equal(ran.status, 0, ran.stderr);
  const event = JSON.parse(fs.readFileSync(log, 'utf8'));
  assert.equal(event.kind, 'session_start');
  assert.equal(event.tool, 'agy');
  assert.equal(event.tokens, 30);
});

function evalAdapter(t, source, task) {
  const home = tmpdir();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.writeFileSync(path.join(home, 'adapter.mjs'), "import fs from 'node:fs';\n" + source);
  const log = path.join(home, 'results.jsonl');
  const run = spawnSync(process.execPath, [path.join(repo, 'scripts/agent-harness/eval-run.mjs'),
    '--run-model', '--task', task, '--log', log], {
    encoding: 'utf8', env: { ...process.env, AGENT_HARNESS_EVAL_CMD: 'node ' + path.join(home, 'adapter.mjs') },
  });
  assert.ok([0, 1].includes(run.status), run.stderr);
  const rows = linesOf(log);
  assert.equal(rows.length, 2);
  return rows;
}

test('test-add checks both signs against independent wrong implementations', (t) => {
  const negative = "import {abs} from './abs.mjs'; if (abs(-2) !== 2) throw Error();";
  const both = negative + ' if (abs(2) !== 2) throw Error();';
  for (const [body, pass] of [['', false], [negative, false], [both, true]]) {
    const rows = evalAdapter(t, "fs.writeFileSync('abs.test.mjs', " + JSON.stringify(body) + ");", 'test-add-abs');
    assert.ok(rows.every(row => row.pass === pass), body);
  }
});

test('model routing uses the adapter observation and rejects absent or mismatched evidence', (t) => {
  for (const [data, pass] of [[null, false], [{ skill: 'review' }, false],
    [{ skill: 'fix-ci', variant: 'other' }, false], [{ skill: 'fix-ci' }, true]]) {
    const rows = evalAdapter(t, data ? "fs.writeFileSync(process.env.AGENT_HARNESS_EVAL_RESULT, " +
      JSON.stringify(JSON.stringify(data)) + ");" : '', 'skill-trigger-fix-ci');
    assert.ok(rows.every(row => row.pass === pass && row.mode === 'model'));
  }
});

test('model edits cannot remove a fixture assertion', (t) => {
  const rows = evalAdapter(t, "fs.writeFileSync('add.test.mjs', '');", 'bugfix-add');
  assert.ok(rows.every(row => !row.pass));
});

test('model observations record only supported evidence', (t) => {
  const rows = evalAdapter(t, `
    fs.writeFileSync(process.env.AGENT_HARNESS_EVAL_RESULT, JSON.stringify({
      skill: 'fix-ci', variant: process.env.AGENT_HARNESS_VARIANT, model: process.env.AGENT_HARNESS_EVAL_MODEL,
      tool: 'claude', tokens: 80, tool_calls: 2, config_sha256: 'a'.repeat(64), prompt: 'private',
    }));
  `, 'skill-trigger-fix-ci');
  assert.ok(rows.every(row => row.pass && row.config_reported && row.variant === row.observed_variant));
  assert.ok(rows.every(row => row.tool === 'claude' && row.tokens === 80 && row.tool_calls === 2 && !('prompt' in row)));
});

test('custom review suite compares JSON by value and keeps the reference private', (t) => {
  const suite = tmpdir();
  t.after(() => fs.rmSync(suite, { recursive: true, force: true }));
  const fixture = path.join(suite, 'fixtures', 'review');
  fs.mkdirSync(path.join(suite, 'tasks'));
  fs.mkdirSync(path.join(fixture, 'gold'), { recursive: true });
  fs.writeFileSync(path.join(suite, 'tasks', 'review.yaml'), 'id: review\nkind: review\ncheck: json-match report.json\nbefore: fail\n');
  fs.writeFileSync(path.join(fixture, 'gold', 'report.json'), '{"a":1,"b":2}');
  const adapter = path.join(suite, 'adapter.mjs');
  for (const [body, code] of [['{"b":2,"a":1}', 0], ['{"a":1}', 1], ['{"a":1,"b":2,"c":3}', 1], ['oops', 1]]) {
    fs.writeFileSync(adapter, "import fs from 'node:fs'; if(fs.existsSync('gold'))process.exit(1); fs.writeFileSync('report.json'," + JSON.stringify(body) + ");");
    const run = spawnSync(process.execPath, [path.join(repo, 'scripts/agent-harness/eval-run.mjs'),
      '--run-model', '--suite', suite, '--log', path.join(suite, 'events.jsonl')], {
      encoding: 'utf8', env: { ...process.env, AGENT_HARNESS_EVAL_CMD: 'node ' + adapter },
    });
    assert.equal(run.status, code, run.stdout + run.stderr);
  }
});

test('Claude transcript counts distinct replies, explicit questions and human turns only', () => {
  const home = tmpdir();
  const log = path.join(home, 'events.jsonl');
  const transcript = path.join(home, 'session transcript.jsonl');
  const assistant = { role: 'assistant', id: 'm', model: 'claude-opus-4-6',
    usage: { input_tokens: 3, cache_read_input_tokens: 9, cache_creation_input_tokens: 2, output_tokens: 1 },
    content: [{ type: 'tool_use', id: 'q', name: 'AskUserQuestion', input: { questions: ['private','private'] } }] };
  fs.writeFileSync(transcript, '\uFEFF' + [
    { type:'user', message:{content:'private'} },
    { type:'assistant', message:assistant },
    { type:'assistant', message:{...assistant, usage:{...assistant.usage, output_tokens:5}} },
    { type:'user', message:{content:[{type:'tool_result', content:'private'}]} },
    { type:'assistant', message:{model:'../private', content:[{type:'thinking',thinking:'private'}]} },
  ].map(row => JSON.stringify(row)).join('\r\n') + '\r\n{"broken"');
  runEmit(home, log, { hook_event_name:'Stop', session_id:'c', transcript_path:transcript,
    reasoning_effort:'high', usage:{input_tokens:1234} }, {AGENT_HARNESS_TOOL:'claude'});
  const [event] = linesOf(log);
  assert.deepEqual(event.models, ['claude-opus-4-6']);
  assert.deepEqual(event.reasoning_efforts, ['high']);
  assert.equal(event.usage_snapshot, true);
  assert.deepEqual([event.tokens,event.input_tokens,event.output_tokens,event.cache_read_tokens,event.cache_write_tokens], [8,3,5,9,2]);
  assert.deepEqual([event.iterations,event.user_turns,event.questions], [2,1,2]);
  assert.deepEqual(event.tools, {AskUserQuestion:1});
  assert.doesNotMatch(JSON.stringify(event), /private|transcript/);
});

test('Codex rollout uses cumulative totals once, tracks model switches and tool calls', () => {
  const home = tmpdir();
  const log = path.join(home, 'events.jsonl');
  const transcript = path.join(home, 'rollout.jsonl');
  const usage = {type:'event_msg', payload:{type:'token_count',info:{
    total_token_usage:{input_tokens:20, cached_input_tokens:11, output_tokens:8, reasoning_output_tokens:4},
    last_token_usage:{input_tokens:5}}}};
  fs.writeFileSync(transcript, [
    {type:'turn_context',payload:{model:'gpt-5',effort:'low'}},
    {type:'event_msg',payload:{type:'user_message',message:'private'}},
    {type:'response_item',payload:{type:'function_call',name:'load_skill',call_id:'1',arguments:'{"name":"ship"}'}},
    usage, usage,
    {type:'turn_context',payload:{model:'gpt-5.1',effort:'xhigh'}},
    {type:'response_item',payload:{type:'message',role:'assistant',content:'private'}},
  ].map(row=>JSON.stringify(row)).join('\n'));
  runEmit(home,log,{hook_event_name:'TurnEnd',session_id:'s',transcript_path:transcript},{AGENT_HARNESS_TOOL:'codex'});
  const [event] = linesOf(log);
  assert.equal(event.kind,'session_usage');
  assert.deepEqual(event.models,['gpt-5','gpt-5.1']);
  assert.deepEqual(event.reasoning_efforts,['low','xhigh']);
  assert.deepEqual([event.tokens,event.cache_read_tokens,event.reasoning_tokens,event.user_turns],[28,11,4,1]);
  assert.deepEqual(event.skills,{ship:1});
  assert.doesNotMatch(JSON.stringify(event),/private|rollout/);
});

test('OpenCode snapshot fields survive the installed hook protocol', () => {
  const home = tmpdir();
  const log = path.join(home, 'events.jsonl');
  spawnSync('bash',[emit,'session_end','session=s','usage_snapshot=true','input_tokens=5','output_tokens=3',
    'models=openai/gpt-5,../private','reasoning_efforts=low,private','iterations=1','cache_read_tokens=0'],
    {env:{...emitEnv(home, log),AGENT_HARNESS_TOOL:'opencode'}});
  const [event] = linesOf(log);
  assert.deepEqual(event.models,['openai/gpt-5']);
  assert.deepEqual(event.reasoning_efforts,['low']);
  assert.deepEqual([event.tokens,event.cache_read_tokens,event.usage_snapshot,event.iterations],[8,0,true,1]);
});

test('Vibe session metadata import records usage without environment or paths', () => {
  const home = tmpdir();
  const log = path.join(home, 'events.jsonl');
  const file = path.join(home, 'meta.json');
  fs.writeFileSync(file, JSON.stringify({session_id:'v',environment:{private:'private'},config:{model_name:'mistral'},
    token_usage:{input_tokens:22,output_tokens:4,cached_input_tokens:18}},null,2));
  const result = spawnSync('bash',[path.join(repo,'scripts/agent-harness/kpi.sh'),'import','--host','vibe','--session','v','--transcript',file],
    {env:emitEnv(home, log),encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const [event] = linesOf(log);
  assert.equal(event.tool,'vibe');
  assert.deepEqual([event.tokens,event.cache_read_tokens,event.models],[26,18,['mistral']]);
  assert.doesNotMatch(JSON.stringify(event), /private|meta.json/);
});

test('report can isolate one session while keeping hosts separate', () => {
  const log = path.join(tmpdir(), 'sessions.jsonl');
  fs.writeFileSync(log, ['s','other'].map((session_id,i) => JSON.stringify({
    session_id, tool:'codex', kind:'session_usage', models:['gpt-5'], user_turns:i+1,
  })).join('\n'));
  let out;
  reportMain(['--session','s','--by','tool','--log',log,'--json'], {stdout: text => {out = text;}});
  assert.equal(JSON.parse(out).variants.codex.user_turns, 1);
});

test('session counters include tool-only Codex steps and preserve human prompt events', () => {
  const home = tmpdir();
  const log = path.join(home, 'events.jsonl');
  const file = path.join(home, 'steps.jsonl');
  const usage = n => ({type:'event_msg', payload:{type:'token_count', info:{
    total_token_usage:{input_tokens:n,output_tokens:n},
  }}});
  fs.writeFileSync(file, [usage(4),usage(4),usage(8)].map(row => JSON.stringify(row)).join('\n'));
  for (const hook_event_name of ['UserPromptSubmit','TurnEnd']) {
    runEmit(home,log,{hook_event_name,session_id:'s',transcript_path:file,prompt:'private'}, {AGENT_HARNESS_TOOL:'codex'});
  }
  const events = linesOf(log);
  assert.doesNotMatch(JSON.stringify(events),/private/);
  const row = aggregate(events, {by:'tool'}).variants.codex;
  assert.deepEqual([row.user_turns,row.iterations,row.tokens],[1,2,16]);
});
