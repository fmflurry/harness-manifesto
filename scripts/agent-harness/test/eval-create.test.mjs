import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const cli = path.resolve(import.meta.dirname, '../agent-harness.sh');
const proposal = {
  id: 'public-api', rule: 'Use only public APIs.',
  cases: [
    { text: 'Call a public method.', expected: 'allow' },
    { text: 'Read an internal field.', expected: 'violation' },
  ],
};

function project(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'eval create '));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const git = (...args) => execFileSync('git', args, { cwd, env });
  git('init', '-q');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-qm', 'init', '--allow-empty');
  for (const file of ['docs/adr/0118-api.md', 'skills/review/SKILL.md', 'other.txt']) {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.writeFileSync(path.join(cwd, file), 'Use only public APIs.');
  }
  git('add', 'skills/review/SKILL.md');
  function run(args, input, failure) {
    const r = spawnSync('bash', [cli, 'eval-create', ...args], { cwd, env, encoding: 'utf8', input: JSON.stringify(input) });
    if (failure) {
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, failure);
      return;
    }
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  }
  return { cwd, run };
}

test('discovery handles explicit sources and staged and untracked changes without creating tasks', t => {
  const { cwd, run } = project(t);
  const files = ['docs/adr/0118-api.md', 'skills/review/SKILL.md'];
  assert.deepEqual(run(['--from-diff']).sources, files);
  assert.deepEqual(run(['--from-skill', 'review']).sources, files.slice(1));
  assert.deepEqual(run(['--from-adr', '0118']).sources, files.slice(0, 1));
  assert.deepEqual(run(['--from-review']).sources, ['review']);
  run(['--from-adr', '9999'], null, /No matching/);
  run(['--from-review', '--from-diff'], null, /one source/);
  assert.equal(fs.existsSync(path.join(cwd, 'tests')), false);
});

test('check a draft offline and publish only the reviewed version, once', t => {
  const { cwd, run } = project(t);
  const args = ['--from-adr', '0118', '--draft'];
  const { digest, draft } = run(args, proposal);
  const suite = path.join(cwd, 'tests/harness-evals');
  assert.equal(fs.existsSync(suite), false);
  assert.ok(run(['--from-diff']).existing.includes('public-api'));
  run(args, proposal, /exists/i);
  const pending = path.join(cwd, draft);
  const original = fs.readFileSync(pending);
  fs.appendFileSync(pending, ' ');
  const approve = ['--approve', proposal.id, '--digest', digest];
  run(approve, null, /digest/);
  fs.writeFileSync(pending, original);
  run(approve);
  assert.match(fs.readFileSync(path.join(suite, 'tasks/public-api.yaml'), 'utf8'), /json-match review.json/);
  const fixture = path.join(suite, 'fixtures/public-api');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(fixture, 'gold/review.json'))), { A: 'allow', B: 'violation' });
  assert.doesNotMatch(fs.readFileSync(path.join(fixture, 'proposals.md'), 'utf8'), /violation/);
  assert.equal(fs.existsSync(pending), false);
  run(args, proposal, /exists/i);
});

test('reject unsafe ids, inconsistent examples and redirected output', t => {
  const { cwd, run } = project(t);
  const args = ['--from-review', '--draft'];
  run(args, { ...proposal, id: '../escape' }, /id/);
  run(args, { ...proposal, cases: proposal.cases.slice(0, 1) }, /cases/);
  run(args, { ...proposal, cases: proposal.cases.map(c => ({ ...c, expected: 'allow' })) }, /violation/);
  run(args, { ...proposal, cases: proposal.cases.map(c => ({ ...c, text: 'Same' })) }, /duplicate/i);
  fs.symlinkSync(cwd, path.join(cwd, 'tests'), 'junction');
  run(args, proposal, /directory/);
});
