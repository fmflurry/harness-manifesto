import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { buildCodex, marketplace, selector } from '../build-codex.mjs';
import { resolveBuildVariant } from '../cursor-plugin/variant.mjs';

const args = process.argv.slice(2);
const status = args.length === 1 && args[0] === '--status';
const remove = args.length === 1 && args[0] === '--uninstall';
const usage = 'install-codex.sh [--variant monolith|conductor] | --status | --uninstall';
const cli = (...params) => execFileSync('codex', ['plugin', ...params], { encoding: 'utf8' });
const json = (...params) => JSON.parse(cli(...params, '--json'));
const read = file => fs.readFileSync(file, 'utf8').trim();
const marker = '.managed-by-harness-manifesto';

function main() {
  if (args.length === 1 && ['-h', '--help'].includes(args[0])) return console.log(usage);
  if (!status && !remove && args.length && !(
    (args.length === 2 && args[0] === '--variant' && args[1].trim()) ||
    (args.length === 1 && /^--variant=.+/.test(args[0])))) throw Error(usage);
  const home = path.resolve(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'));
  fs.mkdirSync(home, { recursive: true });
  process.env.CODEX_HOME = home;
  const dir = path.join(fs.realpathSync(home), marketplace);
  const owned = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (owned && (!owned.isDirectory() || !fs.existsSync(path.join(dir, marker)) ||
    read(path.join(dir, marker)) !== selector)) throw Error('Refusing to replace unmanaged directory ' + dir);
  // Run outside the project so repository-scoped marketplaces cannot shadow this installation.
  process.chdir(home);
  const market = json('marketplace', 'list').marketplaces.find(m => m.name === marketplace);
  if (market && (!owned || path.resolve(market.root) !== dir || market.marketplaceSource?.sourceType !== 'local')) {
    throw Error('Another marketplace already owns ' + marketplace);
  }
  const installed = () => json('list', '--marketplace', marketplace).installed.find(p => p.pluginId === selector);
  const current = market && installed();
  if (status) {
    if (!current) return console.log('Codex harness not installed');
    console.log(selector, current.enabled ? 'enabled' : 'disabled', read(path.join(dir, 'plugin/.harness-variant')),
      JSON.parse(read(path.join(dir, 'plugin/plugin.json'))).version);
    return;
  }
  if (remove) {
    if (current) cli('remove', selector);
    if (market) cli('marketplace', 'remove', marketplace);
    if (owned) fs.rmSync(dir, { recursive: true });
    return console.log('Codex harness uninstalled');
  }
  const variant = resolveBuildVariant(args);
  for (const [file, params] of [['jq', ['--version']], ['git', ['--version']], ['/bin/bash', ['--version']]]) {
    execFileSync(file, params);
  }
  const stage = fs.mkdtempSync(path.join(home, '.harness-stage-'));
  const next = path.join(stage, 'next');
  const previous = path.join(stage, 'previous');
  let complete = false;
  try {
    buildCodex(next, variant);
    fs.writeFileSync(path.join(next, marker), selector + '\n');
    if (owned) fs.renameSync(dir, previous);
    try {
      fs.renameSync(next, dir);
      if (!market) cli('marketplace', 'add', dir);
      const result = json('add', selector);
      if (!installed()?.enabled || read(path.join(result.installedPath, '.harness-variant')) !== variant) {
        throw Error('Codex did not enable the requested variant');
      }
      console.log('Installed', selector, variant, 'at', result.installedPath);
      console.log('Open a new thread. Review the plugin hooks in Settings > Hooks or /hooks before use.');
      complete = true;
    } catch (error) {
      try {
        const registered = json('marketplace', 'list').marketplaces.some(m => m.name === marketplace && m.root === dir);
        if (registered && !current && installed()) cli('remove', selector);
        if (registered && !market) cli('marketplace', 'remove', marketplace);
      } finally {
        if (!fs.existsSync(next)) fs.renameSync(dir, next);
        if (owned) fs.renameSync(previous, dir);
      }
      if (current?.enabled) cli('add', selector);
      throw error;
    }
  } finally {
    if (complete || !fs.existsSync(previous)) {
      fs.rmSync(stage, { recursive: true, force: true });
    } else console.error('Previous marketplace preserved at', previous);
  }
}
try { main(); } catch (error) { console.error('install-codex:', error.message); process.exitCode = 1; }
