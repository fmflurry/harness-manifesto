#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseBuildArgs, resolveBuildVariant } from './cursor-plugin/variant.mjs';
import { readSkills } from './agent-harness/eval-run.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { name, version } = JSON.parse(fs.readFileSync(path.join(repo, 'scripts/cursor-plugin/config.json')));
export const marketplace = 'harness-manifesto';
export const selector = name + '@' + marketplace;
const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, (typeof value === 'string' ? value : JSON.stringify(value, null, 2)) + '\n');
};

const entries = {
  harness: ['Find a Harness Manifesto playbook, command or specialist by task.', 'index.md'],
  plan: ['Plan a change, identify risks and choose tests before implementing.', 'commands/plan.md'],
  verify: ['Verify a change using targeted checks and the repository verification policy.', 'skills/verification-gate/SKILL.md'],
  'fix-ci': ['Diagnose a failing CI job and verify the smallest fix.', 'skills/fix-ci/SKILL.md'],
  'cop-review': ['Review a full branch diff before opening a PR and record the verdict.', 'commands/cop-review.md'],
  pr: ['Prepare a pull request with a review, visual report and local metrics.', 'skills/git-workflow/SKILL.md'],
  ship: ['Deliver an explicitly requested goal through implementation, PR, CI and merge.', 'skills/ship/SKILL.md'],
  autonomous: ['Manage goal-bound autonomy and the shared user default.', 'codex-autonomy.md'],
  'interfectio-commentarum': ['Review comments automatically during implementation or clean up an explicit scope.', 'codex-comments.md'],
  'eval-create': ['Draft human-reviewed evaluations from decisions, skills, diffs or mistakes.', 'skills/eval-create/SKILL.md'],
  eval: ['Check harness fixtures offline or inspect an explicit model evaluation.', 'codex-eval.md'],
  'show-me': ['Explain a workflow or architecture using an offline HTML visual.', 'skills/show-me/SKILL.md'],
};

function buildLibrary(root, variant) {
  // Reuse the sanitized, variant-specific playbooks. Only the small entry list is indexed by Codex.
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-library-'));
  const library = path.join(root, 'library');
  try {
    const source = path.join(temp, 'source');
    execFileSync(process.execPath, [path.join(repo, 'scripts/build-cursor-plugin.mjs'), '--variant', variant, '--out', source]);
    for (const dir of ['skills', 'agents', 'commands', 'rules']) {
      fs.cpSync(path.join(source, dir), path.join(library, dir), { recursive: true,
        filter: file => path.basename(file) !== 'setup-harness' });
    }
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  const rubric = 'prompts/agents/haruspex-commentorum.txt';
  fs.mkdirSync(path.join(library, 'prompts/agents'), { recursive: true });
  fs.copyFileSync(path.join(repo, rubric), path.join(library, rubric));
  fs.copyFileSync(path.join(repo, 'scripts/codex/interfectio-commentarum.md'), path.join(library, 'codex-comments.md'));
  fs.appendFileSync(path.join(library, 'skills/interfectio-commentarum/SKILL.md'),
    '\nOn Codex apply the [bundled Haruspex rubric](../../' + rubric + ') inline. Ignore persona dialogue and role dispatch.\n');
  const skills = readSkills(path.join(library, 'skills'));
  write(path.join(root, 'evals/skills.json'), skills);
  const files = fs.readdirSync(library, { recursive: true }).filter(file => /(?:SKILL\.md|\.mdc|\.md)$/.test(file)).sort();
  write(path.join(library, 'index.md'), '# ' + variant + ' playbooks\n\nRead only the file matching the task. Roles describe responsibilities.\n\n' +
    files.map(file => '- ' + file).join('\n'));
  write(path.join(library, 'codex-autonomy.md'), [
    'Use the bundled CLI. Start with autonomy status. Never infer consent from a ship or PR request.',
    'Use autonomy default status to inspect the shared preference. Run autonomy default on or off only at the user’s explicit request.',
    'With trusted plugin hooks and a CODEX_THREAD_ID, ship-init and goal set apply that preference to new goals. Check autonomy status in the goal worktree.',
    'Use autonomy on only on explicit request for the active goal. Never recreate a goal to renew a grant.',
    'Use autonomy off to revoke. The grant expires in four hours. Missing identity or hooks means stay interactive.',
    'Keep Codex approvals and sandbox limits. Never change trust or permissions on behalf of this workflow.',
  ].join('\n'));
  write(path.join(library, 'codex-eval.md'), [
    'Run the bundled CLI with eval. Report checker and model results separately.',
    'Only use eval --run-model on explicit request with AGENT_HARNESS_EVAL_CMD and AGENT_HARNESS_EVAL_MODEL set.',
    'The adapter must load the requested variant into its isolated CODEX_HOME and report the effective model and configuration.',
  ].join('\n'));
  for (const [skill, [description, file]] of Object.entries(entries)) {
    if (!fs.existsSync(path.join(library, file))) throw Error('Missing playbook: ' + file);
    write(path.join(root, 'skills', skill, 'SKILL.md'), [
      '---', 'name: ' + skill, 'description: ' + JSON.stringify(description), '---', '',
      '# Harness Manifesto · ' + variant, '',
      'Resolve paths from this SKILL.md. Read [the playbook](../../library/' + file + ') on demand.',
      'Use ../../bin/agent-harness for every agent-harness invocation, keeping the project as the working directory.',
      'Map slash commands to ../../library/commands and skill references to ../../library/skills. Substitute the current request for $ARGUMENTS.',
      'Use Codex tools and repository guidance. Ignore Cursor-specific models, routing syntax, paths and tool names.',
      'Roles are checklists. Delegate only when permitted and explicitly requested. Respect the user’s autonomy preference for new goals. Never change it implicitly. Merge only as authorized by the user and the ship gates.',
    ].join('\n'));
  }
  fs.cpSync(path.join(library, 'skills/show-me/scripts'), path.join(root, 'skills/show-me/scripts'), { recursive: true });
}

export function buildCodex(dir, variant) {
  if (!['monolith', 'conductor'].includes(variant)) throw Error('Invalid variant');
  // A build never cleans an existing directory.
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.mkdirSync(dir);
  const root = path.join(dir, 'plugin');
  write(path.join(dir, '.agents/plugins/marketplace.json'), {
    name: marketplace, interface: { displayName: 'Harness Manifesto' },
    plugins: [{ name, source: { source: 'local', path: './plugin' },
      policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' }, category: 'Productivity' }],
  });
  write(path.join(root, 'plugin.json'), {
    name, version, description: 'Harness Manifesto for Codex · ' + variant,
    extensions: { 'com.openai': { hooks: './hooks/hooks.json', interface: { displayName: 'Harness Manifesto' } } },
  });
  write(path.join(root, '.harness-variant'), variant);
  write(path.join(root, 'guidance.md'), [
    'Harness Manifesto (' + variant + ').',
    'Inspect freely. Before any edit, including ordinary fixes outside ship, create or reuse a dedicated linked worktree. Run all writes there. Only an explicit user request starting with [allow-main-edit] on its own line permits edits in the primary checkout for this turn. Never grant this yourself.',
    variant === 'monolith' ? 'Implement directly and verify the result.' : 'Plan by specialist role. Delegate only if explicitly requested and allowed, otherwise use the role checklists inline.',
    'Use $fmflurry-harness:interfectio-commentarum for comment review and explicit cleanup.',
    'When guidance, critical journeys or agent mistakes change, use $fmflurry-harness:eval-create to check coverage and draft missing cases for human review.',
    'Use $fmflurry-harness:harness to find playbooks. Follow project guidance. Stay interactive unless this thread has an active grant.',
  ].join(' '));
  const hooks = {};
  for (const event of ['SessionStart','UserPromptSubmit','PreToolUse','PostToolUse','SubagentStop','Stop','SessionEnd']) {
    hooks[event] = [{ hooks: [{ type: 'command', command: 'node "$PLUGIN_ROOT/hooks/adapter.mjs"', timeout: 30 }] }];
  }
  write(path.join(root, 'hooks/hooks.json'), { hooks });
  fs.copyFileSync(path.join(repo, 'scripts/codex/adapter.mjs'), path.join(root, 'hooks/adapter.mjs'));
  fs.copyFileSync(path.join(repo, '.claude/hooks/worktree-guard.mjs'), path.join(root, 'hooks/worktree-guard.mjs'));
  fs.copyFileSync(path.join(repo, '.claude/hooks/kpi-usage.mjs'), path.join(root, 'hooks/kpi-usage.mjs'));
  for (const hook of ['worktree-guard', 'autonomy-context', 'autonomy-git-guard', 'goal-state', 'pr-visual-report',
    'cop-review-gate', 'memory-lint', 'ship-stop-gate', 'kpi-emit']) {
    fs.copyFileSync(path.join(repo, '.claude/hooks', hook + '.sh'), path.join(root, 'hooks', hook + '.sh'));
  }
  const cli = path.join(root, 'scripts/agent-harness');
  fs.mkdirSync(cli, { recursive: true });
  for (const file of fs.readdirSync(path.join(repo, 'scripts/agent-harness'))) {
    if (/\.(mjs|sh)$/.test(file)) fs.copyFileSync(path.join(repo, 'scripts/agent-harness', file), path.join(cli, file));
  }
  write(path.join(cli, '.installed'), 'NODE=' + process.execPath);
  fs.mkdirSync(path.join(root, 'bin'));
  fs.copyFileSync(path.join(repo, 'scripts/codex/agent-harness'), path.join(root, 'bin/agent-harness'));
  fs.chmodSync(path.join(root, 'bin/agent-harness'), 0o755);
  for (const dir of ['fixtures','tasks']) fs.cpSync(path.join(repo, 'evals', dir), path.join(root, 'evals', dir), { recursive: true });
  buildLibrary(root, variant);
  return root;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { out } = parseBuildArgs(process.argv.slice(2));
  if (!out) throw Error('Pass --out NEW_DIRECTORY');
  console.log(buildCodex(path.resolve(out), resolveBuildVariant()));
}
