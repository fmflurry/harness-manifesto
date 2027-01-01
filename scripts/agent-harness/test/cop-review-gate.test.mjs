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
  ...isolatedGit(), HOME: home, GIT_CONFIG_GLOBAL: '', GIT_CONFIG_NOSYSTEM: '1',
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

// Without jq the hook exits 0 with no output, which would read as an allow.
test('jq is available for the hook', () => {
  assert.equal(spawnSync('jq', ['--version']).status, 0);
});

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
  assert.match(hook(dir, 'gh pr create --base master --body-file body.md') ?? '', /1 waived/);
  writeBody(dir, '## Cop review\n\n- Waiver: signals.ts:12 - accepted by the owner until the form refactor\n- Waiver: form.html:3 - same refactor, tracked in the follow-ups');
  assert.equal(hook(dir, 'gh pr create --base master --body-file body.md'), null);
});

test('a create without a base flag is checked against the default branch', (t) => {
  const dir = makeRepo(t);
  git(dir, 'branch', 'develop', 'master');
  mark(dir, '--verdict', 'approve', '--base', 'develop');
  assert.match(hook(dir, 'gh pr create --body-file body.md') ?? '', /was against develop but the PR targets master/);
  assert.match(hook(dir, 'gh pr create -Bmaster --body-file body.md') ?? '', /PR targets master/);
  mark(dir, '--verdict', 'approve', '--base', 'master');
  assert.equal(hook(dir, 'gh pr create --body-file body.md'), null);
  assert.equal(hook(dir, 'gh pr create --base refs/heads/master --body-file body.md'), null);
});

test('a PR head that is not the reviewed HEAD is denied', (t) => {
  const dir = makeRepo(t);
  git(dir, 'branch', 'other', 'master');
  mark(dir, '--verdict', 'approve', '--base', 'master');
  assert.match(hook(dir, 'gh pr create --base master --head other --body-file body.md') ?? '', /PR head other is not the reviewed HEAD/);
  assert.equal(hook(dir, 'gh pr create --base master --head feat/x --body-file body.md'), null);
  assert.match(hook(dir, 'az repos pr create -s other -t master --title x --description-file body.md') ?? '', /PR head other/);
});

test('the gate fails closed when its script is missing next to the hook', (t) => {
  const dir = makeRepo(t);
  const hooksCopy = path.join(dir, 'hooks-copy');
  fs.mkdirSync(hooksCopy);
  for (const f of ['pr-visual-report.sh', 'goal-state.sh']) fs.copyFileSync(path.join(hooks, f), path.join(hooksCopy, f));
  const r = spawnSync('bash', [path.join(hooksCopy, 'pr-visual-report.sh')], {
    cwd: dir, encoding: 'utf8', env: env(dir),
    input: JSON.stringify({ cwd: dir, tool_input: { command: 'gh pr create --base master --body-file body.md' } }),
  });
  assert.match(r.stdout, /cop-review-gate\.sh is missing/);
});

test('a line-ending rewrite is denied unless an EOL waiver is recorded', (t) => {
  const dir = makeRepo(t);
  fs.writeFileSync(path.join(dir, 'crlf.txt'), 'one\ntwo\nthree\n');
  git(dir, 'commit', '-qam', 'chore: rewrite endings');
  mark(dir, '--verdict', 'approve', '--base', 'master');
  assert.match(hook(dir, 'gh pr create --base master --body-file body.md') ?? '', /line-ending rewrite.*crlf\.txt/);
  writeBody(dir, '## Cop review\n\n- Waiver: geolocation module - unrelated to line endings');
  assert.match(hook(dir, 'gh pr create --base master --body-file body.md') ?? '', /line-ending rewrite/);
  writeBody(dir, '## Cop review\n\n- Waiver: EOL other.txt - the file moves to LF on purpose');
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

test('draft flags: gh --draft=false, -d, and az short flags are read per host', (t) => {
  const dir = makeRepo(t);
  mark(dir, '--verdict', 'approve', '--base', 'master', '--unverified', 'npm ci fails: Artifactory 401');
  writeBody(dir, 'Not verified locally: build and tests, npm ci fails with Artifactory 401');
  assert.match(hook(dir, 'gh pr create --draft=false --base master --body-file body.md') ?? '', /open the PR as a draft/);
  assert.equal(hook(dir, 'gh pr create -d --base master --body-file body.md'), null);
  assert.match(hook(dir, 'az repos pr create -t master --title x --description-file body.md --draft off') ?? '', /open the PR as a draft/);
  assert.equal(hook(dir, 'az repos pr create -t master --title x --description-file body.md --draft TRUE'), null);
  assert.match(hook(dir, 'az repos pr create -t develop --title x --description-file body.md --draft true') ?? '', /PR targets develop/);
});

test('az -d is the description, linted for #<n> pull request references', (t) => {
  const dir = makeRepo(t);
  mark(dir, '--verdict', 'approve', '--base', 'master');
  const body = `${report}\n\nFollows PR #9`;
  assert.match(hook(dir, `az repos pr create -t master --title x -d '${body}'`) ?? '', /PR #9/);
});

test('a title-only az update is linted', (t) => {
  const dir = makeRepo(t);
  assert.match(hook(dir, 'az repos pr update --id 9 --title "Revert PR #7"') ?? '', /PR #7/);
  assert.equal(hook(dir, 'az repos pr update --id 9 --title "Revert PR !7"'), null);
});

test('agent-harness dispatches cop-gate', (t) => {
  const dir = makeRepo(t);
  const cli = path.join(repoRoot, 'scripts/agent-harness/agent-harness.sh');
  const run = (...args) => spawnSync('bash', [cli, 'cop-gate', ...args], { cwd: dir, encoding: 'utf8', env: env(dir) });
  assert.equal(run('status').status, 1);
  assert.equal(run('mark', '--verdict', 'approve', '--base', 'master').status, 0);
  const status = run('status');
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /verdict=approve/);
});

test('mark refuses an unknown verdict and a vague --unverified', (t) => {
  const dir = makeRepo(t);
  const run = (...args) => spawnSync('bash', [copGateCli, 'mark', ...args], { cwd: dir, encoding: 'utf8', env: env(dir) });
  assert.equal(run('--verdict', 'lgtm', '--base', 'master').status, 2);
  assert.equal(run('--verdict', 'approve', '--base', 'master', '--unverified', 'no').status, 2);
});

const localCi = (dir, verb) => spawnSync('bash', [path.join(repoRoot, 'scripts/agent-harness/agent-harness.sh'), 'local-ci', verb], {
  cwd: dir, encoding: 'utf8', env: { ...env(dir), CLAUDE_PROJECT_DIR: dir },
});
const removeBody = (dir) => fs.rmSync(path.join(dir, 'body.md'));
const commitFile = (dir, file, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
  git(dir, 'add', file);
  git(dir, 'commit', '-qm', `chore: ${file}`);
};
const ciLocal = (script) => JSON.stringify({ scripts: { 'ci:local': script } });
const createPr = 'gh pr create --base master --body-file body.md';

test('a project with ci:local must run it on HEAD before gh pr create', (t) => {
  const dir = makeRepo(t);
  commitFile(dir, 'package.json', ciLocal('node -e 0'));
  mark(dir, '--verdict', 'approve', '--base', 'master');
  assert.match(hook(dir, createPr) ?? '', /agent-harness local-ci run/);
  removeBody(dir);
  const run = localCi(dir, 'run');
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /do not wait for GitHub Actions/);
  assert.equal(localCi(dir, 'status').status, 0);
  writeBody(dir, '');
  assert.equal(hook(dir, createPr), null);
});

test('a red ci:local keeps the GitHub CI wait and does not block the PR', (t) => {
  const dir = makeRepo(t);
  commitFile(dir, 'package.json', ciLocal('exit 4'));
  removeBody(dir);
  const run = localCi(dir, 'run');
  assert.equal(run.status, 1);
  assert.match(run.stdout, /wait for GitHub CI/);
  assert.equal(localCi(dir, 'status').status, 1);
  mark(dir, '--verdict', 'approve', '--base', 'master');
  writeBody(dir, '');
  assert.equal(hook(dir, createPr), null);
});

test('a project without ci:local reports none', (t) => {
  const dir = makeRepo(t);
  commitFile(dir, 'package.json', '{"scripts":{"test":"node -e 0"}}');
  for (const verb of ['run', 'status']) assert.equal(localCi(dir, verb).status, 3);
});

test('scripts/ci-local.sh is the equivalent outside package.json', (t) => {
  const dir = makeRepo(t);
  removeBody(dir);
  commitFile(dir, 'scripts/ci-local.sh', 'echo shell-ci-ran\n');
  const run = localCi(dir, 'run');
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /shell-ci-ran/);
});

test('local-ci refuses uncommitted files and distrusts a script that edits tracked ones', (t) => {
  const dir = makeRepo(t);
  commitFile(dir, 'scripts/ci-local.sh', 'echo fixed > a.txt\n');
  const dirty = localCi(dir, 'run');
  assert.equal(dirty.status, 2);
  assert.match(dirty.stderr, /body\.md/);
  removeBody(dir);
  const run = localCi(dir, 'run');
  assert.equal(run.status, 1);
  assert.match(run.stdout, /changed tracked files/);
});
