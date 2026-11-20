# Changelog

## 1.4.4

- Classification errors now require FULL review instead of falling back to possibly empty task-wide triggers.
- Changing the task's criteria repeats every required review in full, even when a failed review's context is lost or the fix also changes code. Criteria cover its title and notes in the root `TASK.md`, classified intent, operator decisions and linked task-card section, including acceptance criteria in any form. Meaningful spaces, indentation and line structure count; line endings, trailing spaces and other tasks' rows, decisions or cards do not. Review policy comes from `garda-agent-orchestrator/live/config/`; unrelated files with similar names do not trigger a full restart.
- A lost review context is restored from its exact authenticated copy when possible; otherwise the affected review and any declared dependents repeat while other completed reviews stay. After launch, a changed context, prompt, role prompt or rule is restored only when the recorded result proves it was intact. A refused launch preparation never repairs a damaged prompt that an active reviewer may have read. Required-review and review-order checks apply the same restoration rule. Recorded dependency-order failures still require a coherent-cycle restart.
- A lost or damaged reviewer report can be restored from its verified copy. If its findings cannot be proven, the affected review repeats; known findings can still be corrected by the open reviewer. Corrections preserve the original findings, including redacted values, and the first parseable findings after an unparsable report are locked. Without a findings fingerprint, only the original reviewer's live or API continuation may correct the report; if unavailable, Garda offers a full review-evidence-only restart. Correction-only producers still need a fingerprint; reports with one retain all correction transports.
- A lost or changed saved report or receipt can be recovered during an active cycle. The cycle limit counts its recorded verdict, or a failure when the verdict is unknown, and only that review repeats when the task still relies on it. A full task audit checks every committed review snapshot and accepts an exact recorded loss only after its review is repeated.
- Saved reviewer inputs are kept per task and removed on reset or closeout; older shared copies are removed when no other open task needs them. Restoring or syncing unchanged review files no longer interrupts a cycle merely because their timestamps change; changed or missing evidence still blocks the task.
- Recovery from a lost upstream review input recognizes its recorded refusal on Windows network and WSL paths. Completed reviews can be kept through several evidence recoveries when their verified order still applies. A small fix carried through another restart can keep its DELTA review against the tree that reviewer actually saw.
- Corrupt preflight evidence produces a recoverable gate refusal. Garda rebuilds a lost or damaged handshake or shell-smoke file by repeating startup checks before classification, or through `restart-coherent-cycle` afterward, keeping passed reviews. Restart commands preserve the classified task intent even when the task-mode summary differs from the `TASK.md` title. Damaged task history still needs the operator.
- Recording a review result avoids repeated reads of long task histories.

### More languages and build tools

- Garda works with a wider range of languages and build tools. Project discovery, file classification and validation no longer depend on Node.js conventions. Unsupported toolchains receive clear setup guidance. CMake projects get suggested build and `ctest` commands.
- Use your own build and test commands, including focused tests and declared report files. Validation records what actually ran; independent review checks the results before task completion.
- By default, generated build folders stay out of task scopes and reviews. Exclusions are configurable; tracked files always remain visible. Explicit scope requests retain excluded build-output paths in separate authenticated metadata and show the exclusions, so untracked dist files no longer break request binding. Workspace snapshot cache format is now version 9 (version 8 is reserved by the 2.0 branch).
- Validation handles Git line-ending conversion correctly, avoiding false content mismatches on Windows.
- Test reports may be rewritten by the current run. When a report is stale, the error names the directory to clear.
- File names with Cyrillic and other non-ASCII characters, spaces or quotes now work consistently in scopes, line counts and review diffs. Diffs display readable file names.

### Clearer interface and task guidance

- Immediately before task tests, navigation asks agents to reconcile the implemented scope with the linked task card and select current tests. Explicit stale selectors that exclude changed tests are rejected by validation and retained-evidence checks. Linked acceptance criteria are included in reviewer handoffs and mandatory coverage ledgers; a generic follow-up title no longer hides the detailed deliverable.

- Navigation offers a native checklist refresh when valid answers resolve only some required actions. The remaining actions continue to block the task after publication; unchanged or invalid answers do not trigger a refresh.

- A quality-checklist case reference or `--selected-case` claim is accepted only when the cited file contains the case identifier, on every stack. Previously a passing run with the right selector could bind and observe a case cited from the wrong file, even a production file. The refusal names the pair and asks for the declaring file, with the case identifier as written there; the selector may stay the full runner ID. A pending checklist recorded before the update with such a pair asks for corrected answers through `quality-checklist`. Operator-approved recipe targets keep their declared binding.
- Task-test selection no longer refuses a task whose changed files include literal brackets, such as a Next.js `[...nextauth]` route. The glob check now applies only to the selected test targets.
- An operator-approved extra review cycle (`allow_one_more_cycle`) now survives the rework it was approved for. The preflight refresh and the first review-cycle restart after the approval belong to that cycle; a second restart, a failed non-test review, or task completion still ends it. Previously the required preflight or restart ended the approval before any reviewer could launch.
- `next-step` detects the runtime provider only from session markers. A config-path variable such as a global `CODEX_HOME`, or the Claude Code IDE port exported to every integrated terminal, no longer counts, so Claude Code on a machine with Codex installed is no longer offered `--provider "Codex"`. When session markers of several providers are present, or none, the entry command keeps the provider placeholder and asks the agent to pass its own provider; `GARDA_EXECUTION_PROVIDER` stays the explicit override, and the commit guard still treats every marker as an agent shell.
- Before a task has its own current test selection, `next-step` no longer shows the test command left in the shared `workflow-config.json` as this task's command. That command can belong to another active task, so the summary names no command (`command=not selected for this task`, an empty `full_suite_validation.command` in JSON) and the route offers only the task test selection. The shared config is unchanged and the gates keep checking the task-bound selection.
- A failed-review restart no longer widens the remediation scope with planned but unmodified files. `restart-review-cycle` now treats a named file that Git tracks unchanged against HEAD as not changed, as `classify-change` already did, so such files no longer count as added non-test paths, force FULL reviews or block the scope boundary; a real new change still widens it. A lane moved to FULL authenticates against its own current preflight scope instead of the failed lane's DELTA union, and a narrowed or forged FULL scope is still refused. When the persisted remediation authority would make `build-review-context` refuse a lane, `next-step` offers the coherent-cycle restart instead of repeating the failing command.
- Validation output no longer grows without bound. Housekeeping removes a cleaned run folder seven days after finalization (folder age for older manifests), releases failed runs made outside task mode after seven days, and finalizes a run left RUNNING for over a day by dead processes as failed without touching its reports. Runs with a live process, tampered reports and failed runs of an unfinished task are kept as before. A manifest written for another path of the repository, such as a WSL mount, is skipped without a warning.
- When a targeted-test `run-intermediate-command` run timed out for the current preflight, `next-step` no longer offers the same command again unchanged. It offers that command with an explicit `--timeout-ms` (twice the observed run time, rounded up to whole minutes) as an operator-confirmed step and names the `--selected-case` split as the alternative. The default limit is unchanged.
- The `project-memory-impact` route now explains the suggested command when no memory file was edited: `--confirm-updated` records a review without edits, with every candidate as `--skipped-memory-file`, and an outdated candidate must be edited and listed with `--updated-memory-file` instead. It also names the candidate memory lines that mention a changed module (path, file name or its trailing words), so a possibly outdated statement no longer has to be searched by hand. These lines are pointers for review only.

- Init, reinit and update refresh Garda-owned rules from the current templates. Mixed command, structure and operating rules retain project sections and command bytes; uncertain legacy structures remain intact with update-report and doctor warnings. Replaced live copies are saved beside update reports, and rollback restores the prior rules.

- Completed closeout navigation clears obsolete review-launch suggestions from text and JSON while retaining accepted review evidence.

- Deployed bundles include findings contracts, parent completion, release readiness, run methods, and their linked contributor/task-plan guides, so public documentation links resolve locally.

- Protected update drift now guides agents to read-only installation inspection and operator maintenance while keeping self-guard on, and names the rollback command for returning to the pre-update bundle. Authenticated rebinding of an active task after a bundle update remains deferred.
- Task-mode rebind commands include planned paths and current task changes, preserving unchanged pre-entry work outside the task scope.
- Protected task entry probes key-store writes before publishing task-mode evidence, so an existing filesystem permission failure preserves the active entry and can be retried after restoring access. Late publication-failure recovery remains fail-closed.
- Installed Garda bundle code is rejected from task scopes and staged bundle additions or changes cannot be committed, even with approval; case-varied bundle names are covered on every platform. Project memory and the internal changelog stay editable on disk as the rules require. Gate-directed runtime working files, such as checklist answers, may be written on disk but must never be staged or committed. Doctor and update identify tracked bundle files and show how to untrack them, and the commit guard accepts committing that removal; Garda source development remains supported.
- The local UI has a refreshed layout, readable task tables and a remembered light, dark or system theme.
- TASK.md queue writers use compact rows and header-sized separators, so a long Notes cell no longer pads every other row. Legacy padded tables remain readable and compact on the next queue write; integrity checks and escaped pipes are preserved.
- Completed-task navigation inspects retained validation evidence with its canonical completion binding, preserving current quality and accepted review summaries. Active tasks keep strict active validation; missing completion evidence or changed sources still fail closed.
- Task details show progress, blockers, review attempts, final reports and a copyable next command.
- Choose whether split tasks need a final combined audit. Manual task groups finish automatically; an enabled audit runs once and groups any fixes into one follow-up task.
- Reports refresh when project memory or relevant Git settings change.
- Required project-memory updates reuse the task approval, avoiding repeated permission questions.
- Agent initialization edits project rules and memory directly. The prompt no longer leads agents to open a task for setup, which the Garda self-guard blocked.
- Agents no longer turn every request into a task. Questions, reviews, read-only checks and setup are handled directly; when a change needs a task that does not exist, the agent proposes one and waits for your decision.
- Agent setup proposes ordinary documents from the files it finds in your repository and explains what the setting changes. Recommended skill packs are offered as a numbered list instead of a bare yes/no question. The Claude Code permission question now says what it allows.
- `update`, `check-update` and `rollback` have their own `--help`. `workflow set --help` shows `--local-commit` and `--full-suite-timeout-ms`, and `gate run-intermediate-command --help` shows `--timeout-ms`. A mistyped option suggests the closest one, and read-only `garda ui` explains how to enable actions.
- Prepare and inspect task plans before starting work. Ready plans attach automatically; invalid dependencies are reported.
- `next-step` gives clearer recovery instructions for blocked steps, missing tools and incomplete validation. Printed decision commands run as shown, and a rejected test-case selector names the exact token to use.
- Settings include task-scoped test selection. Backup management adds selection, deletion previews and explicit confirmation when recovery points would be lost.

### Faster everyday work

- Windows regular-file observations avoid repeated JavaScript path-component walks while retaining identity, containment, read and final freshness checks. Symlink evidence keeps its existing path spelling, and containment handles extended-length and short-name roots consistently. Symlinks whose legacy target cannot be represented inside the repository retain their prior rejection.

- Navigation defers unused report calculations and reuses authenticated terminal reports while preserving audit blockers, current evidence checks and final report output.

- Cold preflight summaries remain reusable when the next navigator validates boundary checklist evidence. Review summaries and final reports share preparation of their fixed code dependencies before binding fingerprints, including legacy boundary readers. Checklist evaluation order stays safe; code integrity and remaining validation requirements stay enforced.
- Navigation consumes authenticated outcomes of closed review cycles. Missing or mismatched restart task, event or status bindings cannot close a review cycle. Cold CLI processes prepare native lazy code dependencies before authenticating persisted navigation summaries. Every review attempt in an open cycle and all currently referenced evidence remain authenticated; explicit audit and completion reject corrupted closed archive evidence. Missing or mismatched outcomes use the existing checks.
- Navigation and validation share event selections collected during full timeline verification, preserving recipe identity, ordering, cancellation and current evidence checks.

- Within read-only navigation, review consumers share preflight bytes, linked task-card lookups and captured quality, validation, task-mode, scope and contract derivations. Lane, inspection and strictness contracts stay separate; input changes are rejected before output and public results remain isolated. Accessor-bearing inputs keep native evaluation, and dirty-baseline memo keys bind property enumerability.

- Navigation shares an immutable index of verified timeline events across its readers, avoiding repeated parsing and full-history copies while retaining full integrity verification and final input checks. Quality derivations stay within the current invocation; the slower persisted quality cache has been removed. Startup readiness selects only relevant event types while preserving cycle boundaries and stage checks.
- Reviewer launch navigation selects verified restart and pinned-input evidence without repeated full-history scans; stale recovery still authenticates every candidate it needs.
- Read-only next-step navigation shares checked scope bytes, path observations, Git results and per-object Windows ACL evidence within each invocation. A final dependency check rejects changed inputs before returning the decision; action execution retains its existing live checks.

- Opt-in next-step diagnostics count direct synchronous Node processes without invoking caller getters, proxy traps or serialization hooks. Timestamp sorting in the shared timeline index retains its comparison counts.

- Remediation authority reuses the invocation's verified timeline and complete contract derivation. The final dependency check rejects mid-call changes; standalone observers and append preconditions retain their live checks. Each new invocation verifies the full timeline.

- The launcher enables Node’s compile cache outside the workspace, with ordinary compilation as a fallback. Gate handlers load on demand, and next-step no longer loads unrelated handler groups. Help and CLI output stay unchanged.
- Garda clears its Node compile cache (`~/.cache/garda/node-compile`) once a week and after each successful update, so the cache no longer grows without limit. Cleanup runs in small time-boxed steps and never fails a task or an update.

- Repeated review-artifact reads reuse the parsed immutable JSON within an authenticated read snapshot; path, identity and publication checks still run on every read. Iterative cloning preserves deeply nested JSON, own property names and fresh frozen views.

- Opt-in `GARDA_NEXT_STEP_TIMING=1` reports inclusive navigation phase timings and work counts to stderr without changing navigator text or JSON. Diagnostics now separate code-graph, path, content and dependency checks, include synchronous subprocess durations and parent CPU time, and identify the first saved-review rejection stage or mismatched binding field. Nested timings overlap; new labels omit commands, values and error text. Work counters include raw file reads, JSON parsing, scope hashes and processed history objects. History budgets exercise authenticated review cycles, remediation baselines and real completion; timing samples remain informational.

- Garda Compact keeps large command output manageable: preview Git results, files and searches, then page through or search the retained output.
- On Windows, immediate navigation reads can acquire a directory/file ACL pair together while retaining every object's permission, identity and independent final checks. Small Git object reads combine headers and content in one bounded response. Both paths fall back to the existing readers when complete evidence is unavailable; lazy snapshot callbacks retain their original check boundaries.

### More reliable reviews and recovery

- Grouped review findings now become one follow-up after completion passes, immediately before the final report lists the child. A failed completion leaves the deferred obligations in their authenticated review receipts. Garda verifies the complete canonical lane set under the queue lock and records publication against completion before final audit.

- A review that failed with findings to fix now sends the agent straight to the fix while the reviewed code is unchanged. Previously, recording such a failure could make the quality checklist look stale, and navigation then refreshed the checklist, rebuilt the review context and asked for a new reviewer of the same unfixed code. A task already in that state is routed to the fix too, as long as no new preflight, task-mode entry or review cycle restart has been recorded since the failed review. The checklist and review context are still refreshed after the fix, before the review runs again.
- Deferred findings from several review lanes now go into one grouped follow-up task in a single step. Navigation prescribes one `materialize-review-follow-up-tasks --review-types "<lane>,<lane>"` command for all lanes that still have deferred items. Previously, after a review cycle restart that reused some lanes and reviewed others again, adding the lanes one at a time could stop with an incomplete lane registry error. Rerunning the materialization for a grouped task that mixes reused and freshly reviewed lanes now reports it as already materialized. The same command is used for one remaining lane when the grouped follow-up task already exists. When the grouped command that navigation prescribes has been refused by grouped follow-up admission (its lane registry or review reuse check) and neither Garda's version nor any review evidence, task row or timeline entry it checks has changed, navigation stops repeating it. Other refusals and lock or write failures keep the command prescribed. A task already stuck with a grouped follow-up task that misses some lanes recovers through the operator-confirmed command that navigation prints: after the operator confirms that those lanes were never materialized, the command adds them to the existing follow-up task and records the recovery in the task timeline.
- A task with an empty diff needs no review or task test, even when `TASK.md` declares review lanes or the project has a matching domain surface. It closes through audited no-op evidence. Previously such a task asked for task tests that no selection could satisfy, before the review check and again at closeout. Explicit `--force-code-review` and `--force-all-domain-reviews` still keep reviews.
- A preflight refresh for a task with planned files no longer adds an unchanged file that another active task left in the worktree.
- Rebuilding lost preflight or passing validation evidence for the same files now keeps passed reviews when the original evidence can be verified.
- A file changed after the required reviews passed no longer starts a new review cycle automatically. Navigation names the files and asks the agent to revert the change and continue closing, or to tell the user when the change is truly necessary. The restart then runs a new review cycle only with the user's approval (`--review-restart-approved yes` and an approval time no older than ten minutes), records that approval, and refuses without it. The approved cycle follows the same rules as a change made before the reviews passed: a review the change does not reach keeps its result, a small fix inside a review's scope repeats it delta-only, and documents repeat nothing. If the change cannot be authenticated or classified against the reviewed files, for example because its baseline is missing or a protected trigger is invalid, every required review repeats in full. Recovery of lost evidence with an unchanged workspace needs no approval. A review whose receipt or report is deleted or damaged after the reviews passed now repeats, as it does before; previously the restart quietly brought its old result back.
- Missing or corrupt reviewer launch controls now name operator recovery, and lost prompt inputs name the applicable context or failed-launch recovery. Timing, immutable-launch and invalid findings refusals retain their checks and give concrete guidance. Required-review lifecycle refusals retain their recovery instruction even when diagnostic output is truncated.
- Remediation keeps passed reviews outside the fix in all four execution modes, including the test review. A profile dependency graph can reopen downstream reviews, including dependencies of lanes reached by the fix. In the default `strict_sequential` mode, launch order alone no longer reopens later reviews: a shared test helper fix repeats refactor and test while keeping code and security. Preserved proofs survive a full-suite context refresh and validated links survive an unusable older restart.
- Protected owners stay required through later classifications in the same task entry; disabled owner capabilities stay disabled. Owned configuration asks FULL of its owner, while project instruction files repeat code and test in DELTA for a small fix. Default helper folders no longer hide production source outside common source roots, and source-root test helpers no longer repeat code review.
- Security words in changed lines reach an already required security review without admitting it or forcing FULL. Real secrets and protected paths retain their owner checks. Requirements manifests and MDX outside documentation folders, or under source roots, stay out of ordinary documents; large documents cannot consume the source snapshot budget. Unreadable path configuration and invalid protected regexes use the all-FULL fallback, including document-only fixes.

- Reviewer diagnostics deduplicate repeated violations, name evidence-quote length limits, and identify quotes that are not contiguous retained-output excerpts. Intermediate-command rejection now reports why a supplied preflight failed and how to refresh it. All evidence requirements remain enforced.

- Review instructions and findings are more consistent across review lanes. A built-in test-review skill is available on every stack.
- Reviewer evidence that quotes short code tokens or string literals, such as a test value `'EVERYTHING'`, is no longer rejected as generic wording, and the rejection message now names the rule that matched. Technical terms such as Keycloak "full scope" or "all files" in a concrete observation are accepted too; concrete quoted test names, code expressions (including indexing and comparisons with string literals), explicitly returned or assigned literals and CLI output are accepted regardless of word count; generic all-files/full-scope declarations (including "all the", "every" and "each" file), status-only diff/patch/change declarations (including "all of the" and whole/entire scope), LGTM approvals with filenames or source locations, and individually quoted generic approval phrases remain rejected. A filename, path or call inside a quote no longer exempts the surrounding generic prose, and a test label alone cannot turn an approval sentence into evidence.
- A passed review is reused again when one of its test names contains a word like "token", "secret" or "password". Such names were masked when the review was saved, so the stored coverage contract no longer matched and a full review was required. The mismatch message now names the first real difference against either permitted form, including hash-only mismatches.
- With grouped follow-up tasks (the default `balanced` profile), a passed review whose low findings or residual risks go to a follow-up task can be reused during the same task; pending status comes from the authenticated preflight policy and never hides an existing dangling link. Required reviews and completion validate the disposition. Final audit verifies the grouped child against the frozen policy and its binding to the authenticated current reused receipt or the original receipt. Repeated reuse authenticates the previously admitted receipt against its own native compile/preflight window and may retain a hash- and timeline-authenticated intermediate receipt with identical original findings and reviewer provenance. Relaxing the prior preflight/scope hashes is limited to that authenticated grouped historical window; other chained materializations retain receipt-bound preflight and scope checks. Missing or rejected immutable receipt snapshots and timeline-read failures block the intermediate-receipt proof without throwing into closeout readers; the source receipt event must strictly precede the current receipt event. Previously the review was redone because its follow-up did not exist yet.
- A review that passed under an earlier restart keeps its result through a later restart after lost reviewer evidence, in full or delta-only mode. Across any other restart a preserved review is reused only through authenticated review evidence recorded after the newest restart, and never across an intermediate lane invalidation or mode change.
- Expected-RED remains operator opt-in: agents add its marker only with explicit approval. A genuine expected-RED run is accepted when a test-only change also updates ordinary documentation such as `CHANGELOG.md`, including recipe-backed tasks. Editing a test invalidates its recorded RED; stale evidence, including recipe RED from before task re-entry, makes `next-step` name the affected source and ask for a fresh RED or operator-approved marker removal. Other changed test sources, including declared or custom paths, still need RED evidence. Recovery keeps validation and reviews and does not require a task reset.
- After rejected or stale validation, next-step offers the admitted recipe, focused command or operator contract re-approval that matches the failure. Plan-drift recovery uses only a gate-owned failure bound to the current preflight, task entry and approved plan; missing, malformed and foreign paths are rejected safely. The displayed reason placeholder must be replaced with a concrete explanation before compile can accept drift.
- Once a parent has explicit child links, regardless of child count, readiness or parent/child status (including legacy BLOCKED umbrellas and parents edited back to IN_PROGRESS), both terminal and strict-continuation next-step routes no longer offer a "capture and suspend parent WIP" step. Running it while a child task was active could have captured the child's changes. Legacy parents without child links retain guarded capture. Note: if child links are added to TASK.md before the first next-step after a split-required decision, uncommitted parent work is no longer captured and stays in the worktree for the children.
- Updating Garda during a task no longer makes unchanged project memory rules stale. Only the strict ISO timestamp in the generated header of `15-project-memory.md` at the exact active rule-pack rules root is normalized; nested or foreign lookalike paths retain every byte. Every other byte, including malformed metadata, line endings and non-UTF8 body content, remains part of the rule hash; literal normalization text cannot hide a change.
- `gate task-reset --as-json` prints one JSON object for returned results, thrown errors and task-id syntax remediation, preserving classified exit codes. Parent notes accept hierarchical child IDs directly after `Children:` or `Child tasks:`; Navigator and split checkpoints scan every marker and reject prose references consistently.
- Security review now also starts for code files whose names contain security words in any naming style, such as `SecurityConfig`, `JwtFilter`, `auth-middleware` or `payment_gateway`, even in neutral folders. ORM entity names count as a database signal, and infrastructure review covers GitLab CI, Jenkins, Azure, Bitbucket, CircleCI, Buildkite, Woodpecker, Drone, Terraform/HCL, Helm and Kustomize files. The word lists are configurable in `paths.json`.
- Review reuse, follow-ups, interrupted cycles and decomposed tasks retain their original source and evidence checks. Same-decision DELTA reuse still validates its baseline until full reuse-acceptance telemetry is recorded; a fresh review-recorded event alone cannot bypass that check.
- Task recovery better preserves unfinished work, staged renames and completed child work. Commit guards also work in linked Git worktrees.
- When completion checks pass but the final status cannot be recorded, `next-step` points to the exact `completion-gate` retry instead of a new classification cycle. Only primary native environment failures qualify, including child and parent timeline and TASK.md operations, even when rollback also reports errors. Semantic failures remain blocking. Reviewer launch evidence survives until child and parent finalization succeed; later maintenance errors are reported without undoing success. Readiness readers ignore older failures when the latest validated attempt qualifies for retry.
- Generated rules preserve user content and settings; malformed managed blocks and ambiguous task rows produce actionable errors.
- After a failed review, a test-only fix reopens a passed refactor review when an existing test changes by more than 50 lines by default (previously 20), is removed or changes type, or when a shared test helper changes. Existing workspaces keep their configured threshold.
- Restarting an active task's cycle after a review fix reuses consent only while the receiver remains IN_PROGRESS/IN_REVIEW, no ending event followed entry, and the other owners are unchanged. Explicit `--allow-active-task` lists and newly claimed preserved dirty-baseline files require fresh confirmation; overlapping owner scopes remain forbidden.
- Secret masking no longer merges neighbouring lines, so a small test fix near a `token=` string is no longer treated as an unmeasurable change that restarts every review.
- After a failed review, Garda measures the fix itself: an unchanged `package.json`, route, `TASK.md` or policy elsewhere in the task, or a required security, API, database, infrastructure or dependency review alone, no longer forces every review to run in full. A passed review outside the fix keeps its result; a small fix within its scope repeats it delta-only. For an otherwise small fix that crosses a protected area, only its owning review runs in full. A source fix after a failed performance review can therefore repeat code and performance while keeping database and security. Changed task criteria or review policy still repeat every review in full. The failed review still closes, and reviews that have not run yet start in FULL.
- A task whose review cycle was restarted by Garda 1.4.3 continues after the update, even if the old restart did not classify scopes by lane: its next reviews run in full instead of stopping at `build-review-context`.
- `restart-review-cycle` run without `--review-type`, as the help shows it, measures the fix against the failed review (or, after reviews passed, the newest passed one) like the command `next-step` prints, instead of repeating every review in full.
- When a reviewer prompt or template file changes after its review context was built and `prepare-reviewer-launch` refuses it, `next-step` now asks to rebuild that review context instead of naming `prepare-reviewer-launch` again in a loop. The changed files are regenerated, never reused, and no review is lost because no reviewer has started yet.
- When a reviewer's identity is lost before its correction transport is chosen, `next-step` restarts only that review and the reviews that depend on it; other passed reviews keep their results.
- Restarting the review cycle no longer skips a review: a review that an earlier restart reopened and that has not passed since repeats too, after a fix as well as after lost evidence, instead of slipping through on its old result. After lost evidence it repeats in the mode the earlier restart chose, so a delta-only review stays delta-only. `next-step` offers this restart only when it will be accepted, so a follow-up task added to `TASK.md` or an authorized Git-ignored file no longer sends it in a circle, and it says exactly which reviews repeat. When a report is rejected after the reviewer's identity is lost, only that review repeats, while a correction package with no recorded event takes a full restart instead of repeating the same one.
- A file changed while reviews are still running no longer throws the finished reviews away. A review the change does not reach keeps its result, a small fix inside a review's scope repeats it delta-only and a large one in full, as after a failed review; a change to documents alone repeats no review. A reviewer that had already finished is recorded first, against the files it reviewed. If the change cannot be authenticated or classified against the reviewed files, every required review repeats in full. A remediation baseline left by an earlier failed attempt no longer sends every review to a full repeat; the newest passed review with a valid baseline anchors the change. REUSE receipts kept by a restart written in Garda 1.4.3 remain valid. A review an earlier restart kept counts too, so a later small fix inside its scope repeats it delta-only instead of in full. When the receipt or report of a passed review is also lost, that review repeats in full, while the change follows the usual rules for the other reviews; previously a small change let it repeat delta-only on its lost result.
- pytest `conftest.py`, Go `testdata/`, Cucumber `features/step_definitions/` and `features/step-definitions/`, Ruby files in Cucumber `features/support/`, behave `features/environment.py` and Python files directly in `features/steps/`, test support such as Go `testutil/` and `test-utils.tsx`, and `jest.setup.*` or `vitest.setup.*` scripts now count as tests. Feature layouts apply outside source folders; other files in `features/support/` and `features/steps/`, including JavaScript and TypeScript, stay code unless another test naming convention or a project pattern applies. Cucumber-JS projects can add `(^|/)features/support/` to their test path patterns. Ruby files under `spec/`, files under `spec/fixtures/` or `cypress/`, and SpecFlow `*.Spec/` and `*.Specs/` projects count as tests at repository or package roots. Their names under source roots or production feature trees do not establish test scope; non-Ruby files elsewhere under `spec/` retain their domain reviews. Workspaces with an uncustomized test path list get the new list on update.
- A review fix that changes pytest `conftest.py`, Go `testdata/` or `testutil/`, a `test-utils` module, the shared `tests/common/` or `tests/utils/` modules, a PHPUnit or Pest bootstrap file, a test base class, Cucumber or behave support recognized as a test, or a Jest or Vitest setup file now re-opens the refactor and test reviews, like other shared test helpers. RSpec support and fixtures, Cypress plugins and support, and SpecFlow steps at repository or package roots also count as shared test helpers. Workspaces with an uncustomized shared test helper list get the new list on update.
- Production fixes use the same review scope wherever source lives, including Rails `app/`, Go `internal/`, Elixir `lib/`, Swift `Sources/` and Python packages. They reach code and test review. Dependency manifests and infrastructure require FULL only from their owners; unclassifiable configuration, generated files, build output and vendored code still fail closed.
- Production fixes in folders named `integration` or `e2e`, including setup and helpers, reach code review. Production code in folders named like test helpers under a source root at any depth, such as Rails `app/helpers/` or `src/helpers/`, stays production code. A `testdata` or `testkit` folder inside a feature also stays production unless another test convention applies. Shared helper patterns you add yourself still apply.
- Ordinary documents use the preflight documentation-safety predicate, including paths confirmed at init. Runtime code, sensitive configuration and unconfirmed source-like files under documentation folders retain their safety checks. Vendored code and build output stay unreviewable as project tests even when a file inside them looks like a test.
- A review fix in a source module named like build output or documentation, such as `src/build/compiler.ts`, `crates/gen/src/lib.rs` or `src/app/docs/page.tsx`, a test of a documentation site, or a test file in a `config` package now repeats only what the fix needs instead of every required review.
- A review fix in source code kept in a `config` folder inside a source root, such as `src/config/limits.ts` or a Java `config` package, now repeats only what the fix needs instead of every required review. Configuration files, and `config/` folders at the repository or package root such as Rails `config/initializers/`, still repeat every review.
- Custom review scopes follow their catalog triggers, including conservative handling when a required trigger cannot be evaluated. Kept reviews survive consecutive authenticated fixes only across linked trees. Review remediation supports both repository-root and nested bundle layouts.
- After a failed review, ordinary documents do not reopen other reviews or consume the code diff budget; the failed review still closes. DELTA defaults to at most 4 files and 240 changed lines, with a full review due after three consecutive DELTAs; settings may lower these limits but cannot raise them. Adding a non-test, non-document file expands scope and makes all reviews FULL; new test files alone reach the test review.
- Garda's own control-plane source files no longer force a full re-review solely because they belong to Garda; they are reviewed like other project files. Installed bundles remain protected by self-guard.
- After a failed compile or an edit before the reviews start, `next-step` asks for `compile-gate` again instead of restarting the whole task cycle.

### Safer execution, updates and cleanup

- Windows command timeouts and cancellation stop the process tree more reliably. Command chains stop at the first failure and share one timeout.
- The agent auto-commit guard now recognises Claude Code (`CLAUDECODE`) and Gemini CLI (`GEMINI_CLI`) sessions, not only Codex, Cursor, Copilot, Qwen and Aider. Agents in guarded repositories commit through `gate human-commit`; operators can still set `GARDA_ALLOW_COMMIT=1`.
- Install and update replace the commit-guard block left by the product's former name, which blocked native commits even when they were allowed.
- Installed projects receive only project-neutral guidance. The project change log starts empty and is never overwritten by init or update; update replaces a still-shipped Garda baseline in it while keeping project entries, and removes Garda's unchanged legacy task log and retired maintainer guides (restored on rollback). Garda's own task history is no longer shipped, and generated entrypoints, bridges and start-task routers name only the deployed CLI; source-checkout commands appear only inside the Garda source repository. Maintainer-only guides (contributing, release, CI) stay in the repository and are linked from shipped docs.
- Local native commits support two modes: authenticated ON commits the completed, audited task without asking; OFF or missing authority requires a fresh yes/no confirmation with its answer timestamp. Both modes retain exact accepted staged scope, hook and index protections, post-commit audit and authenticated source acceptance. Final reports preserve the OFF confirmation command and question; ON reports contain no question.
- Shipped rules describe the task-bound native commit contract: commit only through the task-bound native `human-commit` command from the final report, without a repeated commit question under an ON grant. Agents create Garda-materialized follow-up rows without asking, and the `Required reviews: lane, lane.` task marker for forcing review lanes is documented. An approved task plan can declare the same lanes in its new optional `required_reviews` field; `classify-change` combines plan and Notes lanes with the same checks, and a starting plan template ships at `template/templates/task-plan.json`.
- Diagnostics preserve captured output after interruption and redact home-directory paths correctly.
- The local UI answers an unreadable workspace state with an error response instead of stopping the server.
- The standard test run now includes prompt, documentation-contract and fixture tests that were previously never executed.
- Update and rollback handling, file ownership checks and crash recovery are more robust. Update notices include an explicit update command.
- `garda update git` no longer installs dependencies or runs build scripts from the cloned source. It applies only a commit that contains a prebuilt `bin/` and `dist/`. The official repository does not commit them, so use `garda update` (npm) for releases. `update git --check-only` and `--dry-run` still compare any ref.
- New installations enable daily cleanup of eligible retained evidence. Existing preview preferences are preserved; scratch and retired WIP removal use separate previews and confirmations.
- Manual CI and release validation check the selected commit. Packaging checks and shipped guides better match the supported workflows.
- Additional fixes improve locking, report freshness, configuration validation and cross-platform test reliability.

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
