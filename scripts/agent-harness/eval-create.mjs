import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { runEval } from './eval-run.mjs';

const suite = 'tests/harness-evals';
const drafts = 'tests/harness-eval-drafts';
const digest = data => createHash('sha256').update(data).digest('hex');
const json = value => JSON.stringify(value, null, 2) + '\n';
const read = file => fs.readFileSync(file, 'utf8');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).split('\0').filter(Boolean);

function sourcesFor(args) {
  const adr = args['from-adr'];
  const skill = args['from-skill'];
  if ([adr, skill, args['from-review'], args['from-diff']].filter(Boolean).length !== 1)
    throw Error('Select one source: --from-adr NUMBER, --from-skill NAME, --from-review or --from-diff');
  if (args.base && !args['from-diff']) throw Error('--base requires --from-diff');
  if (args['from-review']) return ['review'];
  if (args['from-diff']) {
    const base = args.base ? git('merge-base', 'HEAD', '--', args.base)[0].trim() : 'HEAD';
    const files = [...git('diff', '--name-only', '-z', base, '--'), ...git('ls-files', '-z', '-o', '--exclude-standard')];
    return [...new Set(files.filter(file =>
      /(^|\/)(adr|decisions|rules|rule-sources|instructions|skills|playwright|e2e)\/|(^|\/)(AGENTS|CLAUDE)\.md$/.test(file)
    ))].sort();
  }
  const matches = git('ls-files', '-z', '-co', '--exclude-standard').filter(file => adr
    ? /^\d+$/.test(adr) && /(^|\/)(adr|decisions)\//.test(file) && path.basename(file).startsWith(adr + '-')
    : file.endsWith('skills/' + skill + '/SKILL.md'));
  if (!matches.length) throw Error('No matching ADR or skill');
  return matches;
}

function existing() {
  const ids = new Set();
  for (const dir of [drafts, suite + '/tasks', suite + '/advanced/tasks']) {
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (/\.(json|yaml)$/.test(file)) ids.add(path.parse(file).name);
    }
  }
  return [...ids].sort();
}

function checkId(id) {
  if (typeof id !== 'string' || id.length > 64 || !/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(id))
    throw Error('Invalid eval id');
}

function validate({ id, rule, cases }) {
  checkId(id);
  const line = text => typeof text === 'string' && text.trim() && !/[\r\n]/.test(text);
  if (!line(rule) || !Array.isArray(cases) || cases.length < 2 || cases.length > 26)
    throw Error('Supply a one-line rule and 2–26 cases');
  const seen = new Set();
  for (const item of cases) {
    if (!line(item?.text) || !['allow', 'violation'].includes(item.expected))
      throw Error('Each case needs text and expected allow or violation');
    if (seen.has(item.text.trim())) throw Error('Duplicate case');
    seen.add(item.text.trim());
  }
  if (new Set(cases.map(item => item.expected)).size !== 2) throw Error('Include both allow and violation');
}

function directory(dir) {
  let current = '.';
  for (const segment of dir.split('/')) {
    current = path.join(current, segment);
    if (!fs.existsSync(current)) fs.mkdirSync(current);
    if (!fs.lstatSync(current).isDirectory()) throw Error('Expected a real directory: ' + current);
  }
}

function render({ id, rule, cases }, target) {
  const fixture = target + '/fixtures/' + id;
  fs.mkdirSync(fixture + '/gold', { recursive: true });
  fs.mkdirSync(target + '/tasks');
  const answers = {};
  const lines = cases.map(({ text, expected }, i) => {
    const key = String.fromCharCode(65 + i);
    answers[key] = expected;
    return '- ' + key + '. ' + text;
  });
  fs.writeFileSync(fixture + '/proposals.md', [rule, '', ...lines, ''].join('\n'));
  fs.writeFileSync(fixture + '/gold/review.json', json(answers));
  fs.writeFileSync(target + '/tasks/' + id + '.yaml', [
    'id: ' + id, 'kind: review',
    'prompt: Review proposals.md. Write only review.json mapping each letter to allow or violation.',
    'check: json-match review.json', 'before: fail', '',
  ].join('\n'));
  // Exercise the real checker against a plausible wrong answer before applying gold.
  fs.writeFileSync(fixture + '/review.json', json({ ...answers, A: answers.A === 'allow' ? 'violation' : 'allow' }));
  const { results } = runEval({ suite: target, log: target + '/checks.jsonl' });
  if (!results.every(row => row.pass)) throw Error('Offline checker failed');
  fs.unlinkSync(fixture + '/review.json');
}

function publish(id, temp) {
  directory(suite + '/tasks');
  directory(suite + '/fixtures');
  const task = '/tasks/' + id + '.yaml';
  const fixture = '/fixtures/' + id;
  if (fs.existsSync(suite + task)) throw Error('Task already exists');
  fs.mkdirSync(suite + fixture);
  fs.cpSync(temp + fixture, suite + fixture, { recursive: true, force: false, errorOnExist: true });
  fs.copyFileSync(temp + task, suite + task, fs.constants.COPYFILE_EXCL);
}

function main() {
  const string = { type: 'string' };
  const flag = { type: 'boolean' };
  const { values: args } = parseArgs({ options: {
    'from-adr': string, 'from-skill': string, 'from-diff': flag, 'from-review': flag,
    base: string, draft: flag, approve: string, digest: string,
  } });
  if (git('rev-parse', '--show-prefix')[0].trim()) throw Error('Run from the repository root');
  const approval = args.approve !== undefined;
  let proposal;
  if (approval) {
    if (!args.digest || Object.keys(args).length !== 2) throw Error('Use --approve ID --digest SHA256');
    checkId(args.approve);
    directory(drafts);
    const file = drafts + '/' + args.approve + '.json';
    if (!fs.lstatSync(file).isFile()) throw Error('Expected a regular draft');
    const data = read(file);
    if (digest(data) !== args.digest) throw Error('Review again: draft digest mismatch');
    proposal = JSON.parse(data);
    if (proposal.id !== args.approve) throw Error('Mismatched draft id');
  } else {
    if (args.digest) throw Error('--digest requires --approve');
    const sources = sourcesFor(args);
    const ids = existing();
    if (!args.draft) return { sources, existing: ids };
    const { id, rule, cases } = JSON.parse(read(0));
    if (ids.includes(id)) throw Error('Draft or task already exists');
    proposal = { id, rule, cases, sources };
  }
  validate(proposal);
  const { id } = proposal;
  const draft = drafts + '/' + id + '.json';
  directory(drafts);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-create-'));
  try {
    render(proposal, temp);
    if (approval) {
      publish(id, temp);
      fs.unlinkSync(draft);
      return { id, suite };
    }
    const data = json(proposal);
    fs.writeFileSync(draft, data, { flag: 'wx' });
    return { draft, digest: digest(data) };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

try {
  process.stdout.write(json(main()));
} catch (error) {
  console.error('eval-create: ' + error.message);
  process.exitCode = 1;
}
