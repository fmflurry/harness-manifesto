import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const hooks = path.join(repoRoot, '.claude/hooks');
const visualHook = path.join(hooks, 'pr-visual-report.sh');
const gate = path.join(hooks, 'cop-review-gate.sh');
const copGateCli = path.join(repoRoot, 'scripts/agent-harness/cop-gate.sh');

const report = [
  '## Visual report',
  '',
  '- [x] Report: [html](https://github.com/o/r/blob/abc/docs/pr-reports/feat-x.html)',
  '',
  '![report](https://github.com/o/r/blob/abc/docs/pr-reports/feat-x.png?raw=true)',
].join('\n');

// The session's own git config (hooksPath, provenance hooks) must not reach the fixture repos.
const isolatedGit = () => Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && k !== 'FMFLURRY_COP_GATE'),
);

const env = (home) => ({
  ...isolatedGit(), HOME: home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  AGENT_HARNESS_KPI: '0', FMFLURRY_MEMORY: 'off',
});

const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: env(dir) }).trim();

const makeRepo = (t, { gitattributes = true } = {}) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cop-gate-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(dir, 'init', '-q', '-b', 'master');
  git(dir, 'config', 'user.email', 't@example.com');
  git(dir, 'config', 'user.name', 'T');
  git(dir, 'config', 'core.autocrlf', 'false');
  if (gitattributes) fs.writeFileSync(path.join(dir, '.gitattributes'), '* -text\n');
  fs.writeFileSync(path.join(dir, 'crlf.txt'), 'one\r\ntwo\r\nthree\r\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'base');
  git(dir, 'checkout', '-qb', 'feat/x');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'change\n');
  git(dir, 'add', 'a.txt');
  git(dir, 'commit', '-qm', 'feat: change');
  fs.writeFileSync(path.join(dir, 'body.md'), report + '\n');
  return dir;
};

const hook = (dir, command) => {
  const r = spawnSync('bash', [visualHook], {
    cwd: dir,
    input: JSON.stringify({ cwd: dir, tool_input: { command } }),
    encoding: 'utf8',
    env: env(dir),
  });
  assert.equal(r.status, 0, r.stderr);
  if (!r.stdout.trim()) return null;
  return JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason;
};

const mark = (dir, ...args) => {
  const r = spawnSync('bash', [copGateCli, 'mark', ...args], { cwd: dir, encoding: 'utf8', env: env(dir) });
  assert.equal(r.status, 0, r.stderr);
};

const writeBody = (dir, extra) => fs.writeFileSync(path.join(dir, 'body.md'), `${report}\n\n${extra}\n`);

test('gh pr create is denied without a recorded cop review', (t) => {
  const dir = makeRepo(t);
  const reason = hook(dir, 'gh pr create --base master --body-file body.md');
  assert.match(reason ?? '', /no cop review recorded/);
});

test('an approved cop review of HEAD lets gh pr create through', (t) => {
  const dir = makeRepo(t);
  mark(dir, '--verdict', 'approve', '--base', 'master');
  assert.equal(hook(dir, 'gh pr create --base master --body-file body.md'), null);
});

test('a commit after the review makes the marker stale', (t) => {
  const dir = makeRepo(t);
  mark(dir, '--verdict', 'approve', '--base', 'master');
  fs.writeFileSync(path.join(dir, 'b.txt'), 'later\n');
  git(dir, 'add', 'b.txt');
  git(dir, 'commit', '-qm', 'feat: later');
  assert.match(hook(dir, 'gh pr create --base master --body-file body.md') ?? '', /review the new commits/);
});

test('a review against another base does not cover the PR base', (t) => {
  const dir = makeRepo(t);
  git(dir, 'branch', 'develop', 'master');
  mark(dir, '--verdict', 'approve', '--base', 'develop');
  assert.match(hook(dir, 'gh pr create --base master --body-file body.md') ?? '', /was against develop but the PR targets master/);
});

test('a block verdict needs a waiver in the PR body', (t) => {
  const dir = makeRepo(t);
  mark(dir, '--verdict', 'block', '--base', 'master', '--findings', '2');
  assert.match(hook(dir, 'gh pr create --base master --body-file body.md') ?? '', /verdict is block \(2 finding/);
  writeBody(dir, '## Cop review\n\n- Waiver: signals.ts:12 - accepted by the owner until the form refactor');
  assert.equal(hook(dir, 'gh pr create --base master --body-file body.md'), null);
});

test('a line-ending rewrite is denied unless an EOL waiver is recorded', (t) => {
  const dir = makeRepo(t);
  fs.writeFileSync(path.join(dir, 'crlf.txt'), 'one\ntwo\nthree\n');
  git(dir, 'commit', '-qam', 'chore: rewrite endings');
  mark(dir, '--verdict', 'approve', '--base', 'master');
  assert.match(hook(dir, 'gh pr create --base master --body-file body.md') ?? '', /line-ending rewrite.*crlf\.txt/);
  writeBody(dir, '## Cop review\n\n- Waiver: EOL crlf.txt - the file moves to LF on purpose');
  assert.equal(hook(dir, 'gh pr create --base master --body-file body.md'), null);
});

test('agent-harness cop-gate eol lists the rewritten file and warns on a missing .gitattributes', (t) => {
  const dir = makeRepo(t, { gitattributes: false });
  fs.writeFileSync(path.join(dir, 'crlf.txt'), 'one\ntwo\nthree\n');
  git(dir, 'commit', '-qam', 'chore: rewrite endings');
  const r = spawnSync('bash', [copGateCli, 'eol', '--base', 'master'], { cwd: dir, encoding: 'utf8', env: env(dir) });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /crlf\.txt/);
  assert.match(r.stderr, /no \.gitattributes line-ending policy/);
});

test('a real change in a CRLF file is not a line-ending rewrite', (t) => {
  const dir = makeRepo(t);
  fs.writeFileSync(path.join(dir, 'crlf.txt'), 'one\r\ntwo\r\nthree\r\nfour\r\n');
  git(dir, 'commit', '-qam', 'feat: add a line');
  const r = spawnSync('bash', [copGateCli, 'eol', '--base', 'master'], { cwd: dir, encoding: 'utf8', env: env(dir) });
  assert.equal(r.status, 0, r.stderr);
});

test('an unverified change must open as a draft that says what was not verified', (t) => {
  const dir = makeRepo(t);
  mark(dir, '--verdict', 'approve', '--base', 'master', '--unverified', 'npm ci fails: Artifactory 401');
  assert.match(hook(dir, 'gh pr create --base master --body-file body.md') ?? '', /open the PR as a draft/);
  assert.match(hook(dir, 'gh pr create --draft --base master --body-file body.md') ?? '', /Not verified locally/);
  writeBody(dir, 'Not verified locally: build and tests, npm ci fails with Artifactory 401');
  assert.equal(hook(dir, 'gh pr create --draft --base master --body-file body.md'), null);
});

test('az repos pr create needs --draft true for an unverified change', (t) => {
  const dir = makeRepo(t);
  mark(dir, '--verdict', 'approve', '--base', 'master', '--unverified', 'npm ci fails: Artifactory 401');
  writeBody(dir, 'Not verified locally: build and tests, npm ci fails with Artifactory 401');
  const create = 'az repos pr create --target-branch master --title "feat: x" --description-file body.md';
  assert.match(hook(dir, create) ?? '', /open the PR as a draft/);
  assert.match(hook(dir, `${create} --draft false`) ?? '', /open the PR as a draft/);
  assert.equal(hook(dir, `${create} --draft true`), null);
});

test('an Azure DevOps body that writes #<n> for a pull request is denied', (t) => {
  const dir = makeRepo(t);
  mark(dir, '--verdict', 'approve', '--base', 'master');
  writeBody(dir, 'Follows PR #38770. Refs #12345');
  const create = 'az repos pr create --target-branch master --title "feat: x" --description-file body.md';
  assert.match(hook(dir, create) ?? '', /write !<n> for a pull request: PR #38770/);
  writeBody(dir, 'Follows PR !38770. Refs #12345');
  assert.equal(hook(dir, create), null);
  assert.match(hook(dir, 'az repos pr create --target-branch master --title "Follow-up of pull request #5" --description-file body.md') ?? '', /pull request #5/);
});

test('az repos pr update is linted for #<n> pull request references without a cop review', (t) => {
  const dir = makeRepo(t);
  writeBody(dir, 'See PR #7');
  assert.match(hook(dir, 'az repos pr update --id 9 --description-file body.md') ?? '', /PR #7/);
  writeBody(dir, 'See PR !7');
  assert.equal(hook(dir, 'az repos pr update --id 9 --description-file body.md'), null);
});

test('GitHub bodies keep #<n> pull request references', (t) => {
  const dir = makeRepo(t);
  mark(dir, '--verdict', 'approve', '--base', 'master');
  writeBody(dir, 'Follows PR #88');
  assert.equal(hook(dir, 'gh pr create --base master --body-file body.md'), null);
});

test('pr-report-check (--check) also needs the cop review', (t) => {
  const dir = makeRepo(t);
  const check = () => spawnSync('bash', [visualHook, '--check', '--body-file', 'body.md'], { cwd: dir, encoding: 'utf8', env: env(dir) });
  const before = check();
  assert.equal(before.status, 1);
  assert.match(before.stderr, /no cop review recorded/);
  mark(dir, '--verdict', 'approve', '--base', 'master');
  assert.equal(check().status, 0);
});

test('FMFLURRY_COP_GATE=off turns the gate off', (t) => {
  const dir = makeRepo(t);
  const r = spawnSync('bash', [gate, 'gate', '--dir', dir, '--op', 'create', '--host', 'gh'], {
    input: report, encoding: 'utf8', env: { ...env(dir), FMFLURRY_COP_GATE: 'off' },
  });
  assert.equal(r.status, 0);
});

test('mark refuses an unknown verdict and a vague --unverified', (t) => {
  const dir = makeRepo(t);
  const run = (...args) => spawnSync('bash', [copGateCli, 'mark', ...args], { cwd: dir, encoding: 'utf8', env: env(dir) });
  assert.equal(run('--verdict', 'lgtm', '--base', 'master').status, 2);
  assert.equal(run('--verdict', 'approve', '--base', 'master', '--unverified', 'no').status, 2);
});
