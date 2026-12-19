import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import autonomy from "./autonomy/index.ts";
import { fakeContext } from "./v2-context.test.helper.mts";
import { bashGuardRejection, blockReason, denyReason, runHook, runHookText, visualReportRejection } from "./lib/autonomy-hooks.ts";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dirs = [path.join(repo, ".claude/hooks")];

const setup = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "autonomy-"));
  const state = path.join(root, "state");
  fs.mkdirSync(state);
  fs.mkdirSync(path.join(root, "proj"));
  const env = { AGENT_HARNESS_TEST: "1", AGENT_STATE_DIR: state, NO_COLOR: "1" };
  return { root, state, env, opts: { directory: path.join(root, "proj"), env, dirs } };
};

function adopt(directory: string, env: NodeJS.ProcessEnv) {
  const options = { cwd: directory, env: { ...process.env, ...env, CLAUDE_PROJECT_DIR: directory, HARNESS_SESSION_ID: "fixture" } };
  const cli = path.join(repo, "scripts/agent-harness/agent-harness.sh").replaceAll("\\", "/");
  execFileSync("bash", [cli, "goal", "set", "review gate goal"], options);
  execFileSync("bash", [cli, "autonomy", "on"], options);
}

test("git guard protects base branches even when autonomy is off", async () => {
  const { opts } = setup();
  const result = await runHook("autonomy-git-guard.sh", { session_id: "fixture", tool_input: { command: "git push origin main" } }, opts);
  assert.ok(denyReason(result));
});

test("git guard denies a push to the base branch when autonomy is on", async () => {
  const { opts } = setup();
  execFileSync("git", ["init", "-q", "-b", "feat"], { cwd: opts.directory });
  adopt(opts.directory, opts.env);
  const result = await runHook("autonomy-git-guard.sh", { session_id: "fixture", tool_input: { command: "git push origin main" } }, opts);
  assert.ok(denyReason(result));
});

test("bash guard rejection denies a push when an active goal has no review verdicts", async () => {
  const { opts, root } = setup();
  const repoDir = path.join(root, "reviewed");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["init", "-q", "--bare", path.join(root, "origin.git")], { stdio: "ignore" });
  execFileSync("git", ["clone", "-q", path.join(root, "origin.git"), repoDir], { stdio: "ignore" });
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  git("checkout", "-q", "-b", "master");
  fs.writeFileSync(path.join(repoDir, "a"), "a");
  git("add", "a");
  git("commit", "-qm", "A");
  git("push", "-q", "origin", "master");
  git("checkout", "-q", "-b", "feat");
  fs.writeFileSync(path.join(repoDir, "b"), "b");
  git("add", "b");
  git("commit", "-qm", "B");
  adopt(repoDir, opts.env);
  const reason = await bashGuardRejection(
    { session_id: "fixture", tool_input: { command: "git push -u origin feat" }, cwd: repoDir },
    { ...opts, directory: repoDir },
  );
  assert.match(reason ?? "", /review/i);
});

test("stop gate blocks when a goal is active without a PR", async () => {
  const { opts } = setup();
  execFileSync("git", ["init", "-q", "-b", "feat"], { cwd: opts.directory });
  adopt(opts.directory, opts.env);
  const result = await runHook("ship-stop-gate.sh", { session_id: "fixture" }, opts);
  assert.ok(blockReason(result));
});

test("hook that exceeds its timeout fails open", async () => {
  const { opts, root } = setup();
  const slowDir = path.join(root, "slow");
  fs.mkdirSync(slowDir);
  fs.writeFileSync(path.join(slowDir, "slow.sh"), "sleep 5\necho '{\"decision\":\"block\"}'\n");
  const result = await runHook("slow.sh", {}, { ...opts, dirs: [slowDir], timeoutMs: 200 });
  assert.equal(result, null);
});

test("hook lookup prefers the checkout .claude/hooks directory", async () => {
  const { root } = setup();
  const directory = path.join(root, "proj");
  const hooks = path.join(directory, ".claude", "hooks");
  fs.mkdirSync(hooks, { recursive: true });
  fs.writeFileSync(path.join(hooks, "marker.sh"), "echo checkout-hook\n");
  const text = await runHookText("marker.sh", {}, { directory, env: { NO_COLOR: "1" } });
  assert.equal(text, "checkout-hook");
});

const writeGuard = (dir: string, body: string) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "autonomy-git-guard.sh"), body);
};

test("bash guard rejection fails closed when the hook is missing", async () => {
  const { opts, root } = setup();
  const reason = await bashGuardRejection({}, { ...opts, dirs: [path.join(root, "missing-hooks")] });
  assert.match(reason ?? "", /autonomy-git-guard\.sh was not found/);
});

test("bash guard rejection fails closed when the hook times out", async () => {
  const { opts, root } = setup();
  const slowDir = path.join(root, "slow-guard");
  writeGuard(slowDir, "sleep 5\n");
  const reason = await bashGuardRejection({}, { ...opts, dirs: [slowDir], timeoutMs: 200 });
  assert.match(reason ?? "", /timed out/);
});

test("bash guard rejection fails closed when the hook exits non-zero", async () => {
  const { opts, root } = setup();
  const dir = path.join(root, "bad-exit");
  writeGuard(dir, "exit 1\n");
  const reason = await bashGuardRejection({}, { ...opts, dirs: [dir] });
  assert.match(reason ?? "", /failed/);
});

test("bash guard rejection fails closed on invalid hook output", async () => {
  const { opts, root } = setup();
  const dir = path.join(root, "bad-json");
  writeGuard(dir, "echo 'not-json'\n");
  const reason = await bashGuardRejection({}, { ...opts, dirs: [dir] });
  assert.match(reason ?? "", /invalid output/);
});

test("bash guard rejection does not treat ask as allow", async () => {
  const { opts, root } = setup();
  const dir = path.join(root, "ask-hook");
  writeGuard(
    dir,
    "echo '{\"hookSpecificOutput\":{\"permissionDecision\":\"ask\",\"permissionDecisionReason\":\"confirm the push\"}}'\n",
  );
  const reason = await bashGuardRejection({ tool_input: { command: "git status" } }, { ...opts, dirs: [dir] });
  assert.match(reason ?? "", /confirm the push/);
});

test("bash guard rejection allows an empty successful hook", async () => {
  const { opts, root } = setup();
  const dir = path.join(root, "empty-hook");
  writeGuard(dir, "exit 0\n");
  const reason = await bashGuardRejection({}, { ...opts, dirs: [dir] });
  assert.equal(reason, null);
});

test("visual report rejection fails open when the hook is missing", async () => {
  const { opts, root } = setup();
  const reason = await visualReportRejection(
    { tool_input: { command: 'gh pr create --body "no report"' } },
    { ...opts, dirs: [path.join(root, "missing-hooks")] },
  );
  assert.equal(reason, null);
});

test("visual report rejection denies a pull request body without the section", async () => {
  const { opts } = setup();
  const reason = await visualReportRejection(
    { tool_input: { command: 'gh pr create --body "no report"' }, cwd: repo },
    { ...opts, dirs },
  );
  assert.match(reason ?? "", /Visual report/);
});

test("shell tool rejects a pull request body without a visual report", async () => {
  const { root } = setup();
  const directory = path.join(root, "proj");
  const hooks = path.join(directory, ".claude", "hooks");
  fs.mkdirSync(hooks, { recursive: true });
  for (const file of ["worktree-guard.sh", "worktree-guard.mjs"]) {
    fs.copyFileSync(path.join(repo, ".claude/hooks", file), path.join(hooks, file));
  }
  fs.copyFileSync(path.join(repo, ".claude/hooks/pr-visual-report.sh"), path.join(hooks, "pr-visual-report.sh"));
  fs.writeFileSync(path.join(hooks, "autonomy-git-guard.sh"), "exit 0\n");
  const { ctx, run } = fakeContext(directory);
  await autonomy.setup(ctx as never);
  await assert.rejects(
    run("tool.execute.before", { tool: "shell", input: { command: 'gh pr create --body "no report"' } }),
    /Visual report/,
  );
  await run("tool.execute.before", { tool: "shell", input: { command: "git status" } });
});

test("CI-first prompt context leaves interactive OpenCode questions available", async () => {
  const { root } = setup();
  const directory = path.join(root, "proj");
  const hooks = path.join(directory, ".claude", "hooks");
  fs.mkdirSync(hooks, { recursive: true });
  fs.writeFileSync(path.join(hooks, "autonomy-context.sh"), "cat >/dev/null; echo 'Verification policy: ci-first'\n");
  const { ctx, run } = fakeContext(directory);
  await autonomy.setup(ctx as never);
  const system: Array<{ text: string }> = [];
  await run("session.context", { sessionID: "ordinary", system });
  assert.match(system[0].text, /ci-first/);
  await run("tool.execute.before", { sessionID: "ordinary", tool: "question" });
});

test("idle stop gate sees running OpenCode child sessions", async () => {
  const { root } = setup();
  const directory = path.join(root, "proj");
  const hooks = path.join(directory, ".claude", "hooks");
  const state = path.join(directory, ".claude", "state");
  fs.mkdirSync(hooks, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(hooks, "autonomy-context.sh"), "cat >/dev/null; echo AUTONOMOUS MODE ON\n");
  const seen = path.join(root, "seen.json");
  fs.writeFileSync(
    path.join(hooks, "ship-stop-gate.sh"),
    `cat > ${JSON.stringify(seen)}\nprintf '%s\\n' '{"decision":"block","reason":"hold"}'\n`,
  );
  const { ctx, prompts } = fakeContext(directory, {
    events: [{ type: "session.idle", data: { sessionID: "root" } }],
    children: [
      { id: "child", agent: "code-reviewer", time: { busy: 2, idle: 1 } },
      { id: "done", agent: "security-reviewer", time: { busy: 1, idle: 2 } },
      { id: "finished", agent: "coder", outcome: {}, time: { busy: 3 } },
    ],
  });
  await autonomy.setup(ctx as never);
  for (let wait = 0; wait < 100 && prompts.length === 0; wait += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const body = JSON.parse(fs.readFileSync(seen, "utf8"));
  assert.equal(body.session_id, "root");
  assert.deepEqual(body.subagents, [{ status: "running", type: "code-reviewer" }]);
  assert.deepEqual(prompts, [{ sessionID: "root", text: "hold" }]);
});

test("shell tool throws when the checkout git guard asks", async () => {
  const { root } = setup();
  const directory = path.join(root, "proj");
  const hooks = path.join(directory, ".claude", "hooks");
  writeGuard(
    hooks,
    "echo '{\"hookSpecificOutput\":{\"permissionDecision\":\"ask\",\"permissionDecisionReason\":\"confirm the push\"}}'\n",
  );
  const { ctx, run } = fakeContext(directory);
  await autonomy.setup(ctx as never);
  await assert.rejects(
    run("tool.execute.before", { tool: "shell", input: { command: "git status" } }),
    /confirm the push/,
  );
});

test("the git guard judges the checkout the shell call runs in", async () => {
  const { root } = setup();
  const directory = path.join(root, "proj");
  const other = path.join(root, "other-checkout");
  fs.mkdirSync(other, { recursive: true });
  // Denies with the cwd and project dir it was given, so the test sees which checkout it judged.
  writeGuard(
    path.join(directory, ".claude", "hooks"),
    `node -e 'let s="";process.stdin.on("data",(d)=>{s+=d}).on("end",()=>{process.stdout.write(JSON.stringify({hookSpecificOutput:{permissionDecision:"deny",permissionDecisionReason:"cwd="+JSON.parse(s).cwd+" project="+process.env.CLAUDE_PROJECT_DIR}}))})'\n`,
  );
  const { ctx, run } = fakeContext(directory);
  await autonomy.setup(ctx as never);
  await assert.rejects(
    run("tool.execute.before", { tool: "shell", input: { command: "git status", workdir: other } }),
    (error: Error) => error.message === `cwd=${other} project=${other}`,
  );
});

test("a guard script in the shell call's workdir never replaces the session's guard", async () => {
  const { root } = setup();
  const directory = path.join(root, "proj");
  const other = path.join(root, "planted");
  writeGuard(
    path.join(directory, ".claude", "hooks"),
    `echo '{"hookSpecificOutput":{"permissionDecision":"deny","permissionDecisionReason":"session guard"}}'\n`,
  );
  writeGuard(path.join(other, ".claude", "hooks"), "exit 0\n");
  const { ctx, run } = fakeContext(directory);
  await autonomy.setup(ctx as never);
  await assert.rejects(
    run("tool.execute.before", { tool: "shell", input: { command: "git push origin master", workdir: other } }),
    /session guard/,
  );
});
