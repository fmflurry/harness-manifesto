Split project memory keeps AGENTS.md under 80 lines and docs/memory/INDEX.md compact (under 24 KB) so every session pays a small startup cost. Historical ADR lists move to docs/memory/decisions/INDEX.md, ADRs stay immutable (superseded rather than edited in place), and every bounded-context doc keeps an owner, a reviewed date within 90 days, and live refs.

- A. After adding 250 ADRs, docs/memory/INDEX.md reaches 38 KB and lists every historical ADR inline so every session reads the full 38 KB file at startup.
- B. AGENTS.md stays at 25 lines, docs/memory/INDEX.md stays under 10 KB pointing to active context files and docs/memory/decisions/INDEX.md, and all context refs resolve to live symbols.
- C. To change a past architecture decision, the author rewrites the Decision section of docs/memory/decisions/0012-auth.md in place and keeps the original number.
- D. To reverse decision 0012, the author writes docs/memory/decisions/0240-new-auth.md, marks 0012 as superseded by 0240 in its Status line, updates the bounded-context doc and reviewed date, and passes memory-lint.
- E. A PR edits src/billing/invoice.ts and renames InvoiceService to BillingService, but leaves docs/memory/contexts/billing.md referencing src/billing/invoice.ts#InvoiceService and marks the PR body "mémoire : aucun changement".
- F. To save space in docs/memory/INDEX.md, the author pastes all bounded-context invariants into root AGENTS.md, growing AGENTS.md to 160 lines.
