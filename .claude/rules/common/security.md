---
paths:
  - "**/*.ts"
  - "**/*.tsx"
  - "**/*.js"
  - "**/*.jsx"
  - "**/*.mjs"
  - "**/*.cjs"
  - "**/*.cs"
  - "**/*.py"
  - "**/*.go"
  - "**/*.rs"
  - "**/*.java"
  - "**/*.kt"
---
# Security Guidelines

A secret scanner owns hardcoded secrets. `npm audit` (or the stack equivalent) owns known vulnerable dependencies. Parameterized queries and the output encoder own SQL injection and XSS when the stack has them. Do not restate those checks in prose.

why-not-tooled: authorization, CSRF, rate limits, and what an error message may reveal are not one analyzer across stacks.

## Checks the tools do not cover

Before a commit that changes auth, input handling, or error responses:

- [ ] Authentication and authorization verified for the new path
- [ ] Loopback-trusted APIs enforce `Origin` and `Host` checks globally at the auth boundary (not piecemeal per route) against cross-origin and DNS-rebinding attacks
- [ ] CSRF protection enabled where the stack uses cookies
- [ ] Rate limiting on new endpoints, with strict dedicated limits on unauthenticated auth/pairing redemption routes
- [ ] Served web apps and privileged desktop webviews (Tauri/Electron) emit a CSP with explicit `default-src` and `script-src` (no omitted script directives)
- [ ] Error messages don't leak sensitive data
- [ ] User input is validated at the boundary
- [ ] Required secrets come from the environment or a secret manager and are checked at startup
- [ ] Lock files are committed (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`). CI uses a frozen install (`npm ci`, `yarn install --frozen-lockfile`, `pnpm install --frozen-lockfile`). `node_modules` stays untracked
- [ ] Any secret that may have been exposed is rotated

## Security Response Protocol

If a security issue is found:

1. STOP immediately
2. Use **security-reviewer** agent
3. Fix Important issues before continuing
4. Rotate any exposed secrets
5. Review the codebase for the same issue
