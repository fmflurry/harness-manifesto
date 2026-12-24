import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { aggregate, defaultLog, formatText, formatHtml, readEvents } from '../kpi-report.mjs';
import {
  aggregateFeature, copyReport, featureMain, formatFeatureHtml, formatFeatureText, formatMetricsMarkdown,
  injectMetricsPanel, leaksPath,
} from '../kpi-feature.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const fixturePath = path.join(repo, 'scripts/agent-harness/test/fixtures/kpi-feature.jsonl');
const kpiSh = path.join(repo, 'scripts/agent-harness/kpi.sh');
const events = readEvents(fs.readFileSync(fixturePath, 'utf8'));

function feature(extra = {}) {
  return aggregateFeature(events, { repo: 'o/r', branch: 'feat/demo', gapMin: 5, ...extra });
}

test('feature report sums one branch and drops secrets', () => {
  const report = feature();
  assert.deepEqual(report.feature, { repo: 'o/r', branch: 'feat/demo', pr: 12 });
  assert.equal(report.wall_ms, 21 * 60 * 1000);
  assert.equal(report.active_ms, 7 * 60 * 1000);
  assert.equal(report.idle_gap_min, 5);
  assert.deepEqual(report.sessions, { cursor: 2, claude: 1, opencode: 1, agy: 0, codex: 0, vibe: 0 });
  assert.deepEqual(report.tools, [
    { name: 'Read', count: 3 },
    { name: 'Shell', count: 1 },
    { name: 'Skill', count: 1 },
    { name: 'Task', count: 1 },
  ]);
  assert.deepEqual(report.skills, [{ name: 'pr-visual-report', count: 1 }]);
  assert.deepEqual(report.agents, [
    { name: 'main', calls: 4 },
    { name: 'coder', calls: 2 },
  ]);
  assert.equal(report.tool_failures, 1);
  assert.deepEqual(report.failure_tools, [{ name: 'Shell', count: 1 }]);
  assert.deepEqual(report.duration_ms, { n: 3, sum: 1550, mean: 517, max: 1500 });
  assert.equal(report.guard_blocks, 2);
  assert.deepEqual(report.guards, { ask: 1, git: 1 });
  assert.equal(report.review_rounds, 1);
  assert.equal(report.fix_rounds, 1);
  assert.equal(report.tokens, 29);
  assert.equal(report.tokens_known, 2);
  assert.equal(report.partial, false);
  assert.equal(report.events, 22);
  const packed = JSON.stringify(report);
  assert.equal(packed.includes('SUPER_SECRET'), false);
  assert.equal(packed.includes('/tmp'), false);
  assert.equal(packed.includes('/home'), false);
  assert.equal(packed.includes('/var'), false);
  assert.equal(leaksPath(packed), false);
  const text = formatFeatureText(report);
  assert.match(text, /wall\s+21m00s/);
  assert.match(text, /active\s+7m00s \(gaps over 5m excluded\)/);
  assert.match(text, /cursor 2, claude 1, opencode 1, agy 0, codex 0, vibe 0/);
  assert.match(text, /partial\s+no/);
  const html = formatFeatureHtml(report);
  assert.match(html, /id="kpi-metrics"/);
  assert.match(html, /@media/);
  assert.equal(/https?:/.test(html), false);
  const md = formatMetricsMarkdown(report);
  assert.match(md, /## Metrics/);
  assert.match(md, /\| Wall \| 21m00s \|/);
  assert.match(md, /\| Tokens \| 29 \|/);
  assert.match(md, /Status: complete/);
});

test('gaps equal to N minutes stay in active time and longer gaps do not', () => {
  const base = { kind: 'tool_call', tool: 'cursor', repo: 'o/r', branch: 'feat', session_id: 's', tool_name: 'Read' };
  const t0 = Date.parse('2026-10-27T10:00:00.000Z');
  const rows = [0, 5 * 60 * 1000, 10 * 60 * 1000 + 1].map((delta, i) => ({
    ...base,
    ts: new Date(t0 + delta).toISOString().replace('.000Z', 'Z'),
    session_id: `s${i}`,
  }));
  const report = aggregateFeature(rows, { repo: 'o/r', branch: 'feat', gapMin: 5 });
  assert.equal(report.wall_ms, 10 * 60 * 1000 + 1);
  assert.equal(report.active_ms, 5 * 60 * 1000);
});

test('feature key keeps pre-PR events and the PR number once known', () => {
  const rows = [
    { ts: '2026-10-27T10:00:00Z', kind: 'tool_call', tool: 'cursor', repo: 'o/r', branch: 'feat', session_id: 's', tool_name: 'Read' },
    { ts: '2026-10-27T10:05:00Z', kind: 'pr_open', tool: 'cursor', repo: 'o/r', branch: 'feat', session_id: 's', pr: 12 },
    { ts: '2026-10-27T10:09:00Z', kind: 'tool_call', tool: 'cursor', repo: 'o/r', branch: 'feat', session_id: 's', tool_name: 'Shell', pr: 99 },
    { ts: '2026-10-27T11:00:00Z', kind: 'tool_call', tool: 'cursor', repo: 'o/r', branch: 'other', session_id: 's', tool_name: 'Read', pr: 13 },
  ];
  const scoped = aggregateFeature(rows, { repo: 'o/r', pr: 12 });
  assert.equal(scoped.feature.branch, 'feat');
  assert.equal(scoped.feature.pr, 12);
  assert.deepEqual(scoped.tools.map((row) => row.name), ['Read']);
  const all = aggregateFeature(rows, { repo: 'o/r', branch: 'feat' });
  assert.equal(all.feature.pr, 99);
  assert.deepEqual(all.prs, [12, 99]);
});

test('OpenCode child session calls count for the subagent', () => {
  const rows = [
    { ts: '2026-10-27T10:00:00Z', kind: 'tool_call', tool: 'opencode', repo: 'o/r', branch: 'feat', session_id: 'root', tool_name: 'Read' },
    { ts: '2026-10-27T10:00:01Z', kind: 'subagent_spawn', tool: 'opencode', repo: 'o/r', branch: 'feat', session_id: 'child', agent: 'coder' },
    { ts: '2026-10-27T10:00:02Z', kind: 'tool_call', tool: 'opencode', repo: 'o/r', branch: 'feat', session_id: 'child', tool_name: 'Shell' },
    { ts: '2026-10-27T10:00:03Z', kind: 'subagent_stop', tool: 'opencode', repo: 'o/r', branch: 'feat', session_id: 'child', agent: 'coder' },
  ];
  const report = aggregateFeature(rows, { repo: 'o/r', branch: 'feat' });
  assert.deepEqual(report.agents, [
    { name: 'main', calls: 1 },
    { name: 'coder', calls: 1 },
  ]);
});

test('tokens stay n/a when the host sent none', () => {
  const rows = [
    { ts: '2026-10-27T10:00:00Z', kind: 'session_start', tool: 'cursor', repo: 'o/r', branch: 'feat', session_id: 's', tokens: null },
    { ts: '2026-10-27T10:01:00Z', kind: 'session_end', tool: 'cursor', repo: 'o/r', branch: 'feat', session_id: 's', tokens: null },
  ];
  const report = aggregateFeature(rows, { repo: 'o/r', branch: 'feat' });
  assert.equal(report.tokens, null);
  assert.match(formatFeatureText(report), /tokens\s+n\/a \(no session total\)/);
  assert.match(formatMetricsMarkdown(report), /\| Tokens \| n\/a \|/);
  assert.equal(report.partial, false);
});

test('an empty match is partial and omits absolute paths', () => {
  const report = aggregateFeature([], { repo: 'o/r', branch: 'feat/demo' });
  assert.equal(report.partial, true);
  assert.equal(report.wall_ms, null);
  assert.match(formatMetricsMarkdown(report), /Status: partial/);
  assert.equal(leaksPath(JSON.stringify(report)), false);
});

test('cli writes sanitised metrics json', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kpi-feature-'));
  const out = path.join(dir, 'feat-demo.metrics.json');
  let text = '';
  const code = featureMain([
    '--log', fixturePath, '--repo', 'o/r', '--branch', 'feat/demo', '--json', '--metrics', out,
  ], { stdout: (chunk) => { text += chunk; } });
  assert.equal(code, 0);
  const written = fs.readFileSync(out, 'utf8');
  assert.equal(written, text);
  assert.equal(JSON.parse(written).feature.pr, 12);
  assert.equal(leaksPath(written), false);
  assert.equal(written.includes('SUPER_SECRET'), false);
});

test('cli rejects a path-shaped repo', () => {
  assert.throws(
    () => featureMain(['--repo', '/home/secret', '--branch', 'feat', '--no-metrics'], { stdout() {} }),
    /--repo/,
  );
});

test('feature report counts pr-visual-report and collapses a duplicate guard block', () => {
  const git = {
    ts: '2026-10-27T10:04:00Z', kind: 'guard_block', variant: 'conductor', tool: 'cursor',
    repo: 'o/r', branch: 'feat/demo', session_id: 'main-1', guard: 'git', tokens: null,
  };
  const visual = { ...git, ts: '2026-10-27T10:04:01Z', guard: 'pr-visual-report' };
  const text = [git, git, visual].map((event) => JSON.stringify(event)).join('\n');
  const report = aggregateFeature(readEvents(text), { repo: 'o/r', branch: 'feat/demo', gapMin: 5 });
  assert.equal(report.guard_blocks, 2);
  assert.deepEqual(report.guards, { git: 1, 'pr-visual-report': 1 });
});

test('dispatcher accepts feature and rejects an unknown kpi command', () => {
  const help = spawnSync('bash', [kpiSh, 'feature', '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--branch X \| --pr N/);
  const bad = spawnSync('bash', [kpiSh, 'nope'], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /kpi feature/);
});

test('inject adds one metrics panel and keeps the page offline', () => {
  const report = feature();
  const html = '<!doctype html><style>@media (max-width:600px){body{color:#111}}</style><main><p>demo</p></main>';
  const next = injectMetricsPanel(html, report);
  assert.equal(next.includes('@media'), true);
  assert.equal(next.includes('id="kpi-metrics"'), true);
  assert.equal(next.includes('<p>demo</p>'), true);
  assert.equal(/https?:/.test(next), false);
  assert.equal(injectMetricsPanel(next, report), next);
});

test('feature and variant reports reconcile usage snapshots, hook calls and host-specific session ids', () => {
  const base = { variant: 'conductor', tool: 'codex', session_id: 'same', repo: 'o/r', branch: 'feat' };
  const usage = {
    ...base, kind: 'session_usage', usage_snapshot: true, input_tokens: 40, output_tokens: 12,
    cache_read_tokens: 30, cache_write_tokens: 0, reasoning_tokens: 5, models: ['openai/gpt-5.3-codex'],
    reasoning_efforts: ['high'], user_turns: 2, iterations: 3, questions: 2,
    tools: { request_user_input: 1, skill: 2 }, skills: { tdd: 2 },
  };
  const rows = [
    { ...base, kind: 'session_start' },
    { ...base, kind: 'user_turn' },
    { ...base, kind: 'tool_call', tool_name: 'request_user_input', questions: 2 },
    { ...base, kind: 'tool_result', tool_name: 'request_user_input', questions: 2 },
    { ...base, kind: 'tool_call', tool_name: 'skill', skill: 'tdd' },
    usage,
    { ...usage, kind: 'session_end', input_tokens: 50, tokens: 62, models: ['gpt-5'], reasoning_efforts: ['low'] },
    usage,
    { ...base, tool: 'vibe', kind: 'session_start' },
    { ...base, tool: 'vibe', kind: 'user_turn' },
    { ...base, tool: 'vibe', kind: 'tool_call', tool_name: 'AskUserQuestion' },
    { ...base, tool: 'vibe', kind: 'session_end', tokens: 5 },
  ];
  const feature = aggregateFeature(rows, { repo: 'o/r', branch: 'feat' });
  const grouped = aggregate(rows);
  const variant = grouped.variants.conductor;
  assert.equal(variant.tasks, 2);
  assert.equal(variant.tokens_per_task, 33.5);
  assert.equal(variant.tool_calls_per_task, 2);
  for (const result of [feature, copyReport(feature), variant]) {
    assert.equal(result.tokens, 67);
    assert.equal(result.input_tokens, 50);
    assert.equal(result.output_tokens, 12);
    assert.equal(result.cache_read_tokens, 30);
    assert.equal(result.cache_write_tokens, 0);
    assert.equal(result.reasoning_tokens, 5);
    assert.deepEqual(result.models, ['gpt-5', 'openai/gpt-5.3-codex']);
    assert.deepEqual(result.reasoning_efforts, ['high', 'low']);
    assert.equal(result.questions, 3);
    assert.equal(result.user_turns, 3);
    assert.equal(result.iterations, 3);
    assert.deepEqual(result.skills, [{ name: 'tdd', count: 2 }]);
    assert.deepEqual(result.tools[0], { name: 'skill', count: 2 });
  }
  assert.equal(feature.agents[0].calls, 4);
  for (const text of [
    formatFeatureText(feature), formatFeatureHtml(feature), formatMetricsMarkdown(feature),
    formatText(grouped), formatHtml(grouped),
  ]) {
    assert.match(text, /openai\/gpt-5.3-codex/);
    assert.match(text, /high/);
    assert.match(text, /cache read/i);
    assert.match(text, /questions/i);
    assert.match(text, /tdd/);
  }
});

test('usage-only sessions count as observed, and imported data cannot leak raw text or paths', () => {
  const event = {
    kind: 'session_usage', tool: 'vibe', session_id: 's', usage_snapshot: true,
    models: ['C:/Secret', '../Secret', '/home/Secret', 'openai/model', 'foo Secret'],
    reasoning_efforts: ['high', 'Secret'], tools: { '/Secret': 1 }, skills: { 'Secret!': 1 },
    cache_write_tokens: -1, user_turns: 0, iterations: 'Secret', questions: 0,
  };
  const report = aggregateFeature([event]);
  assert.equal(report.sessions.vibe, 1);
  assert.equal(report.coverage.collected, true);
  assert.equal(report.tokens, null);
  assert.equal(report.user_turns, 0);
  assert.equal(report.questions, 0);
  assert.equal(report.iterations, null);
  assert.equal(report.cache_write_tokens, null);
  assert.deepEqual(report.models, ['openai/model']);
  assert.deepEqual(report.reasoning_efforts, ['high']);
  assert.doesNotMatch(JSON.stringify(report), /Secret/);
  assert.doesNotMatch(JSON.stringify(copyReport(event)), /Secret/);
  assert.equal(copyReport({}).questions, null);
});

test('the default log follows the hook HOME and accepts Git Bash and Windows drive paths', () => {
  const log = 'D:\\Agent Home\\.agent-harness\\kpi\\events.jsonl';
  for (const HOME of ['D:\\Agent Home', '/D/Agent Home', '/cygdrive/D/Agent Home']) {
    assert.equal(defaultLog({ HOME }, 'win32'), log);
  }
  assert.equal(defaultLog({ AGENT_HARNESS_KPI_LOG: '/c/tmp/my events.jsonl' }, 'win32'), 'c:\\tmp\\my events.jsonl');
});

test('child snapshots with the parent session id stay distinct and leave parent calls on main', () => {
  const base = { tool: 'claude', session_id: 's', usage_snapshot: true };
  const child = { ...base, kind: 'subagent_stop', agent: 'coder', agent_id: 'a', tokens: 10, tools: { Read: 1 } };
  const rows = [
    { ...base, kind: 'tool_call', tool_name: 'Agent' },
    { ...base, kind: 'subagent_spawn', tool_name: 'Agent', agent: 'coder' },
    child, child, { ...child, agent_id: 'b' },
    { ...base, kind: 'session_end', tokens: 40 },
  ];
  const report = aggregateFeature(rows);
  assert.equal(report.tokens, 60);
  assert.equal(report.tokens_known, 3);
  assert.deepEqual(report.agents, [{ name: 'main', calls: 1 }, { name: 'coder', calls: 2 }]);
});

test('snapshot-only imports count once per task, retaining all names in JSON and limiting PR output', () => {
  const snapshot = {
    tool: 'vibe', session_id: 'v', usage_snapshot: true, kind: 'session_usage',
    tools: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`read${i}`, 10-i])),
    input_tokens: 80, output_tokens: 25,
  };
  const events = [snapshot, snapshot];
  const grouped = aggregate(events, { by: 'tool' }).variants.vibe;
  assert.equal(grouped.tasks, 1);
  assert.equal(grouped.tokens_per_task, 105);
  assert.equal(grouped.tool_calls_per_task, 55);
  const feature = copyReport(aggregateFeature(events));
  assert.deepEqual(grouped.tools, feature.tools);
  assert.equal(feature.tools.length, 10);
  assert.doesNotMatch(formatMetricsMarkdown(feature), /read9/);
  assert.doesNotMatch(formatFeatureHtml(feature), /read9/);
});

test('one multi-skill invocation keeps each valid skill and counts the tool once', () => {
  const events = [{
    tool: 'agy', session_id: 'a', kind: 'tool_call', tool_name: 'lookup_skill',
    skill: 'ship', skill_names: ['ship', 'tdd', '../secret'],
  }];
  const feature = aggregateFeature(events);
  assert.deepEqual(feature.tools, [{ name: 'lookup_skill', count: 1 }]);
  assert.deepEqual(feature.skills, [{ name: 'ship', count: 1 }, { name: 'tdd', count: 1 }]);
});

test('legacy child and root totals sharing a session id keep their separate last known values', () => {
  const base = { tool: 'claude', session_id: 's' };
  const events = [
    { ...base, kind: 'subagent_stop', tokens: 10 },
    { ...base, kind: 'session_end', tokens: 60 },
    { ...base, kind: 'session_end', tokens: 40 },
  ];
  assert.equal(aggregateFeature(events).tokens, 50);
});
