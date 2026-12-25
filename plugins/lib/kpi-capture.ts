import path from "node:path";

const ID = /^[A-Za-z0-9._:-]{1,200}$/;
const TOOL = /^[A-Za-z0-9._:-]{1,64}$/;
const SKILL = /^[a-z0-9:-]{1,64}$/;
const AGENT = /^[A-Za-z0-9._:-]{1,64}$/;
const SKILL_TOOL = /^(skill|use_skill|load_skill|lookup_skill)$/i;
const SPAWN_TOOL = /^(task|agent)$/i;
const SHELL_TOOL = /^(bash|shell)$/i;
const QUESTION_TOOL = /^(question|ask_user|ask_user_question|AskUserQuestion|AskQuestion|request_user_input(_async)?)$/i;
const MODEL = /^(?:[a-zA-Z0-9][a-zA-Z0-9._-]*\/)?[a-zA-Z0-9][a-zA-Z0-9._:-]*$/;
const EFFORT = /^(none|off|disabled|minimal|low|medium|high|xhigh|max|enabled|adaptive|auto|deep|thinking)$/;
const MESSAGE_CAP = 400;
const SESSION_CAP = 200;
const START_CAP = 400;

const COUNTERS = [
  "tokens", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens",
  "reasoning_tokens", "user_turns", "iterations",
] as const;
type Counts = Partial<Record<typeof COUNTERS[number], number | null>>;
type SessionMetrics = {
  messages: Map<string, Counts>;
  earlier: Counts;
  recorded: Counts;
  usageIds: Map<string, boolean>;
  snapshot?: Counts;
  models: Set<string>;
  efforts: Set<string>;
  skills: Map<string, number>;
  activations: Map<string, boolean>;
};

export type KpiState = {
  parent: Map<string, string>;
  agent: Map<string, string>;
  metrics: Map<string, SessionMetrics>;
  started: Map<string, number>;
  dirs: Map<string, string>;
};

export function createKpiState(): KpiState {
  return {
    parent: new Map(),
    agent: new Map(),
    metrics: new Map(),
    started: new Map(),
    dirs: new Map(),
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function remember<T>(map: Map<string, T>, key: string, value: T, max: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (typeof oldest !== "string") break;
    map.delete(oldest);
  }
}

export type KpiAttribution = {
  cwd: string;
  command: string;
  file: string;
};

/** Directory hints for kpi-emit. The command and path stay out of the KPI argument list. */
export function attributionOf(tool: unknown, args: unknown, fallbackDir: string): KpiAttribution {
  const rec = asRecord(args) ?? {};
  const workdir = typeof rec.workdir === "string" ? rec.workdir : "";
  const cwd = workdir ? path.resolve(fallbackDir, workdir) : fallbackDir;
  const name = typeof tool === "string" ? tool : "";
  const command = SHELL_TOOL.test(name) && typeof rec.command === "string" ? rec.command : "";
  const file = typeof rec.file_path === "string"
    ? rec.file_path
    : typeof rec.filePath === "string"
      ? rec.filePath
      : typeof rec.path === "string"
        ? rec.path
        : "";
  return { cwd, command, file };
}

export function sanitiseId(value: unknown): string {
  return typeof value === "string" && ID.test(value) ? value : "";
}

export function sanitiseTool(value: unknown): string {
  return typeof value === "string" && TOOL.test(value) ? value : "";
}

export function sanitiseSkill(value: unknown): string {
  if (typeof value !== "string") return "";
  const name = value.trim().replace(/^\/+/, "").toLowerCase();
  return SKILL.test(name) ? name : "";
}

export function sanitiseAgent(value: unknown): string {
  if (typeof value !== "string") return "";
  const name = value.trim();
  return AGENT.test(name) ? name : "";
}

function finiteToken(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value >= 1_000_000_000_000) {
    return null;
  }
  return value;
}

function tokenCounts(rec: Record<string, unknown>): Counts {
  const nested = asRecord(rec.tokens) ?? asRecord(rec.usage);
  if (!nested) return { tokens: finiteToken(rec.tokens) };
  const input = finiteToken(nested.input ?? nested.input_tokens);
  const output = finiteToken(nested.output ?? nested.output_tokens);
  const cache = asRecord(nested.cache);
  return {
    tokens: input == null && output == null ? null : (input ?? 0) + (output ?? 0),
    input_tokens: input,
    output_tokens: output,
    cache_read_tokens: finiteToken(cache?.read ?? nested.cache_read_input_tokens),
    cache_write_tokens: finiteToken(cache?.write ?? nested.cache_creation_input_tokens),
    reasoning_tokens: finiteToken(nested.reasoning ?? nested.reasoning_tokens),
  };
}

export function usageTokens(info: unknown): number | null {
  return tokenCounts(asRecord(info) ?? {}).tokens ?? null;
}

export function skillFrom(args: unknown): string {
  if (typeof args === "string") return sanitiseSkill(args);
  const rec = asRecord(args);
  if (!rec) return "";
  return (
    sanitiseSkill(rec.skill) ||
    sanitiseSkill(rec.skill_name) ||
    sanitiseSkill(rec.name) ||
    sanitiseSkill(rec.id) ||
    sanitiseSkill(rec.command)
  );
}

export function agentFromArgs(args: unknown): string {
  const rec = asRecord(args);
  if (!rec) return "";
  return sanitiseAgent(rec.subagent_type) || sanitiseAgent(rec.agent_type) || sanitiseAgent(rec.agent);
}

export function sessionId(props: Record<string, unknown>): string {
  const direct = sanitiseId(props.sessionID);
  if (direct) return direct;
  const info = asRecord(props.info);
  return info ? sanitiseId(info.id) : "";
}

export function sessionParent(props: Record<string, unknown>): string {
  const info = asRecord(props.info);
  const parent = info?.parentID ?? props.parentID;
  return typeof parent === "string" && parent.length > 0 && parent.length <= 200 ? parent : "";
}

function sessionAgent(props: Record<string, unknown>): string {
  const info = asRecord(props.info) ?? props;
  return (
    sanitiseAgent(info.agent) ||
    sanitiseAgent(info.subagent_type) ||
    sanitiseAgent(info.agent_type) ||
    sanitiseAgent(info.mode)
  );
}

function withSession(args: string[], sid: string): string[] {
  if (sid) args.push(`session=${sid}`);
  return args;
}

function metricsFor(state: KpiState, sid: string): SessionMetrics {
  const metrics: SessionMetrics = state.metrics.get(sid) ?? {
    messages: new Map(),
    earlier: {},
    recorded: {},
    usageIds: new Map(),
    models: new Set(),
    efforts: new Set(),
    skills: new Map(),
    activations: new Map(),
  };
  remember(state.metrics, sid, metrics, SESSION_CAP);
  return metrics;
}

function recordModel(metrics: SessionMetrics, info: Record<string, unknown>): void {
  const model = asRecord(info.model);
  const id = model?.id ?? info.modelID ?? info.model;
  const provider = sanitiseId(model?.providerID ?? info.providerID);
  if (typeof id === "string" && id.length <= 128 && MODEL.test(id) && metrics.models.size < 16) {
    const qualified = provider && !id.includes("/") ? `${provider}/${id}` : id;
    if (qualified.length <= 128 && !qualified.includes("..") && MODEL.test(qualified)) metrics.models.add(qualified);
  }
  const effort = model?.variant ?? info.variant ?? info.reasoning_effort ?? info.reasoningEffort;
  if (typeof effort === "string" && EFFORT.test(effort)) metrics.efforts.add(effort);
}

function addCounts(total: Counts, counts: Counts): void {
  for (const key of COUNTERS) {
    const n = counts[key];
    if (n != null) total[key] = (total[key] ?? 0) + n;
  }
}

function sessionCounts(metrics: SessionMetrics): Counts {
  const counts = { ...metrics.earlier };
  for (const values of metrics.messages.values()) addCounts(counts, values);
  // Step usage, durable usage records and cumulative updates overlap.
  // Never sum the three streams. Durable records also cover title and compaction.
  return Object.assign(counts, metrics.recorded, metrics.snapshot);
}

export function sessionTokenTotal(state: KpiState, sessionID: string): number | null {
  const metrics = state.metrics.get(sessionID);
  return metrics ? finiteToken(sessionCounts(metrics).tokens) : null;
}

function withMetrics(args: string[], metrics?: SessionMetrics): string[] {
  if (!metrics) return args;
  const counts = sessionCounts(metrics);
  const start = args.length;
  for (const key of COUNTERS) {
    const value = finiteToken(counts[key]);
    if (value != null) args.push(`${key}=${value}`);
  }
  if (metrics.models.size) args.push(`models=${[...metrics.models].join(",")}`);
  if (metrics.efforts.size) args.push(`reasoning_efforts=${[...metrics.efforts].join(",")}`);
  if (metrics.skills.size) {
    const skills = [...metrics.skills].map(([name, count]) => `${name}:${count}`);
    args.push(`skills=${skills.join(",")}`);
  }
  if (args.length > start) args.push("usage_snapshot=true");
  return args;
}

export function onSessionCreated(state: KpiState, props: Record<string, unknown>): string[] {
  const sid = sessionId(props);
  const parent = sessionParent(props);
  const agent = sessionAgent(props);
  if (sid && parent) remember(state.parent, sid, parent, SESSION_CAP);
  if (sid && parent && agent) remember(state.agent, sid, agent, SESSION_CAP);
  if (parent) {
    const args = withSession(["subagent_spawn"], sid);
    if (agent) args.push(`agent=${agent}`);
    return args;
  }
  return withSession(["session_start"], sid);
}

export function onSessionEnded(state: KpiState, props: Record<string, unknown>): string[] {
  const sid = sessionId(props);
  const parent = sessionParent(props) || (sid ? (state.parent.get(sid) ?? "") : "");
  const metrics = state.metrics.get(sid);
  if (parent) {
    const agent = sessionAgent(props) || (sid ? (state.agent.get(sid) ?? "") : "");
    if (sid && agent) remember(state.agent, sid, agent, SESSION_CAP);
    const args = withSession(["subagent_stop"], sid);
    if (agent) args.push(`agent=${agent}`);
    return withMetrics(args, metrics);
  }
  return withMetrics(withSession(["session_end"], sid), metrics);
}

/** Replace streaming updates by message id. Fold older totals before evicting their ids. */
export function onMessageUpdated(state: KpiState, props: Record<string, unknown>): void {
  const info = asRecord(props.info) ?? props;
  const sid = sanitiseId(info.sessionID);
  if (!sid) return;
  const metrics = metricsFor(state, sid);
  const mid = sanitiseId(info.id);
  if (!mid && info.role === "user") return;
  const counts: Counts = info.role === "user" ? { user_turns: 1 } : tokenCounts(info);
  if (!Object.values(counts).some(n => n != null)) Object.assign(counts, metrics.messages.get(mid));
  if (info.role !== "user") {
    recordModel(metrics, info);
    if (mid && (info.role === "assistant" || counts.tokens != null)) counts.iterations = 1;
  }
  if (!metrics.messages.has(mid) && metrics.messages.size >= MESSAGE_CAP) {
    const oldest = metrics.messages.values().next().value;
    if (oldest) addCounts(metrics.earlier, oldest);
  }
  remember(metrics.messages, mid, counts, MESSAGE_CAP);
  if (!state.parent.has(sid)) return;
  const agent = sanitiseAgent(info.agent) || sanitiseAgent(info.mode) || sanitiseAgent(info.subagent_type);
  if (agent) remember(state.agent, sid, agent, SESSION_CAP);
}

export function toolOk(input: unknown, output: unknown): boolean {
  for (const value of [input, output]) {
    const rec = asRecord(value);
    if (!rec) continue;
    if (rec.ok === false || rec.success === false || rec.is_error === true) return false;
    if (rec.status === "error" || rec.status === "failed" || rec.status === "failure") return false;
    if (typeof rec.error === "string" && rec.error.length > 0) return false;
    if (asRecord(rec.error)) return false;
  }
  return true;
}

function callKey(value: unknown): string {
  if (typeof value !== "string") return "";
  const key = value.trim();
  return key.length > 0 && key.length <= 200 ? key : "";
}

export function onToolBefore(
  state: KpiState,
  input: { tool?: unknown; sessionID?: unknown; callID?: unknown },
  args: unknown,
  now = Date.now(),
): string[][] {
  const tool = sanitiseTool(input.tool);
  if (!tool) return [];
  const key = callKey(input.callID);
  if (key) remember(state.started, key, now, START_CAP);
  const sid = sanitiseId(input.sessionID);
  const rawTool = typeof input.tool === "string" ? input.tool : "";
  const call = withSession(["tool_call", `tool_name=${tool}`], sid);
  if (QUESTION_TOOL.test(rawTool)) {
    const questions = asRecord(args)?.questions;
    call.push(`questions=${Array.isArray(questions) ? questions.length : 1}`);
  }
  if (SKILL_TOOL.test(rawTool)) {
    const skill = skillFrom(args);
    if (skill) call.push(`skill=${skill}`);
  }
  const events = [call];
  if (SPAWN_TOOL.test(rawTool)) {
    const agent = agentFromArgs(args);
    if (agent) call.push(`agent=${agent}`);
    const spawn = withSession(["subagent_spawn", `tool_name=${tool}`], sid);
    if (agent) spawn.push(`agent=${agent}`);
    events.push(spawn);
  }
  return events;
}

export function onToolAfter(
  state: KpiState,
  input: { tool?: unknown; sessionID?: unknown; callID?: unknown; args?: unknown },
  output: unknown,
  now = Date.now(),
): string[] {
  const tool = sanitiseTool(input.tool);
  if (!tool) return [];
  const key = callKey(input.callID);
  let duration: number | null = null;
  if (key && state.started.has(key)) {
    const start = state.started.get(key) ?? now;
    state.started.delete(key);
    const elapsed = now - start;
    if (elapsed >= 0 && elapsed < 86_400_000) duration = Math.floor(elapsed);
  }
  const sid = sanitiseId(input.sessionID);
  const rawTool = typeof input.tool === "string" ? input.tool : "";
  const args = withSession(
    ["tool_result", `tool_name=${tool}`, `ok=${toolOk(input, output) ? "true" : "false"}`],
    sid,
  );
  if (duration != null) args.push(`duration_ms=${duration}`);
  if (SKILL_TOOL.test(rawTool)) {
    const skill = skillFrom(input.args);
    if (skill) args.push(`skill=${skill}`);
  }
  if (SPAWN_TOOL.test(rawTool)) {
    const agent = agentFromArgs(input.args);
    if (agent) args.push(`agent=${agent}`);
  }
  return args;
}

function locationDirectory(value: unknown): string {
  const rec = asRecord(value);
  return rec && typeof rec.directory === "string" ? rec.directory : "";
}

/** Directory of an OpenCode 2 session event. `data.location` wins over the bus location. */
export function openCodeSessionDir(event: Record<string, unknown>): string {
  const data = asRecord(event.data);
  return locationDirectory(data?.location) || locationDirectory(event.location);
}

export function sessionFallback(state: KpiState, sessionID: unknown, fallback: string): string {
  const sid = sanitiseId(sessionID);
  if (!sid) return fallback;
  return state.dirs.get(sid) || fallback;
}

/**
 * Adapt an OpenCode 2 bus event (`type` + `data`) into KPI hook args.
 * Only completed steps count as replies. Inbox items can also be synthetic or compactions.
 */
export function onOpenCodeV2(state: KpiState, event: Record<string, unknown>): { batches: string[][]; cwd: string } {
  const type = typeof event.type === "string" ? event.type : "";
  const data = asRecord(event.data) ?? {};
  const sid = sanitiseId(data.sessionID);
  const dataDir = locationDirectory(data.location);
  let cwd = "";
  if (type === "session.created" || type === "session.moved") {
    cwd = openCodeSessionDir(event);
    if (sid && cwd) remember(state.dirs, sid, cwd, SESSION_CAP);
  } else if (type === "session.idle" || type === "session.deleted") {
    cwd = dataDir || (sid ? state.dirs.get(sid) ?? "" : "");
  }
  if (type === "session.created") {
    return {
      cwd,
      batches: onOpenCodeEvent(state, {
        type,
        properties: {
          sessionID: data.sessionID,
          info: {
            id: data.sessionID,
            parentID: data.parentID,
            agent: data.agent,
            mode: data.agent,
          },
        },
      }),
    };
  }
  if (type === "session.idle" || type === "session.deleted") {
    return {
      cwd,
      batches: onOpenCodeEvent(state, { type, properties: { sessionID: data.sessionID } }),
    };
  }
  if (sid && (type === "session.usage.updated" || type === "session.usage.recorded")) {
    const metrics = metricsFor(state, sid);
    const counts = tokenCounts(data);
    const id = sanitiseId(event.id);
    if (type === "session.usage.recorded" && id) {
      if (!metrics.usageIds.has(id)) {
        remember(metrics.usageIds, id, true, MESSAGE_CAP);
        addCounts(metrics.recorded, counts);
      }
    } else {
      for (const key of COUNTERS) {
        const value = counts[key];
        if (value != null) (metrics.snapshot ??= {})[key] = value;
      }
    }
    recordModel(metrics, data);
  } else if (sid && type === "session.skill.activated") {
    const metrics = metricsFor(state, sid);
    const skill = sanitiseSkill(data.name) || sanitiseSkill(data.id);
    const id = sanitiseId(event.id);
    if (skill && !metrics.activations.has(id) && (metrics.skills.has(skill) || metrics.skills.size < 100)) {
      if (id) remember(metrics.activations, id, true, MESSAGE_CAP);
      metrics.skills.set(skill, (metrics.skills.get(skill) ?? 0) + 1);
    }
  } else if (sid && type === "session.step.started") {
    recordModel(metricsFor(state, sid), data);
  } else if (sid && type === "session.step.ended") {
    onMessageUpdated(state, { ...data, id: data.assistantMessageID, role: "assistant" });
  } else if (sid && type === "session.inbox.enqueued" && asRecord(data.item)?.type === "user") {
    onMessageUpdated(state, { sessionID: sid, id: data.inboxID, role: "user" });
  }
  return { batches: [], cwd: type === "session.moved" ? cwd : "" };
}

export function onOpenCodeEvent(state: KpiState, event: Record<string, unknown>): string[][] {
  const type = event.type;
  if (typeof type !== "string") return [];
  const props = asRecord(event.properties) ?? {};
  if (type === "session.created") return [onSessionCreated(state, props)];
  if (type === "session.idle" || type === "session.deleted") return [onSessionEnded(state, props)];
  if (type === "message.updated") {
    onMessageUpdated(state, props);
    return [];
  }
  return [];
}
