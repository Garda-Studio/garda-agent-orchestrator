# Changelog

## 1.4.4

### Highlights

- Garda Compact keeps large command output manageable: preview Git results, files and searches, then page through or search the retained output.
- Garda works with a wider range of languages and build tools. Project discovery, file classification and validation no longer depend on Node.js conventions.
- Fewer repeated reviews. After a failed review, Garda measures the fix itself: reviews the fix does not reach keep their result, and a small fix inside a review's scope repeats it delta-only.
- Many navigator dead ends and loops are fixed, and blocked steps now name a concrete next command or the operator decision they need.
- The local UI has a refreshed layout, readable task tables, a remembered light, dark or system theme and richer task details.
- `next-step` and other commands start faster and do less repeated work.

### Reviews

- After a failed review, an unchanged `package.json`, route, `TASK.md` or policy elsewhere in the task, or a required security, API, database, infrastructure or dependency review alone, no longer forces every review to run in full. For a small fix that crosses a protected area, only its owning review runs in full.
- Changed task criteria (title, notes, classified intent, operator decisions, linked task card) or review policy still repeat every review in full.
- DELTA reviews default to at most 4 files and 240 changed lines, with a full review after three consecutive DELTAs. Settings may lower these limits but cannot raise them. Adding a non-test, non-document file makes all reviews FULL; new test files alone reach only the test review.
- Ordinary documents do not reopen other reviews. Documentation edits keep passed reviews when task validation gives the same results.
- A file changed while reviews are still running no longer throws away finished reviews. A review the change does not reach keeps its result.
- A file changed after the required reviews passed no longer starts a new review cycle automatically. Garda asks the agent to revert the change, or to get the user's approval (`--review-restart-approved yes`, no older than ten minutes) for a new cycle.
- An API, performance or refactor review that the scope newly requires runs once on its own instead of repeating every passed review. A new security or trust-boundary requirement still repeats every review.
- A task with an empty diff needs no review or task test. `--force-code-review` and `--force-all-domain-reviews` still keep reviews.
- A review that failed with findings sends the agent straight to the fix instead of asking for a new reviewer of the same unfixed code.
- Lost or damaged review evidence (context, prompt, report, receipt, preflight, handshake) is restored from its verified copy when possible. Otherwise only the affected review and its dependents repeat; other passed reviews stay.
- A finished reviewer's report recorded through stdin or from another file whose bytes changed in transport (for example a trailing CRLF added by the shell) is recorded from the reviewer's own verified bytes instead of requiring a new full reviewer; `ReviewOutputMode` still shows how the report was submitted, and `ReviewOutputSourcePath` names the recorded file. Bytes that cannot be verified are still rejected.
- A reviewer launched with a blocking task tool, whose report was written before `record-reviewer-delegation-started` could run, is recorded on the first attempt: report age and review work are measured from `prepare-reviewer-launch` of the same attempt. A report older than that preparation is still refused, and `next-step` relaunches only that review.
- The reviewer self-check (`record-review-result --check-only`) and `record-review-result` now refuse a report for its own content exactly as `required-reviews-check`, completion and task audit do, with the same check and message: a selected case the terminal review leaves UNRESOLVED (or an expected-red case without its assertion failure) in a report that would otherwise pass, and a trivial report of a required review. A report that already fails by its own blocking findings is still recorded as FAIL for remediation. A review recorded earlier with such a case makes `next-step` repeat only that review instead of rebuilding another review's context.
- The final report measures each review from `prepare-reviewer-launch` to the recorded result, so a blocking reviewer launch no longer shows a few seconds of review time.
- Restarting the review cycle no longer skips a review that an earlier restart reopened and that has not passed since.
- Each review's FULL or DELTA mode now follows its own last review, whichever review started the restart: after its own failed review, or when the reuse of a kept review is rejected, it repeats as a DELTA of the fix since that review when the DELTA limits allow. When only the limits or the periodic FULL of the review that started the restart make it FULL, the other reviews keep their own mode. A document holding a masked value (for example a README with `API_TOKEN=`) stays an ordinary document unless the masked line itself changes. A FULL review now names its real reason: first review, periodic FULL, the exceeded limit, the files of a category that forces FULL, or a missing baseline.
- When a reviewer fails to launch and only that review restarts, a kept review that was itself reused from an earlier cycle stays passed: `next-step` no longer reports its findings execution bindings as stale after `build-review-context` accepted it.
- A test-only fix in a project whose task test command runs Maven and then another runner (for example Vitest) keeps the passed code, refactor and API reviews instead of repeating them in full.
- `restart-review-cycle` without `--review-type` measures the fix against the failed review, like the command `next-step` prints, instead of repeating every review in full.
- A failed-review restart no longer widens the fix scope with planned but unmodified files.
- An operator-approved extra review cycle (`allow_one_more_cycle`) now survives the rework it was approved for.
- A passed review is reused again when one of its test names contains a word like "token", "secret" or "password". Secret masking no longer merges neighbouring lines, so a small fix near a `token=` string no longer restarts every review.
- With grouped follow-up tasks (the default `balanced` profile), a passed review whose low findings go to a follow-up can be reused in the same task.
- Deferred findings from several review lanes go into one grouped follow-up task in a single step, created after completion passes.
- A review follow-up task created from review findings (`-F<n>` with its provenance and parent record) runs only the code review and, when required anyway, the test review. Without a closure policy its critical, high and medium findings and residual risks are fixed now; low findings are fixed together with them, and a review with only low findings passes and is linked under `## Open LOW review findings` in TASK.md. Repair children, parent-audit corrections and other `-F<n>` tasks keep all their reviews. A grouped follow-up task from several review lanes can now get a closure policy in the dashboard.
- If writing the `## Open LOW review findings` line to TASK.md fails after the review result is saved (a TASK.md lock or a crash), the next recorded result of another review lane of the same follow-up task restores the line from the saved receipt.
- Tests now also check that a follow-up task is not confirmed when its saved disposition snapshot does not match the hash the follow-up artifact recorded and the live disposition file has changed too.
- Test file names alone no longer change security review requirements. Data-only test fixture changes no longer reopen the refactor review, and Jest snapshots follow the shared test support rules. Test data that a project's own refactor path patterns name keeps the refactor review, and a change that includes a rename is never treated as data-only.
- A test-only fix reopens a passed refactor review when an existing test changes by more than 50 lines (previously 20), is removed or changes type, or when a shared test helper changes. Existing workspaces keep their configured threshold.
- More files count as tests: pytest `conftest.py`, Go `testdata/` and `testutil/`, Cucumber and behave support, `test-utils.tsx`, `jest.setup.*` and `vitest.setup.*`, Ruby `spec/`, Cypress and SpecFlow projects. A fix to shared test helpers (including PHPUnit or Pest bootstrap files and test base classes) reopens the refactor and test reviews. Workspaces with uncustomized lists get the new ones on update.
- Production fixes get the same review scope wherever source lives, including Rails `app/`, Go `internal/`, Elixir `lib/`, Swift `Sources/` and Python packages. Source in folders named `build`, `docs`, `config`, `integration` or `e2e` inside a source root is reviewed as code and repeats only what the fix needs.
- Security review now also starts for files whose names contain security words, such as `SecurityConfig`, `JwtFilter`, `auth-middleware` or `payment_gateway`. ORM entities count as a database signal, and infrastructure review covers GitLab CI, Jenkins, Azure, Bitbucket, CircleCI, Buildkite, Woodpecker, Drone, Terraform/HCL, Helm and Kustomize. The word lists are configurable in `paths.json`.
- Classification errors now require FULL review instead of falling back to possibly empty triggers.
- Reviewer evidence that quotes short code tokens, string literals, test names or CLI output is no longer rejected as generic wording, and the rejection names the rule that matched.
- Delegated reviewers get the exact findings JSON template and must self-check their report before returning it.
- The launching agent now runs the same read-only report check itself before completing a reviewer launch and sends any errors back to the same reviewer (at most 2 rounds), so a reviewer that cannot run commands, such as Antigravity in print mode, no longer needs a full new review for a format error.
- `gate record-reviewer-delegation-started` accepts optional `--reviewer-provider` and `--reviewer-model`; the values appear in the review receipt and final report.
- When a reviewer prompt or template changes before launch, `next-step` asks to rebuild that review context instead of looping on `prepare-reviewer-launch`.
- GitHub Copilot reviewer guidance forbids built-in agents such as `code-review`, which ignore the Garda report contract.
- A built-in test-review skill is available on every stack. Review instructions and findings are more consistent across lanes.

### Task flow and navigator

- `next-step` for a `DONE` task whose history cleanup compacted into the verified task ledger now reports the task as done instead of failing on the missing timeline.
- Turning task tests off in the middle of a task no longer loops at the review-context step. Turning them back on still asks for a fresh run.
- A file reverted to its original content during a review fix no longer blocks the restart: the review that covered it simply runs in full.
- A second table under `## Active Queue` in `TASK.md` (for example a merge leftover) is now a clear error that names the line, instead of its tasks being silently ignored.
- `next-step` no longer stays on a failed classification whose cause is gone. A BLOCKED answer without an agent command shows the read-only `task-reset --reopen --dry-run` preview for the operator.
- After a failed compile or an edit before reviews start, `next-step` asks for `compile-gate` again instead of restarting the whole cycle.
- When completion checks pass but the final status cannot be recorded, `next-step` points to the exact `completion-gate` retry.
- An agent mistake in a post-review gate on the unchanged reviewed tree no longer forces a preflight refresh, a coherent restart or new reviews.
- Task-test selection no longer fails for changed files with literal brackets (such as a Next.js `[...nextauth]` route), for an older quality-checks baseline in the workflow config, or because another task the operator closed in `TASK.md` still has an open timeline.
- Out-of-scope test failures must point to a real file or directory; anything else stays the task's own failure instead of looping on selection narrowing. A failed Go package of the repository's root module is attributed to its package directory; build failures, other modules and repositories without a root `go.mod` stay the task's own failure.
- After a repair task for a broad test failure that names no existing test file finishes and the parent's work is restored, `next-step` now asks to rerun the original test command instead of looping on a new repair handoff.
- Failure evidence classifies Go test output: `--- FAIL` tests as assertion failures with their test name, test timeouts as timeouts, failed packages as failed test processes.
- A Maven task test that runs and fails no longer also reports that no fresh unskipped Surefire testcase was observed.
- A refused task-test selection reason says exactly what is needed and shows a ready example built from the task's paths.
- After a review-cycle restart, `next-step` offers the previous test selection for one-step re-confirmation.
- Before a task has its own test selection, `next-step` no longer shows another task's test command as this task's command.
- `task-test-validation` does not rerun the selected tests when `gate run-intermediate-command` already passed the same command for the current preflight and unchanged files.
- When a targeted-test run times out, `next-step` offers the same command with an explicit `--timeout-ms` (twice the observed time) for operator confirmation.
- Losing the task-test result after reviews restores verified evidence or reruns the task tests; equivalent results on unchanged sources keep passed reviews.
- Out-of-scope test failure follow-ups: Garda reruns the failed command once before creating a row (a pass creates none), creates the row as `⬜ DRAFT` directly under its parent, and a command that never started is not recorded as a failure.
- A rejected declared validation says who resolves it and offers the matching fresh run, focused check or operator decision.
- `next-step` detects the agent provider only from session markers, so Claude Code on a machine with Codex installed is no longer offered `--provider "Codex"`. `GARDA_EXECUTION_PROVIDER` stays the explicit override.
- The final report names the exact `git add --` staging step with only the task's own files before the commit command.
- Local native commits have two modes: with commit authority ON, a completed audited task is committed without asking; OFF requires a fresh yes/no confirmation.
- `gate human-commit` now commits a task that renamed files with `git mv`: the old path of a rename that the task's audited preflight recorded for an accepted file is committed as its deletion. Any other staged path outside the accepted scope is still rejected.
- `gate human-commit` accepts a rename source only from a staged `R` rename record of the audited preflight, so an unrelated staged deletion paired with a task file by a working-tree record stays rejected.
- The plain-text final report prints Garda's own follow-up arrow as `->` (for example `-> T-030-F1`) instead of `-&gt;`; text that comes from reviewers stays escaped.
- The `project-memory-impact` route explains the suggested command and points to memory lines that mention changed modules. Required project-memory updates reuse the task approval.
- New `gate materialize-decomposition-children` creates the child `TASK.md` rows of an approved split, so they no longer have to be added by hand.
- The split decision is now asked for before implementation when notes plan sub-cards or a file cap. `record-strict-decomposition-decision` takes `--estimated-changed-files`, `--plan-disposition` and `--plan-cap-revision`. A split recorded after implementation no longer dead-ends.
- Renaming or translating a parent in `TASK.md` after a split no longer blocks child creation or automatic parent completion. A split no longer suspends the task's own untracked linked task card.
- Once a parent has child links, `next-step` no longer offers to capture and suspend parent WIP.
- Choose whether split tasks need a final combined audit. Manual task groups finish automatically; an enabled audit runs once and groups any fixes into one follow-up task.
- Prepare and inspect task plans before starting work. Ready plans attach automatically, and a plan can declare review lanes in the optional `required_reviews` field. A starting template ships at `template/templates/task-plan.json`.
- The `Required reviews: lane, lane.` marker in task notes forces review lanes.
- Expected-RED stays operator opt-in. Editing a test invalidates its recorded RED, and `next-step` asks for a fresh RED or approved marker removal.
- A quality-checklist case reference or `--selected-case` is accepted only when the cited file contains the case identifier.
- Task-mode entry lists only blocking protected drift. A scope upgrade with protected files declares `--orchestrator-work`; the operator still confirms.
- A linked worktree without a Garda workspace points to the main checkout. Commit guards also work in linked Git worktrees.
- Task recovery better preserves unfinished work, staged renames and completed child work.
- Updating Garda during a task no longer makes unchanged project memory rules stale.
- `workflow set` no longer treats the shipped order of default rule lists as a change, and names the line of a malformed audit.
- `gate task-reset --as-json` prints one JSON object for results and errors.
- `next-step` no longer repeats work it already did in the same call: the origin of a preserved delta review, a closed review's context check on a completed task and the preflight read of the task status summary are each done once. The task audit now checks a completed task's grouped follow-up lanes with the same completed-task validation evidence as `next-step`.
- `next-step` dead ends and loops closed: a pending scope widening that can no longer be verified hands the task reset to the operator as an operator decision; a follow-up row with the grouped child id that Garda did not publish, and a malformed or case-mismatched row naming the parent or its follow-up, is refused with a recorded reason, so `next-step` asks the operator to remove or correct it instead of repeating the materialization, and offers the materialization again once the row is gone; the printed operator-approved scope-widening command now lists every changed file outside the entry plan, so it passes as printed; a classification interrupted before its rule-pack rebinding is followed by that rebinding instead of a full rule reload; checking a historical review snapshot no longer probes the reviews directory a second time.
- A test now checks that `next-step` offers the grouped follow-up materialization again after the operator removes a hand-written child row.
- For a task marked `Test-first: expected-red`, `next-step` before any change now says to write only the failing test first, rerun `next-step` for the `--expect-failure` command (with planned files: classify only that test with the offered `classify-change` command), record RED and only then implement the fix, instead of asking to implement the planned files.
- When one test command runs different selected cases of the same file (for example the RED/GREEN class case and the quality checklist's method cases), a later passing run of that command that did not select a case no longer hides that case's own passing run: the GREEN is no longer reported as a stale RED and the checklist is no longer rejected as "missing or foreign". A newer failed, cancelled or unfinished run of the command still supersedes it.
- For a task marked `Test-first: expected-red`, `next-step` now asks for the GREEN of a retained RED with the ready-to-run command: the RED's exact `--command`, `--command-source` and every `--selected-case` it recorded, instead of a `<task-test-command>` placeholder that agents filled with other commands that never counted. A missing or rejected selected-case run before or after the quality checklist likewise names the latest recorded command whose `--selected-case` claims cover those cases. When that evidence cannot be read, the placeholder stays. What the gates accept is unchanged.
- Test-first (`Test-first: expected-red`) is now simply RED, fix, GREEN: run the task test command with `--expect-failure` and see a test fail, fix, then run the same command (same `--command` and `--command-source`, printed by `next-step`) and see it pass. A build, compile, dependency or timeout failure is no RED and the refusal says how to make the tests run (for example `-am` for a Maven submodule). RED no longer needs a test-only scope, stays valid across preflight refreshes, review-cycle restarts and a stash/pop of unchanged test bytes, and tests or data files added later need no RED of their own; only a change of the RED test bytes asks for a fresh RED.
- Test-first follow-ups: GREEN now counts only when the passing run actually ran the RED tests with their RED bytes (a run without `--preflight-path` no longer counts); a RED test renamed or moved after review no longer keeps the RED stale once a fresh RED is recorded at the new path; a test that fails with `SyntaxError` or `ImportError` after the tests started is accepted as RED, while cargo, dotnet and Kotlin/Gradle build failures are refused, and the refusal suggests a minimal stub when the class under test does not exist yet; a `git stash`/`stash pop` of unchanged test files no longer makes passed reviews repeat.
- When the operator re-approves the project validation contract during test-first before the expected RED, `next-step` now asks to refresh the same preflight instead of offering a RED run that cannot apply the recipe.
- Agents no longer turn every request into a task. Questions, reviews, read-only checks and setup are handled directly; when a change needs a task, the agent proposes one and waits.

### Local UI

- Refreshed layout, readable task tables and a remembered light, dark or system theme.
- Task details show progress, blockers, review attempts, final reports and a copyable next command.
- Settings include task-scoped test selection. Backup management adds selection, deletion previews and explicit confirmation when recovery points would be lost.
- Reports refresh when project memory or relevant Git settings change.
- An unreadable workspace state returns an error instead of stopping the server. Read-only `garda ui` explains how to enable actions.

### Setup, update and cleanup

- Update works in a linked Git worktree, where `.git` is a file: it no longer stops with `Destination parent is not a directory` before changing anything.
- A rolled-back update in a linked Git worktree restores the shared commit-guard hook it changed, and cleanup and `next-step` treat a `DONE` task as healthy only when its verified task ledger records a passed audit.
- Cleanup and task data removal no longer fail on the `DRAFT` rows Garda adds to `TASK.md` for out-of-scope follow-ups.
- Setup and reinit show `AGENTS.md` as the default source of truth, skip the token-economy question and ask about Claude Code permissions only when Claude is active (the question now says what it allows).
- Agent setup proposes ordinary documents from your repository, offers skill packs as a numbered list and edits project rules and memory directly instead of opening a task.
- Init, reinit and update refresh Garda-owned rules from the current templates while keeping project sections and commands. Replaced copies are saved beside update reports, and rollback restores them.
- Installed projects receive only project-neutral guidance. The project change log starts empty and is never overwritten; update removes Garda's unchanged legacy task log and retired maintainer guides (restored on rollback).
- Deployed bundles include the linked public docs, so documentation links resolve locally.
- `update`, `check-update` and `rollback` have their own `--help`. A mistyped option suggests the closest one. Update notices include an explicit update command.
- Update and rollback accept an operator-closed task. Refusals for open tasks print the confirmed task-reset command.
- `TASK.md` uses compact rows, so a long Notes cell no longer pads every other row. Install and update keep an existing `TASK.md` when only table formatting would change.
- The agent auto-commit guard now recognises Claude Code and Gemini CLI sessions. Agents commit through `gate human-commit`; operators can still set `GARDA_ALLOW_COMMIT=1`. Install and update replace the commit-guard block left by the product's former name.
- New installations enable daily cleanup of eligible retained evidence. Validation run folders are cleaned up after seven days, and the Node compile cache is cleared weekly and after each update. Cleanup keeps review receipts, final reports and the task ledger.
- Doctor and status flag profiles whose missing remediation policy keeps fixes FULL-only; init and update fill it in.
- Protected update drift names the rollback command for returning to the previous bundle.
- Opt-in `GARDA_NEXT_STEP_TIMING=1` prints navigation timings to stderr without changing the output.

### Stack guidance

- Unsupported toolchains receive clear setup guidance. CMake projects get suggested build and `ctest` commands.
- Use your own build and test commands, including focused tests and declared report files. Generated build folders stay out of task scopes and reviews by default; exclusions are configurable.
- File names with Cyrillic and other non-ASCII characters, spaces or quotes work in scopes, line counts and review diffs.
- Security review covers OWASP Top 10:2025.
- Updated guidance for Next.js (App Router caching, Proxy, async request APIs, React Server Components security), Prisma v7, SvelteKit, ASP.NET Core middleware order, Angular zoneless (Angular 21 default), Laravel 11 and Vue 3 with Pinia and Vite.
- Baseline checklists cite rule IDs in findings.

### Windows

- Command timeouts and cancellation stop the process tree more reliably. Command chains stop at the first failure and share one timeout.
- Validation handles Git line-ending conversion, avoiding false content mismatches.
- A split-required WIP restore preview no longer fails when a task has hundreds of suspended files.
- The local UI caches up to 4096 ACL checks, so refreshing large task lists is faster.
- Review recovery works on Windows network and WSL paths.

### Breaking changes and upgrade notes

- Updates refuse while any task is active or task discovery is incomplete. Finish active tasks on the installed version before updating.
- `garda update git` no longer installs dependencies or runs build scripts. It applies only a commit with prebuilt `bin/` and `dist/`; the official repository does not commit them, so use `garda update` (npm) for releases. `--check-only` and `--dry-run` still compare any ref.
- Installed Garda bundle files cannot be added to task scopes or committed, even with approval. Doctor and update show how to untrack tracked bundle files.
- New projects send MEDIUM review findings to follow-up tasks in the `balanced` profile. Existing projects keep their policy; use `profile policy apply` to change it, or `--medium fix_now` to fix MEDIUM findings at once.
- A profile without its own follow-up setting now creates review follow-ups with the `balanced` profile instead of one level lighter.
- Out-of-scope failure follow-ups start as `⬜ DRAFT`; change the status to `TODO` before an agent can enter them.
- A task whose review cycle was restarted by 1.4.3 continues after the update; its next reviews run in full.
- The first fix measured against a fix baseline recorded before the update repeats its review once in FULL; later fixes get DELTA again.
- An in-flight task may ask to reload a rule-pack stage once after the update.
- A pending quality checklist that cites a case from the wrong file asks for corrected answers.
- The optional quality-checks baseline moves to `2026-11-22.t409`: ordinary `scripts/` files no longer activate the ops rules. Earlier default configs are recognised and refreshed by update; custom configs are kept.
- If child links are added to `TASK.md` before the first `next-step` after a split decision, uncommitted parent work is not captured and stays in the worktree for the children.

## 1.4.3

- Fixed workspace verification for compiled-only npm installations: deployed bundles require their executable dist/src runtime instead of the intentionally excluded TypeScript src tree.
- Added compiled-runtime layout regressions and a packed-package setup/verify smoke check. Missing runtime entrypoints and required runtime directories still fail verification.

## 1.4.2

### Extensible Review Catalog

- Added a guarded review catalog for built-in and repository-specific review lanes. Operators can inspect, validate, explain, create, update, enable, disable, bind, and order custom lanes through `garda review-catalog` and the local UI.
- Added profile-owned review states and dependency graphs. The effective catalog, lane policy, and launch order are frozen when a task starts, so later configuration changes cannot alter an active review cycle.
- Added a compatibility-preserving migration flow for existing workspaces. Missing catalog files continue to use the built-in review lanes, custom lanes remain disabled by default, and migration uses preview, confirmation, one-time receipt, transactional apply, audit, backup, and rollback controls.

### Faster And Safer Review Remediation

- Added authenticated `REUSE`, `DELTA`, and `FULL` remediation modes. Bounded fixes can receive a focused delta review when the original exhaustive review, scope lineage, policy snapshot, and evidence remain valid; ambiguous, stale, protected, oversized, or dependency-invalidated changes fall back to a full review.
- Hardened review reuse, dependency ordering, launch receipts, failed-launch recovery, post-review source-mutation detection, evidence-only remediation, and cross-cycle scope binding so stale or unrelated evidence cannot satisfy a current task.
- Added a controlled correction path for malformed reviewer output, including immutable input/output provenance, isolated retry artifacts, response reconstruction, and fail-closed handling for unsupported or tampered corrections.
- Added profile-driven follow-up task policies, safer grouped follow-up handling, review-limit enforcement, and more coherent recovery for interrupted, reopened, decomposed, remediated, or already-completed tasks.

### Workflow And Operator Experience

- Added declarative lifecycle-phase and workflow-settings manifests to keep CLI help, runtime routing, configuration, documentation, and UI behavior aligned.
- Added an authenticated test-first implementation lane for explicitly marked test-only expected failures, followed by the normal refreshed compile, validation, and review cycle after implementation.
- Improved optional quality-check routing: agents must complete the generated answers before execution, and remediated checks are rerun when their evidence is no longer current.
- Improved `next-step` diagnostics and routing for dynamic review lanes, remediation, scope recovery, closeout, full-suite retry, and review-skill selection while reducing repeated review-index and workspace reads.
- Added review-catalog and delta-review controls to the local dashboard, clearer task status markers, and better visibility into profile policies, decomposition, follow-up behavior, review execution modes, and closeout state.
- `garda uninstall` now preserves `TASK.md` by default. Removing the task queue requires the explicit `--keep-task-file no` override and reports recovery information unless backups are also explicitly skipped.

### Reliability And Compatibility

- Fixed clean-checkout release validation on Node 22 for Windows, isolated review-catalog tests from ignored materialized configuration, serialized mutable review-cycle fixtures on concurrent Linux runners, and made the Windows package-install performance ceiling resilient to shared-runner filesystem variance without weakening the functional timeout.
- Strengthened semantic-cycle rebind and resume transactions, mutation-journal recovery, lifecycle-event reconstruction, full-review reuse, correction rollback, materialized follow-up reconciliation, and frozen-policy handling across configuration drift.
- Fixed review-catalog transaction cleanup so lock-release failures are reported without throwing from `finally`, while simultaneous operation and cleanup failures retain both causes.
- Fixed downstream review and rule-pack validation for repositories that keep the task-mode artifact at an explicit non-default path; the supplied path remains constrained to the repository boundary.
- Added end-to-end coverage for review catalog schema, materialization, CLI and UI management, guarded compatibility migration, dynamic launch order, remediation modes, reports, and legacy workspace behavior.
- Existing workspaces remain compatible without a mandatory catalog migration. Profiles without an explicit remediation-mode policy remain on conservative full-review behavior until the operator deliberately migrates or configures them.

### Upgrade Notes

- After updating, run `garda review-catalog validate --target-root "."` to inspect the effective built-in and custom review configuration.
- Use `garda review-catalog migrate --target-root "."` only when you want to preview an explicit normalized catalog for a legacy workspace; the first call is read-only and does not enable custom lanes.
- Existing active task snapshots are not rewritten by catalog or profile changes. Start a new task cycle to adopt newly configured lanes, dependencies, or remediation policies.

## 1.3.0

### Workflow And Reviews

- Strengthened delegated review provenance from launch through receipt: clean-context identities, immutable launch inputs, serialized lane transitions, output hashes, findings validation, and failure recovery now remain bound to the current task cycle.
- Added deterministic reviewer coverage ledgers and exhaustive findings contracts. Reviewers must cover every assigned file, behavior boundary, and applicable category, continue after finding defects, and report distinct evidence-supported findings without an artificial quota.
- Added profile-level finding policies, guarded preview/apply flows, future-task-only policy snapshots, selective remediation evidence, and safer reuse rules for accepted review results.
- Replaced internal finding-policy and preset identifiers in the local UI with user-facing labels across all 20 language packs, clarified the review-failure cadence setting, and localized the not-due-yet quality-check state.
- Hardened coherent-cycle, dirty-baseline, split-WIP, protected-manifest, full-suite-repair, and post-completion recovery so interrupted work resumes through explicit scoped evidence instead of synthetic state.

### Performance And Test Reliability

- Reduced repeated `next-step` work by batching Git status, diff, index, tree, and object probes; sharing request-scoped workspace snapshots; caching immutable task-queue, review-history, runtime-metric, and toxin evidence; and avoiding full global status construction on ordinary navigator routes.
- Partitioned the largest review and gate test suites, bounded subprocess cleanup, improved Windows lock handling, and retained deterministic timeout and failure telemetry for focused and sharded runs.
- Kept runtime-mutation journal files out of task scope without suppressing user-owned lookalikes, and widened only test-harness observation deadlines so reviewer lock tests remain reliable under full-suite load.

### SQLite Projection

- Added a workspace-local SQLite catalog with canonical-first ingestion, generation-bound reconciliation, integrity checks, repair/rebuild commands, connection leases, bounded recovery, and deterministic fallback to canonical files.
- Adopted SQLite only for benchmark-qualified stress-tier bulk task-activity aggregation and added a hash-bound project-memory search index. Small and trust-sensitive paths remain on canonical readers; SQLite is still a disposable projection and never authorizes lifecycle, review, security, cleanup, configuration, or completion decisions.
- Kept Node 22 runtimes without embedded FTS5 fully supported: the capability probe now selects canonical-file fallback, while FTS5-dependent integration coverage runs only when the runtime provides that capability.

### Architecture, Security, And Release

- Split several gate, recovery, materialization, lifecycle, CLI, and report coordinators behind stable facades, added dependency-boundary enforcement, and tightened realpath containment and reviewer diagnostic redaction.
- Reduced the npm tarball to the compiled runtime and required assets, with clean install/invoke smoke coverage that does not require TypeScript, devDependencies, or a consumer build.
- Added deterministic offline package-surface scoring for file count, unpacked size, lifecycle scripts, and executable risk signals, including explicit rationale-bound baseline updates.
- Release readiness now rejects every pre-existing target tag, while the tag-triggered workflow rejects reruns and prior workflow runs for the same tag, verifies tag/version parity, and removes only its ephemeral local tag ref before running the same uniqueness proof; readiness also requires the changelog head and package-surface baseline to match the target version, preserves the released changelog tail against the prior version tag, and validates repository-relative links across all tracked Markdown documents.
- Preserved post-DONE audited content fingerprints after an exact task diff is committed, aligned every human-commit command surface with fresh timestamp confirmation, and synchronized release-preflight contract coverage with package-surface validation.
- Fixed POSIX absolute-path containment on Linux, hardened profile-lock release against replacement cleanup guards, preserved guarded file identity checks on Node 22 for Windows, and refreshed the vulnerable `brace-expansion` override.
- Removed the unreferenced legacy stack walkthrough set; current setup, run-method, workflow, CLI, and configuration guidance remains in the canonical documentation.

## 1.2.0

- Added the new optional quality checklist gate: before review, the agent can run a separate checklist-based quality pass and receive concrete follow-up items.
- Added configurable quality rules: they can be enabled, disabled, and edited through the UI (`garda ui --actions`).
- Improved `next-step` navigation: reduced the number of cases where the navigator could send the agent through an unnecessary extra review cycle.
- Improved review reuse: previous reviews are reused more carefully, with domain, lane, timing trust, full-suite binding, and telemetry checks, so reviews are not rerun unnecessarily while stale evidence is not accepted.
- Added normalized specialist-skill modes: `off`, `optional`, and `mandatory`. Legacy `advisory`/`required`/`strict` values remain readable for compatibility. Custom specialist skills, pack recommendations, and UI settings were improved.
- Refined the local UI: workflow settings, quality gate, profiles, review limits, task reset actions, and system state are clearer.

## 1.1.1

### Local UI
- Restored the guarded Compile-gate command editor in `garda ui --actions`, placed next to Full-suite command and routed through the audited `garda workflow set --compile-gate-command` confirmation path.
- Setup handoff, successful `agent-init`, and `garda status` now surface `garda ui --actions` as a separate UI recommendation for inspecting workspace state and guarded allow-listed settings without replacing the lifecycle next command.

### Install, Update, And Package Safety
- Preserved existing `TASK.md` task rows and user-owned notes when install/update refreshes the managed template, including overwrite-style setup paths.
- Removed public custom deployed-bundle selection through `--bundle-name` and `GARDA_BUNDLE_NAME`; install/update now use the fixed `garda-agent-orchestrator` bundle directory.
- Centralized behavior-bearing deployed-bundle path construction through shared bundle helpers for gates, reports, preprompt context, and guarded local UI actions.

### Task Workflow And Quality Gates
- Reduced the shipped optional quality-check baseline to broadly applicable rules and moved Garda implementation-specific checks out of the universal default rule set.
- Preserved Garda-specific quality checks as source-checkout custom rules during both stale-config migration and fresh workflow-config materialization.
- Localization file changes no longer trigger unnecessary review types.
- Kept mutable closeout evidence such as `TASK.md` out of review-reuse fingerprints so post-review task-status sync does not force redundant reviewer cycles, while preserving provider instruction surfaces in review scope.

## 1.1.0

### Operator Highlights
- Added and expanded `garda ui` as a local dashboard for task inspection, workflow/settings visibility, instructions, lazy task details, and guarded safe actions.
- `next-step` is the main task-loop navigator and now prints the next mandatory command, review policy, full-suite state, missing artifacts, review trust, compact invalidation diagnostics, and clearer recovery guidance.
- Setup output now avoids internal agent-only blocks and ends with a clearer agent-init handoff, plus a recommendation to use `garda ui` for command discovery.
- Project-memory readiness and impact evidence are now visible in setup/update, status, doctor, preprompt, task audit, and final closeout.
- Agent-init now explains ordinary document path exceptions and optional skill handling more clearly, including when extra project-specific skills should be suggested or installed.
- Human output for setup, update, doctor, task events, stats, audit summary, and closeout is more readable, with colorized human surfaces where useful and clean JSON output preserved for automation.

### Install, Update, And Package Safety
- Garda now targets Node.js 24 LTS as the primary runtime and supports Node.js 22.13+ as a compatibility runtime line.
- Setup, bootstrap, install, init, and reinit can recover from stale local bundle parity when they are run from the trusted source checkout, while remote-source setup and mutating lifecycle commands still fail closed.
- Update flows now record clearer trust and provenance evidence for npm, git, local path, and trust-override sources, and successful update output focuses on the applied version and operator-facing notes.
- `garda update`, `check-update --apply`, and `update git` now print compact user-facing result/source/safety/recovery sections instead of raw diagnostic key-value dumps, while keeping detailed provenance in reports and JSON output.
- `garda update`, `check-update --apply`, and `update git` stop before mutation when Garda is switched off, directing operators to run `garda on` first.
- `garda uninstall` now removes Garda-managed `.agentignore` active/off blocks without restoring stale install-time backups over later user edits.
- The package avoids consumer install lifecycle scripts; source checkout users run `npm run build` explicitly before using the generated launcher and compiled runtime.

### Task Workflow And Closeout
- Stale preflight, compile, rule-pack, review-context, review-gate, and full-suite evidence now routes through narrower recovery chains instead of retrying stale gates.
- `TASK.md` Active Queue preservation and gate-owned status sync now reflow the canonical 9-column table into a deterministic IDEA-compatible Markdown shape while preserving row values and lower local planning blocks.
- Successful `completion-gate` output now explicitly routes agents back to `next-step` and the `task-audit-summary` closeout before final report or commit-permission flow.
- After a successful `completion-gate`, `next-step` now reports missing final closeout artifacts instead of listing the already satisfied `completion-gate` as missing while routing to `task-audit-summary`.
- Zero-diff/no-op closeout diagnostics now omit full-suite artifacts that are disabled or intentionally not required, and omit absent completion-gate evidence once the current timeline has already passed completion.
- Final closeout and commit guidance now suppress commit commands when no tracked committable changes remain.
- Task reset, split-required, decomposed parent routing, and one-shot review-cycle continuation are now gate-owned runtime evidence instead of ad hoc `TASK.md` or workflow-config edits.

### Reviews And Validation
- Mandatory reviews require delegated fresh-context reviewer evidence with explicit routing, launch, invocation, receipt, and cleanup telemetry.
- `garda doctor` now includes a report-only large-module decomposition section that highlights the largest source/test files, large declarations, and matching open follow-up tasks.
- Ready-state task recommendations in `garda status`, `garda doctor`, and `agent-init` now resolve the first executable task from the canonical `TASK.md` Active Queue instead of falling back to `T-001`; terminal-only queues now print a clear no-executable-task message.
- Antigravity generated instructions now explicitly stop instead of fabricating independent review artifacts when no real provider sub-agent launch tool is available.
- Reviewer handoffs now include prompt/template/evidence/output paths plus exact verdict-token guidance, reducing malformed review outputs.
- Reviewer launch handoffs now use an immutable `ReviewerLaunchInputArtifactPath` for artifact-path mode, keeping the prepared input hash separate from the later completed launch artifact hash.
- Fresh reviewer launch attempts now receive hash-suffixed `ReviewOutputPath` files, so retry reviewers cannot accidentally append a new report into a stale prior attempt output.
- Reviewer launch help, next-step guidance, and completion-field hints now consistently name `ReviewerLaunchInputArtifactSha256` as the value for `--launch-input-sha256`, while keeping `launch_input_sha256` and `launch_input_artifact_sha256` clearly scoped as artifact JSON fields.
- `complete-reviewer-launch --record-invocation` now prints a complete `record-review-result` handoff command with current preflight, context, output source, execution mode, reviewer identity, and repo-root flags.
- `next-step` review-reuse hints now stay conservative until `build-review-context` validates current context/reuse hash eligibility, while still showing concrete candidates when current-context evidence can be safely rebound.
- Review reuse is stricter and more useful: PASS reviews can be reused only when receipt, provenance, tree state, scope fingerprints, and current-cycle bindings prove they are still valid.
- Strict-profile reviews are more evidence-aware, so DB/API/performance/infra/dependency lanes are not forced without matching domain surface evidence.
- Reviewer contexts now show current full-suite artifact freshness and duration, and tell reviewers when a current PASS suite already covers their lane without rerunning full tests.
- `record-review-result` now preserves existing canonical raw reviewer output on failed validation and replaces raw output, materialized artifacts, receipts, and review-recorded telemetry only after the accepted review result commits successfully.
- Compile-gate now rejects full-suite/test commands in its command block, while init and project discovery suggest stack-specific compile/build/type-check commands separately from full-suite validation commands.
- Compile-gate command selection can now be configured through `workflow-config.json`, `garda workflow set --compile-gate-command`, and the local UI settings editor, while unconfigured workspaces keep the legacy `40-commands.md` fallback.
- Full-suite validation, docs-only scopes, ordinary docs, and test-only deltas now have clearer routing so unnecessary expensive review/test cycles are avoided without weakening freshness checks.
- Full-suite timeout guidance now accounts for recent high-watermark runtime instead of relying only on averages, and external timeout cleanup now terminates child process trees more reliably.
- Task timeline diagnostics in `garda status`, `garda doctor`, and `repair rebuild-indexes` now distinguish invalid filenames, legacy incomplete histories, active incomplete blockers, and integrity failures with more specific repair guidance.

### Cleanup And Runtime Retention
- `garda html` now handles large runtime histories more quickly by rendering lazy or bounded task details by default.
- Backup inventory now has a backend model over existing rollback snapshots with date, reason, size, restore target, health, and latest-10 retention defaults.
- Scheduled auto-backups can now be configured through workflow config and run through the existing daily maintenance path, disabled by default with latest-10 retention.
- Confirmed manual backups now apply the configured `auto_backup.keep_latest` retention policy and report retention/prune results in CLI output and the local UI manual-backup status.
- Runtime cleanup now covers more generated zones, including temp, cache, report, update-temp, reviewer scratch, test scratch, metrics, and runtime tmp directories.
- Clean successful compile and full-suite runs omit heavy raw logs while retaining compact hash/count evidence; warnings, failures, and non-clean runs still keep detailed output.
- Retention and GC flows preserve active tasks and problem-task forensic evidence while allowing healthy DONE task artifacts to be compacted after ledger evidence exists.

### Release, Docs, And Package Contract
- Release validation now checks the sourceful distribution contract: published packages include the compiled runtime, canonical TypeScript source, templates, package metadata, and the public documentation surface needed by README/HOW_TO links.
- `release:preflight` now runs a short `test:release-smoke` runtime-contract suite after static readiness and before the expensive full release proof.
- Coverage scripts now use an explicit `c8` source-boundary config with `all=true`, reporting unexecuted maintained source while excluding generated build, coverage, runtime, dependency, and test trees.
- Release handoff archives now have separate `archive:source` and `archive:evidence` commands so clean source snapshots stay separate from generated proof artifacts and runtime reports.
- Package and bundle parity checks were tightened so releases can detect stale source, dist, template, package, and runtime-referenced documentation content before handoff.
- Embedded bundle parity validation now reports skipped status instead of an OK status when no parity items are checked.
- Documentation was aligned with the current Node runtime support, provider wording, lock-cleanup behavior, package files surface, and source-checkout build contract.

### Internal Hardening
- Protected control-plane checks, launcher delegation trust, offline-mode ordering, task-event integrity, update cache invalidation, and runtime lock recovery were hardened.
- Protected recovery handoff commands now include required operator-confirmation flags, so `next-step` and protected gate failures print copy-paste executable `enter-task-mode --orchestrator-work` restarts.
- Workflow-config preflight recovery now refreshes underscoped scopes when protected dirty-baseline files are still present outside the planned workflow-config change.
- Protected task-mode recovery now rebuilds planned changed-file scope from the current workspace snapshot instead of carrying stale planned files into the `enter-task-mode --orchestrator-work` restart command.
- Command dispatch, help discovery, workflow settings, profile selection, and optional-skill activation now fail closed in more ambiguous states.
- CI, release readiness, pack smoke, embedded bundle parity, and clean-worktree validation were expanded to better match the release path.

## 1.0.0
- first public Garda release
- renamed the public project line to Garda and reset the visible release history
- aligned the package version and workspace version files to `1.0.0`
- ships the current local agent orchestration runtime, gates, provider bridges, profiles, cleanup flows, and audit trail as the new baseline
