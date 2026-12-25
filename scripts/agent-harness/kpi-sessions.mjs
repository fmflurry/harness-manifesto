// Both KPI reports read the same session snapshots and individual hook calls.
export const TOP_N = 8;
const COUNTERS = [
  'tokens', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens',
  'reasoning_tokens', 'user_turns', 'iterations', 'questions',
];
const QUESTION_TOOL = /^(AskUserQuestion|ask_user|ask_user_question|request_user_input(_async)?|question|AskQuestion)$/i;
const EFFORT = /^(none|off|disabled|minimal|low|medium|high|xhigh|max|enabled|adaptive|auto|deep|thinking)$/;
const MODEL = /^(?:[a-zA-Z0-9][a-zA-Z0-9._-]*\/)?[a-zA-Z0-9][a-zA-Z0-9._:-]*$/;

export function cleanTool(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(value) ? value : null;
}

export function cleanSkill(value) {
  return typeof value === 'string' && /^[a-z0-9:-]{1,64}$/.test(value) ? value : null;
}

export function cleanSession(value) {
  if (typeof value !== 'string' || value === 'unknown') return null;
  return /^[A-Za-z0-9._:@+-]{1,200}$/.test(value) ? value : null;
}

export function sessionKey(event) {
  const id = cleanSession(event.session_id);
  if (!id) return null;
  const agent = cleanSession(event.agent_id);
  return `${event.tool}\0${id}${agent ? `\0${agent}` : ''}`;
}

function count(value) {
  return Number.isInteger(value) && value >= 0 && value <= 1e12 ? value : null;
}

function tags(values, pattern) {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.filter((value) => typeof value === 'string' && value.length <= 128
    && !value.includes('..') && pattern.test(value)))].sort();
}

export function cleanUsage(input) {
  return {
    ...Object.fromEntries(COUNTERS.map((key) => [key, count(input[key])])),
    models: tags(input.models, MODEL),
    reasoning_efforts: tags(input.reasoning_efforts, EFFORT),
  };
}

export function topCounts(map, limit = TOP_N) {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([name, count]) => ({ name, count }));
}

function add(map, key, n = 1) {
  if (key) map.set(key, (map.get(key) ?? 0) + n);
}

function mergeCounts(map, values, clean) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) return;
  for (const [name, n] of Object.entries(values)) {
    if (clean(name) && count(n) > 0) map.set(name, Math.max(map.get(name) ?? 0, n));
  }
}

function newSession(event) {
  return {
    event, task: false, startTs: null, endTs: null, calls: 0, prompts: 0, questions: 0,
    tools: new Map(), skills: new Map(), snapshotTools: new Map(), snapshotSkills: new Map(),
    usage: {},
  };
}

// A transcript can overlap live hooks and repeat at every Stop. Take the larger
// count per name within one session before summing across sessions.
export function sessionUsage(events) {
  const sessions = new Map();
  const total = cleanUsage({});
  const models = new Set();
  const efforts = new Set();
  const tools = new Map();
  const skills = new Map();
  let known = 0;
  for (const event of events) {
    const { kind } = event;
    if (!['session_start', 'session_end', 'session_usage', 'subagent_stop', 'tool_call', 'user_turn'].includes(kind)) continue;
    let key = sessionKey(event);
    if (!key && kind !== 'tool_call' && kind !== 'user_turn') continue;
    // Legacy children sometimes reused the parent session id without an agent id.
    if (kind === 'subagent_stop' && !event.agent_id && !event.usage_snapshot) key += '\0child';
    if (!sessions.has(key)) sessions.set(key, newSession(event));
    const row = sessions.get(key);
    for (const name of tags(event.models, MODEL)) models.add(name);
    for (const name of tags(event.reasoning_efforts, EFFORT)) efforts.add(name);
    if (kind === 'user_turn') {
      row.prompts += 1;
    } else if (kind === 'tool_call') {
      row.calls += 1;
      const tool = cleanTool(event.tool_name);
      add(row.tools, tool);
      const names = Array.isArray(event.skill_names) ? event.skill_names : [event.skill];
      for (const name of names) add(row.skills, cleanSkill(name));
      row.questions += count(event.questions) ?? (QUESTION_TOOL.test(tool) ? 1 : 0);
    } else if (kind === 'session_start') {
      row.task = true;
      const at = Date.parse(event.ts ?? '');
      if (Number.isFinite(at)) row.startTs = Math.min(row.startTs ?? at, at);
      row.startTokens ??= count(event.tokens);
      // A resumed session may supply its only usage on SessionStart.
      for (const field of COUNTERS) {
        if (count(event[field]) != null) row.usage[field] ??= event[field];
      }
    } else {
      // An imported root session can have a snapshot but no live SessionStart.
      const snapshot = event.usage_snapshot === true || kind === 'session_usage';
      if (snapshot && kind !== 'subagent_stop') row.task = true;
      if (kind === 'session_end') {
        const at = Date.parse(event.ts ?? '');
        if (Number.isFinite(at)) row.endTs = Math.max(row.endTs ?? at, at);
      }
      const usage = { ...event };
      if (count(usage.input_tokens) != null && count(usage.output_tokens) != null) {
        usage.tokens = usage.input_tokens + usage.output_tokens;
      }
      for (const field of COUNTERS) {
        if (count(usage[field]) == null) continue;
        row.usage[field] = snapshot
          ? Math.max(row.usage[field] ?? 0, usage[field])
          : usage[field];
      }
      mergeCounts(row.snapshotTools, event.tools, cleanTool);
      mergeCounts(row.snapshotSkills, event.skills, cleanSkill);
    }
  }

  for (const row of sessions.values()) {
    row.extraCalls = 0;
    for (const [name, n] of row.snapshotTools) {
      const missing = Math.max(0, n - (row.tools.get(name) ?? 0));
      row.extraCalls += missing;
      if (QUESTION_TOOL.test(name)) row.questions += missing;
      add(row.tools, name, missing);
    }
    for (const [name, n] of row.snapshotSkills) row.skills.set(name, Math.max(n, row.skills.get(name) ?? 0));
    for (const [name, n] of row.tools) add(tools, name, n);
    for (const [name, n] of row.skills) add(skills, name, n);
    if (row.calls || row.extraCalls) row.usage.questions = Math.max(row.questions, row.usage.questions ?? 0);
    if (row.prompts) row.usage.user_turns ??= row.prompts;
    if (row.usage.tokens != null) known += 1;
    for (const field of COUNTERS) {
      if (row.usage[field] != null) total[field] = (total[field] ?? 0) + row.usage[field];
    }
  }
  total.models = [...models].sort();
  total.reasoning_efforts = [...efforts].sort();
  total.tools = topCounts(tools, tools.size);
  total.skills = topCounts(skills, skills.size);
  return { sessions, total, known };
}

export function shortList(items) {
  if (!items?.length) return 'N/A';
  const rest = items.length > TOP_N ? `, +${items.length - TOP_N} more` : '';
  return items.slice(0, TOP_N).join(', ') + rest;
}

export function usageRows(report) {
  const value = (n) => n ?? 'N/A';
  const tokens = [
    `input ${value(report.input_tokens)}`, `output ${value(report.output_tokens)}`,
    `cache read ${value(report.cache_read_tokens)}`, `cache write ${value(report.cache_write_tokens)}`,
    `reasoning ${value(report.reasoning_tokens)}`,
  ];
  return [
    ['Models', shortList(report.models)],
    ['Reasoning effort', shortList(report.reasoning_efforts)],
    ['Token breakdown', tokens.join(', ')],
    ['User turns', value(report.user_turns)],
    ['Model iterations', value(report.iterations)],
    ['Questions', value(report.questions)],
  ];
}
