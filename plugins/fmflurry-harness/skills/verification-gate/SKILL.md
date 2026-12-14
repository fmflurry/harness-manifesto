---
name: verification-gate
description: "Check independent evidence before reporting success. Respect local and CI-first project policies."
---

# Verification

Before verification, use the `eval-create` skill on changed rules, ADRs, skills, critical journeys or confirmed agent mistakes. Check for coverage gaps and draft missing cases for human review.

Follow the repository's verification instructions. Read `agent-harness verification-policy` or
`.claude/agent-harness.json` in the target checkout. Honor explicitly required `verify` commands.

- `local` (default): independently run the affected build or typecheck, lint and relevant tests.
- `ci-first`: run focused checks locally. Leave expensive builds and broad suites to CI unless explicitly requested.
  Check the required results for this exact commit. Report pending, missing or failed CI and any unpushed changes.
  Never claim full verification on a different revision or while checks are pending.

Report commands, outcomes, and gaps. Neither the Stop hook nor a subagent summary proves the build passed.

## Local command selection

Prefer the project's own instructions, scripts and `verify-this` override. Review commands before
running them. Scope checks to the affected projects. For local verification without a project recipe:

1. Detect the project type from manifests present in cwd (search recursively, not only at root — `.csproj`, `pom.xml`, `build.gradle*`, etc. often live in subdirs):
   - `angular.json` / `tsconfig.json` / `package.json` → TS/Angular
   - `Cargo.toml` → Rust
   - `go.mod` → Go
   - `pyproject.toml` (with mypy/pyright config) → Python
   - `pom.xml` → Java/Maven
   - `build.gradle` / `build.gradle.kts` → Java or Kotlin/Gradle (check `settings.gradle*` + presence of `*.kt` vs `*.java` to disambiguate; Kotlin Multiplatform falls under Kotlin)
   - `*.sln` / `*.slnx` / `*.slnf` / `*.csproj` / `*.fsproj` / `*.vbproj` / `global.json` / `Directory.Build.props` → .NET (C#/F#/VB). `.slnx` is the XML-based format (default in .NET 10 SDK, supported since 9.0.200); `.slnf` is a solution filter referencing a `.sln`/`.slnx`
2. Run the matching independent verification yourself (do not trust a subagent's self-report):
   - TS/Angular: `npx tsc --noEmit --pretty false`
   - Rust: `cargo check --message-format=short`
   - Go: `go build ./...`
   - Python: `mypy .` or `pyright`
   - Java/Maven: `mvn -q -DskipTests compile` (multi-module: run from repo root, Maven recurses)
   - Java/Gradle: `./gradlew --offline compileJava compileTestJava -x test` (or `compileKotlin` for Kotlin)
   - .NET: `dotnet build --nologo -clp:ErrorsOnly --no-restore` (run `dotnet restore` first if `obj/` is missing); pass the explicit path for a solution: `dotnet build path/to/Solution.sln` or `dotnet build path/to/Solution.slnx` (SDK 9.0.200+ required for `.slnx`)
3. When a `scripts.lint` entry exists in `package.json`, run `<pm> run lint` (auto-detect package manager: `bun.lock`/`bun.lockb` → `bun`; `pnpm-lock.yaml` → `pnpm`; `yarn.lock` → `yarn`; else `npm`). Lint errors are **blocking** — treat them exactly like build errors: fix before claiming "done".
4. When the diff changes behavior, also run the tests covering the changed files (e.g. `dotnet test --filter <Class>`, `npx vitest related <files> --run`, `npx jest --findRelatedTests <files>`) or use the `run` skill for UI changes; a compile proves nothing about behavior.

## Reporting

Explain failures and fix regressions before claiming success. Use a clean baseline to establish
pre-existing failures without disturbing user edits. Include short, relevant excerpts. If verification
was skipped by request or no command applies, say why. For documentation changes check links,
examples and rendering as applicable. Never label unverified changes green.
