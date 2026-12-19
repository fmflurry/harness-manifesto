import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const event = JSON.parse(fs.readFileSync(0, 'utf8'));
const input = event.tool_input ?? {};
const session = event.session_id;
const tool = (event.tool_name ?? '').toLowerCase();
const cache = new Map();
const env = { ...process.env };
for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[key];

function absolute(dir, file) {
  if (typeof file !== 'string' || !file) throw Error('Missing target');
  file = file.replace(/^\$(?:HOME|\{HOME\})(?=\/)/, () => os.homedir());
  if (file.startsWith('~/')) file = path.join(os.homedir(), file.slice(2));
  if (process.platform === 'win32') file = file.replace(/^\/([a-z])\//i, '$1:/');
  if (file.split(path.sep).includes('..')) {
    const { root } = path.parse(file);
    let at = root || dir;
    for (const part of file.slice(root.length).split(path.sep)) {
      at = path.resolve(at, part);
      if (fs.existsSync(at)) at = fs.realpathSync(at);
    }
    return at;
  }
  return path.resolve(dir, file);
}

const cwd = absolute(process.cwd(), event.cwd || process.cwd());

function primary(target) {
  let dir = target;
  for (;;) {
    try {
      if (!fs.statSync(dir).isDirectory()) dir = path.dirname(fs.realpathSync(dir));
      break;
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      if (fs.lstatSync(dir, { throwIfNoEntry:false })?.isSymbolicLink()) throw Error('Dangling link');
      if (dir === path.dirname(dir)) throw error;
      dir = path.dirname(dir);
    }
  }
  dir = fs.realpathSync(dir);
  if (!cache.has(dir)) {
    const git = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', '--show-toplevel'],
      { cwd: dir, env: { ...env, LC_ALL:'C' }, encoding:'utf8', timeout:3000 });
    if (git.status !== 0 && !git.stderr?.startsWith('fatal: not a git repository')) throw Error('Cannot inspect checkout');
    const [local, common, root] = git.stdout.trimEnd().split(/\r?\n/);
    cache.set(dir, git.status === 0 && fs.realpathSync(local) === fs.realpathSync(common) ? fs.realpathSync(root) : null);
  }
  return cache.get(dir);
}

const grant = session && path.join(os.homedir(), '.agent-harness', 'main-edit',
  createHash('sha256').update(session).digest('hex'));

function updateGrant() {
  if (!grant) return;
  fs.rmSync(grant, { force:true });
  if (event.hook_event_name !== 'UserPromptSubmit' || !/^\[allow-main-edit\](?:\r?\n|$)/.test(event.prompt)) return;
  const root = primary(cwd);
  if (!root) return;
  fs.mkdirSync(path.dirname(grant), { recursive:true, mode:0o700 });
  fs.writeFileSync(grant, root, { flag:'wx', mode:0o600 });
}

function protectedTarget(target) {
  if (grant && target === grant) return true;
  const root = primary(target);
  if (!root) return false;
  const marker = grant && fs.lstatSync(grant, { throwIfNoEntry:false });
  return !marker || !marker.isFile() || Date.now() - marker.mtimeMs > 4 * 3600000 || fs.readFileSync(grant, 'utf8') !== root;
}

function allowedInPrimary(cmd, args) {
  const [verb, sub] = args;
  if (cmd === 'git') {
    if (args.some(a => /^--(output|exec-path|ext-diff|config-env)(=|$)/.test(a))) return false;
    if (verb === 'worktree') return ['add','list'].includes(sub);
    if (verb === 'branch') return !sub || ['--show-current','--list','-a','-r','-v','-vv'].includes(sub);
    return /^(status|diff|log|show|rev-parse|ls-files|ls-tree|ls-remote|grep|blame|cat-file|rev-list|for-each-ref|merge-base|fetch)$/.test(verb);
  }
  if (cmd === 'agent-harness') return /^(ship-init|ship-merge|goal|autonomy|teardown-merged-worktree|worktree-rm|verification-policy|notify|kpi|pr-provenance)$/.test(verb);
  if (cmd === 'gh') return /^(pr|repo|run|issue)$/.test(verb) && /^(list|view|checks|diff|status)$/.test(sub);
  if (cmd === 'find') return !args.some(a => /^-(delete|exec|ok|fprint|fls)/.test(a));
  if (cmd === 'rg') return !args.some(a => a.startsWith('--pre'));
  if (cmd === 'sed') return verb === '-n' && /^\d+(,\d+)?p$/.test(sub) && args.length <= 3;
  return /^(pwd|ls|cat|head|tail|wc|stat|grep|egrep|fgrep|echo|printf|true|false|which|whoami|date|uname|cut|tr|basename|dirname|realpath|readlink|du|df|file|shasum|test|\[)$/.test(cmd);
}

function explicitTarget(where, word) {
  const file = word.replace(/^(?:--?)?[\w-]+=/, '');
  if (!file) return false;
  if ((/[\/\\]/.test(file) || fs.existsSync(path.resolve(where, file))) && protectedTarget(absolute(where, file))) return true;
  for (const [, value] of word.matchAll(/['"]((?:\/|~\/|\.\.\/|\$HOME\/)[^'"\n]+)['"]/g)) {
    if (protectedTarget(absolute(where, value))) return true;
  }
  return false;
}

function shell(command) {
  if (typeof command !== 'string' || !command.trim()) return true;
  let dir = absolute(cwd, input.workdir || input.working_directory || input.cwd || input.Cwd || cwd);
  const tokens = command.match(/(?:[^\s"';&|<>\\]|\\.|"[^"]*"|'[^']*')+|&&|\|\||>>|[;&|<>\n]|\S/g) ?? [];
  let words = [];
  let output = false;
  for (const token of [...tokens, '\n']) {
    if (output) {
      if (token !== '/dev/null') {
        const file = token.replace(/^(['"])(.*)\1$/, '$2');
        if (/\$\(|`/.test(file) || protectedTarget(absolute(dir, file))) return true;
      }
      output = false;
      continue;
    }
    if (token === '>' || token === '>>') {
      output = true;
      continue;
    }
    if (!/^(?:&&|\|\||[;&|\n])$/.test(token)) {
      words.push(token.replace(/'([^']*)'|"([^"]*)"|\\(.)/g, (_, a, b, c) => a ?? b ?? c));
      continue;
    }
    const args = words;
    words = [];
    if (!args.length) continue;
    const cmd = path.basename(args.shift());
    if (cmd === 'cd') {
      if (args.length !== 1 || token !== '&&' || /[$`]/.test(args[0])) return true;
      dir = absolute(dir, args[0]);
      continue;
    }
    let where = dir;
    while (cmd === 'git' && args.length) {
      if (['--no-optional-locks','--no-pager'].includes(args[0])) {
        args.shift();
        continue;
      }
      if (!args[0].startsWith('-C')) break;
      where = absolute(where, args.shift().slice(2) || args.shift());
    }
    const dynamic = /\$\(|`|[<>]/.test(args.join(' '));
    if (!dynamic && allowedInPrimary(cmd, args)) continue;
    if (protectedTarget(where) || args.some(word => explicitTarget(where, word))) return true;
  }
  return false;
}

function block() {
  if (/^(bash|shell|exec_command|run_command)$/.test(tool)) return shell(input.command ?? input.cmd);
  if (/^(apply_patch|patch)$/.test(tool)) {
    const patch = typeof input === 'string' ? input : input.patchText ?? input.input ?? input.patch ?? input.command;
    const files = [...String(patch).matchAll(/^\s*\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)];
    return !files.length || files.some(([, file]) => protectedTarget(absolute(cwd, file.trim())));
  }
  if (/^(write|edit|multiedit|notebookedit|delete|delete_file|write_file|edit_file|strreplace|str_replace|create_file|multi_replace_file_content)$/.test(tool)) {
    const file = input.file_path ?? input.filePath ?? input.path ?? input.notebook_path ?? input.target_file ?? input.TargetFile;
    return protectedTarget(absolute(cwd, file));
  }
  return false;
}

if (['UserPromptSubmit','Stop','SessionEnd','SessionStart'].includes(event.hook_event_name)) {
  updateGrant();
} else if (event.hook_event_name === 'PreToolUse') {
  try {
    if (!block()) process.exit(0);
  } catch {
    // A failed lookup cannot establish isolation.
  }
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName:'PreToolUse', permissionDecision:'deny',
    permissionDecisionReason:'Use a dedicated linked worktree before editing. Inspect with git worktree list, create one with git worktree add or agent-harness ship-init, and run writes there. Only the user may authorize primary checkout edits.' } }));
}
