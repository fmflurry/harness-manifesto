import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const suite = fs.existsSync(path.join(here, 'evals/tasks')) ? path.join(here, 'evals') : path.join(root, 'evals');
export const defaultTasksDir = path.join(suite, 'tasks');
export const defaultFixturesDir = path.join(suite, 'fixtures');
export const defaultSkillsDir = path.join(root, 'skills');
export const emitScript = [
  path.join(here, 'hooks/kpi-emit.sh'),
  path.join(root, 'hooks/kpi-emit.sh'),
  path.join(root, '.claude/hooks/kpi-emit.sh'),
].find(file => fs.existsSync(file));

const DEFAULT_MODEL = 'grok-4.7-medium';

export function parseTask(text) {
  const data = {};
  for (const line of String(text).split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf(':');
    if (idx < 1) continue;
    const key = trimmed.slice(0, idx).trim();
    let value = trimmed.slice(idx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    data[key] = value;
  }
  if (!data.id || !data.kind) throw new Error('task needs id and kind');
  return data;
}

export function loadTasks(tasksDir) {
  return fs.readdirSync(tasksDir)
    .filter((name) => name.endsWith('.yaml'))
    .sort()
    .map((name) => parseTask(fs.readFileSync(path.join(tasksDir, name), 'utf8')));
}

function norm(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function readSkills(dir) {
  if (!fs.existsSync(dir)) return [];
  const found = [];
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name, 'SKILL.md');
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    if (!front) continue;
    const skillName = /^name:\s*(.+)$/m.exec(front[1]);
    const description = /^description:\s*(.+)$/m.exec(front[1]);
    if (!skillName) continue;
    found.push({ name: skillName[1].trim(), description: (description?.[1] ?? '').trim() });
  }
  return found;
}

export function matchSkill(prompt, skills) {
  const promptN = norm(prompt);
  const tokens = promptN.split(' ').filter((token) => token.length > 1);
  let best = null;
  let bestScore = -1;
  const seen = new Set();
  for (const skill of skills) {
    if (seen.has(skill.name)) continue;
    seen.add(skill.name);
    const name = norm(skill.name);
    let score = 0;
    if (name === promptN) score += 10;
    for (const token of tokens) {
      if (name.split(' ').includes(token)) score += 3;
      if (norm(skill.description).split(' ').includes(token)) score += 1;
    }
    if (score > bestScore) {
      best = skill.name;
      bestScore = score;
    }
  }
  return { skill: best, score: bestScore };
}

function checkerEnv(home) {
  // node:test sets NODE_TEST_CONTEXT. A nested `node --test` then skips the files and exits 0.
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key === 'NODE_CHANNEL_FD' || key.startsWith('NODE_TEST') || key.startsWith('GIT_')) delete env[key];
  }
  if (home) env.HOME = home;
  env.GIT_CONFIG_GLOBAL = '';
  env.GIT_CONFIG_NOSYSTEM = '1';
  return env;
}

function runCheck(workdir, spec, home, fixture) {
  const [op, ...rest] = spec.split(/\s+/);
  if (op === 'node-test') {
    const result = spawnSync(process.execPath, ['--test', ...rest], {
      cwd: workdir, encoding: 'utf8', env: checkerEnv(home), timeout: 30000,
    });
    if (result.error || result.signal) throw result.error || new Error('test interrupted: ' + result.signal);
    return result.status === 0;
  }
  if (op === 'json-match') {
    const expected = JSON.parse(fs.readFileSync(path.join(fixture, 'gold', rest[0]), 'utf8'));
    const output = path.join(workdir, rest[0]);
    if (!fs.existsSync(output) || !fs.lstatSync(output).isFile()) return false;
    try {
      return isDeepStrictEqual(JSON.parse(fs.readFileSync(output, 'utf8')), expected);
    } catch (error) {
      if (error instanceof SyntaxError) return false;
      throw error;
    }
  }
  if (op === 'json-script') {
    if (!fs.existsSync(path.join(workdir, 'package.json'))) return false;
    const expected = rest.join(' ');
    const pkg = JSON.parse(fs.readFileSync(path.join(workdir, 'package.json'), 'utf8'));
    return pkg.scripts?.test === expected;
  }
  if (op === 'heading') {
    const [file, ...words] = rest;
    if (!fs.existsSync(path.join(workdir, file))) return false;
    const text = fs.readFileSync(path.join(workdir, file), 'utf8');
    return text.split('\n').some((line) => line.startsWith('# ') && line.slice(2).trim() === words.join(' '));
  }
  if (op === 'contains') {
    const [file, ...words] = rest;
    if (!fs.existsSync(path.join(workdir, file))) return false;
    return fs.readFileSync(path.join(workdir, file), 'utf8').includes(words.join(' '));
  }
  throw new Error(`unknown checker ${op}`);
}

function copyChildren(src, dest) {
  for (const name of fs.readdirSync(src)) {
    if (name === 'gold' || name === 'mutants') continue;
    fs.cpSync(path.join(src, name), path.join(dest, name), { recursive: true });
  }
}

function copyFixture(src, dest, { gold }) {
  copyChildren(src, dest);
  if (!gold) return;
  const overlay = path.join(src, 'gold');
  if (fs.existsSync(overlay)) copyChildren(overlay, dest);
}

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, env: checkerEnv(), encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(' ')} failed`);
}

function record(log, home, work, variant, fields) {
  const eventFile = path.join(work, 'event.jsonl');
  const args = [
    'eval_result',
    `task=${fields.task}`,
    `task_kind=${fields.task_kind}`,
    `pass=${fields.pass ? 'true' : 'false'}`,
    `mode=${fields.mode}`,
    `wall_ms=${fields.wall_ms}`,
  ];
  const result = spawnSync('bash', [emitScript, ...args], {
    cwd: work,
    encoding: 'utf8',
    env: {
      ...process.env,
      HOME: home,
      AGENT_HARNESS_KPI: '1',
      AGENT_HARNESS_KPI_LOG: eventFile.split(path.sep).join('/'),
      AGENT_HARNESS_TEST: '1',
      AGENT_HARNESS_TOOL: process.env.AGENT_HARNESS_TOOL || 'cursor',
      AGENT_HARNESS_VARIANT: variant,
    },
  });
  if (result.status !== 0 || !fs.existsSync(eventFile)) throw new Error(result.stderr || 'kpi-emit failed');
  const event = JSON.parse(fs.readFileSync(eventFile, 'utf8'));
  if (fields.observation) Object.assign(event, fields.observation);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.appendFileSync(log, JSON.stringify(event) + '\n', { mode: 0o600 });
}

function prepareHome(root, variant) {
  const home = path.join(root, `home-${variant}`);
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(home, '.config', 'opencode'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', '.harness-variant'), `${variant}\n`);
  fs.writeFileSync(path.join(home, '.config', 'opencode', '.harness-variant'), `${variant}\n`);
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(home, '.codex', '.harness-variant'), variant + '\n');
  return home;
}

function runModel(work, home, task) {
  const cmd = process.env.AGENT_HARNESS_EVAL_CMD?.trim();
  if (!cmd) throw new Error('AGENT_HARNESS_EVAL_CMD is required for --run-model.');
  const parts = fs.existsSync(cmd) ? [cmd] : cmd.split(/\s+/);
  const model = process.env.AGENT_HARNESS_EVAL_MODEL || DEFAULT_MODEL;
  const report = path.join(home, 'eval-result.json');
  const result = spawnSync(parts[0], parts.slice(1), {
    cwd: work, encoding: 'utf8',
    timeout: Number(process.env.AGENT_HARNESS_EVAL_TIMEOUT_MS || 900000),
    env: {
      ...checkerEnv(home),
      CODEX_HOME: path.join(home, '.codex'),
      AGENT_HARNESS_EVAL_PROMPT: task.prompt || '',
      AGENT_HARNESS_EVAL_MODEL: model,
      AGENT_HARNESS_VARIANT: task.variant,
      AGENT_HARNESS_EVAL_RESULT: report,
    },
  });
  if (result.error) throw result.error;
  const data = fs.existsSync(report) ? JSON.parse(fs.readFileSync(report, 'utf8')) : {};
  const observation = {};
  if (['claude', 'opencode', 'cursor', 'agy', 'codex'].includes(data.tool)) observation.tool = data.tool;
  for (const field of ['tokens', 'tool_calls']) {
    if (Number.isSafeInteger(data[field]) && data[field] >= 0) observation[field] = data[field];
  }
  if (typeof data.skill === 'string' && /^[a-z0-9:-]{1,64}$/.test(data.skill)) observation.skill = data.skill;
  if (typeof data.config_sha256 === 'string' && /^[a-f0-9]{64}$/.test(data.config_sha256)) observation.config_sha256 = data.config_sha256;
  if (data.model === model && /^[a-zA-Z0-9._:/-]{1,100}$/.test(model)) observation.model = model;
  if (data.variant === task.variant) observation.observed_variant = data.variant;
  const pass = result.status === 0 && (data.variant === undefined || data.variant === task.variant)
    && (data.model === undefined || data.model === model);
  observation.config_reported = Boolean(observation.config_sha256 && observation.model && observation.observed_variant);
  return { pass, observation };
}

function checkSolution(work, fixture, task, home) {
  const check = () => runCheck(work, task.check, home, fixture);
  if (!check() || (task.shape && !runCheck(work, task.shape, home, fixture))) return false;
  if (task.mutate) {
    const target = path.join(work, task.mutate);
    const original = fs.readFileSync(path.join(fixture, task.mutate));
    if (!fs.existsSync(target) || !fs.lstatSync(target).isFile() || !fs.readFileSync(target).equals(original)) return false;
    const mutants = path.join(fixture, 'mutants');
    const files = fs.readdirSync(mutants).filter(file => file.endsWith('.mjs'));
    if (!files.length) throw new Error('no mutants for ' + task.id);
    const trial = path.join(home, 'mutation');
    fs.mkdirSync(trial);
    const testFile = task.check.split(/\s+/)[1];
    fs.copyFileSync(path.join(work, testFile), path.join(trial, testFile));
    fs.writeFileSync(path.join(trial, task.mutate), original);
    if (!runCheck(trial, task.check, home)) return false;
    for (const file of files) {
      fs.copyFileSync(path.join(mutants, file), path.join(trial, task.mutate));
      if (runCheck(trial, task.check, home)) return false;
    }
  } else if (task.check.startsWith('node-test ')) {
    // Re-run the trusted assertions even if the agent edited or emptied the visible tests.
    const name = task.check.split(/\s+/)[1];
    const updated = path.join(fixture, 'gold', name);
    const expected = fs.readFileSync(fs.existsSync(updated) ? updated : path.join(fixture, name));
    const submitted = path.join(work, name);
    if (!fs.existsSync(submitted) || !fs.lstatSync(submitted).isFile()) return false;
    if (!fs.readFileSync(submitted).equals(expected)) {
      fs.unlinkSync(submitted);
      fs.writeFileSync(submitted, expected);
      return check();
    }
  }
  return true;
}

export function runEval(options = {}) {
  const tasksDir = options.tasksDir || (options.suite ? path.resolve(options.suite, 'tasks') : defaultTasksDir);
  const fixturesDir = options.fixturesDir || (options.suite ? path.resolve(options.suite, 'fixtures') : defaultFixturesDir);
  const index = path.join(suite, 'skills.json');
  const skills = options.skills || (!options.skillsDir && fs.existsSync(index)
    ? JSON.parse(fs.readFileSync(index, 'utf8')) : readSkills(options.skillsDir || defaultSkillsDir));
  if (!emitScript) throw new Error('missing eval KPI emitter, reinstall the harness');
  const variants = options.variants || ['conductor', 'monolith'];
  const mode = options.mode === 'model' ? 'model' : 'checker';
  const log = options.log;
  if (!log) throw new Error('log path is required');
  const selected = loadTasks(tasksDir).filter((task) => !options.task || task.id === options.task);
  if (selected.length === 0) throw new Error(`no tasks in ${tasksDir}`);
  const results = [];
  for (const task of selected) {
    for (const variant of variants) {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-eval-'));
      const started = Date.now();
      try {
        const home = prepareHome(root, variant);
        let pass = false;
        let observation;
        if (task.kind === 'skill' && mode === 'checker') {
          pass = matchSkill(task.prompt || '', skills).skill === task.expect_skill;
        } else {
          const repo = path.join(root, 'repo');
          fs.mkdirSync(repo);
          git(repo, ['init', '-q', '-b', 'master']);
          git(repo, ['config', 'user.email', 'eval@harness.local']);
          git(repo, ['config', 'user.name', 'eval']);
          fs.writeFileSync(path.join(repo, '.gitkeep'), '');
          git(repo, ['add', '.gitkeep']);
          git(repo, ['commit', '-qm', 'init']);
          const work = path.join(root, variant);
          git(repo, ['worktree', 'add', '-q', '-b', 'eval-' + variant, work]);
          const fixture = path.join(fixturesDir, task.fixture || task.id);
          if (task.kind !== 'skill') {
            copyFixture(fixture, work, { gold: false });
            const before = runCheck(work, task.check, home, fixture);
            if (before !== (task.before === 'pass') || (task.shape && runCheck(work, task.shape, home, fixture))) {
              throw new Error('unexpected initial fixture state: ' + task.id);
            }
          }
          if (mode === 'model') {
            const ran = runModel(work, home, { ...task, variant });
            observation = ran.observation;
            pass = ran.pass && (task.kind === 'skill'
              ? observation.skill === task.expect_skill
              : checkSolution(work, fixture, task, home));
          } else {
            copyFixture(fixture, work, { gold: true });
            pass = checkSolution(work, fixture, task, home);
          }
        }
        const wall = Date.now() - started;
        record(log, home, root, variant, {
          task: task.id,
          task_kind: task.kind,
          pass,
          mode,
          wall_ms: wall,
          observation,
        });
        results.push({ task: task.id, variant, pass, wall_ms: wall, mode, ...observation });
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  }
  return { mode, model: mode === 'model' ? (process.env.AGENT_HARNESS_EVAL_MODEL || DEFAULT_MODEL) : null, results };
}

function usage() {
  return `usage: agent-harness eval [--suite directory] [--run-model] [--task id] [--log path]
Default mode checks reference solutions locally without a model. Use --suite for a trusted directory containing tasks/ and fixtures/.
--run-model needs AGENT_HARNESS_EVAL_CMD. Default model is ${DEFAULT_MODEL}.
For skill tasks write {"skill":"<observed name>"} to AGENT_HARNESS_EVAL_RESULT.
One model session per task per variant. The shipped suite is 10 tasks x 2 variants.
Results append to the same KPI log as the hooks.
`;
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try {
    const argv = process.argv.slice(2);
    let mode = 'checker';
    let task = null;
    let suiteDir;
    let log = process.env.AGENT_HARNESS_KPI_LOG || path.join(os.homedir(), '.agent-harness', 'kpi', 'events.jsonl');
    for (let i = 0; i < argv.length; i += 1) {
      const arg = argv[i];
      if (['--task', '--log', '--suite'].includes(arg) && (!argv[i + 1] || argv[i + 1].startsWith('--'))) {
        throw new Error('missing value for ' + arg);
      }
      if (arg === '--run-model') mode = 'model';
      else if (arg === '--suite') suiteDir = argv[++i];
      else if (arg === '--task') task = argv[++i];
      else if (arg === '--log') log = argv[++i];
      else if (arg === '--help' || arg === '-h') {
        process.stdout.write(usage());
        process.exit(0);
      } else throw new Error(`unknown argument ${arg}`);
    }
    const summary = runEval({ mode, task, log, suite: suiteDir });
    if (mode === 'model' && summary.results.some(item => !item.config_reported)) {
      process.stderr.write('Incomplete adapter evidence for model, variant or config_sha256. Do not compare variants.\n');
    }
    const passed = summary.results.filter((item) => item.pass).length;
    process.stdout.write(`eval ${summary.mode}: ${passed}/${summary.results.length} passed\n`);
    for (const item of summary.results) {
      process.stdout.write(`${item.pass ? 'pass' : 'fail'}  ${item.variant}  ${item.task}  ${item.wall_ms}ms\n`);
    }
    process.exitCode = passed === summary.results.length ? 0 : 1;
  } catch (error) {
    process.stderr.write(`${error.message}\n${usage()}`);
    process.exitCode = 2;
  }
}
