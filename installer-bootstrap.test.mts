/**
 * Regression checks for the remote bootstrap + installer contract.
 *
 * Run with:
 *   node --test --experimental-strip-types installer-bootstrap.test.mts
 */

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseJsonc } from "./scripts/cursor-plugin/lib.mjs";

const repoRoot = dirname(fileURLToPath(import.meta.url));

function claudeSettingsModel(file: string): unknown {
  return (JSON.parse(readFileSync(file, "utf8")) as { model?: unknown }).model;
}

test("Claude settings template defaults the main agent to the opus alias", () => {
  assert.equal(claudeSettingsModel(join(repoRoot, ".claude/settings.json")), "opus");
});
const bootstrapPath = join(repoRoot, "bootstrap.sh");
const powerShellBootstrapPath = join(repoRoot, "bootstrap.ps1");
const installerPath = join(repoRoot, "install.sh");
const retiredInstallableLearningPaths = [
  "commands/evolve.md",
  "pending/skills/.gitkeep",
  "commands/learn-approve.md",
  "commands/learn-pending.md",
  "commands/learn-reject.md",
  "commands/learn-review.md",
  "plugins/learning-loop.ts",
] as const;
// Files the repo stopped shipping; a reinstall must move them out of OpenCode's discovery.
const retiredOpencodePaths = [
  "plugins/notification.ts",
  "plugins/notification-gate.ts",
  "plugins/lib/notification-gate.ts",
  "plugins/llm-metrics.ts",
  "plugins/llm-metrics-lib",
  "tui-plugins/llm-metrics.tsx",
  "scripts/llm-metrics-dashboard.ts",
  "LLM_METRICS.md",
  "plugins/autonomy.ts",
  "plugins/code-memory.ts",
  "plugins/commit-provenance.ts",
  "plugins/domain-rules.ts",
  "plugins/kpi.ts",
  "plugins/mistral-affinity.js",
  "plugins/secret-file-guard.ts",
  "plugins/tool-budget.ts",
  "plugins/ecc-hooks.ts",
  "plugins/kdco-primitives",
] as const;
const pwshAvailability = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", "exit 0"], {
  encoding: "utf8",
});
const pwshSkipReason = pwshAvailability.status === 0
  ? false
  : "pwsh is unavailable; executable PowerShell AST coverage requires PowerShell 7";

function readRepoFile(path: string): string {
  return readFileSync(join(repoRoot, path), "utf8");
}

function runPowerShellAstAssertions(assertions: string): ReturnType<typeof spawnSync> {
  const verifier = String.raw`
$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile(
    $env:SETTINGS_OPENCODE_BOOTSTRAP_UNDER_TEST,
    [ref]$tokens,
    [ref]$parseErrors
)
if ($parseErrors.Count -ne 0) {
    throw ('bootstrap.ps1 parse errors: ' + (($parseErrors | ForEach-Object Message) -join '; '))
}
${assertions}
`;

  return spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", verifier], {
    encoding: "utf8",
    env: {
      ...process.env,
      SETTINGS_OPENCODE_BOOTSTRAP_UNDER_TEST: powerShellBootstrapPath,
    },
  });
}

function writeFakeNpm(binDir: string): void {
  // The isolated installer PATH omits rsync when supplied by a user-level package manager.
  const rsync = spawnSync("bash", ["-c", "type -P rsync"], { encoding: "utf8" });
  if (rsync.status === 0 && !existsSync("/usr/bin/rsync")) symlinkSync(rsync.stdout.trim(), join(binDir, "rsync"));
  const fakeNpm = join(binDir, "npm");
  writeFileSync(
    fakeNpm,
    "#!/usr/bin/env bash\ncase \"${1:-}\" in\n  --version) printf '10.0.0\\n' ;;\n  ci|install) exit 0 ;;\n  *) exit 0 ;;\nesac\n",
  );
  chmodSync(fakeNpm, 0o755);
  for (const command of ["launchctl", "systemctl"]) {
    const executable = join(binDir, command);
    writeFileSync(executable, "#!/usr/bin/env bash\nexit 0\n");
    chmodSync(executable, 0o755);
  }
  const fakeNode = join(binDir, "node");
  writeFileSync(
    fakeNode,
    "#!/usr/bin/env bash\ncase \"$*\" in\n  *apply-monolith.mjs*) printf 'fake node refused apply-monolith\\n' >&2; exit 99 ;;\nesac\ncase \"${1:-}\" in\n  -p) printf '22.6.0\\n' ;;\n  --version) printf 'v22.6.0\\n' ;;\n  *) exit 0 ;;\nesac\n",
  );
  chmodSync(fakeNode, 0o755);
}

function runRemoteStyleInteractiveInstaller(
  input: string,
  cwd: string,
  env: Record<string, string | undefined>,
): ReturnType<typeof spawnSync> {
  const ptyDriver = String.raw`
import errno
import os
import pty
import select
import sys

replies = [line.encode() for line in sys.argv[1].splitlines()]
reply_markers = [
    b"Choose harness",
    b"Choose harness variant",
    b"Choose install scope",
    b"write the settings-opencode shell block",
    b"install the .claude mirror",
]
command = sys.argv[2:]

pid, fd = pty.fork()
if pid == 0:
    os.execvpe(command[0], command, os.environ)

status = None
sent = 0
seen = b""

def emit(data):
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()

while True:
    ready, _, _ = select.select([fd], [], [], 0.1)
    if ready:
        try:
            data = os.read(fd, 4096)
        except OSError as error:
            if error.errno == errno.EIO:
                break
            raise
        if not data:
            break
        emit(data)
        seen += data
        if sent < len(replies) and sent < len(reply_markers) and reply_markers[sent] in seen:
            os.write(fd, replies[sent] + b"\n")
            sent += 1
            seen = b""

    ended_pid, ended_status = os.waitpid(pid, os.WNOHANG)
    if ended_pid == pid:
        status = ended_status
        break

while True:
    try:
        data = os.read(fd, 4096)
    except OSError as error:
        if error.errno == errno.EIO:
            break
        raise
    if not data:
        break
    emit(data)

if status is None:
    _, status = os.waitpid(pid, 0)

if os.WIFEXITED(status):
    sys.exit(os.WEXITSTATUS(status))
if os.WIFSIGNALED(status):
    sys.exit(128 + os.WTERMSIG(status))
sys.exit(1)
`;

  return spawnSync(
    "python3",
    [
      "-c",
      ptyDriver,
      input,
      "bash",
      "-c",
      'exec bash "$1" </dev/tty',
      "remote-bootstrap",
      installerPath,
    ],
    {
      cwd,
      encoding: "utf8",
      env,
      timeout: 15_000,
    },
  );
}

function runInteractiveInstallerWithMarkers(
  args: string[],
  replies: string[],
  replyMarkers: string[],
  cwd: string,
  env: Record<string, string | undefined>,
): ReturnType<typeof spawnSync> {
  const ptyDriver = String.raw`
import errno
import json
import os
import pty
import select
import sys

replies = [line.encode() for line in json.loads(sys.argv[1])]
reply_markers = [marker.encode() for marker in json.loads(sys.argv[2])]
command = sys.argv[3:]

pid, fd = pty.fork()
if pid == 0:
    os.execvpe(command[0], command, os.environ)

status = None
sent = 0
seen = b""

def emit(data):
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()

while True:
    ready, _, _ = select.select([fd], [], [], 0.1)
    if ready:
        try:
            data = os.read(fd, 4096)
        except OSError as error:
            if error.errno == errno.EIO:
                break
            raise
        if not data:
            break
        emit(data)
        seen += data
        if sent < len(replies) and sent < len(reply_markers) and reply_markers[sent] in seen:
            os.write(fd, replies[sent] + b"\n")
            sent += 1
            seen = b""

    ended_pid, ended_status = os.waitpid(pid, os.WNOHANG)
    if ended_pid == pid:
        status = ended_status
        break

while True:
    try:
        data = os.read(fd, 4096)
    except OSError as error:
        if error.errno == errno.EIO:
            break
        raise
    if not data:
        break
    emit(data)

if status is None:
    _, status = os.waitpid(pid, 0)

if os.WIFEXITED(status):
    sys.exit(os.WEXITSTATUS(status))
if os.WIFSIGNALED(status):
    sys.exit(128 + os.WTERMSIG(status))
sys.exit(1)
`;

  return spawnSync(
    "python3",
    [
      "-c",
      ptyDriver,
      JSON.stringify(replies),
      JSON.stringify(replyMarkers),
      "bash",
      installerPath,
      ...args,
    ],
    {
      cwd,
      encoding: "utf8",
      env,
      timeout: 15_000,
    },
  );
}

test("remote bootstrap keeps install.sh interactive instead of forcing --yes", () => {
  const bootstrap = readRepoFile("bootstrap.sh");

  assert.doesNotMatch(
    bootstrap,
    /\[\s*!\s+-t\s+0\s*\][\s\S]{0,240}args\+?=\(\s*--yes\s*\)/,
    "curl | bash must not silently append --yes; install.sh must still prompt via the terminal",
  );
  assert.doesNotMatch(
    bootstrap,
    /install\.sh[^\n]*--yes/,
    "remote bootstrap must not hard-code the non-interactive default path",
  );
});

test("installer prompts for harness choice: ClaudeCode, OpenCode, or both", () => {
  const installer = readRepoFile("install.sh");
  const harnessPrompt = /(?:ask|read|select)[\s\S]{0,240}(?:harness|ClaudeCode|Claude Code|OpenCode)[\s\S]{0,360}(?:ClaudeCode|Claude Code)[\s\S]{0,360}OpenCode[\s\S]{0,360}\bboth\b|(?:ask|read|select)[\s\S]{0,240}(?:harness|ClaudeCode|Claude Code|OpenCode)[\s\S]{0,360}\bboth\b[\s\S]{0,360}(?:ClaudeCode|Claude Code)[\s\S]{0,360}OpenCode/i;

  assert.match(
    installer,
    harnessPrompt,
    "install.sh must present one interactive harness choice with ClaudeCode, OpenCode, and both options",
  );
});

test("installer prompts for install scope: global or local current directory", () => {
  const installer = readRepoFile("install.sh");
  const scopePrompt = /(?:ask|read|select)[\s\S]{0,240}(?:scope|install location|install target)[\s\S]{0,360}\bglobal\b[\s\S]{0,360}\blocal\b[\s\S]{0,360}(?:current directory|current working directory|cwd|INVOKE_DIR)|(?:ask|read|select)[\s\S]{0,240}(?:scope|install location|install target)[\s\S]{0,360}\blocal\b[\s\S]{0,360}(?:current directory|current working directory|cwd|INVOKE_DIR)[\s\S]{0,360}\bglobal\b/i;

  assert.match(
    installer,
    scopePrompt,
    "install.sh must ask whether to install globally or locally into the current directory",
  );
});

test("installer aborts without --yes when stdin is not a terminal", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-install-"));
  try {
    const projectDir = join(tmpRoot, "project");
    const homeDir = join(tmpRoot, "home");
    const fakeBin = join(tmpRoot, "bin");
    mkdirSync(projectDir);
    mkdirSync(homeDir);
    mkdirSync(fakeBin);
    writeFakeNpm(fakeBin);

    const result = spawnSync("bash", [installerPath, "--no-claude"], {
      cwd: projectDir,
      input: "",
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: homeDir,
        PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
        SHELL: "/bin/zsh",
      },
    });
    const output = `${result.stdout}\n${result.stderr}`;

    assert.ok(
      result.status !== 0 && /non-interactive|controlling TTY|cannot prompt|--yes|no tty/i.test(output),
      `install.sh must abort and explain that prompts require a terminal unless --yes is passed; got status ${result.status}\n${output.slice(0, 1600)}`,
    );
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("WSL Windows username prompt reads through the terminal-aware helper", () => {
  const installer = readRepoFile("install.sh");
  const promptStart = installer.indexOf("Enter your Windows username");
  const promptWindow = promptStart === -1 ? "" : installer.slice(promptStart, promptStart + 240);

  assert.match(
    promptWindow,
    /\bread_reply\s+winuser\b/,
    "the WSL Windows username prompt must use read_reply so input comes from the terminal",
  );
  assert.doesNotMatch(
    promptWindow,
    /\bread\s+-r\s+winuser\b/,
    "the WSL Windows username prompt must not read raw stdin",
  );
});

test("installer rejects disabling both targets before prompting for scope", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-install-"));
  try {
    const projectDir = join(tmpRoot, "project");
    const homeDir = join(tmpRoot, "home");
    mkdirSync(projectDir);
    mkdirSync(homeDir);

    const result = spawnSync(
      "bash",
      [installerPath, "--no-opencode", "--no-claude"],
      {
        cwd: projectDir,
        input: "",
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: homeDir,
          SHELL: "/bin/zsh",
        },
      },
    );
    const output = `${result.stdout}\n${result.stderr}`;

    assert.ok(
      result.status !== 0 && !/Choose install scope/i.test(output),
      `install.sh must fail the empty target set before asking for install scope; got status ${result.status}\n${output}`,
    );
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("remote bootstrap interactive OpenCode local installs only the local OpenCode target", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-install-"));
  try {
    const projectDir = join(tmpRoot, "project");
    const homeDir = join(tmpRoot, "home");
    const fakeBin = join(tmpRoot, "bin");
    mkdirSync(projectDir);
    mkdirSync(homeDir);
    mkdirSync(fakeBin);
    writeFakeNpm(fakeBin);

    const result = runRemoteStyleInteractiveInstaller(
      "OpenCode\nOrchestration\nlocal\nn\nn\nn\n",
      projectDir,
      {
        ...process.env,
        HOME: homeDir,
        PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
        SHELL: "/bin/zsh",
      },
    );
    const output = `${result.stdout}\n${result.stderr}`;

    assert.equal(
      result.status,
      0,
      `interactive remote-style install must succeed after answers OpenCode then local\n${output}`,
    );
    assert.equal(
      existsSync(join(projectDir, ".opencode", "opencode.jsonc")),
      true,
      `OpenCode config must be installed into the local cwd target\n${output}`,
    );
    assert.equal(
      existsSync(join(homeDir, ".config", "opencode")),
      false,
      `OpenCode local answer must not install into the global opencode target\n${output}`,
    );
    assert.equal(
      existsSync(join(projectDir, ".claude")),
      false,
      `OpenCode-only answer must not install the local Claude mirror\n${output}`,
    );
    assert.equal(
      existsSync(join(projectDir, ".opencode", ".claude")),
      false,
      `OpenCode-only local install must not copy the Claude mirror inside .opencode\n${output}`,
    );
    assert.equal(
      existsSync(join(homeDir, ".claude")),
      false,
      `OpenCode-only answer must not install the global Claude mirror\n${output}`,
    );
    assert.doesNotMatch(
      output,
      /install the \.claude mirror|copied .* -> .*\.claude|Syncing to .*\.claude\/skills/i,
      `OpenCode-only answer must not run Claude mirror install or sync Claude destinations\n${output}`,
    );
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("global both install keeps Claude mirror separate from the OpenCode target", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-install-"));
  try {
    const projectDir = join(tmpRoot, "project");
    const homeDir = join(tmpRoot, "home");
    const fakeBin = join(tmpRoot, "bin");
    mkdirSync(projectDir);
    mkdirSync(homeDir);
    mkdirSync(fakeBin);
    writeFakeNpm(fakeBin);
    useRealNode(fakeBin);
    const env = {
      ...process.env,
      HOME: homeDir,
      PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
      SHELL: "/bin/zsh",
    };
    delete env.HARNESS_VARIANT;

    const result = spawnSync("bash", [installerPath, "--yes"], {
      cwd: projectDir,
      encoding: "utf8",
      env,
    });
    const output = `${result.stdout}\n${result.stderr}`;

    assert.equal(
      result.status,
      0,
      `global default both install must succeed\n${output}`,
    );
    assert.equal(
      existsSync(join(homeDir, ".config", "opencode", "opencode.jsonc")),
      true,
      `OpenCode config must be installed into the global OpenCode target\n${output}`,
    );
    assert.equal(
      existsSync(join(homeDir, ".claude")),
      true,
      `ClaudeCode target must be installed when both harnesses are selected\n${output}`,
    );
    assert.equal(
      existsSync(join(homeDir, ".config", "opencode", ".claude")),
      false,
      `Claude mirror must be a sibling of the global OpenCode target, not nested inside it\n${output}`,
    );
    assert.match(
      readFileSync(join(homeDir, ".config", "opencode", "opencode.jsonc"), "utf8"),
      /"default_agent":\s*"main"/,
      `default --yes install must use the Monolith variant\n${output}`,
    );
    assert.equal(
      existsSync(join(homeDir, ".claude", "agents", "conductor.md")),
      false,
      `default --yes install must not install the conductor agent\n${output}`,
    );
    assert.equal(
      readFileSync(join(homeDir, ".config", "opencode", ".harness-variant"), "utf8").trim(),
      "monolith",
    );
    assert.equal(
      readFileSync(join(homeDir, ".claude", ".harness-variant"), "utf8").trim(),
      "monolith",
    );
    const installedSettings = join(homeDir, ".claude", "settings.json");
    assert.match(readFileSync(installedSettings, "utf8"), /cloud-session-bootstrap\.sh/);
    assert.equal(claudeSettingsModel(installedSettings), "opus");
    const kept = JSON.parse(readFileSync(installedSettings, "utf8")) as { model?: string };
    kept.model = "sonnet";
    writeFileSync(installedSettings, `${JSON.stringify(kept, null, 2)}\n`);
    const again = spawnSync("bash", [installerPath, "--yes"], {
      cwd: projectDir,
      encoding: "utf8",
      env,
    });
    assert.equal(again.status, 0, `${again.stdout}\n${again.stderr}`);
    assert.equal(claudeSettingsModel(installedSettings), "sonnet");
    const cleared = JSON.parse(readFileSync(installedSettings, "utf8")) as { model?: string };
    delete cleared.model;
    writeFileSync(installedSettings, `${JSON.stringify(cleared, null, 2)}\n`);
    const filled = spawnSync("bash", [installerPath, "--yes"], {
      cwd: projectDir,
      encoding: "utf8",
      env,
    });
    assert.equal(filled.status, 0, `${filled.stdout}\n${filled.stderr}`);
    assert.equal(claudeSettingsModel(installedSettings), "opus");

    type Settings = { model?: string; env?: Record<string, string>; custom?: string };
    const readSettings = () => JSON.parse(readFileSync(installedSettings, "utf8")) as Settings;
    assert.equal(readSettings().env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW, "250000");
    const stale = readSettings();
    delete stale.env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW;
    stale.env = { ...stale.env, CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "95", MY_OWN_VAR: "kept" };
    stale.model = "sonnet";
    stale.custom = "kept";
    writeFileSync(installedSettings, `${JSON.stringify(stale, null, 2)}\n`);
    const upserted = spawnSync("bash", [installerPath, "--yes"], {
      cwd: projectDir,
      encoding: "utf8",
      env,
    });
    assert.equal(upserted.status, 0, `${upserted.stdout}\n${upserted.stderr}`);
    const after = readSettings();
    assert.equal(after.env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW, "250000", "reinstall must add the compact window");
    assert.equal(after.env?.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE, "80", "reinstall must reset the compact percentage");
    assert.equal(after.env?.MY_OWN_VAR, "kept", "reinstall must keep the user's own env keys");
    assert.equal(after.env?.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, "1");
    assert.equal(after.custom, "kept", "reinstall must keep the user's own top-level keys");
    assert.equal(after.model, "sonnet", "reinstall must keep the user's model");
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("unknown --variant exits before copying a target", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-install-"));
  try {
    const projectDir = join(tmpRoot, "project");
    const homeDir = join(tmpRoot, "home");
    mkdirSync(projectDir);
    mkdirSync(homeDir);

    const result = spawnSync("bash", [installerPath, "--yes", "--variant", "lean"], {
      cwd: projectDir,
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: homeDir,
        PATH: "/usr/bin:/bin",
        SHELL: "/bin/zsh",
      },
    });
    const output = `${result.stdout}\n${result.stderr}`;

    assert.equal(result.status, 2, output);
    assert.match(output, /unknown variant/i);
    assert.equal(existsSync(join(homeDir, ".config", "opencode")), false);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("non-interactive monolith install overlays both targets and leaves conductor sources", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-install-"));
  try {
    const projectDir = join(tmpRoot, "project");
    const homeDir = join(tmpRoot, "home");
    const fakeBin = join(tmpRoot, "bin");
    mkdirSync(projectDir);
    mkdirSync(homeDir);
    mkdirSync(fakeBin);
    writeFakeNpm(fakeBin);
    writeFileSync(join(fakeBin, "node"), `#!/usr/bin/env bash\nexec ${JSON.stringify(process.execPath)} "$@"\n`);
    chmodSync(join(fakeBin, "node"), 0o755);

    const result = spawnSync(
      "bash",
      [installerPath, "--local", "--yes", "--variant", "monolith"],
      {
        cwd: projectDir,
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: homeDir,
          HARNESS_VARIANT: "orchestration",
          PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
          SHELL: "/bin/zsh",
        },
      },
    );
    const output = `${result.stdout}\n${result.stderr}`;

    assert.equal(result.status, 0, output);
    const installed = JSON.parse(readFileSync(join(projectDir, ".opencode", "opencode.jsonc"), "utf8"));
    const cases = 2 * readdirSync(join(repoRoot, "evals", "tasks")).filter(name => name.endsWith(".yaml")).length;
    for (const target of [".claude", ".opencode"]) {
      const cli = join(projectDir, target, "scripts/agent-harness/eval-run.mjs");
      const log = join(tmpRoot, target + "-eval.jsonl");
      const check = spawnSync(process.execPath, [cli, "--log", log], {
        cwd: projectDir, encoding: "utf8", env: { ...process.env, HOME: homeDir },
      });
      assert.equal(check.status, 0, target + check.stderr + check.stdout);
      assert.ok(check.stdout.includes(`eval checker: ${cases}/${cases} passed`), check.stdout);
      assert.equal(readFileSync(log, "utf8").trim().split("\n").length, cases);
    }
    assert.equal(installed.default_agent, "main");
    assert.equal(installed.agent.conductor, undefined);
    assert.equal(installed.agent.cop?.tools?.write, false);
    assert.equal(installed.mcp.blender, undefined);
    assert.equal(installed.mcp["code-memory"] !== undefined, true);
    assert.match(readFileSync(join(projectDir, ".opencode", "mcp.deferred.example.jsonc"), "utf8"), /blender/);
    assert.equal(readFileSync(join(projectDir, ".opencode", ".harness-variant"), "utf8").trim(), "monolith");
    assert.equal(readFileSync(join(projectDir, ".claude", ".harness-variant"), "utf8").trim(), "monolith");
    assert.equal(claudeSettingsModel(join(projectDir, ".claude", "settings.json")), "opus");
    assert.equal(existsSync(join(projectDir, ".claude", "agents", "conductor.md")), false);
    assert.equal(existsSync(join(projectDir, ".claude", "agents", "code-reviewer.md")), true);
    assert.equal(existsSync(join(projectDir, ".claude", "hooks", "ship-stop-gate.sh")), true);
    assert.equal(existsSync(join(projectDir, ".claude", "skills", "conductor", "SKILL.md")), true);
    assert.doesNotMatch(readFileSync(join(projectDir, ".claude", "CLAUDE.md"), "utf8"), /First-Tool Gate|cannot write/i);
    assert.match(readFileSync(join(projectDir, "AGENTS.md"), "utf8"), /This install is Monolith\./);
    assert.equal(readFileSync(join(projectDir, ".cursor", ".harness-variant"), "utf8").trim(), "monolith");
    assert.equal(readFileSync(join(projectDir, ".agents", ".harness-variant"), "utf8").trim(), "monolith");
    assert.match(readFileSync(join(projectDir, ".cursor", "rules", "monolith.mdc"), "utf8"), /allowed to write|may write/i);
    assert.doesNotMatch(readFileSync(join(projectDir, ".cursor", "rules", "monolith.mdc"), "utf8"), /First-Tool Gate/);
    assert.equal(existsSync(join(projectDir, ".agents", "cop.md")), true);
    assert.equal(existsSync(join(projectDir, ".agents", "coder.md")), false);
    assert.match(readFileSync(join(repoRoot, "opencode.jsonc"), "utf8"), /"default_agent":\s*"conductor"/);
    assert.equal(existsSync(join(repoRoot, ".claude", "agents", "conductor.md")), true);
    assert.match(readFileSync(join(repoRoot, ".claude", "rules", "common", "orchestration.md"), "utf8"), /First-Tool Gate/);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

function useRealNode(fakeBin: string): void {
  writeFileSync(join(fakeBin, "node"), `#!/usr/bin/env bash\nexec ${JSON.stringify(process.execPath)} "$@"\n`);
  chmodSync(join(fakeBin, "node"), 0o755);
}

test("local --yes with no variant vendors Monolith and --variant conductor switches it", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-install-"));
  try {
    const projectDir = join(tmpRoot, "project");
    const homeDir = join(tmpRoot, "home");
    const fakeBin = join(tmpRoot, "bin");
    mkdirSync(projectDir);
    mkdirSync(homeDir);
    mkdirSync(fakeBin);
    writeFakeNpm(fakeBin);
    useRealNode(fakeBin);
    const env = {
      ...process.env,
      HOME: homeDir,
      PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
      SHELL: "/bin/zsh",
    };
    delete env.HARNESS_VARIANT;

    const installed = spawnSync("bash", [installerPath, "--local", "--yes"], {
      cwd: projectDir,
      encoding: "utf8",
      env,
    });
    const output = `${installed.stdout}\n${installed.stderr}`;
    assert.equal(installed.status, 0, output);
    assert.match(output, /variant: monolith/);
    assert.match(readFileSync(join(projectDir, "AGENTS.md"), "utf8"), /This install is Monolith\./);
    assert.equal(readFileSync(join(projectDir, ".cursor", ".harness-variant"), "utf8").trim(), "monolith");
    const baseline = readFileSync(join(projectDir, ".cursor", "rules", "monolith.mdc"), "utf8");
    assert.match(baseline, /may write|allowed to write/i);
    assert.doesNotMatch(baseline, /First-Tool Gate/);
    assert.equal(existsSync(join(projectDir, ".agents", "cop.md")), true);
    assert.equal(existsSync(join(projectDir, ".agents", "coder.md")), false);

    rmSync(join(projectDir, ".opencode"), { recursive: true, force: true });
    rmSync(join(projectDir, ".claude"), { recursive: true, force: true });
    const switched = spawnSync("bash", [installerPath, "--local", "--yes", "--variant", "conductor"], {
      cwd: projectDir,
      encoding: "utf8",
      env,
    });
    const switchedOutput = `${switched.stdout}\n${switched.stderr}`;
    assert.equal(switched.status, 0, switchedOutput);
    assert.equal(claudeSettingsModel(join(projectDir, ".claude", "settings.json")), "opus");
    assert.match(readFileSync(join(projectDir, "AGENTS.md"), "utf8"), /This install is Conductor\./);
    assert.equal(readFileSync(join(projectDir, ".cursor", ".harness-variant"), "utf8").trim(), "conductor");
    assert.equal(existsSync(join(projectDir, ".cursor", "rules", "monolith.mdc")), false);
    assert.match(readFileSync(join(projectDir, ".cursor", "rules", "conductor.mdc"), "utf8"), /First-Tool Gate/);
    assert.equal(existsSync(join(projectDir, ".agents", "coder.md")), true);
    assert.equal(existsSync(join(projectDir, ".agents", "cop.md")), false);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("status reads markers without installing", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-install-"));
  try {
    const projectDir = join(tmpRoot, "project");
    const homeDir = join(tmpRoot, "home");
    const opencodeDir = join(homeDir, ".config", "opencode");
    const claudeDir = join(homeDir, ".claude");
    mkdirSync(projectDir);
    mkdirSync(opencodeDir, { recursive: true });
    mkdirSync(claudeDir);
    writeFileSync(join(opencodeDir, ".harness-variant"), "orchestration\n");

    const status = spawnSync("bash", [installerPath, "conductor", "--status", "--no-claude", "--no-opencode"], {
      cwd: projectDir,
      encoding: "utf8",
      env: { ...process.env, HOME: homeDir, PATH: "/usr/bin:/bin", SHELL: "/bin/zsh" },
    });
    const output = `${status.stdout}\n${status.stderr}`;
    assert.equal(status.status, 0, output);
    assert.match(output, new RegExp(`opencode: ${opencodeDir} Conductor`));
    assert.match(output, new RegExp(`claude: ${claudeDir} \\(not recorded\\)`));
    assert.equal(existsSync(join(opencodeDir, "opencode.jsonc")), false);
    assert.equal(readFileSync(join(opencodeDir, ".harness-variant"), "utf8"), "orchestration\n");

    const local = spawnSync("bash", [installerPath, "--local", "--status"], {
      cwd: projectDir,
      encoding: "utf8",
      env: { ...process.env, HOME: homeDir, PATH: "/usr/bin:/bin", SHELL: "/bin/zsh" },
    });
    const localOutput = `${local.stdout}\n${local.stderr}`;
    assert.equal(local.status, 0, localOutput);
    assert.match(localOutput, /opencode: .*\/\.opencode \(not installed\)/);
    assert.equal(existsSync(join(projectDir, ".opencode")), false);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("variant names that disagree exit before copying a target", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-install-"));
  try {
    const projectDir = join(tmpRoot, "project");
    const homeDir = join(tmpRoot, "home");
    mkdirSync(projectDir);
    mkdirSync(homeDir);
    const result = spawnSync("bash", [installerPath, "conductor", "--variant", "monolith"], {
      cwd: projectDir,
      encoding: "utf8",
      env: { ...process.env, HOME: homeDir, PATH: "/usr/bin:/bin", SHELL: "/bin/zsh" },
    });
    const output = `${result.stdout}\n${result.stderr}`;
    assert.equal(result.status, 2, output);
    assert.match(output, /conflicts with --variant/i);
    assert.equal(existsSync(join(homeDir, ".config", "opencode")), false);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("positional variant switches global installs and orchestration remains an alias", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-install-"));
  try {
    const projectDir = join(tmpRoot, "project");
    const homeDir = join(tmpRoot, "home");
    const fakeBin = join(tmpRoot, "bin");
    mkdirSync(projectDir);
    mkdirSync(homeDir);
    mkdirSync(fakeBin);
    writeFakeNpm(fakeBin);
    useRealNode(fakeBin);
    const env = {
      ...process.env,
      HOME: homeDir,
      PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
      SHELL: "/bin/zsh",
    };
    const opencodeDir = join(homeDir, ".config", "opencode");
    const claudeDir = join(homeDir, ".claude");

    const toMonolith = spawnSync("bash", [installerPath, "monolith"], {
      cwd: projectDir,
      encoding: "utf8",
      env: { ...env, HARNESS_VARIANT: "conductor" },
    });
    assert.equal(toMonolith.status, 0, `${toMonolith.stdout}\n${toMonolith.stderr}`);
    const monolithConfig = JSON.parse(readFileSync(join(opencodeDir, "opencode.jsonc"), "utf8"));
    assert.equal(monolithConfig.default_agent, "main");
    assert.equal(monolithConfig.agent.conductor, undefined);
    assert.equal(existsSync(join(claudeDir, "agents", "cop.md")), true);
    assert.equal(existsSync(join(claudeDir, "agents", "conductor.md")), false);
    assert.match(readFileSync(join(claudeDir, "commands", "orchestrate.md"), "utf8"), /Those agents are not installed in Monolith/);

    const status = spawnSync("bash", [installerPath, "--status"], {
      cwd: projectDir,
      encoding: "utf8",
      env,
    });
    assert.equal(status.status, 0, `${status.stdout}\n${status.stderr}`);
    assert.match(status.stdout, new RegExp(`opencode: ${opencodeDir} Monolith`));
    assert.match(status.stdout, new RegExp(`claude: ${claudeDir} Monolith`));

    const toConductor = spawnSync("bash", [installerPath, "--yes", "--variant", "orchestration"], {
      cwd: projectDir,
      encoding: "utf8",
      env: { ...env, HARNESS_VARIANT: "monolith" },
    });
    assert.equal(toConductor.status, 0, `${toConductor.stdout}\n${toConductor.stderr}`);
    const conductorConfig = parseJsonc(readFileSync(join(opencodeDir, "opencode.jsonc"), "utf8"));
    assert.equal(conductorConfig.default_agent, "conductor");
    assert.equal(conductorConfig.agent.conductor !== undefined, true);
    assert.equal(conductorConfig.command.plan.agent, "planner");
    assert.equal(conductorConfig.mcp.blender !== undefined, true);
    assert.equal(readFileSync(join(opencodeDir, ".harness-variant"), "utf8").trim(), "conductor");
    assert.equal(readFileSync(join(claudeDir, ".harness-variant"), "utf8").trim(), "conductor");
    assert.equal(existsSync(join(opencodeDir, "prompts", "agents", "main.txt")), false);
    assert.equal(existsSync(join(opencodeDir, "prompts", "agents", "cop.txt")), false);
    assert.equal(existsSync(join(opencodeDir, "instructions", "monolith.md")), false);
    assert.equal(existsSync(join(opencodeDir, "mcp.deferred.example.jsonc")), false);
    assert.equal(existsSync(join(opencodeDir, "skills", "conductor")), false);
    assert.equal(existsSync(join(claudeDir, "agents", "cop.md")), false);
    assert.equal(existsSync(join(claudeDir, "agent-sources")), false);
    assert.equal(existsSync(join(claudeDir, "rule-sources")), false);
    assert.equal(existsSync(join(claudeDir, "skills", "conductor")), false);
    assert.equal(existsSync(join(claudeDir, "agents", "conductor.md")), true);
    assert.match(readFileSync(join(claudeDir, "rules", "common", "orchestration.md"), "utf8"), /First-Tool Gate/);
    assert.doesNotMatch(readFileSync(join(claudeDir, "commands", "orchestrate.md"), "utf8"), /Those agents are not installed in Monolith/);
    assert.match(readFileSync(join(opencodeDir, "instructions", "subagent-routing.md"), "utf8"), /First-Tool Gate/);

    const back = spawnSync("bash", [installerPath, "monolith"], {
      cwd: projectDir,
      encoding: "utf8",
      env,
    });
    assert.equal(back.status, 0, `${back.stdout}\n${back.stderr}`);
    const again = JSON.parse(readFileSync(join(opencodeDir, "opencode.jsonc"), "utf8"));
    assert.equal(again.default_agent, "main");
    assert.equal(again.agent.conductor, undefined);
    assert.equal(existsSync(join(claudeDir, "agents", "conductor.md")), false);
    assert.equal(existsSync(join(claudeDir, "agents", "cop.md")), true);
    assert.match(readFileSync(join(repoRoot, "opencode.jsonc"), "utf8"), /"default_agent":\s*"conductor"/);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("explicit local variant merges into an existing project directory", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-install-"));
  try {
    const projectDir = join(tmpRoot, "project");
    const homeDir = join(tmpRoot, "home");
    const fakeBin = join(tmpRoot, "bin");
    const existingTarget = join(projectDir, ".opencode");
    mkdirSync(projectDir);
    mkdirSync(homeDir);
    mkdirSync(fakeBin);
    mkdirSync(existingTarget);
    writeFakeNpm(fakeBin);
    useRealNode(fakeBin);
    writeFileSync(join(existingTarget, "opencode.jsonc"), "{\n  \"sentinel\": true\n}\n");
    const env = {
      ...process.env,
      HOME: homeDir,
      PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
      SHELL: "/bin/zsh",
    };

    const result = spawnSync("bash", [installerPath, "--local", "monolith"], {
      cwd: projectDir,
      encoding: "utf8",
      env,
    });
    const output = `${result.stdout}\n${result.stderr}`;
    assert.equal(result.status, 0, output);
    const installed = JSON.parse(readFileSync(join(existingTarget, "opencode.jsonc"), "utf8"));
    assert.equal(installed.default_agent, "main");
    assert.equal(installed.sentinel, undefined);
    assert.equal(readFileSync(join(existingTarget, ".harness-variant"), "utf8").trim(), "monolith");
    assert.equal(existsSync(join(projectDir, ".claude", "agents", "conductor.md")), false);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("local both install uses sibling OpenCode and ClaudeCode targets", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-install-"));
  try {
    const projectDir = join(tmpRoot, "project");
    const homeDir = join(tmpRoot, "home");
    const fakeBin = join(tmpRoot, "bin");
    mkdirSync(projectDir);
    mkdirSync(homeDir);
    mkdirSync(fakeBin);
    writeFakeNpm(fakeBin);

    const result = spawnSync("bash", [installerPath, "--local", "--yes", "--variant", "conductor"], {
      cwd: projectDir,
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: homeDir,
        PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
        SHELL: "/bin/zsh",
      },
    });
    const output = `${result.stdout}\n${result.stderr}`;

    assert.equal(
      result.status,
      0,
      `local default both install must succeed\n${output}`,
    );
    assert.equal(
      existsSync(join(projectDir, ".opencode", "opencode.jsonc")),
      true,
      `OpenCode config must be installed into ./.opencode\n${output}`,
    );
    assert.equal(
      existsSync(join(projectDir, ".claude")),
      true,
      `ClaudeCode target must be installed into ./.claude when both harnesses are selected\n${output}`,
    );
    assert.equal(
      existsSync(join(projectDir, ".opencode", ".claude")),
      false,
      `local ClaudeCode target must be a sibling of .opencode, not ./.opencode/.claude\n${output}`,
    );
    assert.equal(
      existsSync(join(homeDir, ".claude")),
      false,
      `local install must not install the global ClaudeCode target\n${output}`,
    );
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("local OpenCode install does not merge into an existing .opencode without explicit confirmation", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-install-"));
  try {
    const projectDir = join(tmpRoot, "project");
    const homeDir = join(tmpRoot, "home");
    const fakeBin = join(tmpRoot, "bin");
    const existingTarget = join(projectDir, ".opencode");
    const existingConfig = join(existingTarget, "opencode.jsonc");
    mkdirSync(projectDir);
    mkdirSync(homeDir);
    mkdirSync(fakeBin);
    mkdirSync(existingTarget);
    writeFakeNpm(fakeBin);
    const existingConfigContent = "{\n  // existing project config\n  \"sentinel\": true\n}\n";
    writeFileSync(existingConfig, existingConfigContent);

    const result = spawnSync(
      "bash",
      [installerPath, "--local", "--yes", "--no-claude"],
      {
        cwd: projectDir,
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: homeDir,
          PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
          SHELL: "/bin/zsh",
        },
      },
    );
    const output = `${result.stdout}\n${result.stderr}`;

    assert.ok(
      readFileSync(existingConfig, "utf8") === existingConfigContent,
      `existing local .opencode config must be left untouched without target-specific confirmation\n${output}`,
    );
    assert.equal(
      existsSync(join(existingTarget, "CLAUDE.md")),
      false,
      `repo payload must not be merged into an existing local .opencode without target-specific confirmation\n${output}`,
    );
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("global OpenCode reinstall does not silently leave a nested .claude from a prior bad install", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-install-"));
  try {
    const projectDir = join(tmpRoot, "project");
    const homeDir = join(tmpRoot, "home");
    const fakeBin = join(tmpRoot, "bin");
    const existingTarget = join(homeDir, ".config", "opencode");
    const nestedClaude = join(existingTarget, ".claude");
    mkdirSync(projectDir);
    mkdirSync(homeDir);
    mkdirSync(fakeBin);
    mkdirSync(nestedClaude, { recursive: true });
    writeFakeNpm(fakeBin);
    writeFileSync(join(nestedClaude, "stale.txt"), "prior bad install\n");

    const result = spawnSync(
      "bash",
      [installerPath, "--yes", "--no-claude"],
      {
        cwd: projectDir,
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: homeDir,
          PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
          SHELL: "/bin/zsh",
        },
      },
    );
    const output = `${result.stdout}\n${result.stderr}`;
    assert.ok(
      !existsSync(nestedClaude) || result.status !== 0,
      `--yes must abort/non-succeed unless TARGET_OPENCODE/.claude was actually removed; got status ${result.status}\n${output}`,
    );
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("interactive OpenCode reinstall default-no for nested .claude does not mark the target ready", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-install-"));
  try {
    const projectDir = join(tmpRoot, "project");
    const homeDir = join(tmpRoot, "home");
    const fakeBin = join(tmpRoot, "bin");
    const existingTarget = join(homeDir, ".config", "opencode");
    const nestedClaude = join(existingTarget, ".claude");
    mkdirSync(projectDir);
    mkdirSync(homeDir);
    mkdirSync(fakeBin);
    mkdirSync(nestedClaude, { recursive: true });
    writeFakeNpm(fakeBin);
    writeFileSync(join(nestedClaude, "stale.txt"), "prior bad install\n");

    const result = runInteractiveInstallerWithMarkers(
      ["--opencode"],
      ["Orchestration", "global", "", "n"],
      [
        "Choose harness variant",
        "Choose install scope",
        "delete unexpected nested .claude",
        "write the settings-opencode shell block",
      ],
      projectDir,
      {
        ...process.env,
        HOME: homeDir,
        PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
        SHELL: "/bin/zsh",
      },
    );
    const output = `${result.stdout}\n${result.stderr}`;

    assert.ok(
      !existsSync(nestedClaude) || result.status !== 0,
      `default-no decline must abort/non-succeed unless TARGET_OPENCODE/.claude was actually removed; got status ${result.status}\n${output}`,
    );
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("local ClaudeCode install does not merge into an existing .claude without explicit confirmation", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-install-"));
  try {
    const projectDir = join(tmpRoot, "project");
    const homeDir = join(tmpRoot, "home");
    const fakeBin = join(tmpRoot, "bin");
    const existingTarget = join(projectDir, ".claude");
    const sentinelPath = join(existingTarget, "sentinel.txt");
    mkdirSync(projectDir);
    mkdirSync(homeDir);
    mkdirSync(fakeBin);
    mkdirSync(existingTarget);
    writeFakeNpm(fakeBin);
    writeFileSync(sentinelPath, "existing local ClaudeCode target\n");

    const result = spawnSync(
      "bash",
      [installerPath, "--local", "--yes", "--no-opencode"],
      {
        cwd: projectDir,
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: homeDir,
          PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
          SHELL: "/bin/zsh",
        },
      },
    );
    const output = `${result.stdout}\n${result.stderr}`;

    assert.equal(
      readFileSync(sentinelPath, "utf8"),
      "existing local ClaudeCode target\n",
      `existing local .claude files must be left untouched without target-specific confirmation\n${output}`,
    );
    assert.equal(
      existsSync(join(existingTarget, "CLAUDE.md")),
      false,
      `repo Claude mirror must not be merged into an existing local .claude without target-specific confirmation\n${output}`,
    );
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("installer refuses or removes .claude when the repo already lives at the OpenCode target", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-install-"));
  try {
    const homeDir = join(tmpRoot, "home");
    const projectDir = join(tmpRoot, "project");
    const fakeBin = join(tmpRoot, "bin");
    const repoAtTarget = join(homeDir, ".config", "opencode");
    mkdirSync(projectDir);
    mkdirSync(fakeBin);
    mkdirSync(dirname(repoAtTarget), { recursive: true });
    cpSync(repoRoot, repoAtTarget, {
      recursive: true,
      filter: (source: string): boolean => {
        const parts = relative(repoRoot, source).split("/");
        return !parts.includes(".git") && !parts.includes("node_modules");
      },
    });
    writeFakeNpm(fakeBin);

    const result = spawnSync(
      "bash",
      [join(repoAtTarget, "install.sh"), "--yes", "--no-claude"],
      {
        cwd: projectDir,
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: homeDir,
          PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
          SHELL: "/bin/zsh",
        },
      },
    );
    const output = `${result.stdout}\n${result.stderr}`;
    const clearRefusal =
      result.status !== 0 &&
      /nested.*\.claude|\.claude.*nested|inside .*opencode|repo already lives|OpenCode target|remove.*\.claude|delete.*\.claude/i.test(
        output,
      );

    assert.ok(
      !existsSync(join(repoAtTarget, ".claude")) || clearRefusal,
      `repo-at-target install must not silently allow .claude inside the OpenCode target; got status ${result.status}\n${output}`,
    );
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("installer does not mark legacy OpenCode repo symlink ready while it exposes .claude", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-install-"));
  try {
    const homeDir = join(tmpRoot, "home");
    const projectDir = join(tmpRoot, "project");
    const fakeBin = join(tmpRoot, "bin");
    const repoDir = join(tmpRoot, "settings-opencode");
    const targetOpenCode = join(homeDir, ".config", "opencode");
    mkdirSync(projectDir);
    mkdirSync(homeDir);
    mkdirSync(fakeBin);
    mkdirSync(dirname(targetOpenCode), { recursive: true });
    cpSync(repoRoot, repoDir, {
      recursive: true,
      filter: (source: string): boolean => {
        const parts = relative(repoRoot, source).split("/");
        return !parts.includes(".git") && !parts.includes("node_modules");
      },
    });
    mkdirSync(join(repoDir, ".claude"), { recursive: true });
    writeFileSync(join(repoDir, ".claude", "sentinel.txt"), "legacy Claude mirror\n");
    symlinkSync(repoDir, targetOpenCode, "dir");
    writeFakeNpm(fakeBin);

    const result = spawnSync(
      "bash",
      [join(repoDir, "install.sh"), "--yes", "--no-claude"],
      {
        cwd: projectDir,
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: homeDir,
          PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
          SHELL: "/bin/zsh",
        },
      },
    );
    const output = `${result.stdout}\n${result.stderr}`;
    const targetExposesClaude = existsSync(join(targetOpenCode, ".claude"));
    const refusedOrNotReady =
      result.status !== 0 ||
      /OpenCode target was not modified|OpenCode target was left unchanged|skipping dependencies, env vars, and OpenCode skill sync/i.test(
        output,
      );

    assert.ok(
      !targetExposesClaude || refusedOrNotReady,
      `legacy OpenCode symlink must not be marked ready while it exposes TARGET_OPENCODE/.claude; got status ${result.status}\n${output}`,
    );
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("OpenCode local install syncs the repository config payload exactly", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-install-"));
  try {
    const projectDir = join(tmpRoot, "project");
    const homeDir = join(tmpRoot, "home");
    const fakeBin = join(tmpRoot, "bin");
    mkdirSync(projectDir);
    mkdirSync(homeDir);
    mkdirSync(fakeBin);
    writeFakeNpm(fakeBin);

    const result = spawnSync(
      "bash",
      [installerPath, "--local", "--yes", "--no-claude", "--variant", "conductor"],
      {
        cwd: projectDir,
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: homeDir,
          PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
          SHELL: "/bin/zsh",
        },
      },
    );

    assert.equal(
      result.status,
      0,
      `${result.stdout}\n${result.stderr}`,
    );

    const installedRoot = join(projectDir, ".opencode");
    const payloadPaths = [
      "CLAUDE.md",
      "bun.lock",
      "commands",
      "contexts",
      "dcp.jsonc",
      "instructions",
      "opencode.jsonc",
      "package-lock.json",
      "package.json",
      "plugins",
      "profiles",
      "prompts",
      "scripts",
      "skills",
      "tools",
      "tui-plugins",
      "tui.json",
    ];

    for (const payloadPath of payloadPaths) {
      const sourcePath = join(repoRoot, payloadPath);
      if (!existsSync(sourcePath)) {
        continue;
      }
      const source = withoutInstallerExcludes(collectEntries(sourcePath));
      const installed = withoutInstallerExcludes(collectEntries(join(installedRoot, payloadPath)));
      if (payloadPath === "scripts") {
        for (const extra of [
          "agent-harness/.installed",
          "agent-harness/hooks/",
          "agent-harness/hooks/autonomy-context.sh",
          "agent-harness/hooks/autonomy-git-guard.sh",
          "agent-harness/hooks/worktree-guard.sh",
          "agent-harness/hooks/worktree-guard.mjs",
          "agent-harness/hooks/pr-visual-report.sh",
          "agent-harness/hooks/ship-stop-gate.sh",
          "agent-harness/hooks/kpi-emit.sh",
          "agent-harness/hooks/kpi-usage.mjs",
          "agent-harness/hooks/memory-lint.sh",
          "agent-harness/hooks/cop-review-gate.sh",
          "agent-harness/hooks/goal-state.sh",
        ]) {
          delete installed[extra];
        }
      }
      assert.deepEqual(
        installed,
        source,
        `${payloadPath} must match the repository payload exactly`,
      );
    }
    for (const hook of ["worktree-guard.sh", "worktree-guard.mjs", "autonomy-context.sh", "autonomy-git-guard.sh", "pr-visual-report.sh", "cop-review-gate.sh", "ship-stop-gate.sh", "kpi-emit.sh", "kpi-usage.mjs", "memory-lint.sh", "goal-state.sh"]) {
      assert.equal(
        readFileSync(join(installedRoot, "scripts/agent-harness/hooks", hook), "utf8"),
        readFileSync(join(repoRoot, ".claude/hooks", hook), "utf8"),
      );
    }
    // The hooks source goal-state.sh from their own folder, so they must run where they are installed.
    const stateDir = join(tmpRoot, "autonomy-state");
    mkdirSync(stateDir, { recursive: true });
    const sessionEnv = { ...process.env, AGENT_HARNESS_TEST: "1", AGENT_STATE_DIR: stateDir,
      CLAUDE_PROJECT_DIR: projectDir, HARNESS_SESSION_ID: "installed" };
    execFileSync("git", ["init", "-q", projectDir]);
    for (const args of [["goal", "set", "installed"], ["autonomy", "on"]]) {
      execFileSync("bash", [join(repoRoot, "scripts/agent-harness/agent-harness.sh").replaceAll("\\", "/"), ...args],
        { cwd: projectDir, env: sessionEnv });
    }
    const context = spawnSync("bash", [join(installedRoot, "scripts/agent-harness/hooks/autonomy-context.sh")], {
      cwd: projectDir,
      encoding: "utf8",
      env: { ...process.env, AGENT_HARNESS_TEST: "1", AGENT_STATE_DIR: stateDir, CLAUDE_PROJECT_DIR: projectDir },
      input: JSON.stringify({ session_id: "installed" }),
    });
    assert.equal(context.status, 0, context.stderr);
    assert.match(context.stdout, /AUTONOMOUS MODE ON/);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("installable source payload excludes retired learning commands and plugin entrypoint", () => {
  const presentRetiredPaths = retiredInstallableLearningPaths.filter((relativePath) =>
    existsSync(join(repoRoot, relativePath)));

  assert.deepEqual(
    presentRetiredPaths,
    [],
    "retired learning assets must live only in non-installed test fixtures",
  );
});

test("installer source-equals-target paths never mutate the source checkout", () => {
  const failures: string[] = [];

  for (const targetMode of ["directory", "symlink"] as const) {
    const tmpRoot = mkdtempSync(join(tmpdir(), `settings-opencode-source-target-${targetMode}-`));
    try {
      const projectDir = join(tmpRoot, "project");
      const homeDir = join(tmpRoot, "home");
      const fakeBin = join(tmpRoot, "bin");
      const targetRoot = join(homeDir, ".config", "opencode");
      const sourceCheckout = targetMode === "directory" ? targetRoot : join(tmpRoot, "source-checkout");
      mkdirSync(projectDir, { recursive: true });
      mkdirSync(dirname(sourceCheckout), { recursive: true });
      mkdirSync(fakeBin, { recursive: true });
      cpSync(repoRoot, sourceCheckout, {
        recursive: true,
        filter: (source: string): boolean => {
          const parts = relative(repoRoot, source).split("/");
          return !parts.includes(".git") && !parts.includes("node_modules") && !parts.includes(".claude");
        },
      });
      if (targetMode === "symlink") {
        mkdirSync(dirname(targetRoot), { recursive: true });
        symlinkSync(sourceCheckout, targetRoot, "dir");
      }
      writeFakeNpm(fakeBin);
      const quotedNode = `'${process.execPath.replaceAll("'", `'"'"'`)}'`;
      writeFileSync(join(fakeBin, "node"), `#!/usr/bin/env bash\nexec ${quotedNode} "$@"\n`);
      chmodSync(join(fakeBin, "node"), 0o755);
      const before = collectEntries(sourceCheckout);

      const result = spawnSync(
        "bash",
        [join(sourceCheckout, "install.sh"), "--yes", "--no-claude"],
        {
          cwd: projectDir,
          encoding: "utf8",
          env: {
            ...process.env,
            HOME: homeDir,
            PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
            SHELL: "/bin/zsh",
          },
        },
      );
      const output = `${result.stdout}\n${result.stderr}`;
      const after = collectEntries(sourceCheckout);

      if (JSON.stringify(after) !== JSON.stringify(before)) {
        failures.push(`${targetMode} target mutated the source checkout`);
      }
      if (result.status !== 0) {
        failures.push(`${targetMode} target failed with status ${result.status}\n${output.slice(0, 1600)}`);
      }
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  }

  assert.deepEqual(failures, [], failures.join("\n\n"));
});

test("PowerShell bootstrap guards source-equivalent OpenCode and Claude targets from mutation", {
  skip: pwshSkipReason,
}, () => {
  const result = runPowerShellAstAssertions(String.raw`
$samePathCommands = @($ast.FindAll({
    param($node)
    $node -is [System.Management.Automation.Language.CommandAst] -and
        $node.GetCommandName() -eq 'Test-SamePath'
}, $true))

function Find-SamePathCall($left, $right) {
    return @($samePathCommands | Where-Object {
        $arguments = @(($_.CommandElements | Select-Object -Skip 1) | ForEach-Object { $_.Extent.Text })
        $arguments.Count -eq 2 -and
            (($arguments[0] -eq $left -and $arguments[1] -eq $right) -or
             ($arguments[0] -eq $right -and $arguments[1] -eq $left))
    }) | Select-Object -First 1
}

function Find-ContainingIf($node) {
    $current = $node.Parent
    while ($null -ne $current -and $current -isnot [System.Management.Automation.Language.IfStatementAst]) {
        $current = $current.Parent
    }
    return $current
}

$opencodeGuard = Find-SamePathCall '$OpencodeDir' '$SrcDir'
if ($null -eq $opencodeGuard) {
    throw 'missing source-equivalence guard for the OpenCode target'
}
$opencodeBranch = Find-ContainingIf $opencodeGuard
if ($null -eq $opencodeBranch -or
    $opencodeBranch.Extent.Text -notmatch '\$skipOpencodeCopy\s*=\s*\$true' -or
    $opencodeBranch.Extent.Text -notmatch '\$opencodeTargetReady\s*=\s*\$true') {
    throw 'OpenCode source equivalence must skip additive copy while keeping the target ready for no-op synchronization'
}

$claudeGuard = Find-SamePathCall '$ClaudeDir' '$sourceClaude'
if ($null -eq $claudeGuard) {
    throw 'missing source-equivalence guard for the Claude target'
}
$claudeBranch = Find-ContainingIf $claudeGuard
if ($null -eq $claudeBranch -or
    $claudeBranch.Extent.Text -notmatch '\$skipClaudeCopy\s*=\s*\$true' -or
    $claudeBranch.Extent.Text -notmatch '\$claudeTargetReady\s*=\s*\$true') {
    throw 'Claude source equivalence must skip additive copy while keeping the target ready for no-op synchronization'
}
`);
  const output = `${result.stdout}\n${result.stderr}`;

  assert.equal(result.status, 0, `PowerShell source-equivalence guards failed\n${output}`);
});

test("PowerShell bootstrap retires the files the repo no longer ships, after the OpenCode copy", {
  skip: pwshSkipReason,
}, () => {
  const windowsPaths = retiredOpencodePaths.map((path) => `'${path.replaceAll("/", "\\")}'`).join(", ");
  const result = runPowerShellAstAssertions(`
$functions = @($ast.FindAll({
    param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Move-RetiredOpencodeFiles'
}, $true))
if ($functions.Count -ne 1) { throw "expected one Move-RetiredOpencodeFiles, found $($functions.Count)" }
$body = $functions[0].Extent.Text
foreach ($path in @(${windowsPaths})) {
    if (-not $body.Contains($path)) { throw "Move-RetiredOpencodeFiles does not retire $path" }
}
if (-not $body.Contains('.settings-opencode-retired') -or -not $body.Contains('Move-Item')) {
    throw 'retired files must be moved into the backup folder, never deleted'
}
$calls = @($ast.FindAll({
    param($node)
    $node -is [System.Management.Automation.Language.CommandAst] -and $node.GetCommandName() -eq 'Move-RetiredOpencodeFiles'
}, $true))
if ($calls.Count -ne 1) { throw "expected one Move-RetiredOpencodeFiles call, found $($calls.Count)" }
$copies = @($ast.FindAll({
    param($node)
    $node -is [System.Management.Automation.Language.CommandAst] -and $node.GetCommandName() -eq 'Copy-Tree'
}, $true))
$lastCopyEnd = ($copies | ForEach-Object { $_.Extent.EndOffset } | Measure-Object -Maximum).Maximum
if ($null -eq $lastCopyEnd -or $calls[0].Extent.StartOffset -le $lastCopyEnd) {
    throw 'retired files must be moved after the OpenCode copy'
}
`);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});

test("the repo no longer ships the retired OpenCode files, and install.sh retires each one", () => {
  assert.deepEqual(retiredOpencodePaths.filter((path) => existsSync(join(repoRoot, path))), []);
  const installer = readRepoFile("install.sh");
  for (const path of retiredOpencodePaths) {
    assert.ok(installer.includes(`    ${path}\n`), `install.sh must retire ${path}`);
  }
});

test("OpenCode reinstall moves retired files out of discovery and keeps them in a backup", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-retired-"));
  try {
    const projectDir = join(tmpRoot, "project");
    const homeDir = join(tmpRoot, "home");
    const fakeBin = join(tmpRoot, "bin");
    const opencodeDir = join(homeDir, ".config", "opencode");
    const userHelper = join(tmpRoot, "user-notification-gate.ts");
    mkdirSync(projectDir);
    mkdirSync(fakeBin);
    mkdirSync(join(opencodeDir, "plugins", "llm-metrics-lib"), { recursive: true });
    mkdirSync(join(opencodeDir, "tui-plugins"), { recursive: true });
    writeFakeNpm(fakeBin);
    useRealNode(fakeBin);
    writeFileSync(join(opencodeDir, "plugins", "notification.ts"), "// old notification plugin\n");
    writeFileSync(join(opencodeDir, "plugins", "llm-metrics-lib", "format.ts"), "// old metrics lib\n");
    writeFileSync(join(opencodeDir, "tui-plugins", "llm-metrics.tsx"), "// old metrics tui\n");
    writeFileSync(userHelper, "// user-owned symlink target\n");
    symlinkSync(userHelper, join(opencodeDir, "plugins", "notification-gate.ts"));

    const result = spawnSync("bash", [installerPath, "--yes", "--no-claude"], {
      cwd: projectDir,
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: homeDir,
        PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
        SHELL: "/bin/zsh",
      },
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);

    for (const path of ["plugins/notification.ts", "plugins/llm-metrics-lib", "tui-plugins/llm-metrics.tsx", "plugins/notification-gate.ts"]) {
      assert.equal(existsSync(join(opencodeDir, path)), false, `${path} must leave plugin discovery`);
    }
    const retiredRoot = join(opencodeDir, ".settings-opencode-retired");
    const [stamp] = readdirSync(retiredRoot);
    const backup = join(retiredRoot, stamp ?? "");
    assert.equal(lstatSync(backup).mode & 0o777, 0o700);
    assert.equal(readFileSync(join(backup, "plugins", "notification.ts"), "utf8"), "// old notification plugin\n");
    assert.equal(readFileSync(join(backup, "plugins", "llm-metrics-lib", "format.ts"), "utf8"), "// old metrics lib\n");
    assert.equal(readlinkSync(join(backup, "plugins", "notification-gate.ts")), userHelper);
    assert.equal(readFileSync(userHelper, "utf8"), "// user-owned symlink target\n");
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

function withoutInstallerExcludes(entries: Record<string, string>): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [key, value] of Object.entries(entries)) {
    const parts = key.replace(/\/$/, "").split("/");
    const base = parts.at(-1) ?? "";
    if (
      parts.includes("assets")
      || parts.includes("__tests__")
      || parts.includes("__mocks__")
      || base === ".DS_Store"
      || base.endsWith(".log")
      || base.includes(".bak")
      || /\.test\.[^/]+$/.test(base)
      || /\.spec\.[^/]+$/.test(base)
    ) {
      continue;
    }
    kept[key] = value;
  }
  return kept;
}

function collectEntries(root: string): Record<string, string> {
  const entries: Record<string, string> = {};
  collectEntry(root, root, entries);
  return entries;
}

function collectEntry(
  root: string,
  path: string,
  entries: Record<string, string>,
): void {
  const relativePath = relative(root, path) || ".";
  const stats = lstatSync(path);

  if (stats.isDirectory()) {
    entries[`${relativePath}/`] = "directory";
    for (const child of readdirSync(path).sort()) {
      collectEntry(root, join(path, child), entries);
    }
    return;
  }

  if (stats.isSymbolicLink()) {
    entries[relativePath] = `symlink:${readlinkSync(path)}`;
    return;
  }

  entries[relativePath] = `file:${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
}

function fingerprintTree(root: string): string {
  const hash = createHash("sha256");
  const walk = (dir: string, prefix: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) hash.update(`link:${rel}:${readlinkSync(full)}`);
      else if (stat.isDirectory()) walk(full, rel);
      else {
        hash.update(`file:${rel}`);
        hash.update(readFileSync(full));
      }
    }
  };
  walk(root, "");
  return hash.digest("hex");
}

function seedProjectOverlay(projectDir: string, ruleName: string): void {
  const write = (rel: string, text: string): void => {
    const full = join(projectDir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  };
  write("KEEP.txt", "keep\n");
  write("src/app.ts", "export const n = 1;\n");
  write(".harness-local/exclude", "# replaced by the project ddd skill\nangular-ddd\nskills/dotnet-ddd\n");
  write(".harness-local/AGENTS.md", "Project AGENTS overlay.\n");
  write(".harness-local/.claude/CLAUDE.md", "project claude overlay\n");
  write(".harness-local/.claude/skills/ddd/SKILL.md", "project ddd\n");
  write(".harness-local/.opencode/skills/ddd/SKILL.md", "project ddd\n");
  write(".harness-local/.agents/skills/ddd/SKILL.md", "project ddd\n");
  write(`.harness-local/.cursor/rules/${ruleName}`, "project cursor rule\n");
  write("scripts/check-domain-rules.sh", "#!/bin/bash\nprintf ran >> \"$HARNESS_PROJECT_ROOT/ran.txt\"\nexit 1\n");
  chmodSync(join(projectDir, "scripts/check-domain-rules.sh"), 0o755);
}

function pluginDirs(projectDir: string): string {
  const settings = JSON.parse(readFileSync(join(projectDir, ".claude/settings.json"), "utf8")) as {
    env: { CLAUDE_CODE_PLUGIN_DIRS: string };
  };
  return settings.env.CLAUDE_CODE_PLUGIN_DIRS;
}

function assertRelativeLocalPaths(projectDir: string, variant: "monolith" | "conductor"): void {
  const dirs = pluginDirs(projectDir);
  const entries = dirs.split(":").filter(Boolean);
  assert.equal(entries.includes("./.claude/mods/autonomy-status"), true, dirs);
  assert.equal(entries.includes("~/.claude/mods/autonomy-status"), false, dirs);
  assert.equal(entries.some((entry) => entry.startsWith("/") && entry.includes("/.claude/mods/autonomy-status")), false, dirs);
  if (variant === "monolith") {
    const opencode = readFileSync(join(projectDir, ".opencode/opencode.jsonc"), "utf8");
    assert.match(opencode, /"\.opencode\/instructions\/monolith\.md"/);
    assert.equal(opencode.includes(join(projectDir, ".opencode", "instructions", "monolith.md")), false);
  }
}

function assertProjectOverlay(projectDir: string, variant: "monolith" | "conductor"): void {
  assert.equal(readFileSync(join(projectDir, "AGENTS.md"), "utf8"), "Project AGENTS overlay.\n");
  assert.equal(readFileSync(join(projectDir, ".claude/CLAUDE.md"), "utf8"), "project claude overlay\n");
  for (const root of [".claude", ".opencode", ".agents"]) {
    assert.equal(readFileSync(join(projectDir, root, "skills/ddd/SKILL.md"), "utf8"), "project ddd\n");
    assert.equal(existsSync(join(projectDir, root, "skills/angular-ddd")), false, root);
    assert.equal(existsSync(join(projectDir, root, "skills/dotnet-ddd")), false, root);
  }
  assert.equal(readFileSync(join(projectDir, "KEEP.txt"), "utf8"), "keep\n");
  assert.equal(readFileSync(join(projectDir, "src/app.ts"), "utf8"), "export const n = 1;\n");
  const rule = variant === "monolith" ? "monolith.mdc" : "conductor.mdc";
  assert.equal(readFileSync(join(projectDir, ".cursor/rules", rule), "utf8"), "project cursor rule\n");
  assert.equal(readFileSync(join(projectDir, ".cursor/.harness-variant"), "utf8").trim(), variant);
  const settingsText = readFileSync(join(projectDir, ".claude/settings.json"), "utf8");
  assert.match(settingsText, /bash \\"\$CLAUDE_PROJECT_DIR\/\.claude\/hooks\/domain-rules\.sh\\"/);
  assert.doesNotMatch(settingsText, /bash \.\/\.claude\/hooks\//);
  // OpenCode 2 loads every plugin folder on its own; the config does not list them.
  assert.ok(existsSync(join(projectDir, ".opencode/plugins/domain-rules/index.ts")));
  assertRelativeLocalPaths(projectDir, variant);
  const ran = spawnSync("bash", [join(projectDir, ".claude/hooks/domain-rules.sh")], {
    cwd: projectDir,
    encoding: "utf8",
  });
  assert.equal(ran.status, 0, `${ran.stdout}\n${ran.stderr}`);
  assert.equal(existsSync(join(projectDir, "ran.txt")), false);
}

function installLocalVariant(variant: "monolith" | "conductor"): void {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-overlay-"));
  try {
    const projectDir = join(tmpRoot, "project");
    const homeDir = join(tmpRoot, "home");
    const fakeBin = join(tmpRoot, "bin");
    mkdirSync(projectDir);
    mkdirSync(homeDir);
    mkdirSync(fakeBin);
    writeFakeNpm(fakeBin);
    useRealNode(fakeBin);
    seedProjectOverlay(projectDir, variant === "monolith" ? "monolith.mdc" : "conductor.mdc");
    const owned = fingerprintTree(join(projectDir, ".harness-local"));
    const env = {
      ...process.env,
      HOME: homeDir,
      PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
      SHELL: "/bin/zsh",
    };
    delete env.HARNESS_VARIANT;

    const status = spawnSync("bash", [installerPath, "--local", "--status"], {
      cwd: projectDir,
      encoding: "utf8",
      env,
    });
    assert.equal(status.status, 0, `${status.stdout}\n${status.stderr}`);
    assert.match(status.stdout, /skill angular-ddd/);
    assert.match(status.stdout, /skill dotnet-ddd/);
    assert.match(status.stdout, /file \.claude\/CLAUDE\.md/);
    assert.match(status.stdout, /domain-rules: disabled/);
    assert.equal(existsSync(join(projectDir, ".opencode")), false);
    assert.equal(fingerprintTree(join(projectDir, ".harness-local")), owned);

    const firstArgs = variant === "monolith"
      ? ["--local", "--yes"]
      : ["--local", "--yes", "--variant", "conductor"];
    // A later --yes without an explicit variant leaves an existing local tree
    // untouched. Re-vendoring passes the variant again.
    const secondArgs = ["--local", "--yes", "--variant", variant];
    const install = (label: string, args: string[]) => {
      const result = spawnSync("bash", [installerPath, ...args], {
        cwd: projectDir,
        encoding: "utf8",
        env,
      });
      assert.equal(result.status, 0, `${label}\n${result.stdout}\n${result.stderr}`);
    };
    install("first", firstArgs);
    assertProjectOverlay(projectDir, variant);
    assert.equal(pluginDirs(projectDir), "./.claude/mods/autonomy-status");
    assert.equal(fingerprintTree(join(projectDir, ".harness-local")), owned);
    const settingsPath = join(projectDir, ".claude/settings.json");
    const settings = JSON.parse(readFileSync(settingsPath, "utf8")) as {
      env: { CLAUDE_CODE_PLUGIN_DIRS: string };
    };
    settings.env.CLAUDE_CODE_PLUGIN_DIRS = [
      join(projectDir, ".claude/mods/autonomy-status"),
      "~/.claude/mods/autonomy-status",
      "/opt/other-plugin",
    ].join(":");
    writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
    writeFileSync(join(projectDir, ".claude/user-note.txt"), "user\n");
    install("second", secondArgs);
    assertProjectOverlay(projectDir, variant);
    assert.equal(pluginDirs(projectDir), "./.claude/mods/autonomy-status:/opt/other-plugin");
    assert.equal(readFileSync(join(projectDir, ".claude/user-note.txt"), "utf8"), "user\n");
    assert.equal(fingerprintTree(join(projectDir, ".harness-local")), owned);
    assert.equal(readFileSync(join(projectDir, "scripts/check-domain-rules.sh"), "utf8").includes("ran"), true);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

test("local monolith install applies the project overlay and prunes excluded skills", () => {
  installLocalVariant("monolith");
});

test("local conductor install applies the project overlay and prunes excluded skills", () => {
  installLocalVariant("conductor");
});

test("local install through a symlinked harness directory applies the overlay", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-symlink-harness-"));
  try {
    const realBase = join(tmpRoot, "private");
    const linkBase = join(tmpRoot, "tmp");
    const projectDir = join(realBase, "project");
    const homeDir = join(tmpRoot, "home");
    const fakeBin = join(tmpRoot, "bin");
    mkdirSync(projectDir, { recursive: true });
    mkdirSync(homeDir, { recursive: true });
    mkdirSync(fakeBin, { recursive: true });
    symlinkSync(realBase, linkBase);
    symlinkSync(repoRoot, join(linkBase, "harness"));
    writeFakeNpm(fakeBin);
    useRealNode(fakeBin);
    seedProjectOverlay(projectDir, "monolith.mdc");
    const env = {
      ...process.env,
      HOME: homeDir,
      PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
      SHELL: "/bin/zsh",
    };
    delete env.HARNESS_VARIANT;
    const result = spawnSync("bash", [join(linkBase, "harness", "install.sh"), "--local", "--yes"], {
      cwd: join(linkBase, "project"),
      encoding: "utf8",
      env,
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /project-local: pruned \d+, overlaid [1-9]/);
    assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /project overlay:/);
    assertProjectOverlay(projectDir, "monolith");
    assert.equal(pluginDirs(projectDir), "./.claude/mods/autonomy-status");
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("local install prints why an overlay root is skipped", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-overlay-skip-"));
  try {
    const projectDir = join(tmpRoot, "project");
    const homeDir = join(tmpRoot, "home");
    const fakeBin = join(tmpRoot, "bin");
    mkdirSync(projectDir);
    mkdirSync(homeDir);
    mkdirSync(fakeBin);
    writeFakeNpm(fakeBin);
    useRealNode(fakeBin);
    seedProjectOverlay(projectDir, "monolith.mdc");
    const env = {
      ...process.env,
      HOME: homeDir,
      PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
      SHELL: "/bin/zsh",
    };
    delete env.HARNESS_VARIANT;
    const result = spawnSync("bash", [installerPath, "--local", "--yes", "--no-opencode"], {
      cwd: projectDir,
      encoding: "utf8",
      env,
    });
    const output = `${result.stdout}\n${result.stderr}`;
    assert.equal(result.status, 0, output);
    assert.match(output, /project overlay: opencode skipped \(--no-opencode\)/);
    assert.match(result.stdout, /project-local: pruned \d+, overlaid [1-9]/);
    assert.equal(readFileSync(join(projectDir, ".claude/CLAUDE.md"), "utf8"), "project claude overlay\n");
    assert.equal(existsSync(join(projectDir, ".opencode")), false);
    assert.equal(pluginDirs(projectDir), "./.claude/mods/autonomy-status");
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

const retiredModelEnv = [
  "OPENCODE_MODEL_CONDUCTOR",
  "OPENCODE_MODEL_SUBAGENT_PLANNER",
  "OPENCODE_MODEL_SUBAGENT_WORKER",
  "OPENCODE_MODEL_SUBAGENT_MINI",
  "OPENCODE_REASONING_CONDUCTOR",
  "OPENCODE_REASONING_PRIMARY",
  "OPENCODE_REASONING_SECONDARY",
  "OPENCODE_REASONING_TERTIARY",
] as const;

function assertNoPinnedModel(configText: string, label: string): void {
  const cfg = parseJsonc(configText) as {
    model?: unknown;
    agent?: Record<string, { model?: unknown }>;
  };
  assert.equal(cfg.model, undefined, `${label} must not set a top-level model`);
  const agents = cfg.agent ?? {};
  assert.ok(Object.keys(agents).length > 0, `${label} has no agents`);
  for (const [name, agent] of Object.entries(agents)) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(agent, "model"),
      false,
      `${label} agent ${name} must inherit the session model`,
    );
  }
}

function commandsFor(
  settings: { hooks?: Record<string, Array<{ matcher?: string; hooks?: Array<{ command?: string }> }>> },
  event: string,
  matcher: string,
  script: string,
): string[] {
  const found: string[] = [];
  for (const group of settings.hooks?.[event] ?? []) {
    if ((group.matcher ?? "") !== matcher) continue;
    for (const hook of group.hooks ?? []) {
      const command = hook.command ?? "";
      if (command.endsWith(script) || command.endsWith(`${script}"`)) found.push(command);
    }
  }
  return found;
}

test("opencode.jsonc agents inherit the session model", () => {
  assertNoPinnedModel(readFileSync(join(repoRoot, "opencode.jsonc"), "utf8"), "opencode.jsonc");
});

test("reinstall drops OPENCODE_MODEL_* and OPENCODE_REASONING_* from the shell block", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-env-"));
  try {
    const projectDir = join(tmpRoot, "project");
    const homeDir = join(tmpRoot, "home");
    const fakeBin = join(tmpRoot, "bin");
    mkdirSync(projectDir);
    mkdirSync(homeDir);
    mkdirSync(fakeBin);
    writeFakeNpm(fakeBin);
    useRealNode(fakeBin);
    const rc = join(homeDir, ".bashrc");
    writeFileSync(
      rc,
      [
        "# keep",
        "# >>> settings-opencode >>>",
        ...retiredModelEnv.map((name) => `export ${name}="retired"`),
        'export SETTINGS_OPENCODE_REPO="/old"',
        "# <<< settings-opencode <<<",
        "export KEEP_ME=1",
        "",
      ].join("\n"),
    );
    const result = spawnSync("bash", [installerPath, "--yes", "--no-opencode"], {
      cwd: projectDir,
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: homeDir,
        PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
        SHELL: "/bin/bash",
      },
    });
    const output = `${result.stdout}\n${result.stderr}`;
    assert.equal(result.status, 0, output);
    const block = readFileSync(rc, "utf8");
    assert.match(block, /export KEEP_ME=1/);
    assert.match(block, /export SETTINGS_OPENCODE_REPO=/);
    assert.doesNotMatch(block, /OPENCODE_MODEL_/);
    assert.doesNotMatch(block, /OPENCODE_REASONING_/);
    assert.doesNotMatch(block, /myMistral\//);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("bootstrap.ps1 sets the auto-compaction env keys on an existing Claude settings.json", () => {
  const text = readFileSync(powerShellBootstrapPath, "utf8");
  assert.match(text, /\$ManagedClaudeEnv = @\('CLAUDE_AUTOCOMPACT_PCT_OVERRIDE', 'CLAUDE_CODE_AUTO_COMPACT_WINDOW'\)/);
  assert.match(
    text,
    /Set-ManagedClaudeEnv \(Join-Path \$sourceClaude 'settings\.json'\) \(Join-Path \$ClaudeDir 'settings\.json'\)/,
  );
});

test("Set-ManagedClaudeEnv upserts the managed env keys and keeps the user's keys", {
  skip: pwshSkipReason,
}, () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-ps-env-"));
  try {
    const src = join(tmpRoot, "src.json");
    const dst = join(tmpRoot, "dst.json");
    writeFileSync(src, readFileSync(join(repoRoot, ".claude/settings.json")));
    writeFileSync(dst, JSON.stringify({ model: "sonnet", env: { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "95", MINE: "1" }, own: true }));
    const result = runPowerShellAstAssertions(String.raw`
function Ok($m) {}
function Warn($m) { throw $m }
$assign = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq '$ManagedClaudeEnv' }, $true)
$fn = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Set-ManagedClaudeEnv' }, $true)
. ([scriptblock]::Create($assign.Extent.Text + [Environment]::NewLine + $fn.Extent.Text))
Set-ManagedClaudeEnv '${src}' '${dst}'
`);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const after = JSON.parse(readFileSync(dst, "utf8"));
    assert.equal(after.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, "250000");
    assert.equal(after.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE, "80");
    assert.equal(after.env.MINE, "1");
    assert.equal(after.model, "sonnet");
    assert.equal(after.own, true);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("PowerShell and Bash use the same local and global Claude hook ownership rules", {
  skip: pwshSkipReason,
}, () => {
  const temp = mkdtempSync(join(tmpdir(), "claude harness ps "));
  try {
    for (const local of [false, true]) {
      const target = join(temp, local ? "project" : "user", ".claude");
      mkdirSync(target, { recursive: true });
      cpSync(join(repoRoot, ".claude/hooks"), join(target, "hooks"), { recursive: true });
      const file = join(target, "settings.json");
      writeFileSync(file, JSON.stringify({ env: { USER_KEY: "keep" }, hooks: { Stop: [
        { hooks: [{ type: "command", command: "bash ~/custom.sh" }] },
      ] } }));
      const result = runPowerShellAstAssertions(String.raw`
$ErrorActionPreference = 'Stop'
function Die($m) { throw $m }
function Warn($m) { throw $m }
$env:AGENT_HARNESS_BIN_DIR = '${join(temp, "bin").replaceAll("'", "''")}'
$env:HOME = '${temp.replaceAll("'", "''")}'
$fn = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Install-ClaudeHarness' }, $true)
. ([scriptblock]::Create($fn.Extent.Text))
if (-not (Install-ClaudeHarness (Split-Path -Parent $env:SETTINGS_OPENCODE_BOOTSTRAP_UNDER_TEST) '${target.replaceAll("'", "''")}' $${local})) { throw 'runtime missing' }
`);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      const settings = JSON.parse(readFileSync(file, "utf8"));
      assert.equal(settings.env.USER_KEY, "keep");
      assert.equal(settings.env.AGENT_HARNESS_PROJECT_HOOKS, local ? "1" : undefined);
      assert.equal(settings.hooks.Stop[0].hooks[0].command, "bash ~/custom.sh");
      assert.equal(settings.hooks.SessionStart[0].hooks[0].command, local
        ? 'bash "$CLAUDE_PROJECT_DIR/.claude/hooks/commit-provenance.sh"'
        : "bash ~/.claude/hooks/dispatch.sh commit-provenance.sh");
      assert.ok(existsSync(join(target, "scripts/agent-harness/goal-state.sh")));
      assert.ok(existsSync(join(target, "evals/tasks/test-add-abs.yaml")));
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("bootstrap.ps1 clears retired model env vars and does not set Mistral defaults", () => {
  const text = readFileSync(powerShellBootstrapPath, "utf8");
  const installSection = text.slice(text.indexOf("# ------------------------------ env vars"));
  assert.notEqual(installSection.length, text.length);
  for (const name of retiredModelEnv) assert.match(text, new RegExp(name));
  assert.doesNotMatch(text, /myMistral\//);
  assert.match(installSection, /SetEnvironmentVariable\(\$name, \$null, 'User'\)/);
  assert.doesNotMatch(installSection, /SetEnvironmentVariable\(\$name, \$EnvVars/);
  const uninstallSection = text.slice(text.indexOf("if ($Uninstall)"), text.indexOf("# ------------------------------ prereqs"));
  assert.match(uninstallSection, /SetEnvironmentVariable\(\$name, \$null, 'User'\)/);
  assert.doesNotMatch(uninstallSection, /never persisted them/);
  assert.doesNotMatch(uninstallSection, /-not \$Local/);
});

test("local monolith install is model-free, dedupes project hooks, and keeps shebang scripts executable", () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), "settings-opencode-local-model-"));
  try {
    const projectDir = join(tmpRoot, "project");
    const homeDir = join(tmpRoot, "home");
    const fakeBin = join(tmpRoot, "bin");
    mkdirSync(projectDir);
    mkdirSync(homeDir);
    mkdirSync(fakeBin);
    writeFakeNpm(fakeBin);
    useRealNode(fakeBin);
    const settingsPath = join(projectDir, ".claude/settings.json");
    mkdirSync(dirname(settingsPath), { recursive: true });
    writeFileSync(
      settingsPath,
      `${JSON.stringify({
        hooks: {
          SessionStart: [
            { hooks: [{ type: "command", command: 'bash "$CLAUDE_PROJECT_DIR/.claude/hooks/kpi-emit.sh"' }] },
            { hooks: [{ type: "command", command: "bash ./.claude/hooks/kpi-emit.sh" }] },
          ],
          PostToolUse: [
            {
              matcher: "*",
              hooks: [{ type: "command", command: 'bash "$CLAUDE_PROJECT_DIR/.claude/hooks/kpi-emit.sh"' }],
            },
            { hooks: [{ type: "command", command: "bash ./.claude/hooks/kpi-emit.sh" }] },
          ],
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [
                { type: "command", command: 'bash "$CLAUDE_PROJECT_DIR/.claude/hooks/autonomy-git-guard.sh"' },
                { type: "command", command: "/opt/own/hook.sh" },
              ],
            },
            {
              matcher: "Edit|Write|MultiEdit",
              hooks: [{ type: "command", command: "bash ./.claude/hooks/domain-rules.sh" }],
            },
          ],
        },
      }, null, 2)}\n`,
    );
    const result = spawnSync("bash", [installerPath, "--local", "--yes", "monolith"], {
      cwd: projectDir,
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: homeDir,
        PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
        SHELL: "/bin/bash",
      },
    });
    const output = `${result.stdout}\n${result.stderr}`;
    assert.equal(result.status, 0, output);
    assertNoPinnedModel(readFileSync(join(projectDir, ".opencode/opencode.jsonc"), "utf8"), "local monolith");
    assert.doesNotMatch(output, /OPENCODE_MODEL_/);
    assert.doesNotMatch(output, /OPENCODE_REASONING_/);
    const settings = JSON.parse(readFileSync(settingsPath, "utf8")) as {
      hooks: Record<string, Array<{ matcher?: string; hooks?: Array<{ command?: string }> }>>;
    };
    const projectKpi = 'bash "$CLAUDE_PROJECT_DIR/.claude/hooks/kpi-emit.sh"';
    assert.deepEqual(commandsFor(settings, "SessionStart", "", "kpi-emit.sh"), [projectKpi]);
    const postKpi = (settings.hooks.PostToolUse ?? []).flatMap((group) =>
      (group.hooks ?? [])
        .map((hook) => hook.command ?? "")
        .filter((command) => command.endsWith("kpi-emit.sh") || command.endsWith('kpi-emit.sh"')),
    );
    assert.deepEqual(postKpi, [projectKpi]);
    assert.deepEqual(
      commandsFor(settings, "PreToolUse", "Bash", "autonomy-git-guard.sh"),
      ['bash "$CLAUDE_PROJECT_DIR/.claude/hooks/autonomy-git-guard.sh"'],
    );
    assert.deepEqual(
      commandsFor(settings, "PreToolUse", "Edit|Write|MultiEdit", "domain-rules.sh"),
      ['bash "$CLAUDE_PROJECT_DIR/.claude/hooks/domain-rules.sh"'],
    );
    const commands = JSON.stringify(settings);
    assert.equal(commands.includes("bash ./.claude/hooks/"), false);
    assert.equal(commands.includes("/opt/own/hook.sh"), true);
    const runScript = join(projectDir, ".opencode/scripts/agent-harness/test/run.sh");
    assert.equal(statSync(runScript).mode & 0o111, 0o111);
    assert.equal(statSync(join(projectDir, ".opencode/package.json")).mode & 0o111, 0);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});
