import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { readRecordedOutOfScopeFailures } from '../../../../src/gates/full-suite/recorded-out-of-scope-failures';
import { recordedOutOfScopeFollowUpViolations } from '../../../../src/gates/full-suite/recorded-out-of-scope-follow-ups';
import { splitCommandLine } from '../../../../src/core/command-line';
import { handleSet } from '../../../../src/cli/commands/workflow/workflow-command-set';
import { runHumanCommitCommand } from '../../../../src/cli/commands/gates';
import { resolveNextStep } from '../../../../src/gates/next-step/next-step';
import { readTaskQueueEntries } from '../../../../src/gates/next-step/next-step-task-queue';
import { readTaskQueueStatusToken } from '../../../../src/core/active-task-state';
import { loadTaskFullSuiteConfig } from '../../../../src/gates/full-suite/task-full-suite-config';
import { taskTestExecutionProofSatisfied } from '../../../../src/gates/full-suite/task-test-execution-proof';
import { formatFinalUserReport } from '../../../../src/gates/task-audit/task-audit-summary-final-report';
import { runGit } from '../../cli/commands/gate-test-helpers';
import type { WalkScenario } from './navigator-walk';
import { LEGACY_TASK_TARGET, executeLegacyLiteralSelection, legacyRepairFixture, legacyTaskFixture, legacySourceRoute } from './walk-legacy-task-contract';
import { NODE_WALK_FIXTURE } from './walk-fixture';

const CONFIG = 'garda-agent-orchestrator/live/config/workflow-config.json';
const TARGET = 'backend/application/src/test/java/example/StatusTest.java';
const MODULE_COMMAND = `backend/mvnw${process.platform === 'win32' ? '.cmd' : ''} -f backend/pom.xml -pl application -am verify`;

/**
 * Field cases of the 1.4.4 false out-of-scope follow-ups. Before the materialize step creates a follow-up row for a
 * failure the task narrowed away from, it reruns the recorded command once: a pass needs no row, anything else is a row.
 * - stale (ExampleApp T-016): the run was refused before execution, so nothing is recorded and nothing reruns.
 * - own (OnlineSample T-029-F1): the task's own command failed, the agent narrowed and fixed it, the rerun passes.
 * - outside: a genuine unrelated failure fails again on the rerun and becomes exactly one follow-up row.
 * - superset (Opus H1): the own command failed, a second test changed, the superset is selected; no dead end.
 * - flaky: an unrelated test fails once and passes on the rerun; no row, and the reports say so.
 * - docs-only: the genuine outside failure after the code change was reverted, so only documentation remains in scope;
 *   the task still reaches DONE with one row and the materialize step runs once.
 */
export function fieldTaskTestFailureScenario(kind: 'stale' | 'own' | 'outside' | 'superset' | 'flaky' | 'docs-only'): WalkScenario {
    const target = 'tests/app.test.ts', outside = kind === 'flaky' ? 'tests/flaky.test.cjs' : 'tests/unrelated.test.cjs';
    const added = 'tests/app-new.test.cjs', flakyFlag = '.git/flaky-outside-once', docs = 'docs/guide.md';
    const genuine = kind === 'outside' || kind === 'docs-only';
    const focused = `node --test ${target}`;
    const project = genuine || kind === 'flaky' ? `${focused} ${outside}` : focused;
    const narrowed = kind === 'superset' ? `node --test ${target} ${added}`
        : genuine || kind === 'flaky' ? focused : `node --test --test-reporter=tap ${target}`;
    const red = 'test("changed regression", () => { throw new Error("task regression"); });';
    const ownFailure = kind === 'own' || kind === 'superset';
    let failureSeen = false, scopeChanged = false;
    const timelineEvents = (root: string) => fs.readFileSync(path.join(root,
        'garda-agent-orchestrator/runtime/task-events/T-WALK.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as {
        event_type: string; outcome: string; details?: Record<string, unknown> });
    return {
        id: `field-r144-test-failure-${kind}`,
        disturbanceReason: {
            stale: 'ExampleApp T-016: a stale test selection is refused before execution and creates no follow-up.',
            own: 'OnlineSample T-029-F1: the task’s own command fails, the agent narrows and fixes it, and the rerun passes.',
            outside: 'A genuine unrelated test failure fails again on the rerun and becomes one follow-up.',
            superset: 'Opus H1: the own command fails, a second test changes, and the superset selection must not dead-end.',
            flaky: 'An unrelated test fails once and passes on the rerun, so no follow-up is created.',
            'docs-only': 'Opus HIGH-1 A: the code change is reverted after narrowing, so only documentation remains in scope.'
        }[kind],
        fixture: { ...NODE_WALK_FIXTURE, projectTestCommand: project },
        get selectionTargets() { return kind === 'superset' && failureSeen ? [target, added] : [target]; },
        ...(kind === 'stale' ? {} : { reselectAfterFailure: true }),
        get testSelectionCommand() { return failureSeen ? narrowed : project; },
        fullSuitePlacement: 'after_compile_before_reviews',
        edits: [{ path: target, append: ownFailure ? `\n${red}\n` : '// Task regression.\n' },
            ...(kind === 'docs-only' ? [{ path: docs, append: 'Task notes.\n' }] : [])],
        expectedGates: ['task-test-selection', 'full-suite-validation', ...(kind === 'stale' ? [] : ['materialize-review-follow-up-tasks'])],
        expectedFailingGates: ['full-suite-validation'],
        expectedReviews: { test: 1 }, expectedModes: ['test:FULL'], enforceReviewExpectations: true,
        ...(genuine ? { expectedDoneGuidance: /Task completed with recorded out-of-scope failures: tests\/unrelated\.test\.cjs/u }
            : kind === 'stale' ? {} : { expectedDoneGuidance: /failed, then passed on recheck/u }),
        setup: root => {
            failureSeen = scopeChanged = false;
            if (genuine) {
                fs.writeFileSync(path.join(root, outside),
                    'require("node:test")("unrelated regression", () => { throw new Error("outside scope"); });\n');
            } else if (kind === 'flaky') {
                fs.writeFileSync(path.join(root, outside), 'const fs = require("node:fs");\n'
                    + `require("node:test")("flaky outside", () => { if (fs.existsSync("${flakyFlag}")) { fs.unlinkSync("${flakyFlag}"); throw new Error("flaky outside failure"); } });\n`);
                fs.writeFileSync(path.join(root, flakyFlag), '');
            } else return;
            assert.equal(runGit(root, ['add', outside]).status, 0);
            assert.equal(runGit(root, ['commit', '-qm', 'Seed a test outside the task scope']).status, 0);
        },
        execute: async (root, step) => {
            // ExampleApp: the selected target changes after selection, before the run starts.
            if (kind === 'stale' && !failureSeen && step.gate === 'full-suite-validation') {
                fs.appendFileSync(path.join(root, target), '// Target edited after selection.\n');
            }
            return false;
        },
        prepare: async (root, steps) => {
            const last = steps.at(-1);
            if (failureSeen && !scopeChanged && kind === 'docs-only' && last?.gate === 'task-test-selection' && last.exitCode === 0
                && readRecordedOutOfScopeFailures(root, 'T-WALK').length) {
                // The failure is recorded; now the code change is reverted and only documentation remains in scope.
                assert.equal(runGit(root, ['checkout', '--', target]).status, 0);
                scopeChanged = true;
                return;
            }
            if (failureSeen || last?.gate !== 'full-suite-validation' || !last.exitCode) return;
            const artifact = JSON.parse(fs.readFileSync(path.join(root,
                'garda-agent-orchestrator/runtime/reviews/T-WALK-full-suite-validation.json'), 'utf8'));
            if (kind === 'stale') {
                assert.equal(artifact.exit_code, null);
                assert.equal(artifact.command_executed, false, 'a refusal before execution carries command_executed: false');
                assert.match(artifact.violations.join('\n'), /changed after selection/u);
            } else {
                assert.equal(artifact.exit_code, 1);
                assert.equal(artifact.out_of_scope_failure_detected, !ownFailure);
            }
            if (ownFailure) {
                // The agent fixes its own regression; in the superset case it also adds a second test.
                const file = path.join(root, target);
                fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(red, 'test("changed regression", () => undefined);'));
                if (kind === 'superset') fs.writeFileSync(path.join(root, added), 'require("node:test")("added widget case", () => undefined);\n');
            }
            failureSeen = true;
        },
        inspectResult: async (root, result) => {
            assert.equal(result.outcome, 'done', result.detail);
            assert.ok(failureSeen, 'the first task test run must fail or be refused');
            const events = timelineEvents(root);
            const records = readRecordedOutOfScopeFailures(root, 'T-WALK');
            const materialized = events.filter(event => event.event_type === 'OUT_OF_SCOPE_FOLLOW_UP_MATERIALIZED');
            const resolved = materialized.flatMap(event => Array.isArray(event.details?.resolved_on_recheck) ? event.details.resolved_on_recheck : []);
            const queue = fs.readFileSync(path.join(root, 'TASK.md'), 'utf8');
            const rows = (queue.match(/Resolve recorded out-of-scope test failures/gu) ?? []).length;
            if (kind === 'stale') {
                assert.deepEqual(records, [], 'a refused run is not an executed failure');
                assert.deepEqual(materialized, [], 'nothing executed, so nothing reruns');
                assert.equal(rows, 0);
                return;
            }
            if (kind === 'docs-only') assert.ok(scopeChanged, 'the scope change must happen after the failure is recorded');
            assert.deepEqual(records.map(record => [record.command, record.failing_tests]),
                [[project, ownFailure ? [] : [outside]]], 'the executed failure the task narrowed away from is recorded');
            assert.equal(result.steps.filter(step => step.gate === 'materialize-review-follow-up-tasks').length, 1,
                'the materialize step runs once: no loop and no separate recheck step');
            assert.equal(events.filter(event => event.event_type === 'FULL_SUITE_VALIDATION_FAILED').length, 1,
                'the rerun writes no task test events; the task test failure stays the only failed task run');
            assert.equal(rows, genuine ? 1 : 0);
            if (genuine) {
                assert.deepEqual(resolved, []);
                assert.match(queue, /\| ⬜ DRAFT\s*\|.*Resolve recorded out-of-scope test failures .*; Recheck: it exited 1/u);
                return;
            }
            assert.deepEqual(resolved, [{ failure_event_sha256: records[0].failure_event_sha256, command: project, exit_code: 0 }],
                'exactly one rerun of the recorded command passed');
            const closeout = JSON.parse(fs.readFileSync(path.join(root, 'garda-agent-orchestrator/runtime/reviews/T-WALK-final-closeout.json'), 'utf8'));
            const report = formatFinalUserReport(closeout);
            assert.match(report, /failed, then passed on recheck \(failure event [0-9a-f]{64}; recheck event [0-9a-f]{64}\)/u, report);
        }
    };
}

/**
 * The parent hands the broad failure to one repair child, then revalidates after its WIP is restored. Attribution needs
 * the reported test file to exist; the unattributed variant reports a missing file and still must reach revalidation.
 */
function outOfScopeRepairScenario(unattributed = false): WalkScenario {
    const parent = 'T-WALK', child = parent + '-F1', repairPath = 'src/module-boundary.cjs', unrelated = 'tests/unrelated.test.cjs';
    const lanes = ['code', 'security', 'performance', 'test'];
    const parentPath = 'tests/app.test.ts', parentEdit = '// Task-only regression.\n';
    const childFixture = legacyRepairFixture(repairPath, 'tests/module-boundary.test.cjs', 'module boundary repair');
    let currentTask = parent, declared = false, restored = false, implemented = false;
    const committed = new Set<string>();
    return {
        id: 'coverage-full-suite-out-of-scope' + (unattributed ? '-unattributed' : ''),
        preferredOutOfScopeRepair: true,
        counterState: 'task-local-full-suite-child-tree',
        fullSuitePlacement: 'after_compile_before_reviews',
        edits: [{ path: parentPath, append: parentEdit }],
        expectedGates: ['task-test-selection', 'full-suite-validation', 'materialize-full-suite-repair-task',
            'restore-full-suite-repair-wip', 'parent-audit'],
        expectedRoutes: [legacySourceRoute('src/gates/next-step/next-step-full-suite-routing.ts',
            'Revalidate the restored parent after the linked repair completed.')],
        expectedFailingGates: ['full-suite-validation'],
        expectedReviews: { code: 1, security: 1, performance: 1, test: 2 },
        expectedModes: [...lanes.map(lane => lane + ':FULL'), 'test:FULL'],
        inspectTask: () => currentTask,
        get fixture() { return currentTask === parent ? NODE_WALK_FIXTURE : childFixture; },
        get taskTitle() { return currentTask === parent ? 'Change the status renderer' : 'tests/module-boundary.test.cjs verifies the repair in src/module-boundary.cjs'; },
        get selectionTargets() { return currentTask === parent ? [parentPath] : ['tests/module-boundary.test.cjs']; },
        get testSelectionCommand() { return currentTask === parent ? 'node scripts/full-suite-check.cjs' : childFixture.taskTestCommand; },
        setup: root => {
            fs.writeFileSync(path.join(root, repairPath), 'module.exports = false;\n');
            fs.writeFileSync(path.join(root, 'tests/module-boundary.test.cjs'),
                'require("node:test")("module boundary repair", () => require("node:assert/strict").equal(require("../src/module-boundary.cjs"), true));\n');
            fs.writeFileSync(path.join(root, 'scripts/full-suite-check.cjs'),
                'if (!require("../src/module-boundary.cjs")) { console.error("FAIL tests/unrelated.test.cjs:1 ModuleBoundaryTest: pre-existing production module debt"); process.exitCode = 1; }\n');
            if (!unattributed) fs.writeFileSync(path.join(root, unrelated),
                'require("node:test")("module boundary debt", () => require("node:assert/strict").equal(require("../src/module-boundary.cjs"), true));\n');
            runGit(root, ['add', repairPath, 'scripts/full-suite-check.cjs', 'tests/module-boundary.test.cjs', ...(unattributed ? [] : [unrelated])]);
            runGit(root, ['commit', '-qm', 'Seed unrelated module debt in disposable fixture']);
        },
        prepare: async (root, steps, run) => {
            if (!steps.length) {
                currentTask = parent; declared = false; restored = false; implemented = false; committed.clear();
                handleSet({ targetRoot: root, localCommitEnabled: 'true', json: true,
                    operatorConfirmed: 'yes', operatorConfirmedAtUtc: new Date().toISOString() });
            }
            const last = steps.at(-1);
            if (currentTask === parent) {
                if (!declared && last?.gate === 'full-suite-validation' && last.exitCode !== 0) {
                    const failure = JSON.parse(fs.readFileSync(path.join(root,
                        'garda-agent-orchestrator/runtime/reviews/T-WALK-full-suite-validation.json'), 'utf8'));
                    assert.equal(failure.out_of_scope_failure_detected, !unattributed, 'only an existing test file is attributed');
                    const queue = path.join(root, 'TASK.md');
                    fs.writeFileSync(queue, fs.readFileSync(queue, 'utf8').replace('Synthetic navigator walk.',
                        `Repair handoff source: orchestrator; child tasks: \`${child}\`.`)
                        + `| ${child} | TODO | P1 | architecture/module-boundary | Repair unrelated module boundary debt | synthetic | 2026-11-01 | strict | Child of ${parent}. Repair scope paths: \`${repairPath}\`; Required reviews: ${lanes.join(', ')}. |\n`);
                    declared = true;
                } else if (last?.gate === 'materialize-full-suite-repair-task' && last.exitCode === 0) {
                    assert.ok(!fs.readFileSync(path.join(root, parentPath), 'utf8').includes(parentEdit), 'Parent WIP must be suspended');
                    const manifest = JSON.parse(fs.readFileSync(path.join(root,
                        'garda-agent-orchestrator/runtime/reviews/T-WALK-full-suite-repair-task.json'), 'utf8'));
                    assert.deepEqual(manifest.child_task_ids, [child]);
                    const parentRoute = resolveNextStep({ taskId: parent, repoRoot: root });
                    assert.equal(parentRoute.next_gate, 'child-task', parentRoute.reason);
                    assert.ok(parentRoute.commands[0].command.includes(`next-step "${child}"`));
                    currentTask = child;
                } else if (!restored && last?.gate === 'restore-full-suite-repair-wip' && last.exitCode === 0) {
                    const args = splitCommandLine(last.command!).filter(arg => arg !== '--dry-run');
                    await run(args.slice(args.indexOf('gate') + 1));
                    assert.ok(fs.readFileSync(path.join(root, parentPath), 'utf8').includes(parentEdit), 'Parent WIP must be restored');
                    restored = true;
                } else if (restored && last?.gate === 'completion-gate' && last.exitCode === 0 && !committed.has(parent)) {
                    assert.equal(runGit(root, ['add', parentPath]).status, 0);
                    const code = await runHumanCommitCommand(['--operator-confirmed', 'yes', '--operator-confirmed-at-utc', new Date().toISOString(),
                        '--task-id', parent, '-m', 'test: accept restored test-only parent'], { cwd: root });
                    assert.equal(code, 0, 'Native restored parent SOURCE must be accepted');
                    committed.add(parent);
                }
            } else if (last?.exitCode === 0 && ((last.gate === 'load-rule-pack' && last.command?.includes('POST_PREFLIGHT'))
                || last.gate === 'shell-smoke-preflight')) {
                await run(['record-strict-decomposition-decision', '--task-id', child, '--task-profile', 'strict',
                    '--decision', 'atomic', '--task-summary', 'Repair unrelated module boundary debt',
                    '--reason', 'One bounded production debt repair has one independent executable scope.',
                    '--scope-risk', 'Preserve suspended test-only parent WIP.',
                    ...(last.gate === 'shell-smoke-preflight' ? ['none'] : lanes).flatMap(lane => ['--expected-review-type', lane]),
                    '--atomicity-constraint', 'One exact declared repair file.', '--estimated-changed-files', '4', '--repo-root', '.']);
            } else if (last?.gate === 'completion-gate' && last.exitCode === 0 && !committed.has(child)) {
                assert.equal(runGit(root, ['add', repairPath]).status, 0);
                const code = await runHumanCommitCommand(['--operator-confirmed', 'yes', '--operator-confirmed-at-utc', new Date().toISOString(),
                    '--task-id', child, '-m', 'fix: repair module boundary in disposable fixture'], { cwd: root });
                assert.equal(code, 0, 'Native single repair child SOURCE must be accepted');
                assert.equal(readTaskQueueStatusToken(readTaskQueueEntries(root).get(child)?.status ?? null), 'DONE');
                committed.add(child); currentTask = parent;
            }
        },
        act: async (root, gate) => {
            if (currentTask !== child || gate !== 'implementation' || implemented) return false;
            fs.writeFileSync(path.join(root, repairPath), 'module.exports = true;\n');
            implemented = true;
            return true;
        }
    };
}

function narrowingScenario(profile: 'balanced' | 'fast' | 'strict', unattributed = false): WalkScenario {
    let narrowAfterFailure = false;
    return {
        id: 'coverage-full-suite-out-of-scope-narrow' + (profile === 'balanced' ? '' : '-' + profile) + (unattributed ? '-unattributed' : ''),
        profile,
        fixture: { ...legacyTaskFixture(), selectionReason: 'tests/app.test.ts verifies the status regression in src/app.ts' },
        expectedDoneGuidance: unattributed ? /Task completed with recorded out-of-scope failures: not attributed/u
            : /Task completed with recorded out-of-scope failures: tests\/unrelated.test.cjs/u,
        get testSelectionCommand() { return narrowAfterFailure ? 'node --test tests/app.test.ts'
            : profile === 'fast' ? 'node scripts/full-suite-check.cjs tests/app.test.ts' : undefined; },
        selectionTargets: [LEGACY_TASK_TARGET],
        execute: async (root, step) => profile === 'fast' && executeLegacyLiteralSelection(root, step),
        counterState: 'full-suite-out-of-scope-narrow',
        fullSuitePlacement: 'after_compile_before_reviews',
        edits: [{ path: profile === 'fast' ? 'src/app.ts' : 'tests/app.test.ts', append: '// task-only regression\n' }],
        expectedGates: ['task-test-selection', 'full-suite-validation', 'materialize-review-follow-up-tasks'],
        expectedFailingGates: ['full-suite-validation'],
        expectedReviews: profile === 'fast' ? { code: 1 } : { test: 1 },
        expectedModes: profile === 'fast' ? ['code:FULL'] : ['test:FULL'],
        setup: root => {
            if (!unattributed) {
                // The failure is attributed only to a test file that exists in the repository.
                fs.writeFileSync(path.join(root, 'tests/unrelated.test.cjs'),
                    'require("node:test")("production module debt", () => { throw new Error("module boundary debt"); });\n');
                runGit(root, ['add', 'tests/unrelated.test.cjs']);
            }
            fs.writeFileSync(path.join(root, 'scripts/full-suite-check.cjs'),
                unattributed
                    ? 'console.error("14:19:54.151 [main] WARN Consumer inbox processing failed\\norg.hibernate.tool.schema.spi.CommandAcceptanceException: Error executing DDL\\n[ERROR] Failed to execute goal org.apache.maven.plugins:maven-surefire-plugin:3.5.2:test"); process.exitCode = 1;\n'
                    : 'console.error("FAIL tests/unrelated.test.cjs:1 ModuleBoundaryTest: production module debt"); process.exitCode = 1;\n');
            runGit(root, ['add', 'scripts/full-suite-check.cjs']);
            runGit(root, ['commit', '-qm', 'Seed unrelated failure in disposable fixture']);
        },
        prepare: async (root, steps, run) => {
            if (!steps.length) narrowAfterFailure = false;
            const latest = steps.at(-1);
            if (profile === 'strict' && latest?.exitCode === 0 && (latest.gate === 'shell-smoke-preflight'
                || (latest.gate === 'load-rule-pack' && latest.command?.includes('POST_PREFLIGHT')))) {
                await run(['record-strict-decomposition-decision', '--task-id', 'T-WALK', '--task-profile', 'strict',
                    '--decision', 'atomic', '--task-summary', 'Update one status regression',
                    '--reason', 'One bounded test regression has one independently executable scope.',
                    '--scope-risk', 'Retain unrelated suite failures in their separate follow-up.',
                    '--expected-review-type', latest.gate === 'shell-smoke-preflight' ? 'none' : 'test',
                    '--atomicity-constraint', 'One test-only change.', '--estimated-changed-files', '4', '--repo-root', '.']);
            }
            if (steps.some(step => step.gate === 'full-suite-validation' && step.exitCode !== 0)) {
                // The next printed selector must be executable once its task command is chosen.
                const last = steps.at(-1);
                if (last?.gate === 'full-suite-validation' && last.exitCode !== 0) {
                    narrowAfterFailure = true;
                    if (profile === 'fast') handleSet({ targetRoot: root, taskId: 'T-WALK', fullSuiteCommand: 'node --test tests/app.test.ts', focusedRequiredTestPath: ['tests/app.test.ts'], taskTestSelectionReason: 'T-WALK tests/app.test.ts guards src/app.ts status regression behavior', json: true });
                }
                if (last?.gate === 'materialize-review-follow-up-tasks' && last.exitCode === 0) {
                    const queue = fs.readFileSync(path.join(root, 'TASK.md'), 'utf8');
                    assert.match(queue, /\| T-WALK-1\s*\| ⬜ DRAFT\s*\|.*Resolve recorded out-of-scope test failures/u);
                    const record = readRecordedOutOfScopeFailures(root, 'T-WALK')[0];
                    assert.deepEqual(record.failing_tests, unattributed ? [] : ['tests/unrelated.test.cjs']);
                    if (unattributed) {
                        assert.equal(record.attribution, 'not attributed');
                        assert.match(queue, /Tests: not attributed/u);
                    }
                    assert.deepEqual(recordedOutOfScopeFollowUpViolations(root, 'T-WALK'), []);
                    const preflight = JSON.parse(fs.readFileSync(path.join(root,
                        'garda-agent-orchestrator/runtime/reviews/T-WALK-preflight.json'), 'utf8'));
                    if (profile === 'fast') {
                        assert.equal(preflight.required_reviews.test, false);
                        assert.deepEqual(preflight.changed_files, ['src/app.ts']);
                        assert.deepEqual(loadTaskFullSuiteConfig(root, 'T-WALK').selection.targets, ['tests/app.test.ts']);
                    }
                    if (profile === 'strict') assert.equal(preflight.profile_policy_snapshot.review_follow_up_policy.materialization_mode, 'per_finding');
                }
                if (last?.gate === 'completion-gate' && last.exitCode === 0) {
                    assert.match(last.output || '', /completed with recorded out-of-scope failures/u);
                }
            }
        }
    };
}


function moduleSelectionScenario(failFirst = false): WalkScenario {
    let failed = false, repaired = false;
    const command = MODULE_COMMAND;
    return {
        id: 'coverage-task-test-selection-module' + (failFirst ? '-failed-fixed' : ''),
        counterState: 'test-selection-module',
        edits: [{ path: TARGET, append: '// Task regression coverage.\n' }],
        testSelectionCommand: command,
        ...(failFirst ? { fullSuitePlacement: 'after_compile_before_reviews', expectedFailingGates: ['full-suite-validation'] } : {}),
        expectedGates: ['task-test-selection', 'full-suite-validation', ...(failFirst ? ['implementation'] : [])],
        expectedReviews: { test: 1 }, expectedModes: ['test:FULL'],
        setup: root => {
            failed = false; repaired = false;
            fs.mkdirSync(path.dirname(path.join(root, TARGET)), { recursive: true });
            fs.writeFileSync(path.join(root, TARGET), 'package example; class StatusTest {}\n');
            fs.writeFileSync(path.join(root, 'backend/pom.xml'), '<project><modules><module>application</module></modules></project>');
            fs.writeFileSync(path.join(root, 'backend/application/pom.xml'), '<project/>');
            fs.appendFileSync(path.join(root, '.gitignore'), '\n**/target/\n');
            // Model the reactor runner while checking the task's real edited target through Node.
            fs.writeFileSync(path.join(root, 'backend/check-module.cjs'),
                failFirst ? `const fs = require('node:fs'); const fixed = fs.readFileSync('${TARGET}', 'utf8').includes('// fixed'); fs.mkdirSync('backend/application/target/surefire-reports', {recursive:true}); fs.writeFileSync('backend/application/target/surefire-reports/TEST-example.StatusTest.xml', '<testsuite><testcase classname="example.StatusTest" name="status" time="' + process.hrtime.bigint() + '">' + (fixed ? '' : '<failure message="wrong status"/>') + '</testcase></testsuite>'); if (!fixed) { console.error('FAIL ${TARGET}:1 StatusTest#status: wrong status'); process.exitCode = 1; }\n`
                    : `require('node:assert/strict').match(require('node:fs').readFileSync('${TARGET}', 'utf8'), /Task regression/); const fs = require('node:fs'); fs.mkdirSync('backend/application/target/surefire-reports', {recursive:true}); fs.writeFileSync('backend/application/target/surefire-reports/TEST-example.StatusTest.xml', '<testsuite><testcase classname=\"example.StatusTest\" name=\"status\" time=\"' + process.hrtime.bigint() + '\"/></testsuite>'); console.log('MODULE_TEST_PASS');\n`);
            fs.writeFileSync(path.join(root, 'backend/mvnw.cmd'), '@echo off\r\nnode backend/check-module.cjs\r\n');
            fs.writeFileSync(path.join(root, 'backend/mvnw'), '#!/bin/sh\nexec node backend/check-module.cjs\n', { mode: 0o755 });
            runGit(root, ['add', 'backend', '.gitignore']);
            runGit(root, ['commit', '-qm', 'Seed module test in disposable fixture']);
        },
        prepare: async (root, steps) => {
            const last = steps.at(-1);
            if (last?.gate !== 'full-suite-validation') return;
            if (failFirst) {
                const artifact = JSON.parse(fs.readFileSync(path.join(root, 'garda-agent-orchestrator/runtime/reviews/T-WALK-full-suite-validation.json'), 'utf8'));
                assert.equal(taskTestExecutionProofSatisfied(command, [TARGET], artifact.task_test_execution_proof), last.exitCode === 0);
                if (last.exitCode !== 0) { failed = true; return; }
                assert.ok(failed && repaired, 'A failed method must visit remediation before its passing rerun');
            }
            if (last.exitCode !== 0) return;
            const configured = JSON.parse(fs.readFileSync(path.join(root, CONFIG), 'utf8')).full_suite_validation.command;
            assert.equal(configured, 'node scripts/full-suite-check.cjs');
            assert.equal(loadTaskFullSuiteConfig(root, 'T-WALK').config.command, command);
            assert.equal(loadTaskFullSuiteConfig(root, 'T-NEXT').selection.status, 'missing');
            assert.equal(loadTaskFullSuiteConfig(root, 'T-NEXT').config.command, configured);
            const mode = JSON.parse(fs.readFileSync(path.join(root, 'garda-agent-orchestrator/runtime/reviews/T-WALK-task-mode.json'), 'utf8'));
            assert.deepEqual(mode.planned_changed_files, []);
        },
        execute: async (root, step) => {
            if (!failFirst || !failed || repaired || step.gate !== 'implementation') return false;
            assert.match(step.reason || '', /already failed.*fix the failures/su);
            fs.appendFileSync(path.join(root, TARGET), '// fixed\n');
            repaired = true;
            step.exitCode = 0;
            step.output = 'Fixed the selected StatusTest#status failure; refresh preflight and rerun.';
            return true;
        }
    };
}

export function recordedFailureRecheckScenario(): WalkScenario {
    const parent = 'T-WALK', child = parent + '-1';
    const unrelated = 'tests/unrelated.test.cjs', flag = '.git/reproduce-recorded-test-failure';
    const command = 'node --test tests/app.test.ts ' + unrelated;
    const narrow = narrowingScenario('balanced');
    let currentTask = parent, narrowed = false;
    return {
        ...narrow,
        id: 'field-onlinesample-t006-7-1-audit-only',
        disturbanceReason: 'OnlineSample T-006-7-1: the retained test command passes on unchanged source in a grouped child task.',
        inspectTask: () => currentTask,
        inspectNavigation: result => {
            if (currentTask !== child || result.next_gate !== 'task-test-selection') return;
            const argv = splitCommandLine(result.commands[0].command);
            assert.equal(argv[argv.indexOf('--task-test-command') + 1], command);
            assert.equal(argv[argv.indexOf('--focused-required-test-path') + 1], LEGACY_TASK_TARGET);
        },
        expectedDoneGuidance: undefined,
        expectedReviews: { test: 1 },
        expectedModes: ['test:FULL'],
        // OnlineSample selected the parent's tests literally too, so the child recheck has no symbolic mapping to carry.
        execute: async (root, step) => executeLegacyLiteralSelection(root, step),
        get testSelectionCommand() { return currentTask === child || !narrowed ? command : 'node --test tests/app.test.ts'; },
        setup: root => {
            fs.writeFileSync(path.join(root, unrelated),
                'require("node:test")("recorded unrelated regression", () => require("node:assert/strict").equal(require("node:fs").existsSync("' + flag + '"), false));\n');
            fs.writeFileSync(path.join(root, flag), '');
            assert.equal(runGit(root, ['add', unrelated]).status, 0);
            assert.equal(runGit(root, ['commit', '-qm', 'Seed a reproducible test outside the parent scope']).status, 0);
        },
        prepare: async (root, steps, run) => {
            if (!steps.length) {
                currentTask = parent;
                narrowed = false;
                handleSet({ targetRoot: root, localCommitEnabled: 'true', json: true,
                    operatorConfirmed: 'yes', operatorConfirmedAtUtc: new Date().toISOString() });
            }
            const last = steps.at(-1);
            if (currentTask === child) {
                if (last?.gate === 'record-no-op' && last.exitCode === 0) {
                    assert.throws(() => handleSet({ targetRoot: root, taskId: child,
                        fullSuiteCommand: 'node --test tests/app.test.ts', focusedRequiredTestPath: [LEGACY_TASK_TARGET],
                        taskTestSelectionReason: child + ' verifies the retained regression command.', json: true }),
                    /select the original authenticated failure command/u);
                }
                return;
            }
            await narrow.prepare?.(root, steps, run);
            if (last?.gate === 'full-suite-validation' && last.exitCode !== 0) narrowed = true;
            if (last?.gate !== 'completion-gate' || last.exitCode !== 0) return;
            assert.equal(runGit(root, ['add', LEGACY_TASK_TARGET]).status, 0);
            assert.equal(await runHumanCommitCommand(['--task-id', parent, '-m', 'test: accept parent regression'], { cwd: root }), 0);
            fs.unlinkSync(path.join(root, flag));
            const queuePath = path.join(root, 'TASK.md');
            const queue = fs.readFileSync(queuePath, 'utf8');
            const draftCell = /(\| T-WALK-1\s*\| )⬜ DRAFT/u;
            assert.match(queue, draftCell);
            // The operator promotes the real failure after accepting the parent.
            fs.writeFileSync(queuePath, queue.replace(draftCell, '$1🟦 TODO'));
            currentTask = child;
        },
        inspectResult: (root, result) => {
            assert.equal(result.outcome, 'done', result.detail);
            assert.equal(currentTask, child);
            const childSteps = result.steps.filter(step => step.taskId === child);
            assert.equal(result.events.filter(event => event.type === 'TASK_MODE_ENTERED').length, 1);
            assert.equal(result.events.filter(event => event.type === 'NO_OP_RECORDED').length, 1);
            assert.equal(childSteps.filter(step => step.gate === 'record-no-op').length, 1);
            assert.equal(childSteps.filter(step => step.gate === 'task-test-selection').length, 1);
            assert.equal(childSteps.filter(step => step.gate === 'full-suite-validation' && step.exitCode === 0).length, 1);
            assert.ok(!childSteps.some(step => /reviewer-launch|build-review-context|restart-coherent-cycle/u.test(step.gate ?? '')));
            assert.equal(loadTaskFullSuiteConfig(root, child).selection.command, command);
            const docs = path.join(root, 'docs/guide.md');
            const before = fs.readFileSync(docs);
            try {
                fs.appendFileSync(docs, '\nChanged after the zero-diff test selection.\n');
                const stale = loadTaskFullSuiteConfig(root, child).selection;
                assert.equal(stale.status, 'stale');
                assert.match(stale.reason ?? '', /requires a native command binding and a clean workspace/u);
            } finally {
                fs.writeFileSync(docs, before);
            }
        }
    };
}

export const TEST_SELECTION_WALK_SCENARIOS: readonly WalkScenario[] = [
    moduleSelectionScenario(),
    moduleSelectionScenario(true),
    narrowingScenario('balanced'),
    narrowingScenario('fast'),
    narrowingScenario('strict'),
    narrowingScenario('balanced', true),
    outOfScopeRepairScenario(),
    outOfScopeRepairScenario(true)
];
