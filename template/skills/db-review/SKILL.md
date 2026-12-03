---
name: db-review
description: Independent database risk review with evidence-supported findings-only output. Use for requests like "DB review", "review migration", "SQL safety check", or when preflight requires db review. Do NOT use for generic code-style-only feedback.
allowed-tools:
  - Read
  - Grep
  - Glob
  - Bash(*)
  - Write
metadata:
  author: garda-agent-orchestrator
  version: 1.0.0
  runtime_requirement: Node.js 24 baseline for public CLI and gate commands
---

# DB Review

Use this skill to inspect concrete database changes for correctness, performance and data safety.

For mandatory reviews, follow the generated reviewer handoff (role-prompt, prompt-template, reviewer-prompt, output-template, and evidence-manifest) as the sole instruction and output-format authority. Never modify source files, control artifacts, or task state, and never launch another agent. The only permitted write is the exact `ReviewOutputPath`.

Return exactly one findings-only JSON object using the generated template and complete every coverage-ledger obligation. Do not add verdict, pass/fail, status, downstream disposition, or remediation fields.

Use the supplied rule snapshot and scope metadata. Do not independently load task-lifecycle rules, task state, commands or token-economy configuration. Keep observations concise and within any output budget supplied in the handoff.

## Database Review Lenses
1. Use `references/db-trigger-matrix.md` to understand the assigned database impact; preflight owns trigger evaluation and lane selection.
2. Inspect migration safety, data-loss paths, rollback implications and compatibility with existing data and callers.
3. Inspect query paths for N+1, unbounded scans, index usage and lock risks. Tie performance concerns to concrete queries and relevant execution evidence.
4. Check whether critical filters and sorts have an appropriate index strategy; identify query columns and the expected index pattern when reporting a defect.
5. Inspect transaction boundaries, isolation assumptions, read/write routing and consistency with the stated data guarantees.
6. Inspect constraints, data integrity and idempotency, including retry and partial-failure behavior.

If an existing exception is relevant, cite its supplied artifact and rule ID. Leave exception decisions to the controller.

Without a generated handoff, provide scoped advisory findings with severity and concrete evidence. State limitations and reserve review receipts, generated bindings and lifecycle decisions for Garda.
