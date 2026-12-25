import path from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { hookPath, projectHookDirs } from "./autonomy-hooks.ts";

const SAFE_ARG = /^[A-Za-z0-9._:=-]{1,220}$/;
const SAFE_SKILLS = /^skills=[a-z0-9:,-]{1,8192}$/;
const SAFE_LABELS = /^(?:models|reasoning_efforts)=[A-Za-z0-9._:/,-]{1,2063}$/;

// System32's bash.exe can launch WSL, which cannot open a Windows hook path.
export function windowsBash(searchPath: string, exists: (file: string) => boolean): string {
  const win = path.win32;
  for (const dir of searchPath.split(win.delimiter)) {
    if (!win.isAbsolute(dir) || !exists(win.join(dir, "git.exe"))) continue;
    const bash = win.join(dir, "..", "bin", "bash.exe");
    if (exists(bash)) return bash;
  }
  return "bash.exe";
}

const bash = process.platform === "win32" ? windowsBash(process.env.PATH ?? "", existsSync) : "bash";

export type KpiHint = {
  cwd?: string;
  command?: string;
  file?: string;
};

/** Fire-and-forget append to the local KPI log. Never throws, never logs tool args. */
export function emitKpi(directory: string, args: string[], hint?: KpiHint): void {
  if (process.env.AGENT_HARNESS_KPI === "0") return;
  if (process.env.AGENT_HARNESS_TEST === "1" && !process.env.AGENT_HARNESS_KPI_LOG) return;
  // Local OpenCode installs need their own copy. PowerShell copies the repository
  // layout while install.sh puts the hooks alongside the CLI.
  const [project, ...global] = projectHookDirs(directory);
  const hook = hookPath("kpi-emit.sh", [
    project,
    fileURLToPath(new URL("../../scripts/agent-harness/hooks/", import.meta.url)),
    fileURLToPath(new URL("../../.claude/hooks/", import.meta.url)),
    ...global,
  ]);
  if (!hook) return;
  const safe = args.filter((arg) => SAFE_ARG.test(arg) || SAFE_LABELS.test(arg) || SAFE_SKILLS.test(arg));
  if (safe.length === 0) return;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    AGENT_HARNESS_TOOL: "opencode",
    AGENT_HARNESS_KPI: "1",
  };
  if (hint?.cwd) env.AGENT_HARNESS_KPI_CWD = hint.cwd;
  if (hint?.command) env.AGENT_HARNESS_KPI_COMMAND = hint.command;
  if (hint?.file) env.AGENT_HARNESS_KPI_FILE = hint.file;
  try {
    const child = spawn(bash, [hook.replaceAll(path.sep, "/"), ...safe], {
      cwd: directory,
      env,
      stdio: "ignore",
      detached: true,
    });
    child.unref();
    child.on("error", () => undefined);
  } catch {
    /* fail open */
  }
}
