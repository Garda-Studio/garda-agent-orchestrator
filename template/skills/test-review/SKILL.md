---
name: test-review
description: Independent findings-only review of changed tests and test evidence. Use when preflight requires a test review, or for requests like "review tests", "review test changes", "is this covered". Applies to any language, test framework and runner. Do NOT use for writing new tests or for test-strategy planning without concrete changes.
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

# Test Review

Use this skill to inspect whether changed tests and the supplied test evidence actually protect the changed behavior.

For mandatory reviews, follow the generated reviewer handoff (role-prompt, prompt-template, reviewer-prompt, output-template, and evidence-manifest) as the sole instruction and output-format authority. Never modify source files, control artifacts, or task state, and never launch another agent. The only permitted write is the exact `ReviewOutputPath`.

Return exactly one findings-only JSON object using the generated template and complete every coverage-ledger obligation. Do not add verdict, pass/fail, status, downstream disposition, or remediation fields.

Use the supplied rule snapshot and scope metadata. Do not independently load task-lifecycle rules, task state or commands.

## Test Review Lenses
Apply `references/test-review-checklist.md` to every changed test and to the changed production behavior:
1. **Behavior coverage.** Each changed behavior, error path and boundary has an assertion that would fail if the behavior regressed. Name the uncovered behavior concretely; a missing test layer alone is not a defect.
2. **Assertion quality.** Assertions check outcomes, not merely that code ran; expectations are not rewritten to match a known defect; snapshots or golden files are not accepted blindly.
3. **Expected-red and regression evidence.** When the task claims a fix, the supplied evidence shows the new or changed case failing for the old behavior and passing now, through the project's own runner.
4. **Isolation and determinism.** No hidden ordering, shared mutable state, wall-clock, network or locale dependence without explicit control.
5. **Fixture realism.** Test data reflects production-relevant shapes and boundaries where that matters for the failure mode.
6. **Evidence integrity.** The commands, selected cases and report files in the evidence correspond to the reviewed test sources; a passing run of different or unrelated tests is not coverage.

Judge tests by the conventions of the project's own language and framework. Do not require a particular runner, file naming scheme or directory layout.

Without a generated handoff, provide scoped advisory findings with severity and concrete evidence. State limitations and reserve review receipts, generated bindings and lifecycle decisions for Garda.

For broader test-strategy planning, use the optional `testing-strategy` skill in `quality-architecture`.
