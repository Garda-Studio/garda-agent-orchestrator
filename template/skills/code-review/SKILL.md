---
name: code-review
description: Independent runtime code review with evidence-supported findings-only output. Use for requests like "code review", "review this diff", "review PR", "review before merge", or when preflight requires code review. Do NOT use for architecture brainstorming without concrete code changes.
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

# Code Review

Use this skill to inspect concrete code changes for defects and risks.

For mandatory reviews, follow the generated reviewer handoff (role-prompt, prompt-template, reviewer-prompt, output-template, and evidence-manifest) as the sole instruction and output-format authority. Never modify source files, control artifacts, or task state, and never launch another agent. The only permitted write is the exact `ReviewOutputPath`.

Return exactly one findings-only JSON object using the generated template and complete every coverage-ledger obligation. Do not add verdict, pass/fail, status, downstream disposition, or remediation fields.

Use the supplied rule snapshot and scope metadata. Do not independently load task-lifecycle rules, task state, commands or token-economy configuration. Keep observations concise and within any output budget supplied in the handoff.

## Code Review Lenses
1. Inspect correctness, regressions, edge cases and security impact using `references/code-review-checklist.md` within the assigned scope.
2. Check static hygiene: unused imports and variables, and concrete changed-scope compiler, linter or inspection warnings when evidence is available.
3. Check test coverage and assertions against the changed behavior; distinguish a demonstrated missing regression from an absent command log.
4. Assess required documentation and changelog changes against the actual contract or behavior change.
5. Check applicable supplied rules using rule IDs and concrete evidence, including incomplete coverage or unexplained exceptions.
6. Explain the concrete defect behind an inspection warning.

If an existing exception is relevant, cite its supplied artifact and rule ID. Leave exception decisions to the controller.

Without a generated handoff, provide scoped advisory findings with severity and concrete evidence. State limitations and reserve review receipts, generated bindings and lifecycle decisions for Garda.
