import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import {
  attributionOf,
  createKpiState,
  onMessageUpdated,
  onOpenCodeEvent,
  onOpenCodeV2,
  onSessionEnded,
  onToolAfter,
  onToolBefore,
  sanitiseSkill,
  sessionFallback,
  skillFrom,
  usageTokens,
} from "./lib/kpi-capture.ts";

test("shell attribution names the workdir and command without putting them in KPI args", () => {
  const hint = attributionOf("bash", {
    command: "git -C /wt status SUPER_SECRET",
    workdir: "wt",
  }, "/session");
  assert.equal(hint.cwd, path.resolve("/session", "wt"));
  assert.match(hint.command, /git -C \/wt status/);
  assert.equal(hint.file, "");
  const file = attributionOf("read", { filePath: "/wt/README.md", note: "SUPER_SECRET" }, "/session");
  assert.equal(file.file, "/wt/README.md");
  assert.equal(file.command, "");
  assert.equal(file.cwd, "/session");
});

test("usage sums input and output and ignores cache and reasoning", () => {
  assert.equal(usageTokens({
    tokens: { input: 3, output: 4, reasoning: 9, cache: { read: 5, write: 1 } },
  }), 7);
  assert.equal(usageTokens({ usage: { input_tokens: 1, output_tokens: 2 } }), 3);
  assert.equal(usageTokens({ tokens: { input: "nope", output: 2 } }), 2);
  assert.equal(usageTokens({ tokens: Number.NaN }), null);
  assert.equal(usageTokens({ text: "SUPER_SECRET_PROMPT" }), null);
});

test("skill names are lowercase tokens and paths are dropped", () => {
  assert.equal(sanitiseSkill("Fix-CI"), "fix-ci");
  assert.equal(sanitiseSkill("/OpsX:Archive"), "opsx:archive");
  assert.equal(sanitiseSkill("../etc/passwd"), "");
  assert.equal(sanitiseSkill("has space"), "");
  assert.equal(sanitiseSkill("Under_score"), "");
});

test("OpenCode message usage lands on the session end and the subagent stop", () => {
  const root = createKpiState();
  const created = onOpenCodeEvent(root, {
    type: "session.created",
    properties: { info: { id: "root-1" } },
  });
  assert.deepEqual(created, [["session_start", "session=root-1"]]);
  onMessageUpdated(root, {
    info: {
      id: "msg-1",
      sessionID: "root-1",
      role: "assistant",
      tokens: { input: 1, output: 1, reasoning: 8 },
      finish: null,
    },
  });
  assert.deepEqual(onOpenCodeEvent(root, {
    type: "message.updated",
    properties: {
      info: {
        id: "msg-1",
        sessionID: "root-1",
        tokens: { input: 2, output: 5 },
        finish: "stop",
        text: "SUPER_SECRET_PROMPT",
      },
    },
  }), []);
  onMessageUpdated(root, {
    info: { id: "msg-2", sessionID: "root-1", usage: { input_tokens: 1, output_tokens: 1 } },
  });
  assert.deepEqual(onSessionEnded(root, { info: { id: "root-1" } }), [
    "session_end",
    "session=root-1",
    "tokens=9", "input_tokens=3", "output_tokens=6", "iterations=2", "usage_snapshot=true",
  ]);

  const child = createKpiState();
  assert.deepEqual(onOpenCodeEvent(child, {
    type: "session.created",
    properties: { info: { id: "child-1", parentID: "root-1", agent: "coder" } },
  }), [["subagent_spawn", "session=child-1", "agent=coder"]]);
  onOpenCodeEvent(child, {
    type: "message.updated",
    properties: {
      info: {
        id: "msg-c",
        sessionID: "child-1",
        mode: "coder",
        tokens: { input: 4, output: 6 },
        prompt: "SUPER_SECRET_PROMPT",
      },
    },
  });
  assert.deepEqual(onOpenCodeEvent(child, {
    type: "session.idle",
    properties: { sessionID: "child-1" },
  }), [["subagent_stop", "session=child-1", "agent=coder", "tokens=10", "input_tokens=4", "output_tokens=6", "iterations=1", "usage_snapshot=true"]]);
});

test("OpenCode 2 skill id and session location reach the KPI args", () => {
  assert.equal(skillFrom({ id: "why" }), "why");
  const state = createKpiState();
  const opened = onOpenCodeV2(state, {
    type: "session.created",
    location: { directory: "/main" },
    data: {
      sessionID: "ses_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      parentID: undefined,
      location: { directory: "/wt" },
      agent: "build",
      title: "SUPER_SECRET_PROMPT",
    },
  });
  assert.equal(opened.cwd, "/wt");
  assert.deepEqual(opened.batches, [[
    "session_start",
    "session=ses_01ARZ3NDEKTSV4RRFFQ69G5FAV",
  ]]);
  assert.equal(sessionFallback(state, "ses_01ARZ3NDEKTSV4RRFFQ69G5FAV", "/main"), "/wt");
  onOpenCodeV2(state, {
    type: "session.usage.recorded",
    data: {
      sessionID: "ses_01ARZ3NDEKTSV4RRFFQ69G5FAV",
      tokens: { input: 3, output: 8, reasoning: 9, cache: { read: 5, write: 1 } },
    },
  });
  const ended = onOpenCodeV2(state, {
    type: "session.idle",
    data: { sessionID: "ses_01ARZ3NDEKTSV4RRFFQ69G5FAV" },
  });
  assert.deepEqual(ended.batches, [[
    "session_end",
    "session=ses_01ARZ3NDEKTSV4RRFFQ69G5FAV",
    "tokens=11", "input_tokens=3", "output_tokens=8", "cache_read_tokens=5",
    "cache_write_tokens=1", "reasoning_tokens=9", "usage_snapshot=true",
  ]]);
  const busIdle = onOpenCodeV2(state, {
    type: "session.idle",
    location: { directory: "/main" },
    data: { sessionID: "ses_01ARZ3NDEKTSV4RRFFQ69G5FAV" },
  });
  assert.equal(busIdle.cwd, "/wt");
  const quietIdle = onOpenCodeV2(state, {
    type: "session.idle",
    data: { sessionID: "ses_01ARZ3NDEKTSV4RRFFQ69G5FAV" },
  });
  assert.equal(quietIdle.cwd, "/wt");
  assert.equal(sessionFallback(state, "ses_01ARZ3NDEKTSV4RRFFQ69G5FAV", "/main"), "/wt");
  const skill = onToolBefore(state, {
    tool: "skill",
    sessionID: "ses_01ARZ3NDEKTSV4RRFFQ69G5FAV",
    callID: "call-1",
  }, { id: "why" }, 1000);
  assert.deepEqual(skill, [[
    "tool_call",
    "tool_name=skill",
    "session=ses_01ARZ3NDEKTSV4RRFFQ69G5FAV",
    "skill=why",
  ]]);
  assert.equal(JSON.stringify(opened).includes("SUPER_SECRET"), false);
  const read = attributionOf("read", { path: "README.md" }, sessionFallback(state, "ses_01ARZ3NDEKTSV4RRFFQ69G5FAV", "/main"));
  assert.equal(read.cwd, "/wt");
  assert.equal(read.file, "README.md");
});

test("OpenCode tool hooks record skill, agent, duration, and ok without args", () => {
  const state = createKpiState();
  const before = onToolBefore(state, { tool: "skill", sessionID: "s1", callID: "c1" }, {
    skill: "Show-Me",
    args: "SUPER_SECRET_PROMPT",
  }, 1000);
  assert.deepEqual(before, [["tool_call", "tool_name=skill", "session=s1", "skill=show-me"]]);
  const after = onToolAfter(state, {
    tool: "skill",
    sessionID: "s1",
    callID: "c1",
    args: { command: "/show-me", prompt: "SUPER_SECRET_PROMPT" },
  }, { output: "SUPER_SECRET_OUTPUT" }, 1012);
  assert.deepEqual(after, [
    "tool_result",
    "tool_name=skill",
    "ok=true",
    "session=s1",
    "duration_ms=12",
    "skill=show-me",
  ]);
  assert.equal(JSON.stringify(after).includes("SUPER_SECRET"), false);

  const spawn = onToolBefore(state, { tool: "task", sessionID: "s1", callID: "c2" }, {
    subagent_type: "code-reviewer",
    prompt: "SUPER_SECRET_PROMPT",
    description: "/var/secret/abs",
  }, 2000);
  assert.deepEqual(spawn, [
    ["tool_call", "tool_name=task", "session=s1", "agent=code-reviewer"],
    ["subagent_spawn", "tool_name=task", "session=s1", "agent=code-reviewer"],
  ]);
  const failed = onToolAfter(state, {
    tool: "bash",
    sessionID: "s1",
    callID: "missing",
    args: { command: "SUPER_SECRET_PROMPT" },
  }, { error: "secret failure text" }, 2100);
  assert.deepEqual(failed, ["tool_result", "tool_name=bash", "ok=false", "session=s1"]);
  assert.equal(JSON.stringify(failed).includes("secret"), false);
  assert.equal(JSON.stringify(spawn).includes("SUPER_SECRET"), false);
  assert.equal(JSON.stringify(spawn).includes("/var/secret"), false);
});

test("OpenCode 2 counts real turns and completed steps once and prefers session totals", () => {
  const state = createKpiState();
  const send = (type: string, data = {}) => onOpenCodeV2(state, { type, data: { sessionID: "s", ...data } });
  send("session.inbox.enqueued", { inboxID: "i1", item: { type: "synthetic" } });
  for (let i = 0; i < 2; i++) {
    send("session.inbox.enqueued", { inboxID: "i2", item: { type: "user", payload: { text: "PRIVATE" } } });
    send("session.step.started", { assistantMessageID: "a1", model: { id: "gpt-5", providerID: "openai", variant: "high" } });
    send("session.step.ended", { assistantMessageID: "a1", tokens: { input: 20, output: 4 } });
  }
  send("session.step.started", { assistantMessageID: "a2", model: { id: "model-2", variant: "PRIVATE" } });
  send("session.step.ended", { assistantMessageID: "a2", tokens: { input: 3, output: 2 } });
  assert.ok(send("session.idle").batches[0].includes("tokens=29"));
  send("session.usage.updated", { tokens: { input: 20, output: 4 } });
  send("session.usage.updated", { tokens: { input: 23, output: 8, cache: { read: 100, write: 0 }, reasoning: 3 } });
  const expected = [[
    "session_end", "session=s", "tokens=31", "input_tokens=23", "output_tokens=8",
    "cache_read_tokens=100", "cache_write_tokens=0", "reasoning_tokens=3",
    "user_turns=1", "iterations=2", "models=openai/gpt-5,model-2", "reasoning_efforts=high", "usage_snapshot=true",
  ]];
  assert.deepEqual(send("session.idle").batches, expected);
  assert.deepEqual(send("session.deleted").batches, expected);
});

test("OpenCode question counts keep no text and apply only to calls", () => {
  const state = createKpiState();
  const args = { questions: [{ question: "PRIVATE" }, { question: "PRIVATE" }] };
  const input = { tool: "question", sessionID: "s" };
  assert.deepEqual(onToolBefore(state, input, args), [
    ["tool_call", "tool_name=question", "session=s", "questions=2"],
  ]);
  assert.deepEqual(onToolAfter(state, { ...input, args }, {}), [
    "tool_result", "tool_name=question", "ok=true", "session=s",
  ]);
});

test("OpenCode message snapshots retain older totals and discard unsafe labels", () => {
  const state = createKpiState();
  const send = (id: string, info: object) => onMessageUpdated(state, { info: { sessionID: "s", id, ...info } });
  send("u", { role: "user", text: "PRIVATE" });
  send("u", { role: "user" });
  for (let i = 0; i < 405; i++) {
    send("a" + i, { role: "assistant", modelID: i % 2 ? "../PRIVATE" : "C:/PRIVATE", variant: "PRIVATE", tokens: { input: 1, output: 2 } });
  }
  send("a404", { role: "assistant", modelID: "abc", variant: "max", tokens: { input: 0, output: 2 } });
  assert.deepEqual(onSessionEnded(state, { sessionID: "s" }), [
    "session_end", "session=s", "tokens=1214", "input_tokens=404", "output_tokens=810",
    "user_turns=1", "iterations=405", "models=abc", "reasoning_efforts=max", "usage_snapshot=true",
  ]);
});

test("OpenCode activation counts are cumulative, session scoped and ignore replayed events", () => {
  const state = createKpiState();
  const activate = (id: string, name: string) => onOpenCodeV2(state, {
    type: "session.skill.activated", id, data: { sessionID: "s", name, text: "PRIVATE" },
  });
  activate("i1", "OpsX:Archive");
  activate("i1", "OpsX:Archive");
  activate("i2", "OpsX:Archive");
  activate("i3", "../PRIVATE");
  activate("i4", "why");
  assert.deepEqual(onSessionEnded(state, { sessionID: "s" }), [
    "session_end", "session=s", "skills=opsx:archive:2,why:1", "usage_snapshot=true",
  ]);
  assert.deepEqual(onSessionEnded(state, { sessionID: "another" }), ["session_end", "session=another"]);
});

test("OpenCode keeps valid counters when a later message is metadata only", () => {
  const state = createKpiState();
  const info = { id: "a1", sessionID: "s", role: "assistant" };
  onMessageUpdated(state, { ...info, tokens: { input: 5, output: 1, reasoning: 1.5 } });
  onMessageUpdated(state, { ...info, modelID: "name..private" });
  assert.deepEqual(onSessionEnded(state, { sessionID: "s" }), [
    "session_end", "session=s", "tokens=6", "input_tokens=5", "output_tokens=1",
    "iterations=1", "usage_snapshot=true",
  ]);
});

test("Windows prefers Git Bash over the WSL launcher, even with spaces in PATH", async () => {
  const { windowsBash } = await import("./lib/kpi-emit.ts");
  const path = "C:\\Windows\\System32;.;C:\\Program Files\\Git\\cmd";
  const files = new Set(["C:\\Windows\\System32\\bash.exe", "C:\\Program Files\\Git\\cmd\\git.exe", "C:\\Program Files\\Git\\bin\\bash.exe"]);
  assert.equal(windowsBash(path, candidate => files.has(candidate)), "C:\\Program Files\\Git\\bin\\bash.exe");
});

test("OpenCode durable usage entries accumulate once until a session total is available", () => {
  const state = createKpiState();
  const record = (id: string, input: number) => onOpenCodeV2(state, {
    type: "session.usage.recorded", id, data: { sessionID: "s", source: "generate", tokens: { input, output: 1 } },
  });
  const end = () => onSessionEnded(state, { sessionID: "s" });
  record("one", 4);
  record("two", 5);
  record("two", 5);
  assert.ok(end().includes("tokens=11"));
  onOpenCodeV2(state, { type: "session.usage.updated", data: { sessionID: "s", tokens: { input: 20, output: 5 } } });
  assert.ok(end().includes("tokens=25"));
});
