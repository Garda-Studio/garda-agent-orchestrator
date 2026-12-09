import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
    buildBaselineOnlyPreImplementationRoute
} from '../../../../src/gates/next-step/next-step-pre-implementation-routing';

const TASK_ID = 'T-1013-2-3-1-1-2';
const IMPLEMENTATION_SUMMARY =
    '[security] Complete selection, invocation, and acceptance provenance with exact single-consumption bindings';

function buildBaselineOnlyPreflight(): Record<string, unknown> {
    return {
        changed_files: [],
        zero_diff_guard: {
            zero_diff_detected: true,
            completion_requires_audited_no_op: true
        }
    };
}

describe('next-step baseline-only pre-implementation routing', () => {
    it('routes a complete-provenance implementation task before audited no-op', () => {
        const result = buildBaselineOnlyPreImplementationRoute({
            repoRoot: process.cwd(),
            cliPrefix: 'node bin/garda.js',
            taskEntry: {
                taskId: TASK_ID,
                status: 'IN_PROGRESS',
                area: 'workflow/review-output-correction-response-provenance',
                title: IMPLEMENTATION_SUMMARY,
                profile: 'strict',
                notes: 'Bind selection, invocation, and accepted response evidence.'
            },
            taskMode: {
                task_id: TASK_ID,
                task_summary: IMPLEMENTATION_SUMMARY
            },
            preflight: buildBaselineOnlyPreflight(),
            auditedNoOpPassed: false
        });

        assert.equal(result?.nextGate, 'implementation');
        assert.match(result?.reason || '', /task has implementation intent/u);
    });

    it('routes a close-retry-continuity implementation task before audited no-op', () => {
        const taskId = 'T-1013-2-3-1-1-3';
        const taskSummary =
            '[security] Close historical retry continuity through the next rejection package and transport selection';
        const result = buildBaselineOnlyPreImplementationRoute({
            repoRoot: process.cwd(),
            cliPrefix: 'node bin/garda.js',
            taskEntry: {
                taskId,
                status: 'IN_PROGRESS',
                area: 'workflow/review-output-correction-retry-provenance',
                title: taskSummary,
                profile: 'strict',
                notes: 'Bind retry rejection to the next selection predecessor package and exact next attempt.'
            },
            taskMode: {
                task_id: taskId,
                task_summary: taskSummary
            },
            preflight: buildBaselineOnlyPreflight(),
            auditedNoOpPassed: false
        });

        assert.equal(result?.nextGate, 'implementation');
        assert.match(result?.reason || '', /task has implementation intent/u);
    });

    it('routes a backlog implementation task without a whitelisted action before audited no-op', () => {
        const taskId = 'T-1013-2-3-1-2';
        const taskSummary =
            '[security] Isolate current and historical correction artifact-chain integrity validation';
        const result = buildBaselineOnlyPreImplementationRoute({
            repoRoot: process.cwd(),
            cliPrefix: 'node bin/garda.js',
            taskEntry: {
                taskId,
                status: 'IN_PROGRESS',
                area: 'workflow/review-output-correction-artifact-integrity',
                title: taskSummary,
                profile: 'strict',
                notes: 'Keep current and historical validators independently reviewable.'
            },
            taskMode: {
                task_id: taskId,
                task_summary: taskSummary
            },
            preflight: buildBaselineOnlyPreflight(),
            auditedNoOpPassed: false
        });

        assert.equal(result?.nextGate, 'implementation');
        assert.match(result?.reason || '', /task has implementation intent/u);
    });

    it('does not treat an ordinary decomposed F child as a review follow-up', (context) => {
        const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'garda-ordinary-f-child-'));
        context.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
        const taskId = 'T-ORDINARY-F1';
        const taskSummary = 'Implement the first ordinary decomposed work package';
        const route = () => buildBaselineOnlyPreImplementationRoute({
            repoRoot,
            cliPrefix: 'node bin/garda.js',
            taskEntry: {
                taskId,
                status: 'IN_PROGRESS',
                area: 'workflow/decomposition',
                title: taskSummary,
                profile: 'balanced',
                notes: 'Child work package with no review follow-up provenance.'
            },
            taskMode: {
                task_id: taskId,
                task_summary: taskSummary
            },
            preflight: buildBaselineOnlyPreflight(),
            auditedNoOpPassed: false
        });

        assert.equal(route()?.nextGate, 'implementation');

        const runtime = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime');
        const reviewsRoot = path.join(runtime, 'reviews');
        fs.mkdirSync(reviewsRoot, { recursive: true });
        const survivingArtifact = path.join(reviewsRoot, 'T-ORDINARY-code-findings-follow-ups.json');
        fs.writeFileSync(survivingArtifact, '{}\n');
        assert.equal(route()?.nextGate, 'follow-up-scope-evidence', 'a surviving publication requires its parent history');
        fs.unlinkSync(survivingArtifact);

        const eventsRoot = path.join(runtime, 'task-events');
        fs.mkdirSync(eventsRoot);
        fs.writeFileSync(path.join(eventsRoot, 'T-ORDINARY.jsonl'), '{invalid\n');
        assert.equal(route()?.nextGate, 'follow-up-scope-evidence', 'an invalid timeline is not absent history');
    });

    it('tells an expected-red task to write only the failing test before any implementation', () => {
        const route = (notes: string, plannedChangedFiles: string[] = []) => buildBaselineOnlyPreImplementationRoute({
            repoRoot: process.cwd(),
            cliPrefix: 'node bin/garda.js',
            taskEntry: {
                taskId: TASK_ID,
                status: 'IN_PROGRESS',
                area: 'workflow/test-first',
                title: 'Fix the checkout total rounding',
                profile: 'balanced',
                notes
            },
            taskMode: { task_id: TASK_ID, task_summary: 'Fix the checkout total rounding', planned_changed_files: plannedChangedFiles },
            preflight: buildBaselineOnlyPreflight(),
            auditedNoOpPassed: false,
            preflightCommandPath: 'garda-agent-orchestrator/runtime/reviews/T-1-preflight.json',
            rulePackCommandPath: 'garda-agent-orchestrator/runtime/reviews/T-1-rule-pack.json'
        });

        const expectedRed = route('Reproduce first. Test-first: expected-red');
        assert.equal(expectedRed?.nextGate, 'implementation');
        assert.equal(expectedRed?.title, 'Write the failing test first for this expected-red task.');
        assert.match(expectedRed?.reason || '', /Test-first: expected-red: write only the failing test first, with no implementation, then rerun next-step\./u);
        assert.match(expectedRed?.reason || '', /When classify-change treats the preflight as test-only, .*--expect-failure.*Record RED, and only then implement the fix\./u);
        assert.doesNotMatch(expectedRed?.reason || '', /Implement or create the planned files first/u);
        assert.deepEqual(expectedRed?.commands, []);

        const ordinary = route('Reproduce first.');
        assert.equal(ordinary?.nextGate, 'implementation');
        assert.equal(ordinary?.title, 'Implement task changes before compile.');
        assert.match(ordinary?.reason || '', /Implement or create the planned files first, then rerun next-step/u);
        assert.doesNotMatch(ordinary?.reason || '', /expected-red|--expect-failure/u);

        // Planned product files would widen a refreshed preflight, so the planned variant classifies the test alone.
        const planned = ['src/checkout.ts', 'tests/checkout.test.ts'];
        const plannedRed = route('Test-first: expected-red', planned);
        assert.equal(plannedRed?.nextGate, 'materialize-planned-scope');
        assert.equal(plannedRed?.title, 'Write the failing test first for this expected-red task.');
        assert.match(plannedRed?.reason || '', /then classify only that test with the command below, not the other planned files\. .*--expect-failure/u);
        assert.doesNotMatch(plannedRed?.reason || '', /Implement or create the planned files first|rerun next-step\./u);
        assert.deepEqual(plannedRed?.commands, [{ label: 'Classify only the failing task test',
            command: `node bin/garda.js gate classify-change --task-id "${TASK_ID}" --changed-files "<task-test-source>"`
                + ' --output-path "garda-agent-orchestrator/runtime/reviews/T-1-preflight.json"'
                + ' --rule-pack-path "garda-agent-orchestrator/runtime/reviews/T-1-rule-pack.json" --repo-root "."' }]);

        const plannedOrdinary = route('Reproduce first.', planned);
        assert.equal(plannedOrdinary?.nextGate, 'materialize-planned-scope');
        assert.equal(plannedOrdinary?.title, 'Materialize planned task changes before compile.');
        assert.match(plannedOrdinary?.reason || '', /Implement or create the planned files first/u);
        assert.deepEqual(plannedOrdinary?.commands, []);
    });

    it('preserves explicit audit-only metadata as a no-op candidate', () => {
        const result = buildBaselineOnlyPreImplementationRoute({
            repoRoot: process.cwd(),
            cliPrefix: 'node bin/garda.js',
            taskEntry: {
                taskId: TASK_ID,
                status: 'IN_PROGRESS',
                area: 'workflow/audit-only',
                title: 'Audit-only: validate current closeout evidence',
                profile: 'strict',
                notes: null
            },
            taskMode: {
                task_id: TASK_ID,
                task_summary: 'Audit-only: validate current closeout evidence'
            },
            preflight: buildBaselineOnlyPreflight(),
            auditedNoOpPassed: false
        });

        assert.equal(result, null);
    });
});
