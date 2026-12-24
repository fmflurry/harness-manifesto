import assert from 'node:assert/strict';
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildCodex, selector } from '../build-codex.mjs';

const read = p => fs.readFileSync(p, 'utf8');
const json = p => JSON.parse(read(p));
const repo = path.resolve(import.meta.dirname, '../..');
const installer = path.join(repo, 'install-codex.sh');

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex test '));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cwd = path.join(home, 'project');
  fs.mkdirSync(cwd);
  const env = {
    ...process.env, HOME: home, CODEX_HOME: path.join(home, '.codex'), CODEX_THREAD_ID: 'thread-1',
    AGENT_HARNESS_KPI: '0', AGENT_HARNESS_TEST: '1', HARNESS_VARIANT: '',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  };
  delete env.CLAUDE_PROJECT_DIR;
  const run = (cmd, ...args) => execFileSync(cmd, args, { cwd, env, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }).trim();
  run('git','init','-q','-b','feat/codex');
  return { home, cwd, run, env };
}

for (const variant of ['monolith', 'conductor']) {
  test('portable marketplace and on-demand playbooks for ' + variant, t => {
    const { home } = fixture(t);
    const dir = path.join(home, 'output');
    const root = buildCodex(dir, variant);
    const market = json(path.join(dir, '.agents/plugins/marketplace.json'));
    const manifest = json(path.join(root, 'plugin.json'));
    assert.equal(manifest.name + '@' + market.name, selector);
    assert.equal(path.resolve(dir, market.plugins[0].source.path), root);
    assert.equal(read(path.join(root, '.harness-variant')).trim(), variant);
    const skills = fs.readdirSync(path.join(root, 'skills'));
    assert.equal(skills.length, 12);
    assert.ok(skills.includes('eval-create'));
    assert.ok(skills.includes('interfectio-commentarum'));
    const rubric = 'prompts/agents/haruspex-commentorum.txt';
    assert.equal(read(path.join(root, 'library', rubric)), read(path.join(repo, rubric)));
    const workflow = read(path.join(root, 'library/skills/interfectio-commentarum/SKILL.md'));
    assert.ok(workflow.includes('../../' + rubric));
    for (const name of skills) {
      const file = path.join(root, 'skills', name, 'SKILL.md');
      assert.ok(read(file).includes('name: ' + name + '\n'));
      assert.ok(fs.existsSync(path.resolve(path.dirname(file), read(file).match(/\[the playbook\]\(([^)]+)\)/)[1])));
    }
    assert.ok(json(path.join(root,'evals/skills.json')).length > 50);
    assert.match(read(path.join(root, 'guidance.md')), new RegExp(variant));
    assert.throws(() => buildCodex(dir, variant), /EEXIST/);
    assert.throws(() => buildCodex(dir, 'unknown'), /Invalid variant/);
  });

  test('each ordinary prompt loads the scoped comment pass for ' + variant, t => {
    const { home, cwd, env } = fixture(t);
    const root = buildCodex(path.join(home, 'output'), variant);
    const file = path.join(cwd, 'existing.ts');
    fs.writeFileSync(file, '// previously here');
    const playbook = read(path.join(root, 'library/codex-comments.md')).trim();
    assert.match(playbook, /interfectio-commentarum automatically/);
    assert.match(playbook, /only comments you add or change/);
    for (const prompt of ['Add a function', 'Explain its output']) {
      const input = JSON.stringify({ hook_event_name:'UserPromptSubmit', session_id:'thread-1', cwd, prompt });
      const result = execFileSync(process.execPath, [path.join(root, 'hooks/adapter.mjs')], { cwd, env, input });
      assert.equal(JSON.parse(result).hookSpecificOutput.additionalContext, fs.realpathSync(path.join(root, 'library/codex-comments.md')) + '\n' + playbook);
      assert.equal(read(file), '// previously here');
    }
  });
}

test('Codex runs shared guards, scopes goals and never sends content to KPI logs', t => {
  const { home, cwd, env, run } = fixture(t);
  const root = buildCodex(path.join(home, 'output'), 'conductor');
  const cli = path.join(root, 'bin/agent-harness');
  const hooks = json(path.join(root, 'hooks/hooks.json')).hooks;
  const log = path.join(home, 'events.jsonl');
  const call = (event, data = {}) => {
    const handler = hooks[event][0].hooks[0];
    const input = JSON.stringify({ hook_event_name: event, session_id: 'thread-1', cwd, ...data });
    const text = execFileSync('/bin/sh', ['-c', handler.command], { input, cwd, encoding:'utf8',
      env: { ...env, PLUGIN_ROOT:root, AGENT_HARNESS_KPI:'1', AGENT_HARNESS_KPI_LOG:log } });
    return text ? JSON.parse(text) : {};
  };
  const pre = (command, tool_name = 'Bash') => call('PreToolUse', { tool_name, tool_input: { command } }).hookSpecificOutput?.permissionDecision;
  assert.equal(pre('git status'), undefined);
  assert.equal(pre('git push origin HEAD:master'), 'deny');
  assert.equal(pre('gh pr create --body "missing report"'), 'deny');
  assert.equal(pre('agent-harness worktree-rm /x --confirmed'), 'deny');
  assert.equal(pre('*** Update File: README.md\n*** Move to: src/.env.local', 'apply_patch'), 'deny');
  assert.equal(pre('*** Add File: .env.example', 'apply_patch'), 'deny');
  call('UserPromptSubmit', {prompt:'[allow-main-edit]'});
  assert.equal(pre('*** Add File: .env.example', 'apply_patch'), undefined);
  assert.equal(run(cli, 'autonomy','status'), 'autonomy: off');
  call('PreToolUse', { tool_name:'request_user_input', tool_input:{ questions:[{question:'private question'}, {}] } });
  call('PreToolUse', { tool_name:'skill', tool_input:{ name:'verify', prompt:'private question' } });
  assert.deepEqual(call('Stop', {
    model:'gpt-5.4', reasoning_effort:'high',
    usage:{ input_tokens:12, output_tokens:7, output_tokens_details:{ reasoning_tokens:5 } },
  }), {});
  assert.match(call('SessionStart').hookSpecificOutput.additionalContext, /conductor/);
  run(cli, 'autonomy', 'default', 'on');
  run(cli, 'goal', 'set', 'private goal');
  assert.equal(run(cli, 'autonomy', 'status'), 'autonomy: on');
  run(cli, 'autonomy', 'off');
  assert.equal(run(cli, 'autonomy', 'status'), 'autonomy: off');
  run(cli, 'autonomy', 'on');
  assert.match(call('UserPromptSubmit').hookSpecificOutput.additionalContext, /AUTONOMOUS MODE ON/);
  const other = call('UserPromptSubmit', { session_id:'different-thread' }).hookSpecificOutput.additionalContext;
  assert.match(other, /interfectio-commentarum/);
  assert.doesNotMatch(other, /AUTONOMOUS MODE ON|private goal/);
  assert.deepEqual(call('Stop', { session_id:'different-thread' }), {});
  run(cli, 'autonomy', 'off');
  fs.writeFileSync(path.join(cwd,'.claude/agent-harness.json'), '{"verificationPolicy":"ci-first"}');
  assert.match(call('UserPromptSubmit').hookSpecificOutput.additionalContext, /ci-first/);
  call('PostToolUse', { tool_name:'Bash', tool_response:{ is_error:true, text:'secret-text' } });
  call('SessionEnd', { transcript_path: '/private/transcript.json', tokens: 4000 });
  assert.doesNotMatch(read(log), /private goal|private question|secret-text|private\/transcript|missing report|git push|\.env\.local/);
  const rows = read(log).trim().split('\n').map(line => JSON.parse(line));
  assert.ok(rows.every(r => r.tool === 'codex' && r.variant === 'conductor'));
  assert.equal(rows.find(r => r.kind === 'session_end').tokens, 4000);
  assert.equal(rows.filter(r => r.kind === 'user_turn').length, 4);
  const snapshot = rows.find(r => r.kind === 'session_usage' && r.session_id === 'thread-1');
  assert.deepEqual(snapshot.models, ['gpt-5.4']);
  assert.deepEqual(snapshot.reasoning_efforts, ['high']);
  assert.equal(snapshot.tokens, 19);
  assert.equal(snapshot.reasoning_tokens, 5);
  assert.equal(rows.find(r => r.tool_name === 'request_user_input').questions, 2);
  assert.equal(rows.find(r => r.tool_name === 'skill').skill, 'verify');
  assert.equal(rows.filter(r => r.kind === 'session_end').length, 1);
  assert.ok(rows.some(r => r.kind === 'tool_result' && r.ok === false));
  assert.ok(rows.some(r => r.kind === 'guard_block'));
});

test('refuse unmanaged state and unknown arguments before changing settings', t => {
  const { run, env } = fixture(t);
  const foreign = path.join(env.CODEX_HOME, 'harness-manifesto');
  fs.mkdirSync(foreign, { recursive: true });
  const file = path.join(foreign, 'personal');
  fs.writeFileSync(file, 'kept');
  for (const flag of ['--uninstall', '--unknown', '--variant=typo']) assert.throws(() => run(installer, flag));
  assert.equal(read(file), 'kept');
});

// Ask Codex itself which resources a fresh thread would see. No model or trust changes.
async function checkDiscovery(cwd, env) {
  const server = spawn('codex', ['app-server'], { cwd, env, stdio: ['pipe', 'pipe', 'ignore'], timeout: 30000 });
  const send = (method, id, params) => server.stdin.write(JSON.stringify({ method, id, params }) + '\n');
  const responses = new Map();
  try {
    send('initialize', 1, { clientInfo: { name: 'harness_test', version: '1.0' }, capabilities: { experimentalApi: true } });
    for await (const line of createInterface({ input: server.stdout })) {
      const { id, result, error } = JSON.parse(line);
      if (!id) continue;
      assert.equal(error, undefined);
      if (id === 1) {
        send('initialized', undefined, {});
        send('hooks/list', 2, { cwds: [cwd] });
        send('skills/list', 3, { cwds: [cwd] });
      } else responses.set(id, result.data[0]);
      if (responses.size === 2) break;
    }
    const hooks = responses.get(2).hooks.filter(h => h.pluginId === selector);
    assert.equal(hooks.length, 7);
    assert.ok(hooks.every(h => h.trustStatus === 'untrusted'));
    const enabled = responses.get(3).skills.filter(s => s.name.startsWith('fmflurry-harness:') && s.enabled);
    assert.equal(enabled.length, 12);
    assert.ok(enabled.some(s => s.name === 'fmflurry-harness:eval-create'));
    assert.ok(enabled.some(s => s.name === 'fmflurry-harness:interfectio-commentarum'));
  } finally { server.kill(); }
}

test('native CLI install, upgrade, offline evaluation and removal', {
  skip: spawnSync('codex', ['--version']).status !== 0 && !process.env.REQUIRE_CODEX,
}, async t => {
  const { home, cwd, env, run } = fixture(t);
  const config = path.join(env.CODEX_HOME, 'config.toml');
  fs.mkdirSync(env.CODEX_HOME, { recursive:true });
  fs.writeFileSync(config, '# personal settings\nmodel = "user-model"\n');
  const personal = path.join(env.CODEX_HOME, 'hooks.json');
  fs.writeFileSync(personal, '{"hooks":{}}');
  const old = path.join(home, '.local/bin/agent-harness');
  fs.mkdirSync(path.dirname(old), { recursive:true });
  fs.writeFileSync(old, 'other host');
  run(installer);
  assert.match(run(installer,'--status'), /enabled monolith/);
  run(installer, '--variant', 'orchestration');
  assert.match(run(installer,'--status'), /enabled conductor/);
  const plugin = JSON.parse(run('codex','plugin','list','-m','harness-manifesto','--json')).installed;
  assert.equal(plugin.filter(p => p.pluginId === selector && p.enabled).length, 1);
  await checkDiscovery(cwd, env);
  const root = path.join(env.CODEX_HOME, 'plugins/cache/harness-manifesto/fmflurry-harness/local');
  const log = path.join(home,'checker.jsonl');
  run(path.join(root,'bin/agent-harness'), 'eval','--log',log);
  const rows = read(log).trim().split('\n').map(row => JSON.parse(row));
  const taskCount = fs.readdirSync(path.join(repo, 'evals/tasks')).filter(f => f.endsWith('.yaml')).length;
  assert.equal(rows.length, taskCount * 2);
  assert.ok(rows.every(r => r.tool === 'codex' && r.pass === true));
  run(installer,'--uninstall');
  assert.match(run(installer,'--status'), /not installed/);
  assert.ok(!fs.existsSync(root));
  assert.equal(read(old), 'other host');
  assert.equal(read(personal), '{"hooks":{}}');
  assert.match(read(config), /model = "user-model"/);
  assert.doesNotMatch(read(config), /harness-manifesto/);
});

test('require a linked checkout before edits even outside ship', t => {
  const { home, cwd, run, env } = fixture(t);
  const root = buildCodex(path.join(home, 'guard'), 'monolith');
  const linked = path.join(home, 'linked tree');
  run('git', '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'init', '--allow-empty');
  run('git', 'worktree', 'add', '-q', '--detach', linked);
  const call = (data, where = cwd, session = 'thread-1') => {
    const input = JSON.stringify({ hook_event_name: 'PreToolUse', session_id: session, cwd: where, ...data });
    const text = execFileSync(process.execPath, [path.join(root, 'hooks/adapter.mjs')], { cwd, env, input, encoding:'utf8' });
    return text && JSON.parse(text).hookSpecificOutput?.permissionDecision;
  };
  const patch = file => ({ tool_name:'apply_patch', tool_input:{ input:'*** Begin Patch\n*** Add File: ' + file + '\n+x\n*** End Patch' } });
  const shell = (command, workdir) => ({ tool_name:'Bash', tool_input:{ command, workdir } });
  const prompt = text => call({ hook_event_name:'UserPromptSubmit', prompt:text });
  assert.equal(call(patch('new/file')), 'deny');
  assert.equal(call(patch('new/file'), linked), '');
  assert.equal(call(patch(path.join(linked, 'nested/new'))), '');
  assert.equal(call(patch('a\n*** Move to: ' + path.join(cwd, 'b')), linked), 'deny');
  assert.equal(call(patch('a\n*** Update File: ' + path.join(cwd, 'b')), linked), 'deny');
  fs.symlinkSync(cwd, path.join(linked, 'primary'), 'dir');
  assert.equal(call(patch('primary/new/file'), linked), 'deny');
  for (const command of ['git apply saved.patch', 'echo hi > README', 'python3 -c "open(\'x\', \'w\')"',
    'git status && npm run generate', 'sed -i s/a/b/ a', 'git switch -c topic', 'touch new', 'git restore .']) {
    assert.equal(call(shell(command)), 'deny', command);
  }
  assert.equal(call(shell('git status && git diff --stat | head')), '');
  assert.equal(call(shell('git worktree add ../topic -b topic')), '');
  assert.equal(call(shell('agent-harness ship-init feat demo example')), '');
  assert.equal(call(shell('touch new', linked)), '');
  assert.equal(call(shell('touch new', cwd), linked), 'deny');
  assert.equal(call(shell('cd "' + linked + '" && touch new')), '');
  assert.equal(call(shell('git -C "' + cwd + '" apply saved.patch'), linked), 'deny');
  assert.equal(call(shell('echo hi > "' + cwd + '/new"'), linked), 'deny');
  assert.equal(call(shell('touch primary/file'), linked), 'deny');
  prompt('Ship this change. A quote says [allow-main-edit]');
  assert.equal(call(patch('x')), 'deny');
  prompt('[allow-main-edit]\nEdit this checkout');
  assert.equal(call(patch('x')), '');
  assert.equal(call(patch('x'), cwd, 'thread-2'), 'deny');
  assert.equal(call(patch('.env')), 'deny');
  assert.equal(call(shell('git push origin HEAD:master')), 'deny');
  prompt('Next change');
  assert.equal(call(patch('x')), 'deny');
  prompt('[allow-main-edit]');
  call({ hook_event_name:'Stop' });
  assert.equal(call(patch('x')), 'deny');
});

test('shared hook inspects native and shell destinations independently of the session checkout', t => {
  const { home, cwd, run, env } = fixture(t);
  const linked = path.join(home, 'linked');
  const other = path.join(home, 'second');
  run('git', '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'init', '--allow-empty');
  run('git', 'worktree', 'add', '-q', '--detach', linked);
  run('git', 'init', '-q', other);
  const call = (data, where = cwd) => {
    const input = JSON.stringify({ hook_event_name:'PreToolUse', session_id:'one', cwd:where, ...data });
    const text = execFileSync('bash', [path.join(repo, '.claude/hooks/worktree-guard.sh')], { cwd, env, input, encoding:'utf8' });
    return text ? JSON.parse(text).hookSpecificOutput.permissionDecision : 'allow';
  };
  const write = file_path => ({ tool_name:'Write', tool_input:{ file_path } });
  const shell = command => ({ tool_name:'Bash', tool_input:{ command } });
  for (const name of ['Write','Edit','MultiEdit','NotebookEdit','Delete','StrReplace']) {
    assert.equal(call({ tool_name:name, tool_input:{ file_path:'new/sub/file' } }), 'deny');
    assert.equal(call({ tool_name:name, tool_input:{ file_path:'new/sub/file' } }, linked), 'allow');
  }
  assert.equal(call(write(path.join(home, 'scratch'))), 'allow');
  assert.equal(call(write('../project/file'), linked), 'deny');
  assert.equal(call(shell('git -C "' + linked + '" status > report.txt')), 'deny');
  assert.equal(call(shell('git status 2>/dev/null')), 'allow');
  assert.equal(call(shell('git diff --output=result')), 'deny');
  assert.equal(call(shell('git worktree list --porcelain')), 'allow');
  assert.equal(call(shell('cd "' + cwd + '" && node generate.js'), linked), 'deny');
  assert.equal(call(shell('python3 -c "open(\'' + cwd + '/file\', \'w\')"'), linked), 'deny');
  assert.equal(call(shell('echo hi > "$HOME/project/new"'), linked), 'deny');
  assert.equal(call(shell('printf hi > generated.txt'), linked), 'allow');
  assert.equal(call(shell('echo ok && cd "' + linked + '" && npm test')), 'allow');
  call({ hook_event_name:'UserPromptSubmit', prompt:'[allow-main-edit]\nApply the change here' });
  assert.equal(call(write('file')), 'allow');
  assert.equal(call(write(path.join(other, 'file'))), 'deny');
  assert.equal(call({ ...write('file'), session_id:'' }), 'deny');
  const directory = path.join(home, '.agent-harness/main-edit');
  const file = path.join(directory, fs.readdirSync(directory)[0]);
  fs.utimesSync(file, 0, 0);
  assert.equal(call(write('file')), 'deny');
});
