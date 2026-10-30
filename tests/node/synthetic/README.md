# Synthetic review stand

The stand checks that Garda spends review work only where the review contract requires it, and never less. It runs without the CLI, real agents or network.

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

## Not covered

The engine starts every scenario after one failed FULL review, so the limit of consecutive DELTA reviews is checked by the policy layer only, not through task history. Fixes append, add or delete lines; they never replace lines. Navigator-level dead ends and loops over a whole task are not covered.
