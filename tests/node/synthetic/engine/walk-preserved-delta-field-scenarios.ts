import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { withInvocationReadObservation } from '../../../../src/core/invocation-read-observation';
import { withNextStepMeasurement } from '../../../../src/core/next-step-measurement';
import type { WalkResult, WalkScenario } from './navigator-walk';
import { resolvePersistedRemediationReviewExecutionAuthority } from '../../../../src/gates/review-remediation/review-remediation-execution-authority';
import { assertReviewContextContractOrThrow } from '../../../../src/cli/commands/gate-review-handlers/context/review-context-runtime-validation';
import { runGit } from '../../cli/commands/gate-test-helpers';

export const PRESERVED_DELTA_FIELD_ID = 'field-onlinesample-passed-delta-after-test-repair';

/** Test only: every mutation is restored before the next native verification. Never edits the source checkout. */
export function inspectPreservedDeltaAuthority(root: string, result: WalkResult, expectedTestRepeats = 1): void {
    assert.equal(result.outcome, 'done');
    const firstTest = result.reviews.find(review => review.lane === 'test')!;
    assert.ok(firstTest && firstTest.step !== undefined);
    assert.deepEqual(result.reviews.filter(review => review.step! > firstTest.step!).map(review => review.lane), Array.from({ length: expectedTestRepeats }, () => 'test'),
        'A TEST-only repair must preserve all accepted upstream reviews, including DELTA');
    const reviewsRoot = path.join(root, 'garda-agent-orchestrator/runtime/reviews');
    const preflightPath = path.join(reviewsRoot, 'T-WALK-preflight.json');
    const preflightSha256 = createHash('sha256').update(fs.readFileSync(preflightPath)).digest('hex');
    for (const lane of ['code', 'api']) {
        const contextPath = path.join(reviewsRoot, 'T-WALK-' + lane + '-review-context.json');
        const receiptPath = path.join(reviewsRoot, 'T-WALK-' + lane + '-receipt.json');
        const context = JSON.parse(fs.readFileSync(contextPath, 'utf8'));
        const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
        assert.equal(context.review_execution.mode, 'DELTA');
        assert.equal(receipt.reused_existing_review, true, 'Reuse must be recorded, not inferred from the launch count');
        assert.ok(receipt.reused_from_review_context_sha256);
        assert.ok(context.review_execution_preserved_by);
        const options = { reviewsRoot, taskId: 'T-WALK', reviewType: lane, preflightPath, preflightSha256,
            fullReviewScope: context.review_execution.full_review_scope, reviewExecution: context.review_execution,
            reviewContextPath: contextPath, receiptPath };
        // Match native next-step's observed-read lifetime; each outer call remains an independent fresh invocation.
        const resolve = () => withInvocationReadObservation(() => resolvePersistedRemediationReviewExecutionAuthority(options));
        const accepted = () => {
            const authority = resolve();
            assert.ok(authority?.preserved_current_scope, 'Preservation requires authenticated native history');
            assert.equal(authority.preserved_current_scope.current_preflight_sha256, preflightSha256);
        };
        accepted();
        // The origin authority nested in a preserved DELTA is its own memoized unit: a later direct
        // resolution of that origin in the same invocation reuses it instead of deriving it again.
        let derived: number | undefined;
        withNextStepMeasurement(() => withInvocationReadObservation(() => {
            assert.ok(resolvePersistedRemediationReviewExecutionAuthority(options)?.preserved_current_scope);
            assert.ok(resolvePersistedRemediationReviewExecutionAuthority({ ...options,
                preflightSha256: context.review_execution.preflight_sha256, fullReviewScope: context.review_execution.full_review_scope }));
        }), measurement => { derived = measurement.work['derive:resolvePersistedRemediationReviewExecutionAuthority']; });
        assert.equal(derived, 2, 'One current and one origin derivation');
        const mutate =(file: string, change: (bytes: Buffer) => Buffer | string) => {
            assert.ok(path.resolve(file).startsWith(path.resolve(root) + path.sep));
            const before = fs.readFileSync(file);
            try {
                fs.writeFileSync(file, change(before));
                assert.equal(resolve(), null, 'Tampered evidence must refuse reuse');
            } finally { fs.writeFileSync(file, before); }
            accepted();
        };
        mutate(receiptPath, bytes => {
            const value = JSON.parse(bytes.toString()); value.review_artifact_sha256 = '9'.repeat(64); return JSON.stringify(value);
        });
        mutate(path.join(reviewsRoot, 'T-WALK-' + lane + '.md'), () => '## Verdict\nREVIEW FAILED\n');
        const validation = receipt.review_findings_validation;
        assert.ok(validation?.snapshot_path || validation?.artifact_path);
        mutate(validation.snapshot_path || validation.artifact_path, () => '{}\n');
        mutate(path.join(root, 'garda-agent-orchestrator/runtime/task-events/T-WALK.jsonl'), bytes =>
            Buffer.concat([bytes, Buffer.from('{invalid\n')]));
        assert.equal(resolvePersistedRemediationReviewExecutionAuthority({ ...options, preflightSha256: '9'.repeat(64) }), null);
        assert.equal(resolvePersistedRemediationReviewExecutionAuthority({ ...options,
            reviewExecution: { ...context.review_execution, contract_sha256: '9'.repeat(64) } }), null);
        assert.throws(() => assertReviewContextContractOrThrow({ taskId: 'T-WALK', reviewType: lane,
            contextPath, preflightPath, preflightSha256, reviewContext: context, repoRoot: root }), /historical reuse evidence only/u,
        'A reuse-only historical context cannot authorize a fresh reviewer launch or result');
        const promoted = { ...context }; delete promoted.review_execution_preserved_by;
        assert.throws(() => assertReviewContextContractOrThrow({ taskId: 'T-WALK', reviewType: lane,
            contextPath, preflightPath, preflightSha256, reviewContext: promoted, repoRoot: root }), /preserv|preflight|historical|contract/iu,
        'Deleting the reuse-only marker must not promote historical execution into a fresh launch');
        for (const file of [receiptPath, path.join(root, 'garda-agent-orchestrator/runtime/task-events/T-WALK.jsonl')]) {
            const before = fs.readFileSync(file);
            try {
                assert.throws(() => withInvocationReadObservation(() => {
                    accepted();
                    fs.writeFileSync(file, Buffer.concat([before, Buffer.from('{invalid\n')]));
                    // Internal snapshot reads may retain their first value. The invocation must refuse publication.
                    return resolvePersistedRemediationReviewExecutionAuthority(options);
                }), (error: unknown) => error instanceof Error && error.message.includes(file)
                    && /^(?:Invocation file observation changed: |Task timeline snapshot is unavailable: )/u.test(error.message),
                'A mutation after a valid cached read must invalidate the same invocation');
            } finally { fs.writeFileSync(file, before); }
            accepted();
        }
        accepted();
    }
}

export function preservedDeltaFieldScenario(): WalkScenario {
    return { id: PRESERVED_DELTA_FIELD_ID, windowsAclInput: 'inherited-trusted',
        edits: [{ path: 'src/app.ts', append: 'export const changed = true;\n' },
            { path: 'src/other.ts', append: 'export const other = true;\n' },
            { path: 'tests/app.test.ts', append: '// covered\n' }],
        requiredLanes: ['api'], failures: { api: 1, test: 1 },
        remediationSequence: [
            { reviewType: 'api', attempt: 1, edits: [{ path: 'src/app.ts', append: '// fixed\n' }] },
            { reviewType: 'test', attempt: 1, edits: [{ path: 'tests/app.test.ts', append: '// fixed\n' }] }
        ],
        expectedReviews: { code: 2, api: 2, test: 2 },
        expectedModes: ['code:FULL', 'api:FULL', 'code:DELTA', 'api:DELTA', 'test:FULL', 'test:DELTA'],
        counterState: 'native-api-selected-remediation',
        inspectResult: (root, result) => inspectPreservedDeltaAuthority(root, result) };
}

/**
 * Sample T-014-2-F1 (Garda 1.4.4): every review is measured from its own last review. A README wording fix next to a masked
 * secret stays a document; a review that failed earlier repeats in DELTA when another review starts the restart; the
 * periodic FULL of the review that started the restart stays its own and says so.
 */
export const OWN_LANE_DELTA_FIELD_IDS = ['field-onlinesample-t014-2-f1-failed-lane-delta',
    'field-onlinesample-t014-2-f1-origin-periodic-full'] as const;

const README = 'store-frontend/README.md';
const SOURCE_EDIT = { path: 'src/app.ts', append: 'export const changed = true;\n' };
const TEST_EDIT = { path: 'tests/app.test.ts', append: '// covered\n' };

function lastRestartLanes(result: WalkResult): Record<string, { mode: string; reason: string }> {
    const restart = [...result.events].reverse().find(event => event.type === 'REVIEW_CYCLE_RESTARTED');
    const decision = restart?.details.authoritative_review_decision as
        { lane_decisions?: Array<{ review_type: string; mode: string; reason: string }> } | undefined;
    assert.ok(decision?.lane_decisions, 'The restart must record its lane decisions');
    return Object.fromEntries(decision.lane_decisions.map(lane => [lane.review_type, lane]));
}

export function ownLaneDeltaFieldScenario(id: typeof OWN_LANE_DELTA_FIELD_IDS[number]): WalkScenario {
    if (id === OWN_LANE_DELTA_FIELD_IDS[0]) return { id,
        setup: root => {
            const file = path.join(root, README);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            // The masked value never changes; only wording elsewhere in the same README does.
            fs.writeFileSync(file, '# Store frontend\n\nSet API_TOKEN=abc123def456 for local runs.\n');
            runGit(root, ['add', '--', README]);
            runGit(root, ['commit', '-qm', 'Seed the store README in the disposable fixture']);
        },
        edits: [SOURCE_EDIT, TEST_EDIT, { path: README, append: 'Start the dev server with npm start.\n' }],
        failureAttempts: { test: [1], code: [2] },
        remediationSequence: [
            { reviewType: 'test', attempt: 1, edits: [{ path: 'src/app.ts', append: '// fixed\n' },
                { path: README, append: 'Use the staging profile for local checks.\n' }] },
            { reviewType: 'code', attempt: 2, edits: [{ path: 'src/app.ts', append: '// fixed again\n' }] }
        ],
        expectedReviews: { code: 3, test: 2 },
        expectedModes: ['code:FULL', 'test:FULL', 'code:DELTA', 'code:DELTA', 'test:DELTA'],
        inspectResult: (_root, result) => {
            const lanes = lastRestartLanes(result);
            assert.equal(lanes.code?.mode, 'DELTA', lanes.code?.reason);
            assert.equal(lanes.test?.mode, 'DELTA', 'The failed TEST review repeats in DELTA from its own last review: ' + lanes.test?.reason);
        } };
    return { id, edits: [SOURCE_EDIT, TEST_EDIT], failures: { test: 4 },
        remediationSequence: [1, 2, 3].map(attempt => ({ reviewType: 'test', attempt,
            edits: [{ path: 'tests/app.test.ts', append: '// fixed ' + attempt + '\n' }] }))
            .concat([{ reviewType: 'test', attempt: 4, edits: [{ path: 'src/app.ts', append: '// fixed\n' }] }]),
        expectedReviews: { code: 2, test: 5 },
        expectedModes: ['code:FULL', 'test:FULL', 'test:DELTA', 'test:DELTA', 'test:DELTA', 'code:DELTA', 'test:FULL'],
        inspectResult: (_root, result) => {
            const lanes = lastRestartLanes(result);
            assert.equal(lanes.code?.mode, 'DELTA', 'The periodic FULL of TEST must not take the DELTA of CODE: ' + lanes.code?.reason);
            assert.equal(lanes.test?.mode, 'FULL');
            assert.equal(lanes.test?.reason, "Lane 'test' started the restart and needs FULL review itself: "
                + 'periodic FULL review is due after 3 consecutive DELTA reviews.');
        } };
}
