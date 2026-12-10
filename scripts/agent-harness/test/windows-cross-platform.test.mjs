import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const visualHook = path.join(repo, '.claude/hooks/pr-visual-report.sh');
const copGateCli = path.join(repo, 'scripts/agent-harness/cop-gate.sh');
const kpiEmit = path.join(repo, '.claude/hooks/kpi-emit.sh');

const validVisualBody = [
  '## Visual report',
  '',
  '- [x] Report: HTML and PNG committed, PNG embedded, HTML linked.',
  '',
  '![Visual report](https://github.com/acme/app/blob/0123456789abcdef0123456789abcdef01234567/docs/pr-reports/feat-x.png?raw=true)',
  '',
  '[HTML report](https://github.com/acme/app/blob/0123456789abcdef0123456789abcdef01234567/docs/pr-reports/feat-x.html)',
  '',
].join('\n');

function cleanGitEnv(extra = {}) {
  const base = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && k !== 'FMFLURRY_COP_GATE'),
  );
  return {
    ...base,
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_CONFIG_NOSYSTEM: '1',
    AGENT_HARNESS_KPI: '0',
    FMFLURRY_MEMORY: 'off',
    ...extra,
  };
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: cleanGitEnv() }).trim();
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

test('pr-visual-report accepts Windows drive-letter body-file paths and CRLF bodies', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'win-visual-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const bodyPath = path.join(dir, 'pr-body.md');
  fs.writeFileSync(bodyPath, validVisualBody.replace(/\n/g, '\r\n'));

  const hookSource = fs.readFileSync(visualHook, 'utf8');
  assert.match(hookSource, /\|\s*\[A-Za-z\]:\/\*\s*\|\s*\[A-Za-z\]:\\\\\*/);

  const forwardPath = bodyPath.replaceAll('\\', '/');
  const checkRes = spawnSync('bash', [visualHook, '--check', '--body-file', forwardPath], {
    cwd: dir,
    encoding: 'utf8',
    env: cleanGitEnv({ FMFLURRY_COP_GATE: 'off' }),
  });
  assert.equal(checkRes.status, 0, checkRes.stderr);

  const hookRes = spawnSync('bash', [visualHook], {
    cwd: dir,
    encoding: 'utf8',
    input: JSON.stringify({
      cwd: dir,
      tool_input: { command: `gh pr create --title "feat: win" --body-file ${forwardPath}` },
    }),
    env: cleanGitEnv({ FMFLURRY_COP_GATE: 'off' }),
  });
  assert.equal(hookRes.status, 0, hookRes.stderr);
  assert.equal(hookRes.stdout.trim(), '');

  if (process.platform === 'win32') {
    const quotedWin = `'${bodyPath}'`;
    const winRes = spawnSync('bash', [visualHook], {
      cwd: dir,
      encoding: 'utf8',
      input: JSON.stringify({
        cwd: dir,
        tool_input: { command: `gh pr create --title "feat: win" --body-file ${quotedWin}` },
      }),
      env: cleanGitEnv({ FMFLURRY_COP_GATE: 'off' }),
    });
    assert.equal(winRes.status, 0, winRes.stderr);
    assert.equal(winRes.stdout.trim(), '');
  }
});

test('cop-review-gate works inside a git worktree with CRLF PR bodies', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'win-wt-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const mainDir = path.join(root, 'main');
  const wtDir = path.join(root, 'wt');
  fs.mkdirSync(mainDir);

  git(mainDir, 'init', '-q', '-b', 'master');
  git(mainDir, 'config', 'user.email', 'test@example.com');
  git(mainDir, 'config', 'user.name', 'Test');
  git(mainDir, 'config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(mainDir, '.gitattributes'), '* -text\n');
  fs.writeFileSync(path.join(mainDir, 'README.md'), 'base\n');
  git(mainDir, 'add', '.');
  git(mainDir, 'commit', '-qm', 'base');

  git(mainDir, 'worktree', 'add', '-q', '-b', 'feat/win', wtDir, 'HEAD');
  fs.writeFileSync(path.join(wtDir, 'change.txt'), 'update\n');
  git(wtDir, 'add', 'change.txt');
  git(wtDir, 'commit', '-qm', 'feat: update');

  const bodyPath = path.join(wtDir, 'body.md');
  fs.writeFileSync(bodyPath, validVisualBody.replace(/\n/g, '\r\n'));

  const markRes = spawnSync('bash', [copGateCli, 'mark', '--verdict', 'approve', '--base', 'master'], {
    cwd: wtDir,
    encoding: 'utf8',
    env: cleanGitEnv(),
  });
  assert.equal(markRes.status, 0, markRes.stderr);

  const forwardWt = wtDir.replaceAll('\\', '/');
  const createRes = spawnSync('bash', [visualHook], {
    cwd: root,
    encoding: 'utf8',
    input: JSON.stringify({
      cwd: root,
      tool_input: { command: `cd "${forwardWt}" && gh pr create --base master --body-file body.md` },
    }),
    env: cleanGitEnv(),
  });
  assert.equal(createRes.status, 0, createRes.stderr);
  assert.equal(createRes.stdout.trim(), '');
});

test('kpi-emit kills hung git process trees and strips trailing CR', (t) => {
  const kpiSource = fs.readFileSync(kpiEmit, 'utf8');
  assert.match(kpiSource, /kill_tree\s*\(\)/);
  assert.match(kpiSource, /taskkill\s+\/\/F\s+\/\/T\s+\/\/PID/);
  assert.match(kpiSource, /GIT_Q_TIMEOUT=5/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'win-kpi-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const binDir = path.join(dir, 'bin');
  const homeDir = path.join(dir, 'home');
  fs.mkdirSync(binDir);
  fs.mkdirSync(homeDir);

  const childPidFile = path.join(dir, 'child.pid');
  const fakeGit = path.join(binDir, 'git');
  fs.writeFileSync(
    fakeGit,
    [
      '#!/usr/bin/env bash',
      'exec node -e "const { spawn } = require(\'node:child_process\'); const fs = require(\'node:fs\'); const c = spawn(process.execPath, [\'-e\', \'setTimeout(() => {}, 30000)\'], { stdio: \'ignore\' }); fs.writeFileSync(process.env.STUB_CHILD_PID_FILE, String(c.pid)); setTimeout(() => {}, 30000);"',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );

  const logFile = path.join(dir, 'events.jsonl');
  const started = Date.now();
  const res = spawnSync('bash', [kpiEmit], {
    cwd: dir,
    encoding: 'utf8',
    input: JSON.stringify({
      hook_event_name: 'PreToolUse',
      session_id: 'win-sess-1',
      tool_name: 'Read',
    }),
    env: {
      ...process.env,
      HOME: homeDir,
      PATH: `${binDir}${path.delimiter}${process.env.PATH}`,
      STUB_CHILD_PID_FILE: childPidFile,
      AGENT_HARNESS_TEST: '1',
      AGENT_HARNESS_KPI: '1',
      AGENT_HARNESS_KPI_LOG: logFile,
      AGENT_HARNESS_GIT_Q_TIMEOUT: '0.4',
    },
  });
  const elapsedMs = Date.now() - started;

  assert.equal(res.status, 0, res.stderr);
  assert.equal(elapsedMs < 6000, true, `kpi-emit took too long (${elapsedMs}ms)`);
  assert.equal(fs.existsSync(logFile), true);

  const rawEvent = fs.readFileSync(logFile, 'utf8').trim();
  const parsed = JSON.parse(rawEvent);
  assert.equal(parsed.session_id, 'win-sess-1');
  assert.equal(rawEvent.includes('\r'), false);

  if (process.platform === 'win32' && fs.existsSync(childPidFile)) {
    const childPid = Number(fs.readFileSync(childPidFile, 'utf8').trim());
    if (Number.isInteger(childPid) && childPid > 0) {
      assert.equal(isPidAlive(childPid), false, `orphan child pid ${childPid} survived kill_tree`);
    }
  }
});

test('repository .gitattributes and tracked shell scripts enforce LF and executable modes', () => {
  const attrs = fs.readFileSync(path.join(repo, '.gitattributes'), 'utf8');
  assert.match(attrs, /^\*\s+text=auto\s+eol=lf/m);
  assert.match(attrs, /^\*\.sh\s+text\s+eol=lf/m);
  assert.match(attrs, /^\*\.bat\s+text\s+eol=crlf/m);
  assert.match(attrs, /^\*\.cmd\s+text\s+eol=crlf/m);

  const raw = execFileSync('git', ['ls-files', '-s', '--', '*.sh'], { cwd: repo, encoding: 'utf8' });
  for (const line of raw.split(/\r?\n/)) {
    if (!line) continue;
    const [meta, file] = line.split('\t');
    const mode = meta.split(' ')[0];
    const abs = path.join(repo, file);
    if (!fs.existsSync(abs)) continue;
    const content = fs.readFileSync(abs, 'utf8');
    assert.equal(content.includes('\r\n'), false, `${file} contains CRLF line endings`);
    if (content.startsWith('#!')) {
      assert.equal(mode, '100755', `${file} has shebang but git mode is ${mode}`);
    }
  }
});
