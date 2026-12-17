import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../../..');
const hooks = path.join(root, '.claude/hooks');
const cli = path.join(root, 'scripts/agent-harness/agent-harness.sh');
const portable = p => p.replaceAll('\\', '/');
const read = file => fs.readFileSync(file, 'utf8');
const sid = 'session-alpha';

function setup(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-session-'));
  t.after(() => fs.rmSync(cwd, { force: true, recursive: true }));
  const state = path.join(cwd, '.claude/state');
  fs.mkdirSync(state, { recursive: true });
  const env = {
    ...process.env, HOME: portable(cwd), CLAUDE_PROJECT_DIR: portable(cwd),
    AGENT_HARNESS_TEST: '1', AGENT_HARNESS_KPI: '0', HARNESS_SESSION_ID: sid,
    ORCA_WORKTREE_ID: '', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
  };
  const git = (...args) => execFileSync('git', args, { cwd, env });
  git('init', '-q', '-b', 'feat/session-isolation');
  fs.cpSync(hooks, path.join(cwd, '.claude/hooks'), { recursive: true });
  const run = (file, args, data = {}, overrides = {}) => {
    const r = spawnSync('bash', [portable(file), ...args], {
      cwd, env: { ...env, ...overrides }, encoding: 'utf8', input: JSON.stringify(data),
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const hook = (name, session = sid, command = '') => run(path.join(hooks, name + '.sh'), [], {
    session_id: session, cwd: portable(cwd), tool_name: 'Bash', tool_input: { command },
  });
  const cmd = (...args) => run(cli, args);
  function setGoal() {
    cmd('goal', 'set', 'Check this change');
    const dir = path.join(state, 'goals');
    return path.join(dir, fs.readdirSync(dir).find(f => f.endsWith('.json')));
  }
  return { cwd, env, state, run, git, hook, cmd, setGoal };
}

function interactive(hook, session = sid) {
  for (const name of ['autonomy-context', 'autonomy-ask-guard', 'ship-stop-gate']) {
    assert.equal(hook(name, session), '', name);
  }
}

test('legacy flags and unadopted goals never commandeer an ordinary turn', t => {
  const { state, hook, setGoal, cmd, git } = setup(t);
  fs.writeFileSync(path.join(state, 'autonomy.on'), '');
  interactive(hook);
  const goal = setGoal();
  git('check-ignore', '-q', '.claude/state/goals/example.json');
  const before = read(goal);
  interactive(hook);
  assert.equal(cmd('autonomy', 'status'), 'autonomy: off');
  assert.equal(read(goal), before);
  for (const command of [
    'git push origin main', 'git push origin HEAD:refs/heads/master', 'git push --mirror',
    'git push --all',
  ]) {
    assert.match(hook('autonomy-git-guard', sid, command), /"deny"/);
  }
  assert.equal(hook('autonomy-git-guard', sid, 'git push origin feat/session-isolation'), '');
  assert.equal(hook('autonomy-git-guard', sid, 'git push --force-with-lease=feat/session-isolation:' + 'a'.repeat(40) + ' origin feat/session-isolation'), '');
});

test('only the adopting session on the same branch can activate a goal, for a bounded time', t => {
  const { hook, cmd, git, setGoal, run } = setup(t);
  const goal = setGoal();
  cmd('autonomy', 'on');
  assert.equal(cmd('autonomy', 'status'), 'autonomy: on');
  assert.match(hook('autonomy-context'), /Check this change/);
  assert.equal(hook('autonomy-git-guard', sid, 'agent-harness autonomy off'), '');
  assert.match(hook('autonomy-git-guard', sid, 'git push origin main'), /"deny"/);
  assert.match(hook('autonomy-ask-guard'), /"deny"/);
  assert.match(hook('ship-stop-gate'), /"block"/);
  assert.match(hook('autonomy-git-guard', sid, 'echo x > .envrc'), /"deny"/);
  assert.equal(hook('autonomy-git-guard', 'other', 'echo x > .envrc'), '');
  assert.match(hook('autonomy-git-guard', sid, 'git push origin feat/session-isolation'), /review/i);
  assert.equal(hook('autonomy-git-guard', 'other', 'git push origin feat/session-isolation'), '');
  const view = JSON.parse(cmd('autonomy', 'snapshot'));
  assert.equal(view.isOn, true);
  assert.equal(view.goal.autonomy, undefined);
  const other = JSON.parse(run(cli, ['autonomy', 'snapshot'], {}, { HARNESS_SESSION_ID: 'other' }));
  assert.deepEqual(other, { isOn: false, file: null, goal: null });
  const adopted = JSON.parse(read(goal));
  assert.equal(adopted.stop_blocks, 1);
  interactive(hook, 'different-session');
  interactive(hook, '');
  assert.equal(run(cli, ['autonomy','status'], {}, { HARNESS_SESSION_ID: 'other' }), 'autonomy: off');
  assert.equal(JSON.parse(read(goal)).stop_blocks, 1);
  git('symbolic-ref', 'HEAD', 'refs/heads/feat/other');
  interactive(hook);
  git('symbolic-ref', 'HEAD', 'refs/heads/feat/session-isolation');
  for (const version of [
    { ...adopted, status: 'done' }, { ...adopted, status: 'escalated' },
    { ...adopted, branch: 'feat/other' },
    { ...adopted, autonomy: { ...adopted.autonomy, expires: 1 } },
    { ...adopted, autonomy: { ...adopted.autonomy, scope: 'different-checkout' } },
  ]) {
    fs.writeFileSync(goal, JSON.stringify(version));
    interactive(hook);
  }
  fs.writeFileSync(goal, '{broken');
  interactive(hook);
  fs.writeFileSync(goal, JSON.stringify(adopted));
  cmd('autonomy', 'off');
  interactive(hook);
  assert.equal(JSON.parse(read(goal)).status, 'active');
});

test('adoption requires a goal, a session and a matching PR, and never survives replacement', t => {
  const { cwd, env, hook, cmd, setGoal } = setup(t);
  const attempt = (args, extra = {}) => spawnSync('bash', [portable(cli), ...args], {
    cwd, env: { ...env, ...extra, GH_BIN: '/bin/false' }, encoding: 'utf8',
  });
  assert.notEqual(attempt(['autonomy', 'on']).status, 0);
  setGoal();
  assert.notEqual(attempt(['autonomy', 'on'], { HARNESS_SESSION_ID: '', OPENCODE_SESSION_ID: '' }).status, 0);
  cmd('goal', 'pr', '11');
  cmd('autonomy', 'on');
  assert.notEqual(attempt(['autonomy', 'off'], { HARNESS_SESSION_ID: 'other' }).status, 0);
  assert.equal(cmd('autonomy', 'status'), 'autonomy: on');
  assert.match(attempt(['ship-merge', '12']).stderr, /not bound to PR/);
  assert.match(attempt(['ship-merge', '12', '--confirmed']).stderr, /not bound to PR/);
  cmd('goal', 'set', 'Replacement goal');
  interactive(hook);
});

test('global dispatcher yields only to a registered local hook covering this event', t => {
  const { cwd, run } = setup(t);
  const global = path.join(cwd, 'global hooks');
  fs.mkdirSync(global);
  const dispatch = path.join(global, 'dispatch.sh');
  fs.copyFileSync(path.join(hooks, 'dispatch.sh'), dispatch);
  fs.writeFileSync(path.join(global, 'example.sh'), 'cat\n');
  const local = path.join(cwd, '.claude/hooks/example.sh');
  fs.writeFileSync(local, 'exit 9\n'); // the dispatcher must never execute project code
  const settings = path.join(cwd, '.claude/settings.json');
  const registration = { type: 'command', command: 'bash "$CLAUDE_PROJECT_DIR/.claude/hooks/example.sh"' };
  const enabled = { AGENT_HARNESS_PROJECT_HOOKS: '1' };
  const configure = () => fs.writeFileSync(settings, JSON.stringify({
    env: enabled, hooks: { PreToolUse: [{ matcher: 'Grep|Glob', hooks: [registration] }] },
  }));
  const event = { hook_event_name: 'PreToolUse', tool_name: 'Grep', session_id: 'a' };
  const invoke = (data = event, extra = enabled) => run(dispatch, ['example.sh'], data, extra);
  configure();
  assert.equal(invoke(), '');
  assert.deepEqual(JSON.parse(invoke(event, { AGENT_HARNESS_PROJECT_HOOKS: '' })), event);
  assert.equal(JSON.parse(invoke({ ...event, tool_name: 'Bash' })).tool_name, 'Bash');
  assert.equal(JSON.parse(invoke({ ...event, hook_event_name: 'PostToolUse' })).hook_event_name, 'PostToolUse');
  registration.command += ' --custom';
  configure();
  assert.deepEqual(JSON.parse(invoke()), event);
  registration.command = registration.command.replace(' --custom', '');
  configure();
  fs.unlinkSync(local);
  assert.deepEqual(JSON.parse(invoke()), event);
  fs.writeFileSync(local, '');
  fs.writeFileSync(settings, '{');
  assert.deepEqual(JSON.parse(invoke()), event);
});

test('project verification policy is explicit and independent of autonomous mode', t => {
  const { cwd, hook, cmd } = setup(t);
  const config = path.join(cwd, '.claude/agent-harness.json');
  assert.equal(cmd('verification-policy'), 'local');
  fs.writeFileSync(config, JSON.stringify({ verificationPolicy: 'ci-first' }));
  assert.equal(cmd('verification-policy'), 'ci-first');
  assert.match(hook('autonomy-context'), /^Verification policy: ci-first/);
  assert.equal(cmd('autonomy', 'status'), 'autonomy: off');
  assert.equal(hook('autonomy-ask-guard'), '');
  assert.equal(hook('ship-stop-gate'), '');
  fs.writeFileSync(config, JSON.stringify({ verificationPolicy: 'unknown' }));
  assert.equal(cmd('verification-policy'), 'local');
  assert.equal(hook('autonomy-context'), '');
});

test('the installed context stays compact and matches across hosts', () => {
  for (const name of ['autonomy', 'verification-gate', 'question-handling']) {
    const rule = read(path.join(root, '.claude/rules/common', name + '.md'));
    assert.equal(rule, read(path.join(root, 'instructions', name + '.md')));
    assert.ok(rule.trim().split(/\s+/).length <= 200, name + ' belongs in its on-demand skill');
  }
  assert.doesNotMatch(read(path.join(root, '.claude/CLAUDE.md')), /^@rules\//m);
  assert.equal(read(path.join(hooks, 'goal-state.sh')), read(path.join(root, 'scripts/agent-harness/goal-state.sh')));
});

test('a session in a linked worktree never adopts the main checkout or its sibling', t => {
  const { cwd, env, run, git, hook, cmd, setGoal } = setup(t);
  const sibling = cwd + '-other';
  t.after(() => fs.rmSync(sibling, { recursive: true, force: true }));
  git('-c', 'user.name=Harness', '-c', 'user.email=harness@example.test', 'commit', '-qm', 'init', '--allow-empty');
  git('worktree', 'add', '-q', '-b', 'feat/sibling', portable(sibling));
  setGoal();
  cmd('autonomy', 'on');
  const input = { session_id: sid, cwd: portable(sibling) };
  assert.equal(run(path.join(hooks, 'autonomy-context.sh'), [], input), '');
  const other = (...args) => execFileSync('bash', [portable(cli), ...args], {
    cwd: sibling, env, encoding: 'utf8',
  }).trim();
  other('goal', 'set', 'Sibling goal');
  assert.equal(other('autonomy', 'status'), 'autonomy: off');
  assert.equal(run(path.join(hooks, 'autonomy-context.sh'), [], input), '');
  other('autonomy', 'on');
  assert.match(run(path.join(hooks, 'autonomy-context.sh'), [], input), /Sibling goal/);
  assert.match(hook('autonomy-context'), /Check this change/);
  assert.equal(run(path.join(hooks, 'autonomy-context.sh'), [], { ...input, session_id: 'other' }), '');
});

test('the user default adopts new goals once, without affecting previous goals or renewing them', t => {
  const { cwd, cmd, hook, setGoal, run } = setup(t);
  fs.writeFileSync(path.join(cwd, '.claude/agent-harness.json'), '{"autonomy":"on"}');
  const pref = (...args) => cmd('autonomy', 'default', ...args);
  assert.equal(pref(), 'autonomy default: off');
  const file = setGoal();
  assert.equal(pref('on'), 'autonomy default: on');
  assert.equal(cmd('autonomy', 'status'), 'autonomy: off');
  cmd('goal', 'set', 'New goal');
  const grant = JSON.parse(read(file)).autonomy;
  assert.equal(grant.session, sid);
  assert.ok(Math.abs(grant.expires - Date.now() / 1000 - 14400) < 10);
  assert.match(hook('autonomy-context'), /New goal/);
  assert.match(hook('autonomy-git-guard', sid, 'echo on > ~/.agent-harness/autonomy-default'), /"deny"/);
  assert.equal(hook('autonomy-git-guard', sid, 'agent-harness autonomy default off'), '');
  interactive(hook, 'other');
  assert.equal(run(cli, ['autonomy', 'status'], {}, { HARNESS_SESSION_ID: 'other' }), 'autonomy: off');
  const goal = JSON.parse(read(file));
  goal.autonomy.expires -= 120;
  fs.writeFileSync(file, JSON.stringify(goal));
  cmd('goal', 'set', 'New goal', 'extra criterion');
  assert.deepEqual(JSON.parse(read(file)).autonomy, goal.autonomy);
  cmd('autonomy', 'off');
  cmd('goal', 'set', 'New goal');
  interactive(hook);
  assert.equal(pref('status'), 'autonomy default: on');
  cmd('goal', 'set', 'Another goal');
  const expired = JSON.parse(read(file));
  expired.autonomy.expires = 1;
  fs.writeFileSync(file, JSON.stringify(expired));
  cmd('goal', 'set', 'Another goal');
  interactive(hook);
  cmd('goal', 'set', 'Fresh goal');
  assert.equal(pref('off'), 'autonomy default: off');
  cmd('goal', 'set', 'Fresh goal', 'final criterion');
  assert.equal(cmd('autonomy', 'status'), 'autonomy: on');
  setGoal();
  interactive(hook);
});

test('missing identity, malformed preferences and symlinks fail closed', t => {
  const { cmd, run, cwd, env, hook, setGoal, state } = setup(t);
  const preference = path.join(cwd, '.agent-harness/autonomy-default');
  const attempt = (...args) => spawnSync('bash', [portable(cli), 'autonomy', 'default', ...args], { cwd, env });
  assert.equal(attempt('yes').status, 2);
  assert.equal(attempt('on', 'off').status, 2);
  cmd('autonomy', 'default', 'on');
  for (const id of ['', 'bad id']) {
    run(cli, ['goal', 'set', 'Missing ' + id], {}, { HARNESS_SESSION_ID:id, OPENCODE_SESSION_ID:'', CURSOR_CONVERSATION_ID:'', CURSOR_SESSION_ID:'' });
    const dir = path.join(state, 'goals');
    assert.equal(JSON.parse(read(path.join(dir, fs.readdirSync(dir)[0]))).autonomy, undefined);
    interactive(hook);
  }
  fs.writeFileSync(preference, 'on\noff\n');
  assert.equal(cmd('autonomy', 'default'), 'autonomy default: off');
  setGoal();
  interactive(hook);
  if (process.platform !== 'win32') {
    fs.writeFileSync(preference, 'on\n');
    fs.chmodSync(preference, 0o666);
    assert.equal(cmd('autonomy', 'default'), 'autonomy default: off');
    fs.unlinkSync(preference);
    const target = path.join(cwd, 'untrusted');
    fs.writeFileSync(target, 'on\n');
    fs.symlinkSync(target, preference);
    assert.equal(cmd('autonomy', 'default'), 'autonomy default: off');
    assert.notEqual(attempt('off').status, 0);
    assert.equal(read(target), 'on\n');
  }
});

test('Cursor and OpenCode bind the shared default to the host session', t => {
  const { cmd, run, hook } = setup(t);
  cmd('autonomy', 'default', 'on');
  for (const host of [{ CURSOR_CONVERSATION_ID:'cursor-1' }, { CURSOR_SESSION_ID:'cursor-2' }, { OPENCODE_SESSION_ID:'opencode-1' }]) {
    const id = Object.values(host)[0];
    const env = { HARNESS_SESSION_ID:'', OPENCODE_SESSION_ID:'', CURSOR_CONVERSATION_ID:'', CURSOR_SESSION_ID:'', ...host };
    run(cli, ['goal', 'set', id], {}, env);
    assert.equal(run(cli, ['autonomy', 'status'], {}, env), 'autonomy: on');
    assert.match(hook('autonomy-context', id), /AUTONOMOUS MODE ON/);
    interactive(hook);
  }
});
