# Synthetic review stand

The stand checks that Garda spends review work only where the review contract requires it, and never less. It runs without the CLI, real agents or network.

Code lives in `scripts/node-foundation/synthetic/`:

- `model.ts`: file roles, review lanes, seeded random generator.
- `stacks.ts`: conventional paths per technology stack for every role, plus conventions a path cannot express.
- `oracle.ts`: independent expectations written from the documented contract. It never imports a production predicate.
- `path-layer.ts`: every stack × role × change variant through the shipped classifiers (test path, domain reviews, remediation category).
- `policy-layer.ts`: every combination of the FULL/DELTA remediation mode inputs and every rerun case of the remediation rerun policy.
- `stand.ts`: runs the layers, replays the corpus and compares the findings with `known-findings.json`.

## Runs

| Run | Command | When |
|---|---|---|
| Sample | part of the normal test suite (`tests/node/policy/synthetic-review-stand.test.ts`) | every test run |
| Exhaustive | `node scripts/node-foundation/build-scripts.cjs test.js tests/node/synthetic/synthetic-stand-exhaustive.test.ts` | before each release |

The exhaustive run writes a JSON and Markdown report to `GARDA_SYNTHETIC_STAND_REPORT` (or a temporary folder) and prints its path. It is not an npm script on purpose: `scripts/manual-ci-evidence.cjs` seals the complete npm script set as the reviewed CI contract.

## Findings

Each finding has a stable id and a kind:

- `safety`: Garda does less review work than the contract requires.
- `economy`: Garda spends review work the contract does not require.

`known-findings.json` lists open findings with a note. A run fails on any finding missing from the list and on any listed finding that no longer reproduces, so fixes must remove their entries.

## Corpus

`corpus/*.json` holds minimized cases of past defects. Every entry is replayed on every run and must stay green. Add an entry when a stand finding is fixed.
