import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseCanonicalActiveTaskQueue, replaceTaskMdTableCell } from '../../../../src/core/task-md-table';
import type { WalkScenario, WalkStep } from './navigator-walk';
import { LEGACY_BROAD_COMMAND, LEGACY_TASK_TARGET, legacySourceRoute } from './walk-legacy-task-contract';
import { runOperatorApprovedCommand } from './walk-operator-approval';
import { STACK_WALK_SCENARIOS } from './walk-stack-scenarios';
import { baselineProjectCheckScenario } from './walk-baseline-check-field-scenario';
import { splitCommandLine } from '../../../../src/core/command-line';
import { NativeWalkOwner } from './walk-native-owner';
import { interruptPublication } from './walk-publication-interrupt';
import { decompositionFieldScenario, T212_FIELD_CASE_IDS } from './walk-decomposition-field-scenarios';
import { COVERAGE_WALK_SCENARIOS } from './walk-coverage-scenarios';
import { EVIDENCE_EDGE_WALK_SCENARIOS } from './walk-evidence-edge-scenarios';
import { handleSet } from '../../../../src/cli/commands/workflow/workflow-command-set';
import { runGit } from '../../cli/commands/gate-test-helpers';
import { NODE_WALK_FIXTURE, fillQualityAnswers } from './walk-fixture';

/*
 * Routes added in 1.4.4 that no other family reached. Each scenario is an ordinary task with one real agent or operator
 * action at a fixed moment; the real navigator and gates decide the route, and `expectedRoutes` pins the source point.
 * No authenticated evidence is written by the stand.
 */
const BUNDLE = 'garda-agent-orchestrator';
const NEXT = 'src/gates/next-step/';
const route = (file: string, signature: string) => legacySourceRoute(NEXT + file, signature);
const EDITS = [{ path: 'src/app.ts', append: '// route coverage 1.4.4\n' }, { path: 'tests/app.test.ts', append: '// route coverage 1.4.4\n' }];
const CLEAN = { edits: EDITS, selectionTargets: [LEGACY_TASK_TARGET], testSelectionCommand: LEGACY_BROAD_COMMAND,
    expectedReviews: { code: 1, test: 1 }, expectedModes: ['code:FULL', 'test:FULL'] };
const WORKFLOW_CONFIG = BUNDLE + '/live/config/workflow-config.json';
/** A manifest-covered installed rule file outside the workflow-config files and the loaded rule pack. */
const PROTECTED_RULE = BUNDLE + '/live/docs/agent-rules/70-security.md';
const PROJECT_MEMORY_FLAGS = ['--project-memory-updated true', '--project-memory-update-not-needed true'] as const;

function setTaskStatus(root: string, status: string): void {
    const file = path.join(root, 'TASK.md');
    const text = fs.readFileSync(file, 'utf8');
    const queue = parseCanonicalActiveTaskQueue(text);
    const row = queue.rows.find(entry => entry.taskId === 'T-WALK');
    if (!row || queue.diagnostics?.length) throw new Error('The fixture needs one canonical T-WALK row');
    const changed = replaceTaskMdTableCell(row.rawLine, 1, ' ' + status + ' ');
    if (!changed) throw new Error('Cannot replace the T-WALK status cell');
    const lines = text.split(/\r?\n/u);
    lines[row.lineIndex] = changed;
    fs.writeFileSync(file, lines.join(text.includes('\r\n') ? '\r\n' : '\n'));
}

/** The operator saved a draft row; the agent is asked to start it before the operator promotes it to TODO. */
function draftTaskStart(): WalkScenario {
    return { ...CLEAN, id: 'coverage-draft-task-start', expectedReviews: {}, expectedModes: [],
        expectedBlockedGate: null, expectedGuidance: /is a draft; the operator must change its status to TODO/u,
        expectedRoutes: [route('next-step.ts', 'Wait for the operator to promote the draft.')],
        setup: root => setTaskStatus(root, 'DRAFT') };
}

/** The operator edited workflow config by hand after installation; no task has entered yet. */
function freshEntryWorkflowConfigDrift(): WalkScenario {
    return { ...CLEAN, id: 'coverage-fresh-entry-workflow-config-drift', expectedReviews: {}, expectedModes: [],
        expectedBlockedGate: 'operator-maintenance', expectedGuidance: /Protected workflow configuration differs from the trusted manifest/u,
        expectedRoutes: [route('next-step.ts', 'Inspect protected Garda control-plane evidence before task entry.')],
        disturbanceReason: 'The operator changes the installed workflow config before the first task entry.',
        setup: root => {
            const file = path.join(root, WORKFLOW_CONFIG);
            const config = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>;
            config.review_cycle_guard = { ...config.review_cycle_guard, max_total_non_test_reviews: 29 };
            fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
        } };
}

/**
 * An installed rule file is drifted before entry: the entry gate refuses and records its protected-drift failure. The
 * operator then restores the file, and the navigator offers the ordinary entry again before the task proceeds.
 */
function protectedDriftRestoredBeforeEntry(): WalkScenario {
    let original: Buffer | null = null;
    let restored = false;
    return { ...CLEAN, id: 'coverage-protected-drift-restored-before-entry', expectedFailingGates: ['enter-task-mode'],
        expectedRoutes: [route('next-step-startup-routing.ts', 'The entry gate verifies the protected workspace before publishing task-mode evidence.')],
        disturbanceReason: 'An installed rule file is drifted at task entry, then the operator restores it.',
        // With the self-guard on, entry refuses protected drift outright; this maintenance fixture lets the operator decide.
        configure: root => { handleSet({ targetRoot: root, gardaSelfGuard: 'off', operatorConfirmed: 'yes',
            operatorConfirmedAtUtc: new Date().toISOString(), json: true }); },
        setup: root => {
            restored = false;
            const file = path.join(root, PROTECTED_RULE);
            original = fs.readFileSync(file);
            fs.appendFileSync(file, '\nUnreviewed local rule change.\n');
        },
        prepare: async (root, steps) => {
            const last = steps.at(-1);
            if (restored || last?.gate !== 'enter-task-mode' || !last.exitCode) return;
            fs.writeFileSync(path.join(root, PROTECTED_RULE), original!);
            restored = true;
        },
        inspectResult: (_root, result) => {
            assert.equal(result.outcome, 'done', result.detail);
            assert.ok(restored, 'The entry refused the drifted rule before the operator restored it');
        } };
}

/**
 * The project's focused check ran into its time limit. The navigator offers the same run with an explicit longer limit
 * (operator-confirmed) instead of the unchanged command that would time out again; the confirmed run passes.
 */
function timedOutFocusedCheck(): WalkScenario {
    const base = STACK_WALK_SCENARIOS.find(scenario => scenario.id === 'stack-node-a8-generic');
    assert.ok(base?.fixture?.taskTestInvocations?.length === 1, 'The node a8 stack runs one focused invocation');
    let timedOut = false;
    return { ...base, id: 'coverage-intermediate-timeout',
        get testSelectionCommand() { return base.testSelectionCommand; },
        expectedRoutes: [route('next-step-intermediate-timeout.ts', 'Confirm a longer limit for the timed-out project check, or split it.')],
        disturbanceReason: 'The first focused project check times out; the operator confirms the offered longer limit.',
        configure: root => { timedOut = false; base.configure?.(root); },
        act: async (_root, gate, _steps, run) => {
            if (timedOut || gate !== 'run-intermediate-command') return false;
            const fixture = base.fixture!;
            const invocation = fixture.taskTestInvocations![0];
            timedOut = true;
            await run(['run-intermediate-command', '--task-id', 'T-WALK', '--command-source', 'targeted-test',
                '--command', invocation.command,
                ...fixture.cases.filter(item => invocation.targets.includes(item.source)).flatMap(item => ['--selected-case', JSON.stringify(item)]),
                '--preflight-path', BUNDLE + '/runtime/reviews/T-WALK-preflight.json', '--timeout-ms', '1', '--repo-root', '.'], 1);
            return true;
        },
        inspectResult: (root, result) => {
            base.inspectResult?.(root, result);
            assert.ok(timedOut, 'The focused check timed out once');
            const confirmed = result.steps.filter(step => step.gate === 'run-intermediate-command' && step.command?.includes('--timeout-ms'));
            assert.equal(confirmed.length, 1, 'The longer limit is offered once and the confirmed run passes');
            assert.equal(confirmed[0].exitCode, 0, confirmed[0].output);
        } };
}

/**
 * The agent records doc-impact with the other project-memory flag. Instead of a completion failure or a new
 * classification, the navigator asks for the corrected doc-impact record on the unchanged reviewed tree.
 */
function docImpactFlagConflict(): WalkScenario {
    let mistaken = false;
    let offered = '';
    return { ...CLEAN, id: 'coverage-doc-impact-flag-conflict', enforceReviewExpectations: true,
        expectedRoutes: [route('next-step-closeout-routing.ts', 'Rerun documentation impact with corrected evidence.')],
        disturbanceReason: 'The agent passes the other project-memory flag to doc-impact-gate, then follows the navigator.',
        configure: () => { mistaken = false; offered = ''; },
        execute: async (_root, step: WalkStep) => {
            if (mistaken || step.gate !== 'doc-impact-gate') return false;
            offered = PROJECT_MEMORY_FLAGS.find(flag => (step.command ?? '').includes(flag)) ?? '';
            assert.ok(offered, 'next-step offers a project-memory flag: ' + step.command);
            mistaken = true;
            await runOperatorApprovedCommand(step, [[offered, PROJECT_MEMORY_FLAGS.find(flag => flag !== offered)!]]);
            return true;
        },
        inspectResult: (_root, result) => {
            assert.equal(result.outcome, 'done', result.detail);
            assert.ok(mistaken, 'The mistaken doc-impact record was written');
            assert.ok(!result.steps.some(step => ['restart-coherent-cycle', 'restart-review-cycle', 'classify-change'].includes(step.gate ?? '')
                && step.index > result.steps.findIndex(entry => entry.gate === 'doc-impact-gate')), 'No restart or reclassification follows');
            const corrected = result.steps.filter(step => step.gate === 'doc-impact-gate').at(-1);
            assert.ok(corrected?.command?.includes(offered), 'The corrected rerun carries the offered flag: ' + corrected?.command);
        } };
}

/**
 * The native restart-review-cycle owner is killed after its refreshed classification is published and before the
 * restart finishes. The navigator resumes the same restart instead of a new classification or cycle. (A kill later in
 * the restart, before the failed lane's review context, is caught by the same resume route.)
 */
function interruptedReviewRestart(): WalkScenario {
    let owner: NativeWalkOwner | undefined;
    const modulePath = require.resolve('../../../../src/cli/commands/gate-flows/recovery/recovery-flow-review-cycle');
    // A fragment of the compiled statement: the debugger breaks on the emitted JavaScript line.
    const statement = 'getPreflightContext)(refreshedPreflightPath, resolvedTaskId);';
    return { ...CLEAN, id: 'coverage-interrupted-review-restart', failures: { code: 1 },
        fix: [{ path: 'src/app.ts', append: '// fixed\n' }],
        expectedReviews: { code: 2, test: 1 }, expectedModes: ['code:FULL', 'code:DELTA', 'test:FULL'],
        expectedRoutes: [route('next-step-pre-review-routing.ts', 'Resume the unfinished review remediation cycle.')],
        expectedFailingGates: ['restart-review-cycle'],
        disturbanceReason: 'Interrupt the real native restart-review-cycle after it published the refreshed classification.',
        configure: () => { owner = undefined; },
        execute: async (root, step) => {
            if (owner || step.gate !== 'restart-review-cycle') return false;
            owner = await interruptStep(root, step, modulePath, statement);
            return true;
        },
        cleanup: async () => { await owner?.killTree(); } };
}

/** The agent's own earlier classification command, rerun on the unchanged reviewed tree. */
async function reclassifyUnchangedScope(steps: readonly WalkStep[], step: WalkStep): Promise<void> {
    const classify = [...steps].reverse().find(entry => entry.gate === 'classify-change' && entry.exitCode === 0);
    assert.ok(classify?.command, 'The task classified its scope before the reviews');
    const refresh: WalkStep = { ...step, command: classify.command, output: '' };
    await runOperatorApprovedCommand(refresh, []);
    assert.equal(refresh.exitCode, 0, 'The agent reclassifies the unchanged tree: ' + refresh.output);
    step.output = [step.output, refresh.output].filter(Boolean).join('\n');
}

/** T-473 baseline project checks also walk the full route inventory: the red declared check routes to a fix. */
function baselineChecks(): WalkScenario {
    const scenario = baselineProjectCheckScenario();
    return { ...scenario, id: 'coverage-baseline-project-checks', expectedRoutes: [route('next-step-baseline-check-route.ts', 'Make the declared project check green again.')] };
}

/** Run one printed native gate command in an owner that is killed at `statement` of the compiled `modulePath`. */
async function interruptStep(root: string, step: WalkStep, modulePath: string, statement: string): Promise<NativeWalkOwner> {
    const argv = splitCommandLine(step.command!);
    const owner = new NativeWalkOwner(root, argv.slice(argv.indexOf('gate') + 1), true);
    let boundary: string;
    try { boundary = await interruptPublication(owner, modulePath, statement); }
    catch (error) {
        await owner.killTree();
        throw new Error(String(error) + '\nNative owner output:\n' + owner.output.slice(-4000));
    }
    step.exitCode = 1;
    step.output = 'Native owner interrupted at ' + boundary + '. No evidence was edited.';
    return owner;
}

/**
 * The agent started coding right after task entry, then recorded the split before any preflight. Suspending that WIP
 * needs a readable parent preflight, so the navigator first asks for the classification, then splits as usual.
 */
function strictWipBeforeSplit(): WalkScenario {
    const base = decompositionFieldScenario(T212_FIELD_CASE_IDS[1]);
    let started = false;
    return { ...base, id: 'coverage-strict-wip-before-split',
        expectedRoutes: [route('next-step-strict-decomposition-routing.ts', 'Refresh the parent preflight before strict WIP suspension.')],
        disturbanceReason: 'The agent edits source after task entry and records the split before any preflight.',
        configure: () => { started = false; },
        prepare: async (root, steps, run) => {
            const last = steps.at(-1);
            if (!started && last?.gate === 'enter-task-mode' && last.exitCode === 0) {
                fs.appendFileSync(path.join(root, 'src/app.ts'), '// started before the split\n');
                started = true;
            }
            await base.prepare?.(root, steps, run);
        } };
}

/**
 * The native completion-gate of a task with grouped deferred findings is killed after its provisional PASS and before
 * the prepublication audit authorizes the grouped follow-up. The navigator resumes that completion validation.
 */
function interruptedGroupedCompletion(): WalkScenario {
    const base = COVERAGE_WALK_SCENARIOS.find(scenario => scenario.id === 'coverage-review-follow-ups');
    assert.ok(base, 'The grouped follow-up coverage scenario exists');
    let owner: NativeWalkOwner | undefined;
    const modulePath = require.resolve('../../../../src/cli/commands/gate-flows/completion/completion-finalization');
    return { ...base, id: 'coverage-interrupted-grouped-completion', expectedFailingGates: ['completion-gate'],
        expectedRoutes: [route('next-step.ts', 'Resume grouped completion validation.')],
        disturbanceReason: 'Kill the real native completion-gate after the grouped PASS and before publication authorization.',
        configure: root => { owner = undefined; base.configure?.(root); },
        execute: async (root, step) => {
            if (owner || step.gate !== 'completion-gate') return false;
            owner = await interruptStep(root, step, modulePath, 'await authorizeGroupedFollowUpPublication(repoRoot, taskId, options.');
            return true;
        },
        cleanup: async () => { await owner?.killTree(); } };
}

/**
 * The navigator offers the focused cases before the checklist; the agent records the completed checklist first. The
 * gate accepts PENDING execution, and the navigator asks for the current project check before anything else.
 */
function checklistBeforeFocusedRun(): WalkScenario {
    const base = STACK_WALK_SCENARIOS.find(scenario => scenario.id === 'stack-node-a8-generic');
    assert.ok(base, 'The node a8 stack scenario exists');
    let early = false;
    return { ...base, id: 'coverage-checklist-before-focused-run',
        get testSelectionCommand() { return base.testSelectionCommand; },
        expectedRoutes: [route('next-step-validation-routes.ts', 'Execute the current project check.')],
        disturbanceReason: 'The agent records the completed checklist before the offered focused run.',
        configure: root => { early = false; base.configure?.(root); },
        act: async (_root, gate, steps, run) => {
            if (early || gate !== 'run-intermediate-command'
                || !/no focused run bound to the current preflight/u.test(steps.at(-1)?.reason ?? '')) return false;
            early = true;
            await run(['quality-checklist', '--task-id', 'T-WALK', '--preflight-path', BUNDLE + '/runtime/reviews/T-WALK-preflight.json',
                '--answers-path', BUNDLE + '/runtime/tmp/T-WALK-quality-checklist-answers.json', '--repo-root', '.']);
            return true;
        },
        inspectResult: (root, result) => {
            base.inspectResult?.(root, result);
            assert.ok(early, 'The checklist was recorded before the focused run');
        } };
}

const DECLARED = EVIDENCE_EDGE_WALK_SCENARIOS.find(scenario => scenario.id === 'coverage-declared-recipe-docs-after-pass');
const RECIPE_FAILURE_FLAG = '.git/walk-fail-recipe';
const startDeclaredTask = (root: string, steps: readonly WalkStep[]) => {
    if (!steps.length) handleSet({ targetRoot: root, projectValidationContract: 'recipes.json',
        operatorConfirmed: 'yes', operatorConfirmedAtUtc: new Date().toISOString(), json: true });
};

/**
 * The admitted declared recipe fails once (a real failing test run, not edited evidence). The navigator asks for a
 * genuine fresh run of the same recipe; the second attempt passes.
 */
function rejectedDeclaredRecipe(): WalkScenario {
    assert.ok(DECLARED?.fixture, 'The declared TAP recipe scenario exists');
    const fixture = { ...DECLARED.fixture, files: { ...DECLARED.fixture.files,
        'tests/app.test.ts': 'import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs";\n'
            + 'import { renderStatus } from "../src/app.ts";\ntest("status", () => {\n'
            + `    if (fs.existsSync("${RECIPE_FAILURE_FLAG}")) { fs.rmSync("${RECIPE_FAILURE_FLAG}"); assert.fail("one failing recipe run"); }\n`
            + '    assert.equal(renderStatus(), "ready");\n});\n' } };
    let flagged = false;
    return { ...DECLARED, id: 'coverage-rejected-declared-recipe', fixture,
        edits: DECLARED.edits.filter(edit => edit.path !== 'docs/guide.md'), enforceReviewExpectations: true,
        expectedFailingGates: ['run-intermediate-command'],
        expectedRoutes: [route('next-step-validation-routes.ts', 'Record a fresh run of the rejected declared recipe.')],
        disturbanceReason: 'The first run of the admitted declared recipe fails once; the agent records a fresh run.',
        configure: root => { flagged = false; DECLARED.configure?.(root); },
        prepare: async (root, steps) => {
            startDeclaredTask(root, steps);
            const last = steps.at(-1);
            if (flagged || last?.gate !== 'quality-checklist' || last.exitCode !== 0) return;
            fs.writeFileSync(path.join(root, RECIPE_FAILURE_FLAG), 'fail once\n');
            flagged = true;
        },
        inspectResult: (_root, result) => {
            assert.equal(result.outcome, 'done', result.detail);
            assert.ok(flagged, 'The failing run was arranged');
        } };
}

/**
 * The workflow-config audit gets a damaged line while a declared-contract task runs. The navigator stops for the
 * operator instead of trusting the contract; after the operator restores the authentic line the task continues.
 */
function damagedValidationAudit(): WalkScenario {
    const base = EVIDENCE_EDGE_WALK_SCENARIOS.find(scenario => scenario.id === 'coverage-declared-recipe');
    assert.ok(base, 'The declared recipe scenario exists');
    const audit = BUNDLE + '/runtime/workflow-config-audit.jsonl';
    let original: Buffer | null = null;
    let restored = false;
    // The declared-recipe counter state reads the validation authority itself, which the damaged audit refuses.
    return { ...base, id: 'coverage-damaged-validation-audit', counterState: undefined,
        expectedRoutes: [route('next-step-validation-routes.ts', 'Ask the operator to repair the workflow-config audit.')],
        disturbanceReason: 'A line of the workflow-config audit is damaged after classification; the operator restores it.',
        configure: root => { original = null; restored = false; base.configure?.(root); },
        prepare: async (root, steps, run) => {
            await base.prepare?.(root, steps, run);
            const last = steps.at(-1);
            if (original || last?.gate !== 'classify-change' || last.exitCode !== 0) return;
            original = fs.readFileSync(path.join(root, audit));
            fs.appendFileSync(path.join(root, audit), '{damaged\n');
        },
        act: async (root, gate) => {
            if (!original || restored || gate !== 'project-validation-evidence') return false;
            fs.writeFileSync(path.join(root, audit), original);
            restored = true;
            return true;
        },
        inspectResult: (_root, result) => {
            assert.equal(result.outcome, 'done', result.detail);
            assert.ok(restored, 'The operator restored the damaged audit line');
        } };
}

/**
 * A green declared baseline check with task test validation placed before completion: after the compile pass, nothing
 * else would run the check before the reviews, so the navigator asks for task test validation to evaluate it first.
 */
function baselineCheckBeforeReviews(): WalkScenario {
    return { id: 'coverage-baseline-check-before-reviews', fullSuitePlacement: 'before_completion',
        edits: [{ path: 'src/app.ts', append: '// Product change.\n' }, { path: 'tests/app.test.ts', append: '// Task regression.\n' }],
        expectedReviews: { code: 1, test: 1 }, expectedModes: ['code:FULL', 'test:FULL'],
        expectedRoutes: [route('next-step-baseline-check-route.ts', 'Evaluate the declared project checks before reviews.')],
        configure: root => {
            const config = JSON.parse(fs.readFileSync(path.join(root, WORKFLOW_CONFIG), 'utf8')) as Record<string, unknown>;
            config.baseline_checks = { commands: ['node scripts/build-check.cjs'] };
            fs.writeFileSync(path.join(root, WORKFLOW_CONFIG), JSON.stringify(config, null, 2) + '\n');
        } };
}

/**
 * The task's broad test command fails on unrelated module debt. The operator approves widening this task's scope to the
 * failing module, and the native coherent restart is killed after it recorded the approved scope and before its compile.
 * `resume`: the agent follows the navigator, which resumes the same restart; the widened task then repairs the module.
 * `reclassify`: the agent reruns its own earlier classification instead, so the pending restart can no longer be
 * verified and the navigator asks the operator for a task reset.
 */
function interruptedScopeWidening(mode: 'resume' | 'reclassify'): WalkScenario {
    const repairPath = 'src/module-boundary.cjs', parentPath = 'tests/app.test.ts';
    const modulePath = require.resolve('../../../../src/cli/commands/gate-flows/recovery/recovery-flow-coherent-cycle');
    let owner: NativeWalkOwner | undefined;
    let seen: readonly WalkStep[] = [];
    let repaired = false, reclassified = false;
    return {
        id: 'coverage-interrupted-scope-widening' + (mode === 'resume' ? '' : '-reclassified'),
        fullSuitePlacement: 'after_compile_before_reviews', fixture: NODE_WALK_FIXTURE,
        edits: [{ path: parentPath, append: '// Task-only regression.\n' }], selectionTargets: [parentPath],
        testSelectionCommand: 'node scripts/full-suite-check.cjs',
        // The reclassified variant stops for the operator's task reset before any review runs.
        ...(mode === 'resume' ? { expectedReviews: { code: 1, test: 1 }, expectedModes: ['code:FULL', 'test:FULL'] }
            : { expectedReviews: {}, expectedModes: [] }),
        expectedFailingGates: ['full-suite-validation', 'task-test-selection'],
        expectedRoutes: [mode === 'resume'
            ? route('next-step-pending-coherent-scope.ts', 'Resume the approved coherent scope restart.')
            : route('next-step-pending-coherent-scope.ts', 'Ask the operator to reset the task and enter task mode again.')],
        ...(mode === 'reclassify' ? { expectedBlockedGate: 'task-reset', expectedGuidance: /reset/iu } : {}),
        disturbanceReason: 'Kill the real operator-approved scope widening after it recorded the approved scope, before its compile.',
        configure: () => { owner = undefined; seen = []; repaired = false; reclassified = false; },
        setup: root => {
            fs.writeFileSync(path.join(root, repairPath), 'module.exports = false;\n');
            fs.writeFileSync(path.join(root, 'scripts/full-suite-check.cjs'),
                'if (!require("../src/module-boundary.cjs")) { console.error("FAIL tests/unrelated.test.cjs:1 ModuleBoundaryTest: pre-existing production module debt"); process.exitCode = 1; }\n');
            fs.writeFileSync(path.join(root, 'tests/unrelated.test.cjs'),
                'require("node:test")("module boundary debt", () => require("node:assert/strict").equal(require("../src/module-boundary.cjs"), true));\n');
            runGit(root, ['add', repairPath, 'scripts/full-suite-check.cjs', 'tests/unrelated.test.cjs']);
            runGit(root, ['commit', '-qm', 'Seed unrelated module debt in disposable fixture']);
        },
        inspectNavigation: (_result, steps) => { seen = steps; },
        execute: async (root, step) => {
            if (!owner) {
                const widen = /Operator-approved scope-upgrade command: (.+)$/su.exec(step.reason ?? '')?.[1]?.trim();
                if (step.gate !== 'task-test-selection' || !widen) return false;
                // The task entered without planned files: the printed command already names the task's own changed test
                // the widened scope adds to the entry plan, so the operator fills in only the repair path.
                assert.ok(widen.includes("--planned-changed-file '" + parentPath + "'"), 'The printed approval names the changed test: ' + widen);
                step.command = widen.replace('<operator-approved repair source path>', repairPath)
                    .replace('<operator-stated task intent>', 'Change the status renderer and repair the module boundary it depends on.')
                    .replace('<ISO-8601 timestamp>', new Date().toISOString());
                assert.doesNotMatch(step.command, /<[^>]+>/u, 'Only operator-owned values were placeholders');
                owner = await interruptStep(root, step, modulePath, 'compileResult = await (0, compile_flow_1.runCompileGateCommand)({');
                return true;
            }
            if (mode === 'reclassify' && !reclassified && step.gate === 'restart-coherent-cycle') {
                reclassified = true;
                await reclassifyUnchangedScope(seen, step);
                step.exitCode = 0;
                return true;
            }
            return false;
        },
        // The widened task owns the repair: once the resumed restart finished, the agent repairs the approved module.
        prepare: async (root, steps) => {
            const last = steps.at(-1);
            if (!owner || repaired || mode !== 'resume' || last?.gate !== 'restart-coherent-cycle' || last.exitCode !== 0) return;
            fs.writeFileSync(path.join(root, repairPath), 'module.exports = true;\n');
            repaired = true;
        },
        cleanup: async () => { await owner?.killTree(); } };
}

/**
 * The persisted remediation classification snapshot of a review restart is lost before the next lane's context is
 * built. Building that context would fail the same way every time, so the navigator offers a fresh coherent cycle.
 */
function lostRemediationClassification(): WalkScenario {
    let lost = false;
    return { ...CLEAN, id: 'coverage-lost-remediation-classification', failures: { code: 1 },
        fix: [{ path: 'src/app.ts', append: '// fixed\n' }],
        expectedReviews: { code: 2, test: 1 },
        // The fresh coherent cycle has no remediation classification to scope a DELTA, so the failed lane repeats in FULL.
        expectedModes: ['code:FULL', 'code:FULL', 'test:FULL'],
        expectedRoutes: [route('next-step.ts', 'review context cannot be built for this state.')],
        disturbanceReason: 'Lose the authenticated review-classification snapshot after a successful review restart.',
        configure: () => { lost = false; },
        prepare: async (root, steps) => {
            const last = steps.at(-1);
            if (lost || last?.gate !== 'restart-review-cycle' || last.exitCode !== 0) return;
            const reviews = path.join(root, BUNDLE, 'runtime/reviews');
            const snapshots = fs.readdirSync(reviews).filter(name => /^T-WALK-review-classification-[a-f0-9]{64}\.json$/u.test(name));
            assert.ok(snapshots.length, 'The restart persisted its classification snapshot');
            for (const name of snapshots) fs.unlinkSync(path.join(reviews, name));
            lost = true;
        } };
}

/**
 * The operator re-approves the project validation contract after the checklist froze the earlier admission. The
 * navigator asks for a preflight refresh that binds the newer audited admission; the task then completes as usual.
 */
function readmittedValidationContract(): WalkScenario {
    const base = EVIDENCE_EDGE_WALK_SCENARIOS.find(scenario => scenario.id === 'coverage-declared-recipe');
    assert.ok(base, 'The declared recipe scenario exists');
    let readmitted = false;
    return { ...base, id: 'coverage-readmitted-validation-contract', counterState: undefined,
        expectedRoutes: [route('next-step-validation-routes.ts', "buildCommand('Refresh preflight', invocation.command)")],
        disturbanceReason: 'The operator re-approves the project validation contract after the quality checklist.',
        configure: root => { readmitted = false; base.configure?.(root); },
        prepare: async (root, steps, run) => {
            await base.prepare?.(root, steps, run);
            const last = steps.at(-1);
            if (readmitted || last?.gate !== 'quality-checklist' || last.exitCode !== 0) return;
            // The operator raises the recipe time limit in the committed contract and admits it again.
            const contract = JSON.parse(fs.readFileSync(path.join(root, 'recipes.json'), 'utf8')) as { recipes: Array<{ timeout_ms: number }> };
            contract.recipes[0].timeout_ms *= 2;
            fs.writeFileSync(path.join(root, 'recipes.json'), JSON.stringify(contract));
            runGit(root, ['add', 'recipes.json']);
            runGit(root, ['commit', '-qm', 'Operator raises the declared recipe time limit']);
            handleSet({ targetRoot: root, projectValidationContract: 'recipes.json', operatorConfirmed: 'yes',
                operatorConfirmedAtUtc: new Date().toISOString(), json: true });
            readmitted = true;
        },
        inspectResult: (_root, result) => {
            assert.equal(result.outcome, 'done', result.detail);
            assert.ok(readmitted, 'The operator re-approved the contract');
        } };
}

/**
 * The agent changes source after the grouped completion PASS, before the final audit and its follow-up publication.
 * The final audit is no longer PASS, so the navigator leaves the repair of the reported closeout to the operator.
 */
function sourceChangedAfterGroupedCompletion(): WalkScenario {
    const base = COVERAGE_WALK_SCENARIOS.find(scenario => scenario.id === 'coverage-review-follow-ups');
    assert.ok(base, 'The grouped follow-up coverage scenario exists');
    let changed = false;
    return { ...base, id: 'coverage-source-change-after-grouped-completion', expectedGates: undefined,
        expectedBlockedGate: 'task-audit-summary', expectedGuidance: /Ask the operator to decide how the reported closeout evidence is repaired/u,
        expectedRoutes: [route('next-step-closeout-routing.ts', 'Resolve the final grouped follow-up audit.')],
        disturbanceReason: 'The agent edits source after the grouped completion PASS, before the final audit.',
        configure: root => { changed = false; base.configure?.(root); },
        prepare: async (root, steps, run) => {
            await base.prepare?.(root, steps, run);
            const last = steps.at(-1);
            if (changed || last?.gate !== 'completion-gate' || last.exitCode !== 0) return;
            fs.appendFileSync(path.join(root, 'src/app.ts'), '// late change after completion\n');
            changed = true;
        } };
}

/**
 * The operator writes a follow-up row with the grouped child id into TASK.md by hand right after the grouped completion
 * PASS, before the offered grouped materialization. The gate refuses it with an admission code, so the navigator stops prescribing the same command and
 * asks the operator; once the operator removes the hand-written row, the native materialization publishes as usual.
 */
function handWrittenGroupedChild(): WalkScenario {
    const base = COVERAGE_WALK_SCENARIOS.find(scenario => scenario.id === 'coverage-review-follow-ups');
    assert.ok(base, 'The grouped follow-up coverage scenario exists');
    const row = '| T-WALK-F1 | 🟦 TODO | P2 | testing/synthetic-walk | Follow up the deferred review finding | fixture | 2026-10-30 | balanced | Written by hand. |';
    let written = false, removed = false;
    const edit = (root: string, change: (lines: string[]) => void) => {
        const file = path.join(root, 'TASK.md');
        const text = fs.readFileSync(file, 'utf8');
        const lines = text.split(/\r?\n/u);
        change(lines);
        fs.writeFileSync(file, lines.join(text.includes('\r\n') ? '\r\n' : '\n'));
    };
    return { ...base, id: 'coverage-hand-written-grouped-child',
        expectedFailingGates: ['materialize-review-follow-up-tasks'],
        expectedRoutes: [route('next-step-post-review-routes.ts', 'Grouped review follow-up materialization already failed for the current inputs.')],
        disturbanceReason: 'The operator writes a T-WALK-F1 row by hand before the grouped materialization, then removes it when asked.',
        configure: root => { written = false; removed = false; base.configure?.(root); },
        prepare: async (root, steps, run) => {
            await base.prepare?.(root, steps, run);
            const last = steps.at(-1);
            if (written || last?.gate !== 'completion-gate' || last.exitCode !== 0) return;
            edit(root, lines => {
                const parent = lines.findIndex(line => line.startsWith('| T-WALK |'));
                assert.ok(parent >= 0, 'TASK.md has the T-WALK row');
                lines.splice(parent + 1, 0, row);
            });
            written = true;
        },
        // TASK.md is outside the walk's workspace hash, so the agent follows the stated instruction in one action: once the
        // operator removed the row, it reruns the refused materialization command, which now publishes the grouped child.
        act: async (root, gate, steps, run) => {
            if (!written || removed || gate !== 'operator-maintenance') return false;
            const refused = steps.filter(step => step.gate === 'materialize-review-follow-up-tasks' && step.command).at(-1);
            assert.ok(refused?.exitCode, 'The materialization was refused before the operator decision');
            edit(root, lines => { lines.splice(lines.indexOf(row), 1); });
            removed = true;
            const argv = splitCommandLine(refused.command!);
            await run(argv.slice(argv.indexOf('gate') + 1));
            return true;
        },
        inspectResult: (root, result) => {
            base.inspectResult?.(root, result);
            assert.equal(result.outcome, 'done', result.detail);
            assert.ok(removed, 'The navigator handed the hand-written row to the operator');
            const runs = result.steps.filter(step => step.gate === 'materialize-review-follow-up-tasks' && step.command);
            assert.equal(runs.length, 1, 'The refused command is not prescribed again');
            assert.notEqual(runs[0].exitCode, 0, 'The hand-written row was refused');
        } };
}

/**
 * The agent edits source after the compile pass, so the navigator refreshes the entry prefix and reclassifies. That
 * classify-change is killed after it published the refreshed preflight and before its inline rule-pack rebinding; the
 * navigator offers the same rebinding instead of reading the unchanged rule files again.
 */
function interruptedInlineRebind(): WalkScenario {
    const modulePath = require.resolve('../../../../src/cli/commands/gate-flows/compile/classify-change-rule-pack-rebind');
    let owner: NativeWalkOwner | undefined;
    let edited = false;
    return { ...CLEAN, id: 'coverage-interrupted-inline-rebind', expectedFailingGates: ['classify-change'],
        expectedGates: ['bind-rule-pack-to-preflight'],
        expectedRoutes: [route('next-step-pre-review-routing.ts', 'Bind existing POST_PREFLIGHT rule-pack evidence to the current preflight.')],
        disturbanceReason: 'Edit source after compile, then kill the refreshing classify-change before its inline rule-pack rebinding.',
        configure: () => { owner = undefined; edited = false; },
        prepare: async (root, steps) => {
            const last = steps.at(-1);
            if (edited || last?.gate !== 'compile-gate' || last.exitCode !== 0) return;
            fs.appendFileSync(path.join(root, 'src/app.ts'), '// refined after compile\n');
            edited = true;
        },
        execute: async (root, step) => {
            if (!edited || owner || step.gate !== 'classify-change') return false;
            owner = await interruptStep(root, step, modulePath, 'const bind = bindRulePack({');
            return true;
        },
        inspectResult: (_root, result) => {
            assert.equal(result.outcome, 'done', result.detail);
            assert.ok(owner, 'The refreshing classification was interrupted before its rebinding');
        },
        cleanup: async () => { await owner?.killTree(); } };
}

/**
 * After the review gate passed, instead of the offered closeout the agent reclassifies the unchanged tree, each time
 * following the navigator through the compile and the reused reviews back to closeout. The third identical
 * reclassification trips the rerun bound: the navigator stops and leaves a new review cycle to the user.
 */
function unchangedReclassificationBound(): WalkScenario {
    let reclassified = 0;
    let seen: readonly WalkStep[] = [];
    return { ...CLEAN, id: 'coverage-unchanged-reclassification-bound', enforceReviewExpectations: true,
        expectedBlockedGate: 'restart-coherent-cycle', expectedGuidance: /at most 2 reruns of the unchanged cycle are allowed/u,
        expectedRoutes: [route('next-step-pre-review-routing.ts', 'Stop: no further rerun of the unchanged reviewed cycle is allowed.')],
        disturbanceReason: 'After the review gate, the agent reclassifies the unchanged tree three times instead of closing out.',
        configure: () => { reclassified = 0; seen = []; },
        // Each identical reclassification is a deliberate new agent action; the walk's progress key counts it.
        progressBoundary: () => String(reclassified),
        inspectNavigation: (_result, steps) => { seen = steps; },
        execute: async (_root, step) => {
            if (reclassified >= 3 || step.gate !== 'doc-impact-gate') return false;
            reclassified += 1;
            step.output = '';
            await reclassifyUnchangedScope(seen, step);
            step.exitCode = 0;
            return true;
        },
        inspectResult: (_root, result) => {
            assert.equal(result.outcome, 'blocked', result.detail);
            assert.equal(reclassified, 3, 'The bound trips on the third identical reclassification');
            assert.ok(!result.steps.some(step => ['restart-coherent-cycle', 'restart-review-cycle'].includes(step.gate ?? '')
                && step.exitCode !== undefined), 'No restart runs without the user');
        } };
}

/**
 * An operator-confirmed orchestrator-work task changes the protected AGENTS.md entrypoint beside the status renderer.
 * The reviewer defers a low finding on that entrypoint, and the parent closes with its grouped follow-up. The follow-up
 * child's authenticated scope is the protected entrypoint, so its fresh entry waits for the operator's confirmation of
 * --orchestrator-work again.
 */
function protectedFollowUpScope(): WalkScenario {
    const base = COVERAGE_WALK_SCENARIOS.find(scenario => scenario.id === 'coverage-review-follow-ups');
    assert.ok(base, 'The grouped follow-up coverage scenario exists');
    const probe = 'AGENTS.md';
    const edits = [{ path: probe, append: '\nRun the status renderer checks before closing a task.\n' }, ...EDITS];
    let staged = false, cited = false;
    return { ...base, id: 'coverage-protected-follow-up-scope', edits, expectedGates: [],
        selectionTargets: CLEAN.selectionTargets, testSelectionCommand: CLEAN.testSelectionCommand,
        // The planned work is already on disk; there is nothing left to implement.
        act: async (_root, gate) => gate === 'implementation' || gate === 'materialize-planned-scope',
        expectedBlockedGate: 'enter-task-mode',
        expectedGuidance: /review follow-up scope includes protected orchestrator files: AGENTS\.md/u,
        // The reviewer's report was just written; its deferred finding concerns the protected entrypoint.
        execute: async (root, step) => {
            if (cited || step.gate !== 'complete-reviewer-launch' || !step.command) return false;
            const argv = splitCommandLine(step.command);
            const launchPath = path.resolve(root, argv[argv.indexOf('--reviewer-launch-artifact-path') + 1]);
            const outputPath = (JSON.parse(fs.readFileSync(launchPath, 'utf8')) as { review_output_path: string }).review_output_path;
            const report = JSON.parse(fs.readFileSync(outputPath, 'utf8')) as { findings: { low: Array<{ evidence: Array<{ location: string }> }> } };
            if (report.findings.low.length !== 1) return false;
            cited = true;
            report.findings.low[0].evidence[0].location = probe + ':1';
            fs.writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n');
            return false;
        },
        expectedRoutes: [route('next-step-startup-routing.ts', "nextGate: protectedPlan.selfGuardGuidance ? 'operator-maintenance' : 'enter-task-mode'")],
        disturbanceReason: 'The deferred finding of an orchestrator-work parent cites the protected AGENTS.md; the follow-up child then starts.',
        inspectTask: steps => steps.some(step => step.gate === 'task-audit-summary' && step.exitCode === 0) ? 'T-WALK-F1' : 'T-WALK',
        // The modeled operator allows protected agent work in this disposable fixture before agent-init freezes it.
        configure: root => { staged = false; cited = false; base.configure?.(root);
            handleSet({ targetRoot: root, gardaSelfGuard: 'off', operatorConfirmed: 'yes', operatorConfirmedAtUtc: new Date().toISOString(), json: true }); },
        prepare: async (root, steps, run) => {
            await base.prepare?.(root, steps, run);
            const last = steps.at(-1);
            if (!steps.length) {
                await run(['enter-task-mode', '--task-id', 'T-WALK', '--repo-root', '.', '--provider', 'Codex',
                    '--entry-mode', 'EXPLICIT_TASK_EXECUTION', '--requested-depth', '2', '--task-summary', 'Change the status renderer',
                    ...edits.flatMap(edit => ['--planned-changed-file', edit.path]), '--orchestrator-work',
                    '--operator-confirmed', 'yes', '--operator-confirmed-at-utc', new Date().toISOString()]);
                // The agent implements its planned change right after the confirmed entry.
                for (const edit of edits) fs.appendFileSync(path.join(root, edit.path), edit.append);
            }
            // If the installed project ignores the entrypoint, the agent stages its edit.
            if (!staged && fs.readFileSync(path.join(root, probe), 'utf8').includes(edits[0].append)) {
                const git = runGit(root, ['add', '--force', probe]);
                if (git.status !== 0) throw new Error(git.stderr);
                staged = true;
            }
            if (last?.gate !== 'task-audit-summary' || last.exitCode !== 0) return;
            for (const argv of [['add', '--force', ...edits.map(edit => edit.path)], ['commit', '-qm', 'Complete the parent before its follow-up']]) {
                const git = runGit(root, argv);
                if (git.status !== 0) throw new Error(git.stderr);
            }
        },
        inspectResult: (_root, result) => {
            assert.equal(result.outcome, 'blocked', result.detail);
            assert.ok(cited, 'The deferred finding cited the protected entrypoint');
            assert.ok(result.steps.some(step => step.gate === 'materialize-review-follow-up-tasks' && step.exitCode === 0),
                'The parent published its grouped follow-up');
        } };
}

/**
 * A security task's trust-boundary matrix cites its negative path in a tracked design note that names the case. After
 * the review gate the agent deletes that note as documentation cleanup, a docs-only delta. The cited source is gone,
 * so the checklist's matrix no longer binds: the navigator asks for corrected checklist answers, which the agent gives
 * by citing the test that runs the case.
 */
function deletedCitedDocument(): WalkScenario {
    const note = 'docs/session-contract.md';
    const { case_id: caseId } = NODE_WALK_FIXTURE.cases[0];
    const test = NODE_WALK_FIXTURE.cases[0].source;
    const matrix = (source: string) => (NODE_WALK_FIXTURE.trustBoundaryMatrix as Array<Record<string, unknown>>).map(entry => ({
        ...entry, negative_paths: (entry.negative_paths as Array<Record<string, unknown>>)
            .map(negative => ({ ...negative, evidence_files: [source + '#' + caseId] })) }));
    let deleted = false, corrected = false;
    const edits = [{ path: 'src/auth/session.ts', append: 'export const session = "s";\n' }, { path: 'tests/app.test.ts', append: '// covered\n' }];
    const fixture = { ...NODE_WALK_FIXTURE, files: { ...NODE_WALK_FIXTURE.files, [note]: '# Session contract\n\nThe status renderer ' + caseId + '.\n' },
        get cases() { return [{ source: deleted ? test : note, case_id: caseId, selector: caseId }]; },
        get trustBoundaryMatrix() { return matrix(deleted ? test : note); } };
    return { id: 'coverage-deleted-cited-document', fixture,
        edits,
        // The corrected matrix is test-review evidence: only the test lane is reviewed again.
        expectedReviews: { code: 1, security: 1, test: 2 }, expectedModes: ['code:FULL', 'security:FULL', 'test:FULL', 'test:FULL'],
        expectedRoutes: [route('next-step-validation-routes.ts', 'Correct the trust-boundary matrix in the checklist answers.')],
        disturbanceReason: 'After the review gate the agent deletes the design note its trust-boundary matrix cites.',
        configure: () => { deleted = false; corrected = false; },
        prepare: async (root, steps) => {
            const last = steps.at(-1);
            if (deleted || last?.gate !== 'required-reviews-check' || last.exitCode !== 0) return;
            fs.rmSync(path.join(root, note));
            deleted = true;
        },
        // The route names no answers file: the agent corrects its own earlier answers and resubmits them.
        act: async (root, gate, _steps, run) => {
            if (!deleted || corrected || gate !== 'quality-checklist') return false;
            const answers = BUNDLE + '/runtime/tmp/T-WALK-quality-checklist-answers.json';
            fillQualityAnswers(path.join(root, answers), edits.map(edit => edit.path), fixture);
            await run(['quality-checklist', '--task-id', 'T-WALK', '--preflight-path', BUNDLE + '/runtime/reviews/T-WALK-preflight.json',
                '--answers-path', answers, '--repo-root', '.']);
            corrected = true;
            return true;
        },
        inspectResult: (_root, result) => {
            assert.equal(result.outcome, 'done', result.detail);
            assert.ok(deleted, 'The cited note was deleted after the review gate');
        } };
}

/**
 * A test-first task under the declared recipe contract. Before the agent records its expected RED, the operator
 * re-approves the contract; the navigator asks for a preflight refresh that binds the newer admission, then the task
 * records RED, implements and closes as usual.
 */
function testFirstReadmittedContract(): WalkScenario {
    const base = EVIDENCE_EDGE_WALK_SCENARIOS.find(scenario => scenario.id === 'coverage-declared-recipe');
    assert.ok(base, 'The declared recipe scenario exists');
    let readmitted = false, implemented = false;
    // The new case is not a declared recipe target, so RED runs as the actual project command with the file as selector.
    // The modeled reviewer quotes the retained TAP line of that case for RED and for GREEN.
    const caseLine = (pattern: RegExp) => (_root: string, _source: string, _selector: string, output: string) =>
        output.split(/\r?\n/u).map(line => line.trim()).find(line => pattern.test(line));
    const fixture = { ...base.fixture!, cases: [{ source: 'tests/app.test.ts', case_id: 'status improved', selector: 'tests/app.test.ts' }],
        failedCaseQuote: caseLine(/^not ok \d+ - status improved$/u), passedCaseQuote: caseLine(/^ok \d+ - status improved$/u) };
    return { ...base, id: 'coverage-test-first-readmitted-contract', counterState: undefined, fixture,
        taskNotes: 'Test-first: expected-red.',
        edits: [{ path: 'tests/app.test.ts', append: 'test("status improved", async () => assert.equal((await import("../src/app.ts")).improvedStatus?.(), "improved"));\n' }],
        expectedRoutes: [route('next-step-validation-routes.ts', 'Refresh the same preflight to bind the audited admission')],
        disturbanceReason: 'The operator re-approves the project validation contract before the expected RED is recorded.',
        configure: root => { readmitted = false; implemented = false; base.configure?.(root); },
        execute: async (root, step) => {
            if (readmitted || step.gate !== 'test-first-expected-failure') return false;
            // The operator raises the recipe time limit in the committed contract and admits it again.
            const contract = JSON.parse(fs.readFileSync(path.join(root, 'recipes.json'), 'utf8')) as { recipes: Array<{ timeout_ms: number }> };
            contract.recipes[0].timeout_ms *= 2;
            fs.writeFileSync(path.join(root, 'recipes.json'), JSON.stringify(contract));
            runGit(root, ['add', 'recipes.json']);
            runGit(root, ['commit', '-qm', 'Operator raises the declared recipe time limit']);
            handleSet({ targetRoot: root, projectValidationContract: 'recipes.json', operatorConfirmed: 'yes',
                operatorConfirmedAtUtc: new Date().toISOString(), json: true });
            readmitted = true;
            step.output = 'The operator re-approved the validation contract before the RED run.';
            step.exitCode = 0;
            return true;
        },
        act: async (root, gate, steps) => {
            if (implemented || gate !== 'implementation'
                || !steps.some(step => step.gate === 'test-first-expected-failure' && step.command?.includes('--expect-failure') && step.exitCode === 0)) return false;
            fs.appendFileSync(path.join(root, 'src/app.ts'), 'export const improvedStatus = () => "improved";\n');
            implemented = true;
            return true;
        },
        inspectResult: (_root, result) => {
            assert.equal(result.outcome, 'done', result.detail);
            assert.ok(readmitted && implemented, 'The contract was re-admitted before RED and the behavior implemented after it');
        } };
}

export const ROUTE_COVERAGE_144_WALK_SCENARIOS: readonly WalkScenario[] = [
    draftTaskStart(), freshEntryWorkflowConfigDrift(), protectedDriftRestoredBeforeEntry(), timedOutFocusedCheck(),
    docImpactFlagConflict(), baselineChecks(), interruptedReviewRestart(),
    strictWipBeforeSplit(), interruptedGroupedCompletion(), checklistBeforeFocusedRun(),
    rejectedDeclaredRecipe(), damagedValidationAudit(),
    interruptedScopeWidening('resume'), interruptedScopeWidening('reclassify'), lostRemediationClassification(),
    baselineCheckBeforeReviews(), readmittedValidationContract(),
    sourceChangedAfterGroupedCompletion(), handWrittenGroupedChild(), interruptedInlineRebind(),
    unchangedReclassificationBound(), protectedFollowUpScope(), deletedCitedDocument(), testFirstReadmittedContract()
];
