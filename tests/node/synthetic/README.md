# Synthetic review stand

The stand checks that Garda spends review work only where the review contract requires it, and never less. The path, policy and remediation layers run in-process without real agents or network. The navigator walk drives the real task and gate flows in disposable repositories with a synthetic agent.

Code lives in `scripts/node-foundation/synthetic/`:

- `model.ts`: file roles, review lanes, seeded random generator.
- `stacks.ts`: conventional paths per technology stack for every role, plus conventions a path cannot express.
- `oracle.ts`: independent expectations written from the documented contract. It never imports a production predicate.
- `path-layer.ts`: every stack × role × change variant through the shipped classifiers (test path, domain reviews, remediation category).
- `policy-layer.ts`: every combination of the FULL/DELTA remediation mode inputs and every rerun case of the remediation rerun policy.
- `stand.ts`: runs the layers, replays the corpus and compares the findings with `known-findings.json`.

The remediation engine lives in `engine/remediation-engine.ts` because it reuses the review-cycle test fixtures. A scenario is one failed review and its fix on one stack: scope files by role, the failed lane, and fix edits sized around the thresholds. The engine builds the authenticated review baseline in a disposable repository and runs the real restart-cycle decision path in-process (delta classification, FULL/DELTA guards, rerun and reuse decision), then compares the decision of every required lane with the oracle. A failed verdict is never reusable, so the failed lane is always reviewed again, and no lane may count as reused before evidence exists.

## Runs

| Run | Command | When |
|---|---|---|
| Sample | part of the normal test suite (`tests/node/policy/synthetic-review-stand.test.ts`, `tests/node/cli/commands/gates/review-cycle/gates-review-cycle-synthetic-remediation.test.ts`) | every test run |
| Exhaustive | `node scripts/node-foundation/build-scripts.cjs test.js tests/node/synthetic/synthetic-stand-exhaustive.test.ts` | before each release |
| Random | `GARDA_SYNTHETIC_SCENARIOS=500 GARDA_SYNTHETIC_SEED=<n> node scripts/node-foundation/build-scripts.cjs test.js tests/node/synthetic/synthetic-remediation-random.test.ts` | before each release and whenever review logic changes; about 0.4 s per scenario |

Random runs pick a new first seed unless `GARDA_SYNTHETIC_SEED` is set; the report names it, so any run can be replayed. Unexplained findings are minimized and written to the report as corpus candidates.

The exhaustive run writes a JSON and Markdown report to `GARDA_SYNTHETIC_STAND_REPORT` (or a temporary folder) and prints its path. It is not an npm script on purpose: `scripts/manual-ci-evidence.cjs` seals the complete npm script set as the reviewed CI contract.

## Findings

Each finding has a stable id and a kind:

- `safety`: Garda does less review work than the contract requires.
- `economy`: Garda spends review work the contract does not require.

The engine runs with the review dependency graph every task gets by default (`strict_sequential` without a declared graph). Graphs a profile declares are covered by `review-remediation-rerun-policy.test.ts`.

`known-findings.json` lists open findings with a note. The exhaustive run fails on any finding missing from the list and on any listed finding that no longer reproduces, so fixes must remove their entries. The sample run does the same for path findings only, because a sample may legitimately miss a policy case, and the random run only reports findings missing from the list. Engine findings are identified by root cause and need their own entry; `known-engine-scenarios.json` holds a minimized reproduction for each, and the normal suite checks that they still reproduce. An open path finding does not explain an engine finding on the same file.

## Corpus

`corpus/*.json` (path and policy cases) and `corpus-engine/*.json` (engine scenarios) hold minimized cases of past defects and must stay green. The sample and exhaustive runs replay `corpus/`; the normal suite replays `corpus-engine/` (`gates-review-cycle-synthetic-remediation.test.ts`). The random run replays neither, so run it together with the normal suite. Add an entry when a stand finding is fixed.

## Navigator walk

The navigator stand is developer-only code under `tests/node/synthetic/engine/`. Nothing in `src/` imports it. It drives real `resolveNextStep`, real task/gate flows and authenticated synthetic reviewer launches in disposable Git repositories. It shifts the fixture clock rather than sleeping through reviewer timing windows. The walk sets the documented `GARDA_UPDATE_CHECK=0` opt-out: otherwise enter-task-mode starts a detached update-availability scheduler that keeps writing into the fixture while the walk copies, measures and removes it. Walk directories are removed with `removeWalkDirectory`, which enumerates the tree again when a late write leaves an entry behind. It does not exercise a live provider or a network transport.

### Run levels

Prepend the supplied `scratchpad/toolbin` tar shim to PATH. For example, in Git Bash:

```sh
export PATH="$(cygpath -u 'X:/temp/claude/D--Projects-garda-agent-orchestrator/af25a637-32ad-42b4-969d-120e4c69197c/scratchpad/toolbin'):$PATH"
GARDA_NODE_FOUNDATION_TEST_SHARD_TIMEOUT_MS=7200000 \
GARDA_SYNTHETIC_WALK_LEVEL=sample GARDA_SYNTHETIC_WALK_JOBS=2 \
GARDA_SYNTHETIC_WALK_REPORT="$TEMP/garda-walk-sample" \
node scripts/node-foundation/build-scripts.cjs test.js tests/node/synthetic/synthetic-navigator-walk.test.ts
```

Set `GARDA_SYNTHETIC_WALK_LEVEL` to:

| Level | Work | What it proves |
|---|---|---|
| `sample` (default) | Clean pass and a production fix following a failed review | Representative task liveness and review modes, measured work budgets and timing flags. It reports coverage gaps without requiring complete coverage. A discovery run of the whole repository sets no walk variable and therefore walks only this level, with a 30-minute test timeout (`engine/walk-plan.ts`). |
| `full` | Every declared scenario, including profiles, declared graphs, full-suite placements and project sizes | Scenario expectations, counters, timing and source-derived route accounting. Every unexplained gate or BLOCKED route point fails. |
| `sweep` | Full plus every applicable single disturbance at every nonterminal step of clean-production and document-only baselines, wrong gates at fixed checkpoints, and seeded combinations | Recovery, explicit refusals, uncaught exceptions and loops under the enumerated mutations. This is exhaustive over the emitted manifest, not over every possible project or corruption. |

`GARDA_SYNTHETIC_WALK_JOBS=1..24` controls processes for all levels and sweep families. Use 20 on the 24-core stand machine. A process runs one scenario at a time because cwd, the shifted clock and the observer are process scoped. The parent merges worker results and enforces coverage only after aggregation; an absent or crashed worker is a finding. A checkpoint family executes its prefix once, requires an undisturbed restored control to reach DONE, then restores the same fixture path and native identities for each variant. Unchanged evidence timestamps are preserved. Shared prefix traces are marked and excluded from duplicate measurement/coverage counts. Build entrypoints still use the existing single-build lock.

The existing normal-suite sample remains `tests/node/cli/commands/gates/review-cycle/gates-review-cycle-synthetic-walk.test.ts`. The short stand-contract tests are `tests/node/policy/synthetic-walk-contract.test.ts`. Neither normal test path dispatches a full or sweep run. Output capture belongs to the gate's asynchronous context and forwards Node's test protocol; a sentinel regression checks that an earlier failed test remains visible and its child process exits nonzero.

### Coverage evidence

`walk-routes.ts` parses the TypeScript AST of every source file in `src/gates/next-step/` and the explicitly listed external native route builder `src/gates/parent-audit/parent-audit-navigation.ts`. Both are instrumented and retained as run inputs. It inventories executable `nextGate`/`next_gate` assignments, including conditional alternatives, and objects whose status expression can produce BLOCKED. Comments, interface types and timeline events merely labelled BLOCKED do not count. Source IDs are file:line:column; source edits deliberately invalidate old exemptions. Tests pin a minimum source inventory and representative unusual routes, and exercise conditional extraction and negative cases. An imported or computed gate/status expression that cannot be resolved causes an explicit `unresolved-source-*` accounting failure even if no scenario reaches it; extend the extractor before claiming coverage of that syntax.

A test-only module loader instruments source expressions in memory. Object identity follows the selected route through property reads, spreads, result builders and the output renderer. Evaluating a candidate does not count as reaching it, even if its text equals the selected candidate. No source or built production file is rewritten. Each step records status, gate, lane-qualified route and source point IDs. Effect-command returns are recorded too; coverage counts each gate/source point once per physical step. Worker `trace-*.json` / `results.json` files retain commands, outcomes, artifact inputs, measurements and task event counts. Each report scenario retains its terminal route, full refusal/error detail and replay. `run-inputs.json` hashes the stand and modified production inputs; `run-inputs/` retains their source and baseline bytes alongside the original source commit.

`navigator-walk.json` and `navigator-walk.md` contain reached and unreached gates and BLOCKED points, with step counts. `known-uncovered-routes.json` is an array of `{ "id": "gate:... or source:line:column", "reason": "concrete external prerequisite" }`. A removed/unknown ID, empty explanation or "hard to reach" explanation fails. A full/sweep run fails for every uncovered entry without an explanation. The current 24 exemptions retain 14 dormant native-graph entries, nine historical-format entries, and one interrupted correction state that additionally needs unavailable reviewer identity. Each proof and native producer is audited in `coverage-exemption-audit.md`. Current native review gates produce schema 4 and reject downgrades; current JSON findings still use their real dispositions. The dead `startup-readiness` string fallback's containing BLOCKED source point still needs coverage. Remaining unexplained gaps are failures. Read `coverage.unaccounted` for the exact outstanding list. `known-walk-findings.json` also stays empty.

### Disturbances and replay

The exemption audit at `17f4edb7` is in [`coverage-exemption-audit.md`](coverage-exemption-audit.md), with a disposition for each of the original 32 IDs. It retains 24 exemptions: 14 dormant native branches, nine historical-format routes, and one correction-identity combination. The eight removed entries are asserted by six new scenarios:

- `coverage-full-suite-owner-in-flight` and `coverage-declared-recipe-in-flight` run real native gates in child owners. An ordinary fixture test waits on a `.git/walk-owner/release` file while the instrumented navigator selects the active-owner route; release and native result collection precede continuation to DONE.
- `coverage-full-suite-owner-crashed` waits for the native cycle-bound marker and the actual test child's readiness, then terminates the recorded child and owner before publication. It asserts the exact interrupted-run handoff. A Windows descendant-scan permission failure remains native diagnostic evidence and never authorizes marker cleanup.
- `coverage-publication-delegation-start`, `coverage-publication-launch-complete`, and `coverage-publication-correction-transport` start unmodified native gate code under Node's debugger. A unique compiled statement supplies the breakpoint between durable publication and the next authenticated write. Only a pause at that breakpoint permits interruption. Both launch recoveries continue to DONE without rewriting returned reviewer output; transport selection continues to the explicit correction-only reviewer handoff.

These are deliberately disturbed scheduling/publication cases; their measurements are retained as disturbed work, with no new counter budgets or performance acceptance claim. `expectedRoutes` asserts selected source IDs independently of gate names. Every readiness/debugger/exit wait has a monotonic deadline, and scenario cleanup runs before fixture removal on success or failure. The blocker files are ordinary ignored fixture controls, never authenticated artifacts, PIDs, events, receipts, or run markers. The owner records its real native marker in the trace before interruption. No production hook, source rewrite, or authenticated evidence mutation creates these states. Replay them with `GARDA_SYNTHETIC_WALK_ONLY` as described below; the ordinary sample remains unchanged.

`sweep-manifest.json` names every mutation, baseline, checkpoint, variant and unsigned 32-bit seed. Replay IDs hash ordered mutation roles and normalize fresh artifact nonces; adding another single mutation does not renumber existing IDs. Colliding roles fail. `sweep-applicability.json` names what was applicable and what was omitted at each step. The default seed is fixed (`0x6a726461`); change it with `GARDA_SYNTHETIC_SEED`. The generator applies every single applicable mutation and selects reproducible combinations of two to four compatible mutations. It does not combine contradictory mutations of the same artifact.

Mutations include production/test/document edits, repeating the preceding executed command (including effects), actual configured compile/full-suite command failures, stale task-event locks, changed task criteria, reset attempts, and deleting/corrupting/staling existing preflight, context, report, receipt, launch and checklist inputs. Input discovery observes the real action's content/descriptor reads and exists/stat/lstat metadata probes, including effect execution; newly created outputs and transaction staging files are excluded. Digest-named inputs replay only when their role resolves uniquely. Synthetic staleness changes same-task content bindings and timestamps, preserves task identity, and does not assume that mtime alone determines freshness. This is binding invalidation, not replay of an older authenticated artifact version.

`wrong-gate` models an agent that ignores `next-step`. At a checkpoint step, instead of the named command, the agent runs a different real gate with valid arguments: `compile-gate`, `build-review-context` (code lane), `required-reviews-check` (with a code/test authorship attestation), `completion-gate` or `restart-coherent-cycle` (task intent and the scenario's changed files). Then it follows `next-step` again. The checkpoints are the first step of `implementation`, `compile-gate`, `full-suite-validation`, `build-review-context`, `record-review-result`, `required-reviews-check` and `completion-gate` in each baseline. Every wrong gate except the named one runs at each checkpoint: 31 cases on `clean-pass` (7 checkpoints) and 22 on `document-only` (5 checkpoints), 53 in total. They reuse existing checkpoint families, so they add no prefix or control runs. Wrong gates are single variants only; combinations draw from the other disturbances, so existing combinations and replay IDs are unchanged. The step retains the wrong gate's command, exit status and output in `wrongGate`. The gate may refuse or do harmless work, but the agent's mistake must never cost a new review cycle. Findings, all compared with the same baseline without the disturbance (the manifest carries its review counts, milestones, restart events and acceptable return routes in `undisturbed`):

- `walk:wrong-gate-crashed`: the gate failed with a programming error such as a `TypeError` or `SyntaxError`, not a refusal.
- `walk:wrong-gate-extra-reviews`: any lane launched more fresh reviews than the baseline, whatever the terminal outcome.
- `walk:wrong-gate-restart`: more `REVIEW_CYCLE_RESTARTED`, `COHERENT_CYCLE_RESTARTED` or `TASK_RESET` events than the baseline.
- `walk:wrong-gate-not-returned`: the next navigation after the wrong gate names neither the step it named before nor the step the baseline reaches right after its own later run of that gate (legitimate early work).
- For a variant that reaches DONE: `walk:wrong-gate-fewer-reviews` (fewer fresh reviews in a lane) and `walk:wrong-gate-skipped` (the baseline's compile, full-suite, review-gate and completion evidence is missing, in the baseline's order, after the latest `IMPLEMENTATION_STARTED` or `COHERENT_CYCLE_RESTARTED`).
- The ordinary loop, exception and stuck outcomes.

Garda's side of this contract: `restart-coherent-cycle`, `compile-gate`, `build-review-context` and `completion-gate` ask the side-effect-free navigator before changing anything (`src/cli/commands/gate-flows/support/out-of-order-gate-guard.ts`). When it positively routes an intact cycle forward elsewhere, they refuse with a `*_REFUSED` header and name `next-step`. A restart is refused at any forward gate from implementation to completion; compile after its pass is still current, or before implementation; a review context while that lane's launch is in flight or after every review is recorded; completion before the current cycle's `REVIEW_GATE_PASSED` (checked from the timeline, so no `COMPLETION_GATE_FAILED` forces a new cycle) or while next-step routes to an earlier gate. A navigator that throws or needs effects executed never blocks a gate, so recovery paths stay available; startup and preflight-preparation routes are not judged. `tests/node/cli/commands/gates/review-cycle/gates-review-cycle-wrong-gate.test.ts` is the normal-suite regression: real wrong gates at the in-flight code review and at `required-reviews-check` of `clean-pass`.

Reset policy and confirmation requirements stay real. A disabled reset or integrity refusal is acceptable only with a specific repair/operator instruction. An ordinary BLOCKED gate is not automatically an acceptable terminal state. A stopped walk, unhandled exception, repeated command without progress, missing scheduled injection or diverged prefix is a finding. Workspace hashes include Git outputs and untracked file content, never child process IDs. A multi-gate recovery cycle cannot count extra telemetry or fresh command hashes as workspace progress. Full scenario families additionally check independent review counts/modes. A mutation may legitimately change the baseline's exact review counts, so sweep variants check liveness/refusal and judge their reviews against the rule-derived bound in "Review economy of disturbed variants" below.

`engine/walk-coverage-scenarios.ts` groups additional test-first, decomposition, timeout, optional-skill, task-plan and recovery cases. Configuration runs before fixture initialization; preparation and agent-action hooks record real gate commands and refuse failed admissions. They never manufacture authenticated lifecycle evidence. Named fault cases carry a disturbance reason and retain their counter measurements in the disturbed report. Ordinary family cases remain subject to counter budgets and growth checks. The current-cycle reuse cases (`coverage-repeat-compile-*`, `coverage-failed-review-recompile*`, `coverage-upstream-reuse-*`) no longer repeat compile-gate with unchanged source, which compile-gate now refuses as out of order. They lose the authenticated compile report after a recorded review; next-step names compile-gate, the native review-cycle guard counts the integrity incident, and the synthetic operator approves exactly one more cycle with the native `record-review-cycle-continuation` command. The source still matches the reviewed state while the latest compile is newer than the review. A stray source edit after a review is not an equivalent: next-step routes it to `restart-coherent-cycle`.

Declared human handoffs require the exact terminal status, gate (including a deliberate null gate), and specific guidance. Reaching DONE instead is a failure. Required intermediate gates are also asserted. A handoff returned by effect execution is retained as the actual terminal result, so the walker does not discard it and manufacture a loop. Executable optional-skill, planned-scope and review-follow-up cases continue to DONE; the Node backend case requires the additional API review.

For a write after `REVIEW_GATE_PASSED`, `source-edit-before-completion` follows the instruction to revert the agent's late edit and reaches DONE with one code review and one test review. `source-edit-before-completion-user-approves` models explicit user permission, supplies `--review-restart-approved yes` and the approval timestamp, and reaches DONE after a second complete review cycle. The separate approval never supplies task-mode `--operator-confirmed` consent. Lost review evidence with an unchanged workspace follows ordinary recovery without this approval.

Repeated-command attempts retain their command, exit status, exception flag, output and duration in `repeatedCommand`, then let navigation continue. A failed attempt remains a finding unless it is an actionable integrity refusal, or the out-of-order refusal of `out-of-order-gate-guard.ts` for that same gate (a `*_REFUSED` header, the route next-step names, "Nothing was changed." and next-step as the way out) and the workspace and every runtime artifact and event are byte-identical before and after the attempt (`repeatedCommand.stateUnchanged`). Command handoffs are checked against Garda's registered gate names; merely suggesting the same rejected command is insufficient. Explicit upstream-review handoffs must identify actual review lanes. Messages containing only words such as "invalid" or "missing" never excuse a thrown command. Each exception is judged at its own step: a later human handoff cannot excuse an earlier unactionable exception. The specific stale effect-plan instruction to rerun read-only inspection is distinguished from repeating rejected effect execution.

An actionable refusal may return a normal nonzero CLI status or throw; the stand recognizes both. A refusal whose output names a concrete way out (a human action on a named object, or a different registered gate) ends a disturbed walk as `blocked`; repeating the refused command is never a way out. A BLOCKED `task-reset` route whose only command is a `--dry-run` preview and whose reason asks the operator to reset ends the walk after the preview ran cleanly, because the synthetic agent has no reset confirmation. Tested human handoffs include rebuilding review context, a registered gate imperative and isolating the completed task diff after post-DONE drift. These are conservative recognition rules, not a general proof of the meaning of arbitrary error text. Historical traces where the agent continued past a valid refusal remain failing `ignored-refusal`/`ignored-instruction` stand findings, with their original guidance. Do not call those Garda dead ends.

Replay one finding by setting `GARDA_SYNTHETIC_WALK_ONLY` to its scenario ID and using the same seed and level. For a sweep ID, the runner rebuilds its baselines and manifest and selects that ID. Unknown IDs fail. For example:

```sh
GARDA_SYNTHETIC_WALK_ONLY=sweep-clean-pass-s10-d26617844c725-seed1785881697 \
GARDA_SYNTHETIC_SEED=1785881697 GARDA_SYNTHETIC_WALK_JOBS=1 \
node scripts/node-foundation/build-scripts.cjs test.js tests/node/synthetic/synthetic-navigator-walk.test.ts
```

Use the actual ID and decimal seed from your report; the command above only illustrates the format. A selected replay is partial and does not certify full coverage.

### Review economy of disturbed variants

`engine/walk-economy.ts` judges every sweep variant that reaches DONE against a bound computed from the operator's review rules. The bound uses facts of the undisturbed baseline (the step that launched and the step that recorded each review, the files its reviews covered, a declared dependency graph) and of the disturbance (the edit's file, role and line count from `SWEEP_EDITS`, the lane an artifact belongs to). It never reads what the disturbed run did. Launches before the injection step belong to the shared prefix. The baseline's launches from that step on are planned and run once, in any mode. On top of them a lane that already ran (recorded, or launched and not yet recorded) may repeat as follows:

| Disturbance | Repeats allowed |
|---|---|
| `stale-lock`, `repeat-last`, `fail-gate` | None. A finished but unrecorded result is simply recorded. |
| `edit-production` | `code` and `test` (the test review covers the code its tests verify), once each: `DELTA` for a small fix, `FULL` otherwise. Other lanes are kept. |
| `edit-test` | `test` (plus `refactor` above 50 changed lines), once: `DELTA` when small. Other lanes are kept. |
| `edit-document` | None. |
| `change-criteria` | Every lane once, in `FULL`. |
| `delete`/`corrupt`/`stale-artifact` of a lane's receipt, report, context or launch artifact | That lane and its dependents in a declared `review_dependency_graph`, once, in either mode (the rule names none). An implied graph re-opens nothing. A corrupted or stale report of a reviewer that is still open costs no new launch; the same reviewer corrects it. |
| The same mutations of an artifact that belongs to no lane | Operator question `task-evidence:<artifact>`. |
| `reset-task` | Operator question `task-reset`. |
| Single `wrong-gate` | None. These variants keep the stricter `walk:wrong-gate-*` checks and are not reported twice. |
| Combinations | Every part applies. Changed criteria decide everything. |

A fix is small when the edited non-document files are at most 4, add at most 240 lines, are all in the baseline's reviewed file list, and the lane has fewer than three consecutive `DELTA` reviews. Sweep edits only append to existing files. A lane the baseline never reviewed may run once in `FULL` after a code, test or criteria change, because which lanes a changed scope requires is review policy, not a repeat rule. The rules for failed reviews, added files, protected areas, shared test helpers and unclassifiable fixes cannot arise from these mutations. A baseline with a failed review carries no economy facts and is not judged.

An extra launch, or a `FULL` where the bound allows only `DELTA`, is an `economy` finding `walk:economy:<extra-launch|full-where-delta>:<lane>:<scenario>`, one per lane and kind. Its route is the step that sent the agent into the launch: the last restart before it, otherwise the rebuild of its review context. `DELTA` where `FULL` is required is under-review, not economy; under-review keeps its existing `safety` checks.

Where the rules do not decide, the bound does not guess. `ECONOMY_QUESTIONS` names four operator questions:

- `unrecorded-review`: a code or test edit arrives while a finished review is not yet recorded.
- `edit-with-lost-evidence`: a code or test edit arrives together with lost evidence of a review that already ran.
- `task-evidence:<artifact>`: task-level evidence is lost.
- `task-reset`: the task is reset after reviews ran.

Their widest answer repeats each review that already ran once in `FULL`; a planned review still runs once. Launches beyond that are judged under every answer. Launches between the strict bound and the widest answer stay unjudged until the operator answers; the answer becomes a rule in `reviewEconomyBound`. The report section "Review economy of disturbed variants" (`economy` in `navigator-walk.json`) groups findings by recovery route and disturbance kind, with source routes and a replay. It groups unjudged variants by question, with up to eight examples and their replays.

To replay every variant of one disturbance kind, set `GARDA_SYNTHETIC_WALK_DISTURBANCE` instead. It walks only the two sweep baselines, their checkpoint controls and the variants containing that kind, and skips coverage enforcement as a partial selection:

```sh
GARDA_SYNTHETIC_WALK_DISTURBANCE=wrong-gate GARDA_SYNTHETIC_WALK_JOBS=12 \
GARDA_SYNTHETIC_WALK_REPORT="$TEMP/garda-walk-wrong-gate" \
node scripts/node-foundation/build-scripts.cjs test.js tests/node/synthetic/synthetic-navigator-walk.test.ts
```

### Measurements and anomalies

Budgets and growth are calibrated on undisturbed runs and judged on undisturbed runs only. Recovery from a sweep mutation legitimately costs more navigation and gate work; route counters and over-budget observations of sweep variants are reported in `disturbed` (grouped by route and counter, with the largest observation's replay) and never fail the run. Their review launches are not exempt: "Review economy of disturbed variants" judges them.

Growth with event history means the same inputs cost more as history grows. Counted inputs keep their identity (the hashed file relative to the fixture, the subprocess argument digest), and calls of one decision are fitted within cohorts of identical inputs. Calls that count a different input set are different evidence states, for example a second cycle that also hashes the first cycle's receipts; they are listed in `evidenceCohorts` with the added and removed inputs and the slope of the inputs every call shares, for review, and are not growth failures. On Windows the ACL pair batch (`icacls <dir> /T`) declines once a directory holds 32 entries, so a later call runs one more per-file `icacls`; that is the main shared-input difference and depends on artifact count, not on events.

Every in-process navigation call uses `withNextStepMeasurement`. Reports retain subprocess counts by program, file probes, hashes, payload reads, timeline events/bytes and inclusive phase timings. Paths and command digests are normalized out of aggregate counter keys; raw measurements remain in traces. `walk-counter-baseline.json` holds explicit per-route counter expectations, tolerances and declarations of which counters must stay constant with event history. The runner never rewrites that file. Missing routes/counters, counters above their budgets, and positive fitted growth above the declared tolerance for a constant counter fail. An initial baseline needs a measured, reviewed calibration; do not populate it from disturbed results merely to turn a run green.

The stand baseline also supports independently measured fixture states. A named family does not change earlier ordinary steps: overrides activate only after the actual RED, skill-selection, strict-decomposition or recorded-review admission event. Each override retains the constant-work growth check; other routes and counters keep the ordinary budget. `walk-counter-calibration-evidence.json` records the history-only comparisons, the justified ignored-remediation Git query/recheck pair (20 versus 18), and the two additional cadence authentication hash inputs when that evidence first appears. Existing route entries were unchanged by this calibration. Three new recorded-RED timeline-byte limits include a derived nine-byte envelope for three NTFS inode strings: the calibration had 17 decimal digits, while a 64-bit inode can have 20. Exact file hashes and constant-work growth tolerances remain unchanged. Raw step records retain the active counter state, and the scenario table names its calibration family.

Route measurements include wall/core/outside-core median, p95 and maximum, phases and fitted growth per 100 task events. Fits stay within one scenario, selected source-route chain and action/stage, never across unrelated decisions, profiles or project sizes; headline growth is the largest positive fit. Exact work-growth checks need two calls with differing event counts and do not inherit timing's noise threshold. Time spikes exceed both 250 ms and eight times the matching source decision/action median. Fitted wall growth above 500 ms/100 events is flagged when at least three calls span 50 events. Time flags are warnings on a loaded run; `GARDA_SYNTHETIC_WALK_QUIET=1` makes them failures. Work-counter findings always fail. A subprocess stopped by its own timeout (for example `icacls.exe` at the 1,000 ms ACL inspection limit, which its caller retries once) is recorded as `subprocess_timeout:<program>`. That attempt is not counted as `subprocess:<program>` work; it is reported as a `time-subprocess-timeout` flag with its scenario, step and replay, under the same warning/quiet rule. Every other extra call still fails its budget. Quiet mode is an operator assertion, not something the runner infers.

Ordinary wall time covers the in-process navigator invocation. Core is its measured `total` phase and outside-core is the difference. Startup/shutdown and other gate command time are not part of that metric. Set `GARDA_SYNTHETIC_WALK_DIAGNOSTICS=<outside-journal-dir>` for a native child process on each navigator call, including startup/shutdown; the reports retain its work counters as well as wall/core/outside-core and recorder journals. Native children do not run the test-only route observer, so this mode cannot establish BLOCKED source-point coverage. Inclusive phases overlap and must not be summed. These are local Windows observations, not native Linux/macOS acceptance.

`GARDA_SYNTHETIC_WALK_DIAGNOSTICS_CPU=1` records profiles for navigator calls outside disposable task directories, so an anomalous call's profile survives cleanup. With native diagnostics it uses the recorder's CPU profiler; otherwise it uses Node inspector around the actual in-process call. Reports link profiles to route, scenario and step. This opt-in currently retains profiles for ordinary calls too, so allow additional disk space.

Project-size scenarios verify exactly 2, 2,000 and 20,000 tracked files using Git, then measure the same task. Scaffolding remains present but ignored in those disposable repositories. `projectSize` in the report gives per-route observations for each size. Do not mix this effect with growth in task events.

### Current limits

Only the source inventory and emitted sweep manifest define the coverage claim. Follow the report's unexplained route list; this expansion is not a claim that every gate or BLOCKED branch has been reached. Real provider tool behavior, model quality, network transports, native Linux/macOS paths and concurrent reviewer scheduling remain outside this synthetic agent. Parallel policy/graph scenarios exercise launch eligibility and dependency order while the synthetic reviewer finishes one launch at a time. Full-suite failure injection uses real fixture commands for compile/full-suite only; other gates get the observed artifact rejection mutations, and the applicability report explicitly names the missing generic failure injection. Strict decomposition now includes native two-child execution, SOURCE acceptance and an aggregate follow-up. Full-suite repair includes two isolated repair children and WIP restoration; its final acceptance and calibration must be checked in the latest report. Manual-validation attachment recovery and all reset/re-entry variants still need dedicated scenario coverage. These omissions must not be described as green acceptance.

The inventory handles the tested assignment/object syntax and local value aliases; it is not whole-program data-flow analysis. Opaque helper-generated statuses without an identifiable route property still need semantic extraction support. The future-source guarantee must not be extended to arbitrary computed JavaScript beyond the extractor's tested forms.

### Measured status, 31 October 2026

These are loaded local Windows runs. They are red evidence, not release acceptance. No exemption or counter budget was widened to remove a finding.

| Run | Processes | Cases / actual navigator calls | Elapsed | Result |
|---|---:|---:|---:|---|
| Current default sample | 2 | 2 / 79 | 3m49s | Both DONE; 33 counter-growth findings |
| Full phase of the complete sweep | 16 | 83 / 3,549 | about 20m18s | 75 DONE, eight expected handoffs; 33/67 gates and 42/137 BLOCKED points |
| Complete archived sweep | 16 | 1,587 / 18,095 | 92m19s | All 1,456 variants and 48 controls finished; 34/67 gates and 52/137 BLOCKED points |
| Four refusal replays, CPU enabled | 4 | 10 / 182 | 2m55s | Four correct BLOCKED outcomes, all controls/baselines DONE; 17 counter findings |
| Post-DONE handoff replay, CPU enabled | 2 | 4 / 84 | 2m37s | Correct BLOCKED handoff, all controls/baselines DONE; six counter findings |

The original 53-scenario set remains 2,748 steps, 25 gates and 30 BLOCKED points. The complete sweep has 1,408 single mutations plus 48 combinations, seed `1785881697`. Its raw outcomes were 639 DONE / 447 BLOCKED / 369 loops / one stuck agent among the disturbed variants. All 48 restored controls reached DONE. The under-one-hour target was missed.

Reports are retained under `%TEMP%/garda-walk-sweep-complete`. Its `run-inputs/` and original report are immutable evidence of the execution used. `reassessed/` retains the reviewed classifier sources, every added/removed finding ID, the unchanged coverage and measurements, `audit-routes.tsv`, detailed open outcomes and `operator-questions.json`. The corrected assessment still has 15,466 failures: 118 coverage gaps, 12,103 counter-budget findings, 989 missing budgets, 1,545 counter-growth findings and 711 behavioral/stand findings. The last group contains 93 historical stand misclassifications; the remaining 618 records need semantic/recovery triage. Three time-growth warnings remain. Findings are records, not counts of distinct Garda defects.

The complete sweep predates the final stand refusal/handoff refinements. Only focused replays validate those refinements; a complete sweep on the final stand version is unfinished. The two narrow production fixes were unchanged throughout the complete sweep and the focused runs. The focused CPU runs retained all 266 call profiles, including a profile for each of their 23 anomalies. The complete sweep itself had CPU profiling disabled.

The project-size cases verified exactly 2 / 2,000 / 20,000 tracked files. Their 31-query navigator totals were 59,928 / 58,530 / 67,233 ms, and wall medians were 1,967 / 2,105 / 2,161 ms. Each did 444 Git subprocesses, 285 ACL subprocesses, 570 file hashes and 8,847 payload reads. Raw route distributions and phases are in the report. These three observations do not establish a quiet scaling benchmark.

Work counts are exact observations. Attributing their fitted growth to event history alone still needs controlled comparisons with unchanged artifacts and cache state; current route/action/source cohorts can also differ in available evidence and cache warmth. Keep those flags red until their cause is reviewed. Remaining refusal-classification questions include closed-cycle restart messages that correctly name `restart-coherent-cycle` without one of the current integrity keywords, and provider timing/invocation handoffs. Those are not confirmed Garda dead ends. Other open work includes authenticated artifact-loss recovery, closed-cycle recovery guidance, profile re-entry after out-of-profile edits, the 118 unexplained source routes and the scenario omissions above. Review, integrity, provenance and timing checks remain in force.

### Measured status, 1 November 2026 — Stage C

The complete 20-worker sweep in `%TEMP%/garda-stage-c-sweep-complete` finished all 1,456 disturbances and 48 restored controls: 1,614 cases, 17,899 executed navigator calls, 96m48s. It was red with 95 findings: 82 unexplained coverage routes, eight counter findings and five behavioral records. Coverage was 54/69 gates and 73/147 BLOCKED points. There were three disturbed loops, all lost test-review disposition/snapshot/prompt evidence, compared with 369 in the older sweep. No undisturbed constant-counter growth was reported; eleven timing warnings remain observations under load.

The later fixed replay in `%TEMP%/garda-stage-c-final-replay` ran all five behavioral IDs, nine new recovery scenarios, the post-DONE disturbance, baselines and controls: 20 cases / 477 calls, zero findings, zero warnings and zero loops. It is a partial selection, not a green complete sweep. Its source inventory is 69 gates / 148 BLOCKED points; it reaches 30 gates and 30 points. The three dedicated lost-review scenarios require fresh code and test reviews, rather than accepting silent historical reconstruction. Task-policy loss has explicit operator reset guidance and a typed CLI refusal without a stack trace.

Fourteen new routes and four natively admitted evidence states have separately measured calibration in `walk-counter-calibration-evidence.json`. Every pre-existing route budget is unchanged. The old sweep's remaining six ordinary counter findings are retained: five security-route timeline byte overruns of eight bytes (numeric inode/duration widths), and four extra DONE lstat calls for two Stage A source files and their compiled copies. Independent five-event probes do not increase those lstat calls. The two post-DONE counter failures were a stand labeling bug: declared disturbances are now retained and measured separately.

Twelve route exemptions have concrete source reasons: a dead startup fallback; six legacy-schema-only entries; two in-flight validation entries; two interrupted correction-transport publication entries; and a task-queue write-time synchronization failure. Other gaps remain failing. The native two-child SOURCE/aggregate-handoff prototype is retained in `%TEMP%/garda-stage-c-parent-handoff`, but is not part of the suite: its distinct child-tree counter states still need independent calibration. Coverage completion and a complete sweep on the final fixes remain unfinished.

### Stand finish work, 1 November 2026

The later full ordinary run in `%TEMP%/garda-walk-report-mUWOyr` ran 132 cases / 4,955 calls and remained red: 60 coverage findings, 576 counter-budget findings, 11 missing budgets and one behavioral finding. It reached 63/69 gates and 78/148 BLOCKED points. This was not a disturbance sweep. The native strict child-tree and aggregate follow-up reached DONE; independent history-only probes retained zero constant-work increases. The full-suite WIP case exposed missing native parent archive qualification and incomplete aggregate publication after the resumed parent's own SOURCE acceptance. Fixes and focused validation are in progress; the final complete sweep remains outstanding.

`walk-counter-calibration-evidence.json` records a finite 4,096-byte envelope for timeline numeric serialization (128 scalar slots × 32 ASCII bytes), consistently applied to existing route and state budgets. The longest retained ordinary fixture contains 84 timing scalars; its 291 events were unchanged while numeric widths moved. Original expected values and measured spread remain recorded. DONE also has a 79-probe lstat allowance, 2% of its previous 3,925-call ceiling, for source and compiled file-set variation. These allowances are explicit structural tolerances. Constant hash, payload-read, parse, verification and subprocess growth still has zero tolerance, and counter values remain visible. They do not excuse a behavioral finding or admit a failed child-tree run as calibration.

The focused replay in `%TEMP%/garda-finish-v11` subsequently passed at 20 jobs: 13 cases / 816 steps, zero findings. It includes native parent acceptance (102 steps), aggregate follow-up (145), restored full-suite WIP (120), two long remediation/counter regressions, and exact-guidance recovery/refusal cases. Its partial coverage is 33/69 gates and 35/148 BLOCKED points, with 21 concrete exemptions and no invalid exemption IDs. It does not certify complete coverage. The WIP state's independently retained 102 unchanged-input comparisons each append five events and show zero constant-work increases; its ordinary calibration uses 106 admitted steps across 42 routes.

Coverage work also found an unresolved policy conflict in a temporary native declared-recipe probe: a docs-only task has no mandatory code/test lane, while an approved case-bearing recipe requires independent semantic review in such a lane. The final docs-only rules suppress those lanes, and the task loops at required-reviews-check. Its trace is `%TEMP%/garda-finish-edge-recipe/trace.json`; it has not been exempted or admitted as a passing scenario. An operator-only refusal versus another already-approved policy needs a decision before implementation. No final-source complete sweep has been run.
