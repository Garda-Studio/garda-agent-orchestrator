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

`engine/navigator-walk.ts` starts with a TODO task in a disposable installed fixture and follows `resolveNextStep` until DONE. It executes the suggested real gates, supplies reviewer output through the normal launch and receipt flow, performs the scenario edits, and detects commands that repeat without changing state. It never enters task mode in the source checkout. `engine/walk-scenarios.ts` is an independent launch-count and FULL/DELTA contract: specialized failures, mixed source/documents, new tests, protected areas, repeated failures, execution modes, rejected reports and timing distrust.

`gates-review-cycle-synthetic-walk.test.ts` is the focused walk sample. A discovery run of every `.test` file also includes the full navigator walk; select the sample path explicitly for a short run. Run every scenario with:

```sh
GARDA_NODE_FOUNDATION_TEST_SHARD_TIMEOUT_MS=3000000 GARDA_SYNTHETIC_WALK_REPORT=<outside-report-dir> node scripts/node-foundation/build-scripts.cjs test.js tests/node/synthetic/synthetic-navigator-walk.test.ts
```

Every walk scenario declares its expected review modes from the operator rule table. The matrix includes test-only and documents-only fixes under all four execution modes, a custom catalog lane and consecutive failures that preserve an unaffected lane. The independent policy oracle also covers all four modes and their default downstream dependencies.

`GARDA_SYNTHETIC_WALK_ONLY=id1,id2` selects scenarios. Reports are rewritten after each scenario, so a stopped run retains its completed traces. `known-walk-findings.json` must be empty for a clean walk.

For a full release check, select small groups (for example 6–12 scenarios per run), use a separate report directory for each group, and cover every scenario id. An unfiltered walk can exceed the existing shard or one-hour test timeout on Windows. Run the native diagnostic long scenario separately from other tests to avoid competing process load.

Set `GARDA_SYNTHETIC_WALK_DIAGNOSTICS=<outside-journal-dir>` to replace every in-process navigator call with `runDiagnostics`: the actual installed Node launcher runs in a fresh process, with the same raw records and wall/core/outside-core fields as a real session. This is slower and deliberately opt-in. The walk report adds growth by task-event count and route; raw timings and runtime descriptors stay in the recorder journals. Without the switch, timings are in-process only and do not measure startup/shutdown. Inclusive phases overlap and must not be summed. No runtime performance implementation is changed.

Gates still run in-process. These journals measure each next-step child, not the wall time of the whole task or its other commands; use the existing `diagnose-task-command` session recorder for those commands in a real session. The walk report links each native record to its scenario and exact task-event count.

`long-production-remediation` repeats six production fixes and exercises the per-lane periodic FULL bound over a growing event history. Compare the same route and review lane in the same scenario across event buckets, rather than comparing unrelated startup and completion routes.

## Not covered

The remediation engine starts every scenario after one failed FULL review. The policy layer checks the consecutive DELTA bound combinatorially; the long walk also checks it through task history. Fixes append, add or delete lines; they never replace lines. The navigator walk covers dead ends and loops over a whole task, but its reviewer is synthetic: it does not validate provider tools, model review quality, real parallel scheduling or network transports. Reviewer timing is simulated by advancing the fixture clock; the distrust checks themselves remain real. Real-process diagnostics are local Windows observations, not Linux/macOS acceptance or a general production capacity benchmark.
