import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  agyAgent,
  agyCommandSkill,
  agyHooksJson,
  agyManifest,
  agyRule,
  agyRuleBody,
} from './build-agy.mjs';
import { splitFrontmatter, unquote } from './cursor-plugin/lib.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(fs.readFileSync(path.join(repo, 'scripts/cursor-plugin/config.json'), 'utf8'));

const ALLOWED_MANIFEST_KEYS = new Set([
  '$schema', 'name', 'displayName', 'description', 'version', 'disabled',
  'logo', 'suggestedPrompts', 'skills', 'author', 'homepage', 'repository',
  'license', 'keywords', 'extensions',
]);
const ALLOWED_PRE_TOOL_KEYS = new Set(['decision', 'reason', 'permissionOverrides', 'overwrite']);
const ALLOWED_STOP_KEYS = new Set(['decision', 'reason']);
const ALLOWED_SESSION_START_KEYS = new Set(['injectSteps']);
const VALID_TRIGGERS = new Set(['always_on', 'model_decision', 'glob', 'manual']);
const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

function mkdtemp(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function buildAgy(out, variant) {
  const args = [path.join(repo, 'scripts/build-agy.mjs'), '--out', out];
  if (variant) args.push('--variant', variant);
  const res = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout;
}

function canSymlink(t) {
  const probeDir = mkdtemp(t, 'agy-sym-probe-');
  try {
    fs.symlinkSync(path.join(probeDir, 'target'), path.join(probeDir, 'link'));
    return true;
  } catch (err) {
    if (err.code === 'EPERM' || err.code === 'EACCES') return false;
    throw err;
  }
}

test('agyManifest conforms strictly to Antigravity plugin schema', () => {
  for (const variant of ['monolith', 'conductor']) {
    const manifest = agyManifest(config, variant);
    for (const key of Object.keys(manifest)) {
      assert.equal(ALLOWED_MANIFEST_KEYS.has(key), true, `unexpected key ${key}`);
    }
    assert.match(manifest.name, SKILL_NAME);
    assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
    assert.equal(typeof manifest.repository, 'string');
    assert.ok(Array.isArray(manifest.suggestedPrompts) && manifest.suggestedPrompts.length <= 3);
    assert.equal('category' in manifest, false);
    assert.equal('tags' in manifest, false);
    assert.equal('agents' in manifest, false);
    assert.equal('commands' in manifest, false);
    assert.equal('rules' in manifest, false);
    assert.equal('hooks' in manifest, false);
    assert.equal('mcpServers' in manifest, false);
  }
});

test('agyAgent sets readonly tools allowlist, omits tools when writable, and strips Cursor tier note', () => {
  const body = 'Intro.\n\nYour tier is `smart`. This file sets `tier:` and no `model:`; the conductor passes the Cursor model on Task.\n\nBody.\n';
  const ro = agyAgent({ name: 'code-reviewer', description: 'Reviews "diffs".', readonly: true }, body);
  assert.match(ro, /^model: inherit$/m);
  assert.match(ro, /^mainAgent: false$/m);
  assert.match(ro, /^subagent: true$/m);
  assert.match(ro, /^commandExecutionPolicy: sandbox$/m);
  assert.match(ro, /^tools:\n  - read_file\n  - run_command\n  - search_web\n  - send_message$/m);
  assert.doesNotMatch(ro, /Cursor model on Task/);

  const rw = agyAgent({ name: 'e2e-runner', description: 'Runs e2e.', readonly: false }, body.replace('conductor', 'primary agent'));
  assert.doesNotMatch(rw, /^tools:/m);
  assert.doesNotMatch(rw, /Cursor model on Task/);
});

test('agyRule converts always_on, glob, and model_decision and strips Cursor model sections', () => {
  const always = agyRule('monolith.mdc', '---\ndescription: "Monolith rule"\nalwaysApply: true\n---\n# Monolith\n\nOn Cursor, use grok.\n\nKeep.\n\n## Models\n\n- grok\n');
  assert.match(always, /^trigger: always_on$/m);
  assert.match(always, /Antigravity notes: spawn subagents via `invoke_subagent`/);
  assert.doesNotMatch(always, /grok|## Models/);

  const globRule = agyRule('typescript-coding-style.mdc', '---\ndescription: "TS"\nglobs: "**/*.ts,**/*.tsx"\nalwaysApply: false\n---\n# TS\nBody\n');
  assert.match(globRule, /^trigger: glob$/m);
  assert.match(globRule, /^globs: "\*\*\/\*\.ts,\*\*\/\*\.tsx"$/m);

  const modelRule = agyRule('custom.mdc', '---\ndescription: "Model decision"\nalwaysApply: false\n---\n# Custom\nBody\n');
  assert.match(modelRule, /^trigger: model_decision$/m);
  assert.doesNotMatch(modelRule, /^globs:/m);

  const conductorRule = agyRuleBody('> Cursor cannot block the primary agent from writing.\n\n# Conductor\n', 'conductor.mdc');
  assert.match(conductorRule, /^> Antigravity cannot block the primary agent.*`invoke_subagent`/m);
});

test('agyCommandSkill marks command non-auto-invocable and rewrites agent delegation', () => {
  const cmd = '---\ndescription: Run e2e\nagent: e2e-runner\n---\nDo it for $ARGUMENTS\n';
  const withAgent = agyCommandSkill('e2e', cmd, new Set(['e2e-runner']));
  assert.match(withAgent, /^name: e2e$/m);
  assert.match(withAgent, /^disable-model-invocation: true$/m);
  assert.match(withAgent, /`invoke_subagent` with `TypeName: "e2e-runner"`/);

  const noAgent = agyCommandSkill('e2e', cmd, new Set());
  assert.doesNotMatch(noAgent, /invoke_subagent/);
});

test('agyHooksJson uses Antigravity structure, relative paths, and no Cursor/tmp variables', () => {
  const hooks = agyHooksJson();
  const raw = JSON.stringify(hooks);
  const group = hooks['fmflurry-harness'];
  assert.ok(group);
  assert.ok(Array.isArray(group.SessionStart) && !('hooks' in group.SessionStart[0]));
  assert.ok(Array.isArray(group.Stop) && !('hooks' in group.Stop[0]));
  assert.ok(Array.isArray(group.PreToolUse) && Array.isArray(group.PreToolUse[0].hooks));
  assert.ok(Array.isArray(group.PostToolUse) && Array.isArray(group.PostToolUse[0].hooks));
  assert.equal(/\$\{PLUGIN_ROOT\}|\$\{CURSOR_PLUGIN_ROOT\}|\/tmp\b|TMPDIR/.test(raw), false);
});

for (const variant of ['monolith', 'conductor']) {
  test(`full ${variant} build produces valid Antigravity plugin with zero multi-tool warnings or leaks`, (t) => {
    const out = mkdtemp(t, `agy-build-${variant}-`);
    buildAgy(out, variant);

    const manifest = JSON.parse(fs.readFileSync(path.join(out, 'plugin.json'), 'utf8'));
    for (const key of Object.keys(manifest)) {
      assert.equal(ALLOWED_MANIFEST_KEYS.has(key), true, `disallowed plugin.json key ${key}`);
    }
    assert.equal(manifest.version, config.version);
    assert.ok(fs.existsSync(path.join(out, manifest.logo)));
    assert.ok(fs.existsSync(path.join(out, 'README.md')));
    assert.equal(fs.readFileSync(path.join(out, '.harness-variant'), 'utf8').trim(), variant);

    // No multi-tool warning files
    for (const forbidden of ['mcp.json', '.mcp.json', 'AGENTS.md', 'hooks/hooks.json', 'commands']) {
      assert.equal(fs.existsSync(path.join(out, forbidden)), false, `forbidden file present: ${forbidden}`);
    }

    // MCP config
    const mcp = JSON.parse(fs.readFileSync(path.join(out, 'mcp_config.json'), 'utf8'));
    assert.ok(mcp.mcpServers && mcp.mcpServers['code-memory']);

    // Skills
    const skillsDir = path.join(out, 'skills');
    const skillDirs = fs.readdirSync(skillsDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    assert.equal(skillDirs.includes('setup-harness'), false);
    assert.equal(new Set(skillDirs).size, skillDirs.length);
    for (const name of skillDirs) {
      assert.match(name, SKILL_NAME);
      const skillText = fs.readFileSync(path.join(skillsDir, name, 'SKILL.md'), 'utf8');
      const { fm } = splitFrontmatter(skillText);
      assert.equal(unquote(fm.name), name);
      const desc = unquote(fm.description);
      assert.ok(desc.length > 0 && desc.length <= 1024, `${name} description length=${desc.length}`);
    }
    assert.equal(fs.readFileSync(path.join(skillsDir, 'ship/SKILL.md'), 'utf8').includes('disable-model-invocation: true'), false);
    assert.equal(fs.readFileSync(path.join(skillsDir, 'pr/SKILL.md'), 'utf8').includes('disable-model-invocation: true'), true);

    // Rules
    const rulesDir = path.join(out, 'rules');
    const ruleFiles = fs.readdirSync(rulesDir);
    for (const file of ruleFiles) {
      assert.match(file, /\.md$/);
      const full = path.join(rulesDir, file);
      assert.equal(fs.statSync(full).isFile(), true);
      const text = fs.readFileSync(full, 'utf8');
      assert.ok(Buffer.byteLength(text, 'utf8') <= 24000, `${file} exceeds 24000 bytes`);
      const { fm } = splitFrontmatter(text);
      assert.equal(VALID_TRIGGERS.has(unquote(fm.trigger)), true, `${file} invalid trigger ${fm.trigger}`);
      assert.doesNotMatch(text, /\bgrok-|## Models/);
    }

    // Agents
    const agentFiles = fs.readdirSync(path.join(out, 'agents')).filter((f) => f.endsWith('.md'));
    if (variant === 'monolith') {
      assert.equal(agentFiles.length, 9);
      assert.equal(agentFiles.includes('coder.md'), false);
      assert.equal(agentFiles.includes('planner.md'), false);
      assert.equal(fs.existsSync(path.join(rulesDir, 'monolith.md')), true);
      assert.equal(fs.existsSync(path.join(rulesDir, 'conductor.md')), false);
    } else {
      assert.equal(agentFiles.length, 25);
      assert.equal(agentFiles.includes('coder.md'), true);
      const condRule = fs.readFileSync(path.join(rulesDir, 'conductor.md'), 'utf8');
      assert.match(condRule, /invoke_subagent/);
    }

    // Hooks & scripts
    const hooks = JSON.parse(fs.readFileSync(path.join(out, 'hooks.json'), 'utf8'));
    const cmdList = [];
    const collect = (node) => {
      if (Array.isArray(node)) node.forEach(collect);
      else if (node && typeof node === 'object') {
        if (typeof node.command === 'string') cmdList.push(node.command);
        else Object.values(node).forEach(collect);
      }
    };
    collect(hooks);
    assert.ok(cmdList.length > 0);
    for (const cmd of cmdList) {
      for (const rel of cmd.split(/\s+/).filter((token) => token.startsWith('./'))) {
        const target = path.join(out, rel);
        assert.equal(fs.existsSync(target), true, `missing hook script ${rel}`);
        if (process.platform !== 'win32') {
          assert.notEqual(fs.statSync(target).mode & 0o111, 0, `not executable: ${rel}`);
        }
        const text = fs.readFileSync(target, 'utf8');
        assert.equal(text.includes('\r\n'), false, `CRLF in ${rel}`);
        assert.equal(text.includes('${CURSOR_PLUGIN_ROOT:-/nonexistent}'), false, `CURSOR_PLUGIN_ROOT path in ${rel}`);
        if (rel !== './scripts/hooks/kpi-emit.sh') {
          assert.equal(text.includes('CURSOR_PLUGIN_ROOT'), false, `CURSOR_PLUGIN_ROOT in ${rel}`);
        }
        assert.equal(/(\$HOME|~)\/\.claude/.test(text), false, `~/.claude ref in ${rel}`);
      }
    }

    // No /Users/ path leaks anywhere
    (function scanNoLeaks(dir) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) scanNoLeaks(p);
        else if (entry.isFile()) assert.equal(fs.readFileSync(p).includes('/Users/'), false, `/Users/ leak in ${p}`);
      }
    })(out);
  });
}

test('agy-adapter.sh translates Antigravity hooks end-to-end with strict protojson schemas', (t) => {
  const work = mkdtemp(t, 'agy-hooks-');
  const plugin = path.join(work, 'plugin');
  const ws = path.join(work, 'ws');
  const stubBin = path.join(work, 'stub');
  const noRtkBin = path.join(work, 'nortk');
  const homeDir = path.join(work, 'home');
  const kpiLog = path.join(work, 'kpi.jsonl');
  fs.mkdirSync(ws, { recursive: true });
  fs.mkdirSync(stubBin, { recursive: true });
  fs.mkdirSync(noRtkBin, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });

  buildAgy(plugin, 'monolith');

  const rtkStub = path.join(stubBin, 'rtk');
  fs.writeFileSync(rtkStub, '#!/bin/sh\ncase "$1" in --version) echo "rtk 0.30.0" ;; rewrite) echo "rtk $2" ;; esac\n', { mode: 0o755 });
  for (const tool of ['jq', 'bash', 'env', 'cat', 'mktemp', 'rm', 'mkdir', 'touch', 'date', 'grep', 'sed', 'awk', 'tr', 'head', 'tail', 'wc', 'dirname', 'ls', 'find', 'cygpath']) {
    const found = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' });
    if (found.status === 0 && found.stdout.trim()) {
      const dst = path.join(noRtkBin, tool);
      try { fs.symlinkSync(found.stdout.trim(), dst); } catch { /* ignore */ }
    }
  }

  const adapter = './scripts/hooks/agy-adapter.sh';
  const runHook = (scriptRel, event, payload, extraEnv = {}) => {
    const res = spawnSync('bash', [adapter, scriptRel, event], {
      cwd: plugin,
      encoding: 'utf8',
      input: typeof payload === 'string' ? payload : JSON.stringify(payload),
      env: {
        ...process.env,
        HOME: homeDir,
        TMPDIR: work,
        XDG_CACHE_HOME: path.join(work, 'cache'),
        AGENT_HARNESS_TEST: '1',
        AGENT_HARNESS_KPI: '1',
        AGENT_HARNESS_KPI_LOG: kpiLog,
        ...extraEnv,
      },
    });
    assert.equal(res.status, 0, `${scriptRel} (${event}) failed: ${res.stderr}`);
    const parsed = JSON.parse(res.stdout.trim());
    const allowed = event === 'PreToolUse' ? ALLOWED_PRE_TOOL_KEYS
      : event === 'Stop' ? ALLOWED_STOP_KEYS
      : event === 'SessionStart' ? ALLOWED_SESSION_START_KEYS
      : new Set();
    for (const k of Object.keys(parsed)) {
      assert.equal(allowed.has(k), true, `unexpected ${event} output key "${k}" in ${res.stdout}`);
    }
    return parsed;
  };

  // 1. PreToolUse run_command secret warning
  const secretWarn = runHook('./scripts/hooks/pre-tool-use.sh', 'PreToolUse', {
    conversationId: 'c1',
    cwd: ws,
    workspacePaths: [ws],
    hookEventName: 'PreToolUse',
    toolCall: { id: 't1', name: 'run_command', args: { CommandLine: 'cat .env |cat' } },
  });
  assert.equal(secretWarn.decision, 'allow');
  assert.match(secretWarn.reason, /Security/);

  // 2. PreToolUse run_command with rtk present vs absent
  const rtkOut = runHook('./scripts/hooks/rtk-rewrite.sh', 'PreToolUse', {
    conversationId: 'c1',
    cwd: ws,
    hookEventName: 'PreToolUse',
    toolCall: { id: 't2', name: 'run_command', args: { CommandLine: 'git status' } },
  }, { PATH: `${stubBin}${path.delimiter}${process.env.PATH}` });
  assert.equal(rtkOut.decision, 'allow');
  assert.deepEqual(rtkOut.overwrite, { CommandLine: 'rtk git status' });

  const noRtkOut = runHook('./scripts/hooks/rtk-rewrite.sh', 'PreToolUse', {
    conversationId: 'c1',
    cwd: ws,
    hookEventName: 'PreToolUse',
    toolCall: { id: 't3', name: 'run_command', args: { CommandLine: 'git status' } },
  }, { PATH: noRtkBin });
  assert.deepEqual(noRtkOut, { decision: 'allow' });

  // 3. PreToolUse autonomy-git-guard deny on unreviewed goal push
  const bare = path.join(work, 'rg.git');
  const rg = path.join(work, 'rg');
  const rgs = path.join(work, 'rgs');
  fs.mkdirSync(rgs, { recursive: true });
  spawnSync('git', ['init', '-q', '--bare', bare], { encoding: 'utf8' });
  spawnSync('git', ['clone', '-q', bare, rg], { encoding: 'utf8' });
  const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  spawnSync('bash', ['-c', 'git checkout -q -b master && echo a >a && git add a && git commit -qm A && git push -q origin master && git checkout -q -b feat && echo b >b && git add b && git commit -qm B'], { cwd: rg, env: gitEnv });
  spawnSync('bash', [path.join(repo, 'scripts/agent-harness/goal.sh'), 'set', 'review gate goal'], {
    cwd: rg,
    env: { ...gitEnv, AGENT_HARNESS_TEST: '1', AGENT_STATE_DIR: rgs, CLAUDE_PROJECT_DIR: rg },
  });
  assert.equal(spawnSync('bash', [path.join(repo, 'scripts/agent-harness/autonomy.sh'), 'on'], {
    cwd: rg,
    env: { ...gitEnv, AGENT_HARNESS_TEST: '1', AGENT_STATE_DIR: rgs, CLAUDE_PROJECT_DIR: rg, HARNESS_SESSION_ID: 'c1' },
  }).status, 0);
  const editDenied = runHook('./scripts/hooks/worktree-guard.sh', 'PreToolUse', {
    conversationId: 'c1', cwd: rg, hookEventName: 'PreToolUse',
    toolCall: { id: 'edit', name: 'write_to_file', args: { TargetFile: 'README.md' } },
  });
  assert.equal(editDenied.decision, 'deny');
  assert.match(editDenied.reason, /linked worktree/);
  const gitDenied = runHook('./scripts/hooks/autonomy-git-guard.sh', 'PreToolUse', {
    conversationId: 'c1',
    cwd: rg,
    hookEventName: 'PreToolUse',
    toolCall: { id: 't4', name: 'run_command', args: { CommandLine: 'git push -u origin feat' } },
  }, { AGENT_STATE_DIR: rgs });
  assert.equal(gitDenied.decision, 'deny');
  assert.match(gitDenied.reason, /review/i);

  // 4. PreToolUse ask_question blocked by autonomy-ask-guard.sh
  const askDenied = runHook('./scripts/hooks/autonomy-ask-guard.sh', 'PreToolUse', {
    conversationId: 'c1',
    cwd: rg,
    hookEventName: 'PreToolUse',
    toolCall: { id: 't5', name: 'ask_question', args: { questions: [{ question: 'Proceed?' }] } },
  }, { AGENT_STATE_DIR: rgs });
  assert.equal(askDenied.decision, 'deny');
  assert.match(askDenied.reason, /Autonomous mode/);

  // 5. PreToolUse write_file on .env
  const writeWarn = runHook('./scripts/hooks/pre-tool-use.sh', 'PreToolUse', {
    conversationId: 'c1',
    cwd: ws,
    hookEventName: 'PreToolUse',
    toolCall: { id: 't6', name: 'write_file', args: { Path: '.env', Content: 'KEY=1' } },
  });
  assert.equal(writeWarn.decision, 'allow');
  assert.match(writeWarn.reason, /Security/);

  // 6. PreToolUse prefer-code-memory nudges once then silent
  const nudge1 = runHook('./scripts/hooks/prefer-code-memory.sh', 'PreToolUse', {
    conversationId: 'c-nudge',
    cwd: ws,
    hookEventName: 'PreToolUse',
    toolCall: { id: 't7', name: 'run_command', args: { CommandLine: 'rg foo' } },
  }, { FMFLURRY_CODEMEMORY: 'on' });
  assert.equal(nudge1.decision, 'allow');
  assert.match(nudge1.reason, /code-memory/);

  const nudge2 = runHook('./scripts/hooks/prefer-code-memory.sh', 'PreToolUse', {
    conversationId: 'c-nudge',
    cwd: ws,
    hookEventName: 'PreToolUse',
    toolCall: { id: 't8', name: 'run_command', args: { CommandLine: 'rg foo' } },
  }, { FMFLURRY_CODEMEMORY: 'on' });
  assert.deepEqual(nudge2, { decision: 'allow' });

  // 7. PreToolUse malformed and empty stdin fail open
  assert.deepEqual(runHook('./scripts/hooks/pre-tool-use.sh', 'PreToolUse', 'not json'), { decision: 'allow' });
  assert.deepEqual(runHook('./scripts/hooks/rtk-rewrite.sh', 'PreToolUse', ''), { decision: 'allow' });

  // 8. SessionStart kpi-emit.sh & autonomy-context.sh
  const ssKpi = runHook('./scripts/hooks/kpi-emit.sh', 'SessionStart', {
    conversationId: 'c-kpi',
    cwd: rg,
    workspacePaths: [rg],
    hookEventName: 'SessionStart',
  });
  assert.deepEqual(ssKpi, {});

  const ssCtx = runHook('./scripts/hooks/autonomy-context.sh', 'SessionStart', {
    conversationId: 'c1',
    cwd: rg,
    workspacePaths: [rg],
    hookEventName: 'SessionStart',
  }, { AGENT_STATE_DIR: rgs });
  assert.ok(Array.isArray(ssCtx.injectSteps) && ssCtx.injectSteps.length === 1);
  assert.match(ssCtx.injectSteps[0].systemMessage.systemMessage, /AUTONOMOUS MODE ON/);

  // 9. PostToolUse kpi-emit.sh (error vs success, no secret leak, skill/subagent)
  const postErr = runHook('./scripts/hooks/kpi-emit.sh', 'PostToolUse', {
    conversationId: 'c-kpi',
    cwd: rg,
    hookEventName: 'PostToolUse',
    error: 'exit status 1',
    toolCall: { id: 't9', name: 'run_command', args: { CommandLine: 'echo SUPER_SECRET_ARG' } },
  });
  assert.deepEqual(postErr, {});

  const postOk = runHook('./scripts/hooks/kpi-emit.sh', 'PostToolUse', {
    conversationId: 'c-kpi',
    cwd: rg,
    hookEventName: 'PostToolUse',
    error: '',
    toolCall: { id: 't10', name: 'lookup_skill', args: { skill_name: 'verify-this' } },
  });
  assert.deepEqual(postOk, {});

  const preSubagent = runHook('./scripts/hooks/pre-tool-use.sh', 'PreToolUse', {
    conversationId: 'c-kpi',
    cwd: rg,
    hookEventName: 'PreToolUse',
    toolCall: { id: 't11', name: 'invoke_subagent', args: { Subagents: [{ TypeName: 'code-reviewer', Role: 'Reviewer', Prompt: 'SUPER_SECRET_PROMPT' }] } },
  });
  assert.equal(preSubagent.decision, 'allow');
  runHook('./scripts/hooks/pre-tool-use.sh', 'PreToolUse', {
    conversationId: 'c-kpi', cwd: rg, hookEventName: 'PreToolUse',
    toolCall: { id: 't12', name: 'ask_question', args: { Questions: ['SUPER_SECRET_PROMPT', 'another'] } },
  });
  runHook('./scripts/hooks/pre-tool-use.sh', 'PreToolUse', {
    conversationId: 'c-kpi', cwd: rg, hookEventName: 'PreToolUse',
    toolCall: { id: 't13', name: 'lookup_skills', args: { skill_names: ['verify', 'ship', '/private/SUPER_SECRET_ARG'] } },
  });

  // 10. Stop stop.sh & blocking hook stub
  const stopOk = runHook('./scripts/hooks/stop.sh', 'Stop', {
    conversationId: 'c-kpi',
    cwd: rg,
    hookEventName: 'Stop',
    fullyIdle: true,
    continuationActive: false,
    transcriptPath: '',
    model: 'gemini-3',
    reasoningEffort: 'high',
    userTurns: 3,
    usageMetadata: { promptTokenCount: 95, candidatesTokenCount: 6, cachedContentTokenCount: 8, thoughtsTokenCount: 4 },
  });
  assert.deepEqual(stopOk, {});

  const stopStub = path.join(work, 'stop-block.sh');
  fs.writeFileSync(stopStub, '#!/bin/sh\ncat >/dev/null\nprintf \'{"decision":"block","reason":"not done"}\'\n', { mode: 0o755 });
  const stopBlocked = runHook(stopStub, 'Stop', {
    conversationId: 'c-kpi',
    cwd: rg,
    hookEventName: 'Stop',
    fullyIdle: true,
    continuationActive: false,
  });
  assert.deepEqual(stopBlocked, { decision: 'continue', reason: 'not done' });

  // Verify KPI journal events
  const kpiRaw = fs.readFileSync(kpiLog, 'utf8');
  assert.equal(kpiRaw.includes('SUPER_SECRET_ARG'), false);
  assert.equal(kpiRaw.includes('SUPER_SECRET_PROMPT'), false);
  const events = kpiRaw.trim().split('\n').map((l) => JSON.parse(l));
  const sessionStart = events.find((e) => e.kind === 'session_start' && e.session_id === 'c-kpi');
  assert.equal(sessionStart?.tool, 'agy');
  assert.equal(sessionStart?.variant, 'monolith');
  const errResult = events.find((e) => e.kind === 'tool_result' && e.call_id === 't9');
  assert.equal(errResult?.tool, 'agy');
  assert.equal(errResult?.ok, false);
  const skillResult = events.find((e) => e.kind === 'tool_result' && e.call_id === 't10');
  assert.equal(skillResult?.skill, 'verify-this');
  assert.equal(skillResult?.ok, true);
  const subSpawn = events.find((e) => e.kind === 'subagent_spawn' && e.call_id === 't11');
  assert.equal(subSpawn?.tool, 'agy');
  assert.equal(subSpawn?.agent, 'code-reviewer');
  assert.equal(events.find(e => e.call_id === 't12' && e.kind === 'tool_call')?.questions, 2);
  assert.deepEqual(events.find(e => e.call_id === 't13' && e.kind === 'tool_call')?.skill_names, ['verify', 'ship']);
  const sessionEnd = events.find((e) => e.kind === 'session_end' && e.session_id === 'c-kpi');
  assert.equal(sessionEnd?.tool, 'agy');
  assert.deepEqual(sessionEnd.models, ['gemini-3']);
  assert.deepEqual(sessionEnd.reasoning_efforts, ['high']);
  assert.equal(sessionEnd.user_turns, 3);
  assert.equal(sessionEnd.input_tokens, 95);
  assert.equal(sessionEnd.output_tokens, 6);
  assert.equal(sessionEnd.cache_read_tokens, 8);
  assert.equal(sessionEnd.reasoning_tokens, 4);
});

test('install-agy.sh handles global install, variant switch, local install, symlink guard, and uninstall', (t) => {
  const work = mkdtemp(t, 'agy-install-');
  const agyConfig = path.join(work, 'gemini-config');
  const harnessHome = path.join(work, 'ah-home');
  const binDir = path.join(work, 'bin');
  const projectDir = path.join(work, 'project');
  fs.mkdirSync(projectDir, { recursive: true });

  const env = {
    ...process.env,
    AGY_CONFIG_DIR: agyConfig,
    AGENT_HARNESS_HOME: harnessHome,
    AGENT_HARNESS_BIN_DIR: binDir,
  };
  const runInstaller = (args, cwd = repo) => spawnSync('bash', [path.join(repo, 'install-agy.sh'), ...args], { cwd, env, encoding: 'utf8' });

  // Global default install (Monolith)
  let res = runInstaller([]);
  assert.equal(res.status, 0, res.stderr);
  const dst = path.join(agyConfig, 'plugins/fmflurry-harness');
  assert.equal(fs.existsSync(path.join(dst, 'plugin.json')), true);
  assert.equal(fs.existsSync(path.join(binDir, 'agent-harness')), true);
  res = runInstaller(['--status']);
  assert.equal(res.status, 0);
  assert.match(res.stdout, /Monolith/);

  // Reinstall creates backup cleanly
  res = runInstaller([]);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(fs.readdirSync(path.join(agyConfig, '_pre_install_backups')).length, 1);

  // Switch to conductor
  res = runInstaller(['--variant', 'conductor']);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(fs.readdirSync(path.join(dst, 'agents')).filter((f) => f.endsWith('.md')).length, 25);
  res = runInstaller(['--status']);
  assert.match(res.stdout, /Conductor/);

  // Local project install
  res = runInstaller(['--local'], projectDir);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(fs.existsSync(path.join(projectDir, '.agents/plugins/fmflurry-harness/plugin.json')), true);
  res = runInstaller(['--local', '--status'], projectDir);
  assert.match(res.stdout, /Monolith/);

  // Refuses --local inside the repo itself
  res = runInstaller(['--local'], repo);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /refusing --local/);

  // Uninstall removes plugin cleanly
  res = runInstaller(['--uninstall', '--no-backup']);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(fs.existsSync(dst), false);
  res = runInstaller(['--status']);
  assert.match(res.stdout, /not installed/);

  // Symlink guard
  if (canSymlink(t)) {
    const elsewhere = path.join(work, 'elsewhere');
    fs.mkdirSync(elsewhere, { recursive: true });
    fs.rmSync(path.join(agyConfig, 'plugins'), { recursive: true, force: true });
    fs.symlinkSync(elsewhere, path.join(agyConfig, 'plugins'));
    const blocked = runInstaller(['--no-backup']);
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /is a symlink/);
    assert.deepEqual(fs.readdirSync(elsewhere), []);
  }
});

test('.agents/skills.json and root AGENTS.md expose workspace skills for Antigravity auto-discovery', () => {
  const skillsConfigPath = path.join(repo, '.agents/skills.json');
  assert.equal(fs.existsSync(skillsConfigPath), true, 'missing .agents/skills.json');
  const skillsConfig = JSON.parse(fs.readFileSync(skillsConfigPath, 'utf8'));
  assert.ok(Array.isArray(skillsConfig.entries) && skillsConfig.entries.length > 0);

  const discovered = new Set();
  for (const entry of skillsConfig.entries) {
    assert.equal(typeof entry.path, 'string');
    assert.equal(path.isAbsolute(entry.path), false, `entry path must be workspace-relative: ${entry.path}`);
    const dir = path.join(repo, entry.path);
    assert.equal(fs.existsSync(dir), true, `missing skill entry directory: ${entry.path}`);
    const excluded = new Set(entry.exclude ?? []);
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!item.isDirectory() || excluded.has(item.name)) continue;
      const skillFile = path.join(dir, item.name, 'SKILL.md');
      assert.equal(fs.existsSync(skillFile), true, `missing SKILL.md in ${entry.path}/${item.name}`);
      const { fm } = splitFrontmatter(fs.readFileSync(skillFile, 'utf8'));
      assert.equal(unquote(fm.name), item.name, `name mismatch in ${entry.path}/${item.name}`);
      assert.ok(unquote(fm.description).length > 0, `empty description in ${entry.path}/${item.name}`);
      discovered.add(item.name);
    }
  }
  assert.equal(discovered.has('ship'), true, 'ship skill must be discovered');
  assert.equal(discovered.has('angular-cop'), true, 'angular-cop skill must be discovered');
  assert.equal(discovered.has('setup-harness'), false, 'Cursor-only setup-harness must be excluded');

  const agentsMdPath = path.join(repo, 'AGENTS.md');
  assert.equal(fs.existsSync(agentsMdPath), true, 'missing root AGENTS.md');
  const agentsMd = fs.readFileSync(agentsMdPath, 'utf8');
  assert.ok(Buffer.byteLength(agentsMd, 'utf8') <= 24000, 'AGENTS.md exceeds 24000 bytes');
  assert.match(agentsMd, /\.agents\/skills\.json/);
});
