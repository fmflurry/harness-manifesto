// Only the allowlisted aggregates below may cross from host input to the local log.
import fs from 'node:fs';
import readline from 'node:readline';

const modelId = /^(?:[a-zA-Z0-9][a-zA-Z0-9._-]*\/)?[a-zA-Z0-9][a-zA-Z0-9._:-]*$/;
const efforts = new Set('none off disabled minimal low medium high xhigh max enabled adaptive auto deep thinking'.split(' '));
const questionTool = /^(askuserquestion|askquestion|ask_user|ask_user_question|request_user_input(_async)?|question)$/i;
const skillTool = /^(skill|use_skill|load_skill|lookup_skill)$/i;
const skillId = /^[a-z0-9:-]{1,64}$/;
const safeId = /^[a-zA-Z0-9._:-]{1,64}$/;
const count = n => Number.isSafeInteger(n) && n >= 0 && n < 1e12 ? n : undefined;
const list = value => Array.isArray(value) ? value : [];
function parse(text) {
  try { return JSON.parse(text); } catch { return null; }
}

function usage(raw) {
  const u = raw.usage ?? raw.token_usage ?? (typeof raw.tokens === 'object' ? raw.tokens : null) ?? raw;
  const fields = {
    input_tokens: u.input_tokens ?? u.inputTokens ?? u.prompt_tokens ?? u.input,
    output_tokens: u.output_tokens ?? u.outputTokens ?? u.completion_tokens ?? u.output,
    cache_read_tokens: u.cache_read_tokens ?? u.cache_read_input_tokens ?? u.cached_input_tokens ??
      u.cachedInputTokens ?? u.cacheReadTokens ?? u.input_tokens_details?.cached_tokens ??
      u.prompt_tokens_details?.cached_tokens ?? u.cache?.read,
    cache_write_tokens: u.cache_write_tokens ?? u.cache_creation_input_tokens ?? u.cacheWriteTokens ?? u.cache?.write,
    reasoning_tokens: u.reasoning_tokens ?? u.reasoning_output_tokens ?? u.reasoningTokens ??
      u.output_tokens_details?.reasoning_tokens ?? u.completion_tokens_details?.reasoning_tokens ?? u.reasoning,
  };
  return Object.fromEntries(Object.entries(fields).filter(([,v]) => count(v) !== undefined));
}

function metadata(raw, models, reasoning) {
  const model = raw.model?.id ?? raw.model ?? raw.model_id ?? raw.modelID;
  if (typeof model === 'string' && model.length <= 128 && !model.includes('..') && modelId.test(model) && models.size < 32) models.add(model);
  const effort = raw.reasoning_effort ?? raw.reasoningEffort ?? raw.reasoning?.effort ?? raw.effort ??
    raw.thinking?.type ?? raw.collaboration_mode?.settings?.reasoning_effort;
  if (efforts.has(effort)) reasoning.add(effort);
}

function increment(map, key, amount = 1) {
  if (map.has(key) || map.size < 128) map.set(key, (map.get(key) ?? 0) + amount);
}

async function transcript(file, host, models, reasoning) {
  const stats = fs.statSync(file);
  if (!stats.isFile() || stats.size > 64 * 1024 * 1024) return {};
  if (host === 'vibe' && /(?:^|[\\/])meta\.json$/i.test(file)) {
    const meta = parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (!meta) return {};
    metadata({model:meta.config?.model_name ?? meta.config?.active_model}, models, reasoning);
    return usage(meta);
  }
  const replies = new Map(), calls = new Set(), users = new Set();
  const tools = new Map(), skills = new Map();
  let questions = 0, cumulative, lineNumber = 0, steps = 0;
  function tool(name, args, id) {
    if (host === 'codex' && name === 'spawn_agent') name = 'Agent';
    if (host === 'cursor' && name === 'Shell') name = 'Bash';
    if (host === 'agy') {
      const aliases = {run_command:'Bash', write_file:'Write', write_to_file:'Write', edit_file:'Edit',
        replace_file_content:'Edit', read_file:'Read', view_file:'Read', invoke_subagent:'Task',
        lookup_skill:'Skill', lookup_skills:'Skill', ask_question:'AskUserQuestion'};
      if (Object.hasOwn(aliases,name)) name = aliases[name];
    }
    if (typeof name !== 'string' || !safeId.test(name) || (id && calls.has(id))) return;
    if (id) calls.add(id);
    increment(tools, name);
    if (!questionTool.test(name) && !skillTool.test(name)) return;
    if (typeof args === 'string') args = parse(args);
    if (questionTool.test(name)) {
      questions += Array.isArray(args?.questions) ? args.questions.length : 1;
    } else {
      const skill = args?.skill ?? args?.skill_name ?? args?.name ?? args?.id;
      if (typeof skill === 'string') {
        const key = skill.toLowerCase().replace(/^\/+/, '');
        if (skillId.test(key)) increment(skills, key);
      }
    }
  }
  const stream = fs.createReadStream(file, {encoding:'utf8', end:stats.size});
  for await (const line of readline.createInterface({input:stream, crlfDelay:Infinity})) {
    lineNumber++;
    const row = parse(lineNumber === 1 ? line.replace(/^\uFEFF/, '') : line);
    if (!row || typeof row !== 'object') continue;
    const p = row.payload;
    if (row.type === 'turn_context' && p) metadata(p, models, reasoning);
    if (row.type === 'event_msg') {
      if (p?.type === 'user_message') users.add(lineNumber);
      if (p?.type === 'token_count' && p.info?.total_token_usage) {
        const next = usage(p.info.total_token_usage);
        // Codex can repeat the last usage record between requests (e.g. at rate-limit updates).
        if (Object.keys(next).length) {
          if (['input_tokens','output_tokens'].some(k => next[k] > (cumulative?.[k] ?? 0))) steps++;
          cumulative = next;
        }
      }
      continue;
    }
    if (row.type === 'response_item') {
      if (p?.type === 'function_call' || p?.type === 'custom_tool_call') tool(p.name, p.arguments, p.call_id);
      if (p?.type !== 'message' || p.role !== 'assistant') continue;
    }
    const msg = row.type === 'response_item' ? p : row.message ?? row;
    const role = msg.role ?? row.role ?? row.type;
    const blocks = list(msg.content);
    if (role === 'user') {
      if (!row.isMeta && !row.isCompactSummary && !blocks.some(b => b?.type === 'tool_result')) {
        users.add(row.uuid ?? msg.id ?? lineNumber);
      }
      continue;
    }
    if (role !== 'assistant' && !(role == null && msg.usage)) continue;
    metadata(msg, models, reasoning);
    // Streaming fragments of one reply can repeat usage and tool IDs.
    const key = msg.id ?? row.requestId ?? lineNumber;
    replies.set(key, {...replies.get(key), ...usage(msg)});
    for (const block of blocks) {
      if (block?.type === 'tool_use') tool(block.name, block.input, block.id);
    }
    for (const call of list(msg.tool_calls)) tool(call?.function?.name, call?.function?.arguments, call?.id);
  }
  const result = {};
  for (const values of replies.values()) {
    for (const [k,v] of Object.entries(values)) result[k] = (result[k] ?? 0) + v;
  }
  if (users.size) result.user_turns = users.size;
  if (steps || replies.size) result.iterations = steps || replies.size;
  if (tools.size) result.tools = Object.fromEntries(tools);
  if (skills.size) result.skills = Object.fromEntries(skills);
  if (questions) result.questions = questions;
  return {...result, ...cumulative};
}

async function collect(raw, kind, host) {
  const models = new Set(), reasoning = new Set();
  metadata(raw, models, reasoning);
  for (const model of list(raw.models)) metadata({model}, models, reasoning);
  for (const effort of list(raw.reasoning_efforts)) metadata({effort}, models, reasoning);
  const result = {};
  if (['tool_call','subagent_stop'].includes(kind) && typeof raw.agent_id === 'string' && safeId.test(raw.agent_id)) {
    result.agent_id = raw.agent_id;
  }
  if (kind === 'session_start') Object.assign(result, usage(raw));
  if (kind === 'session_end' || kind === 'session_usage' || kind === 'subagent_stop') {
    const child = kind === 'subagent_stop';
    const file = child ? raw.agent_transcript_path : raw.transcript_path;
    Object.assign(result, usage(raw));
    for (const field of ['user_turns','iterations','questions']) {
      if (count(raw[field]) !== undefined) result[field] = raw[field];
    }
    if (typeof file === 'string' && file && !/[\r\n\0]/.test(file)) {
      try {
        const data = await transcript(file, host, models, reasoning);
        if (data.input_tokens != null || data.output_tokens != null) {
          delete result.input_tokens;
          delete result.output_tokens;
        }
        Object.assign(result, data);
      } catch { /* Missing or unreadable transcript. Retain the host counters. */ }
    }
    if (result.input_tokens != null || result.output_tokens != null) {
      result.tokens = (result.input_tokens ?? 0) + (result.output_tokens ?? 0);
    } else result.tokens = count(raw.tokens) ?? count(raw.token_count);
    if (raw.usage_snapshot || file || (!child && result.tokens != null)) result.usage_snapshot = true;
    if (typeof raw.skills === 'string') {
      const skills = new Map();
      for (const pair of raw.skills.split(',')) {
        const split = pair.lastIndexOf(':');
        const key = pair.slice(0,split), value = Number(pair.slice(split+1));
        if (split > 0 && skillId.test(key) && count(value)) increment(skills,key,value);
      }
      if (skills.size) result.skills = Object.fromEntries(skills);
    }
  }
  if (kind === 'tool_call' && skillTool.test(raw.tool_name)) {
    const names = list(raw.tool_input?.skill_names).filter(v => typeof v === 'string')
      .map(v => v.toLowerCase().replace(/^\/+/, '')).filter(v => skillId.test(v)).slice(0,128);
    if (names.length) result.skill_names = names;
  }
  if (kind === 'tool_call' && questionTool.test(raw.tool_name)) {
    const questions = raw.tool_input?.questions;
    result.questions = Array.isArray(questions) ? questions.length : count(raw.questions) ?? 1;
  }
  if (models.size) result.models = [...models];
  if (reasoning.size) result.reasoning_efforts = [...reasoning];
  return result;
}

const [kind, host, ...pairs] = process.argv.slice(2);
const raw = pairs.length ? Object.create(null) : parse(fs.readFileSync(0,'utf8'));
for (const pair of pairs) {
  const i = pair.indexOf('=');
  const key = pair.slice(0,i), value = pair.slice(i+1);
  if (key === 'models' || key === 'reasoning_efforts') raw[key] = value.split(',');
  else if (key === 'skills' || key === 'tool_name') raw[key] = value;
  else if (key === 'usage_snapshot') raw[key] = value === 'true';
  else if (/^\d+$/.test(value)) raw[key] = Number(value);
}
if (raw) {
  const result = await collect(raw, kind, host);
  if (raw.import_session && !Object.keys(result).some(k => k !== 'usage_snapshot' && result[k] != null)) {
    process.exitCode = 1;
  } else process.stdout.write(JSON.stringify(result));
}
