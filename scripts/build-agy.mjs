#!/usr/bin/env node
// Builds an Antigravity plugin tree (~/.gemini/config/plugins/fmflurry-harness or .agents/plugins/fmflurry-harness)
// from the Cursor plugin build.
// Usage: node scripts/build-agy.mjs --out DIR [--variant monolith|conductor]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sanitize, splitFrontmatter, unquote } from './cursor-plugin/lib.mjs';
import { normalizeVariant } from './cursor-plugin/variant.mjs';

const repoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const CURSOR_ONLY_SKILLS = new Set(['setup-harness']);
const READONLY_TOOLS = ['read_file', 'run_command', 'search_web', 'send_message'];
const AGY_HOOK_SCRIPTS = [
  'worktree-guard.sh',
  'pre-tool-use.sh',
  'rtk-rewrite.sh',
  'prefer-code-memory.sh',
  'tool-budget.sh',
  'autonomy-ask-guard.sh',
  'autonomy-git-guard.sh',
  'pr-visual-report.sh',
  'cache-invalidation.sh',
  'stop.sh',
  'ship-stop-gate.sh',
  'kpi-emit.sh',
  'autonomy-context.sh',
];
const AGY_HELPER_SCRIPTS = [
  'goal-state.sh',
  'codememory-mode.sh',
  'memory-lint.sh',
  'cop-review-gate.sh',
];
const RULE_BYTE_LIMIT = 24000;

function parseArgs(argv) {
  const args = { variant: process.env.HARNESS_VARIANT ?? '', out: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const [flag, inline] = argv[i].split(/=(.*)/s, 2);
    const value = inline ?? argv[++i];
    if (value === undefined) throw new Error(`${flag} needs a value`);
    if (flag === '--variant') args.variant = value;
    else if (flag === '--out') args.out = path.resolve(value);
    else throw new Error(`unknown argument: ${flag}`);
  }
  if (!args.out) throw new Error('--out is required');
  args.variant = normalizeVariant(args.variant) || 'monolith';
  return args;
}

const read = (p) => fs.readFileSync(p, 'utf8');

function write(out, rel, content, mode) {
  const p = path.join(out, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  if (mode) fs.chmodSync(p, mode);
}

export function agyManifest(config, variant) {
  const description = variant === 'conductor'
    ? 'Conductor routing harness for Antigravity bundling specialist subagents, skills, rules, lifecycle hooks, and MCP servers.'
    : 'Monolith harness for Antigravity. The primary agent writes, skills load on demand, and review subagents stay isolated.';
  return {
    $schema: 'https://antigravity.google/schemas/v1/plugin.json',
    name: config.name,
    displayName: config.displayName,
    description,
    version: config.version,
    logo: 'assets/logo.png',
    suggestedPrompts: [
      'Plan this change with /plan before editing code',
      'Review this branch with /cop-review master',
      'Verify the build and tests with /verify',
    ],
    author: { name: 'fmflurry' },
    homepage: 'https://github.com/fmflurry/harness-manifesto',
    repository: 'https://github.com/fmflurry/harness-manifesto',
    license: 'MIT',
    keywords: config.keywords,
  };
}

export function agyAgentBody(body) {
  return body
    .replace(/Your tier is `[^`]+`\. This file sets `tier:` and no `model:`; the (?:conductor|primary agent) passes the Cursor model on Task\.\s*/g, '')
    .replace(/\n+$/, '\n');
}

export function agyAgent({ name, description, readonly }, body) {
  const lines = [
    '---',
    `name: ${name}`,
    `description: ${JSON.stringify(description)}`,
    'model: inherit',
    'mainAgent: false',
    'subagent: true',
    'commandExecutionPolicy: sandbox',
    'inheritMcp: true',
    'inheritCustomizations: true',
  ];
  if (readonly) {
    lines.push('tools:');
    for (const tool of READONLY_TOOLS) lines.push(`  - ${tool}`);
  }
  lines.push('---', '');
  return `${lines.join('\n')}${agyAgentBody(body).trim()}\n`;
}

export function agyRuleBody(body, file) {
  let out = body
    .replace(/^On Cursor, [^\n]*\n\n?/m, '')
    .replace(/^## Models\n[\s\S]*$/m, '');
  if (file === 'conductor.mdc') {
    out = out.replace(
      /^> Cursor cannot block [^\n]*/m,
      '> Antigravity cannot block the primary agent from writing; routing is by instruction, not enforcement. Delegate with `invoke_subagent` (set `TypeName` to the specialist name); ask the user directly when a load-bearing fact is missing.',
    );
  } else if (file === 'monolith.mdc') {
    const note = '> Antigravity notes: spawn subagents via `invoke_subagent` (`TypeName` = agent name). Skills load on demand or via `/<name>`.';
    if (/^#\s+[^\n]+\n/m.test(out)) {
      out = out.replace(/^(#\s+[^\n]+\n)/m, `$1\n${note}\n`);
    } else {
      out = `${note}\n\n${out}`;
    }
  }
  return out.replace(/\n+$/, '\n');
}

export function agyRule(file, text) {
  const { fm, body } = splitFrontmatter(text);
  const globs = unquote(fm.globs);
  const alwaysApply = fm.alwaysApply === 'true';
  const trigger = alwaysApply ? 'always_on' : (globs ? 'glob' : 'model_decision');
  const description = unquote(fm.description) || file.replace(/\.mdc$/, '');
  const fmLines = [
    '---',
    `trigger: ${trigger}`,
    `description: ${JSON.stringify(description)}`,
  ];
  if (trigger === 'glob') fmLines.push(`globs: ${JSON.stringify(globs)}`);
  fmLines.push('---', '');
  const rendered = `${fmLines.join('\n')}${agyRuleBody(body, file).trim()}\n`;
  const bytes = Buffer.byteLength(rendered, 'utf8');
  if (bytes > RULE_BYTE_LIMIT) {
    throw new Error(`rule ${file} exceeds ${RULE_BYTE_LIMIT} bytes (${bytes})`);
  }
  return rendered;
}

export function agyCommandSkill(name, text, agents) {
  const { fm, body } = splitFrontmatter(text);
  const rawDescription = unquote(fm.description) || `/${name} command`;
  const description = rawDescription.length > 1024 ? `${rawDescription.slice(0, 1021)}...` : rawDescription;
  const agent = unquote(fm.agent);
  const delegate = agent && agents.has(agent)
    ? `Run this through \`invoke_subagent\` with \`TypeName: "${agent}"\`.\n\n`
    : '';
  return [
    '---',
    `name: ${name}`,
    `description: ${JSON.stringify(description)}`,
    'disable-model-invocation: true',
    '---',
    '',
    `\`$ARGUMENTS\` below is the text the user typed after \`/${name}\`.`,
    '',
    `${delegate}${body.trim()}`,
    '',
  ].join('\n');
}

const PORTABLE_STATE = '${TMPDIR:-/tmp}/fmflurry-harness';

export function portableAgyHookScript(text) {
  return text
    .replaceAll('$HOME/.claude/state/notify', '$HOME/.fmflurry-harness/state/notify')
    .replaceAll('$HOME/.claude/session-env', `${PORTABLE_STATE}/session-env`)
    .replace(/\\~\/\.claude\/scripts\/agent-harness\/([a-z-]+\.sh|\$[A-Z_]+\.sh)/g, '"${PLUGIN_ROOT:-/nonexistent}/scripts/agent-harness/$1"')
    .replaceAll('$HOME/.claude/scripts/agent-harness', '${PLUGIN_ROOT:-/nonexistent}/scripts/agent-harness')
    .replaceAll('"$HOME/.claude/scripts" "$HOME/.config/opencode/scripts" ', '');
}

function adapterCmd(script, event) {
  return {
    type: 'command',
    command: `bash ./scripts/hooks/agy-adapter.sh ./scripts/hooks/${script} ${event}`,
  };
}

export function agyHooksJson() {
  return {
    'fmflurry-harness': {
      SessionStart: [
        adapterCmd('autonomy-context.sh', 'SessionStart'),
        adapterCmd('kpi-emit.sh', 'SessionStart'),
      ],
      PreToolUse: [
        {
          matcher: '*',
          hooks: [adapterCmd('worktree-guard.sh', 'PreToolUse'), adapterCmd('pre-tool-use.sh', 'PreToolUse')],
        },
        {
          matcher: 'run_command',
          hooks: [
            adapterCmd('rtk-rewrite.sh', 'PreToolUse'),
            adapterCmd('prefer-code-memory.sh', 'PreToolUse'),
            adapterCmd('autonomy-git-guard.sh', 'PreToolUse'),
            adapterCmd('pr-visual-report.sh', 'PreToolUse'),
          ],
        },
        {
          matcher: 'run_command|write_file|edit_file|write_to_file|replace_file_content',
          hooks: [
            adapterCmd('tool-budget.sh', 'PreToolUse'),
            adapterCmd('cache-invalidation.sh', 'PreToolUse'),
          ],
        },
        {
          matcher: 'ask_question',
          hooks: [adapterCmd('autonomy-ask-guard.sh', 'PreToolUse')],
        },
      ],
      PostToolUse: [
        {
          matcher: '*',
          hooks: [adapterCmd('kpi-emit.sh', 'PostToolUse')],
        },
      ],
      Stop: [
        adapterCmd('stop.sh', 'Stop'),
        adapterCmd('cache-invalidation.sh', 'Stop'),
        adapterCmd('ship-stop-gate.sh', 'Stop'),
      ],
    },
  };
}

function agyReadme({ variant, config, counts }) {
  return [
    `# ${config.displayName} (${variant})`,
    '',
    `Built for Google Antigravity (\`agy\`) v${config.version} from \`fmflurry/harness-manifesto\`.`,
    '',
    '- **Variant:** `' + variant + '`',
    `- **Skills:** ${counts.skills}`,
    `- **Agents:** ${counts.agents}`,
    `- **Rules:** ${counts.rules}`,
    `- **Lifecycle hooks:** ${counts.hooks} scripts in \`hooks.json\` via \`scripts/hooks/agy-adapter.sh\``,
    `- **MCP servers:** ${counts.mcp} in \`mcp_config.json\``,
    '',
    'Reinstall or switch variants with `./install-agy.sh` from the repository checkout.',
    '',
  ].join('\n');
}

function build({ variant, out }) {
  const config = JSON.parse(read(path.join(repoDir, 'scripts/cursor-plugin/config.json')));
  const repoName = (config.repository ?? '').split('/').pop().replace(/\.git$/, '') || path.basename(repoDir);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-build-'));
  const src = path.join(tmp, 'cursor');
  try {
    execFileSync(
      process.execPath,
      [path.join(repoDir, 'scripts/build-cursor-plugin.mjs'), '--variant', variant, '--out', src],
      { stdio: 'ignore' },
    );
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });

    write(out, 'plugin.json', `${JSON.stringify(agyManifest(config, variant), null, 2)}\n`);
    fs.mkdirSync(path.join(out, 'assets'), { recursive: true });
    fs.copyFileSync(path.join(src, 'assets/logo.png'), path.join(out, 'assets/logo.png'));

    const skills = fs.readdirSync(path.join(src, 'skills'), { withFileTypes: true })
      .filter((e) => e.isDirectory() && !CURSOR_ONLY_SKILLS.has(e.name))
      .map((e) => e.name)
      .sort();
    for (const name of skills) {
      if (!SKILL_NAME.test(name)) throw new Error(`skill name not valid for Antigravity: ${name}`);
      fs.cpSync(path.join(src, 'skills', name), path.join(out, 'skills', name), { recursive: true });
    }

    const agents = [];
    for (const file of fs.readdirSync(path.join(src, 'agents')).filter((f) => f.endsWith('.md')).sort()) {
      const { fm, body } = splitFrontmatter(read(path.join(src, 'agents', file)));
      const name = unquote(fm.name) || file.slice(0, -3);
      if (!SKILL_NAME.test(name)) throw new Error(`agent name not valid for Antigravity: ${name}`);
      write(out, `agents/${name}.md`, agyAgent({
        name,
        description: unquote(fm.description),
        readonly: fm.readonly === 'true',
      }, body));
      agents.push(name);
    }

    const skillSet = new Set(skills);
    const commandSkills = [];
    for (const file of fs.readdirSync(path.join(src, 'commands')).filter((f) => f.endsWith('.md')).sort()) {
      const name = file.slice(0, -3);
      if (skillSet.has(name)) continue;
      if (!SKILL_NAME.test(name)) throw new Error(`command name not valid for Antigravity: ${name}`);
      write(out, `skills/${name}/SKILL.md`, agyCommandSkill(name, read(path.join(src, 'commands', file)), new Set(agents)));
      commandSkills.push(name);
    }

    const rules = [];
    for (const file of fs.readdirSync(path.join(src, 'rules')).filter((f) => f.endsWith('.mdc')).sort()) {
      const outName = file.replace(/\.mdc$/, '.md');
      write(out, `rules/${outName}`, agyRule(file, read(path.join(src, 'rules', file))));
      rules.push(outName);
    }

    const mcp = JSON.parse(read(path.join(src, 'mcp.json')));
    write(out, 'mcp_config.json', `${JSON.stringify(mcp, null, 2)}\n`);

    const hooks = agyHooksJson();
    write(out, 'hooks.json', `${JSON.stringify(hooks, null, 2)}\n`);
    write(out, 'scripts/hooks/worktree-guard.mjs', read(path.join(repoDir, '.claude/hooks/worktree-guard.mjs')));
    write(out, 'scripts/hooks/kpi-usage.mjs', read(path.join(repoDir, '.claude/hooks/kpi-usage.mjs')));
    write(out, 'scripts/hooks/agy-adapter.sh', read(path.join(repoDir, 'scripts/agy/agy-adapter.sh')), 0o755);
    for (const script of [...AGY_HOOK_SCRIPTS, ...AGY_HELPER_SCRIPTS]) {
      write(out, `scripts/hooks/${script}`, portableAgyHookScript(read(path.join(repoDir, '.claude/hooks', script))), 0o755);
    }
    write(out, 'scripts/agent-harness/pr-provenance.mjs', read(path.join(repoDir, 'scripts/agent-harness/pr-provenance.mjs')));

    const TEXT_EXT = new Set(['.md', '.json', '.txt', '.yaml', '.yml']);
    (function scrub(dir) {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) scrub(p);
        else if (e.isFile() && TEXT_EXT.has(path.extname(e.name))) {
          const text = read(p);
          const clean = sanitize(text, repoDir, repoName);
          if (clean !== text) fs.writeFileSync(p, clean);
        }
      }
    })(out);

    const allSkills = [...skills, ...commandSkills].sort();
    const mcpNames = Object.keys(mcp.mcpServers ?? {});
    const counts = {
      skills: allSkills.length,
      agents: agents.length,
      rules: rules.length,
      hooks: AGY_HOOK_SCRIPTS.length,
      mcp: mcpNames.length,
    };
    write(out, 'README.md', agyReadme({ variant, config, counts }));
    write(out, '.harness-variant', `${variant}\n`);
    write(out, '.harness-manifest.json', `${JSON.stringify({
      variant,
      version: config.version,
      agents,
      skills: allSkills,
      rules,
      hooks: AGY_HOOK_SCRIPTS,
      mcp: mcpNames,
    }, null, 2)}\n`);

    console.log(`variant=${variant} skills=${counts.skills} agents=${counts.agents} rules=${counts.rules} hooks=${counts.hooks} mcp=${counts.mcp}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    build(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(error.message);
    process.exit(error.code === 'VARIANT' ? 2 : 1);
  }
}
