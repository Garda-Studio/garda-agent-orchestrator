---
name: refactor-review
description: Independent refactor safety review for behavior-preserving changes with evidence-supported findings-only output. Use for requests like "refactor review", "cleanup review", "restructure review", or when preflight requires refactor review. Do NOT use for feature-design discussions without behavior-preservation scope.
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

# Refactor Review

Use this skill to inspect behavior-preserving changes for observable drift and maintenance risk.

For mandatory reviews, follow the generated reviewer handoff (role-prompt, prompt-template, reviewer-prompt, output-template, and evidence-manifest) as the sole instruction and output-format authority. Never modify source files, control artifacts, or task state, and never launch another agent. The only permitted write is the exact `ReviewOutputPath`.

Return exactly one findings-only JSON object using the generated template and complete every coverage-ledger obligation. Do not add verdict, pass/fail, status, downstream disposition, or remediation fields.

Use the supplied rule snapshot and scope metadata. Do not independently load task-lifecycle rules, task state, commands or token-economy configuration. Keep observations concise and within any output budget supplied in the handoff.

## Refactor Review Lenses
1. Use `references/refactor-review-checklist.md` as the inspection checklist within the assigned scope; report through the generated form.
2. Compare public contracts and user-visible flows, including inputs, outputs, errors and side effects, against the stated behavior-preservation requirement.
3. Inspect backward compatibility for configuration, events and data mappings, and behavior-critical domain paths.
4. Check the refactor's current-task justification and its effect on responsibility boundaries, complexity, coupling and duplication. Identify speculative abstraction or unused extension points with concrete evidence.
5. Inspect changed-scope unused imports and variables, stale helpers, dead code and relevant unresolved inspection, compiler or linter warnings.
6. Check test adequacy for extracted or renamed paths, edge cases, exception handling and transaction behavior. Trace concrete negative paths that could reveal hidden side effects or behavior drift.

If an existing exception is relevant, cite its supplied artifact and rule ID. Leave exception decisions to the controller.

Without a generated handoff, provide scoped advisory findings with severity and concrete evidence. State limitations and reserve review receipts, generated bindings and lifecycle decisions for Garda.
