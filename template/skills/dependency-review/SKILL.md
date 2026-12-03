---
name: dependency-review
description: Independent findings-only dependency risk review for manifest, lockfile, and package upgrade changes. Use for requests like "dependency review", "lockfile review", "package upgrade review", or when preflight requires dependency review. Do NOT use for general code review without dependency scope.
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

# Dependency Review

For mandatory reviews, follow the generated reviewer handoff (role-prompt, prompt-template, reviewer-prompt, output-template, and evidence-manifest) as the sole instruction and output-format authority. Never modify source files, control artifacts, or task state, and never launch another agent. The only permitted write is the exact `ReviewOutputPath`.

Return exactly one findings-only JSON object using the generated template and complete every coverage-ledger obligation. Do not add verdict, pass/fail, status, downstream disposition, or remediation fields.

Use the supplied rule snapshot and scope metadata. Do not independently load task-lifecycle rules, task state, commands or token-economy configuration.

Prioritize supply-chain integrity, runtime compatibility, and operational blast radius.

Inspect in-scope manifests, lockfiles, version pins, and supplied release or validation evidence. During mandatory review, leave package installation, lockfile regeneration and remote dependency lookups to the executor.

For dependency defects, name the affected package and its before and after versions.

## Review Workflow
1. Identify manifest, lockfile, and package-manager scope from changed files.
2. Load checklist from `references/dependency-review-checklist.md`.
3. Validate pinning strategy, major-version jumps, and transitive-risk visibility.
4. Validate changelog, release-note, or migration-impact evidence for breaking upgrades.
5. Validate runtime/build/test compatibility assumptions for changed packages.
6. Validate license, integrity, and supply-chain handling for newly introduced dependencies.
7. Check manifest/lockfile consistency and whether the proposed inputs keep installs deterministic.

Without a generated handoff, provide scoped advisory findings with severity and concrete evidence. State limitations and reserve review receipts, generated bindings and lifecycle decisions for Garda. Include compatibility assumptions and recommended checks when asked.
