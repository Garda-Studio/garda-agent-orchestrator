import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
    applyTaskRequiredReviewDeclaration,
    assertTaskRequiredReviewSelection,
    mergeTaskRequiredReviewDeclarations,
    resolveTaskPlanRequiredReviewDeclaration,
    resolveTaskRequiredReviewDeclaration,
    restrictReviewFollowUpTaskRequiredReviews,
    TaskRequiredReviewSelectionError
} from '../../../../src/gates/preflight/classify-change-task-required-reviews';
import { getDefaultReviewCapabilities } from '../../../../src/core/review-capabilities';

describe('task required-review declaration', () => {
    it('unions legacy semicolon-delimited Reviews with Required reviews instead of overriding either', () => {
        const declaration = resolveTaskRequiredReviewDeclaration({
            taskId: 'T-006-3',
            notes: 'Depends on: T-006-2; Reviews: security, api; Lane: B:application. Required reviews: code, security, test.',
            reviewCapabilities: getDefaultReviewCapabilities()
        });
        assert.deepEqual(declaration?.applied_reviews, ['security', 'api', 'code', 'test']);
        const reversed = resolveTaskRequiredReviewDeclaration({
            taskId: 'T-006-3', notes: 'Required reviews: code, test.\nReviews: security, api.',
            reviewCapabilities: getDefaultReviewCapabilities()
        });
        assert.deepEqual(reversed?.applied_reviews, ['code', 'test', 'security', 'api']);
        assert.deepEqual(resolveTaskRequiredReviewDeclaration({
            taskId: 'T-compact', notes: 'Depends:T-1;Reviews:api;Lane:B',
            reviewCapabilities: getDefaultReviewCapabilities()
        })?.applied_reviews, ['api']);
    });

    it('cannot bypass disabled API review by narrowing or omitting the canonical marker', () => {
        for (const suffix of ['', ' Required reviews: code, security, test.']) {
            assert.throws(() => resolveTaskRequiredReviewDeclaration({
                taskId: 'T-006-3',
                notes: 'Depends on: T-006-2; Reviews: security, api; Lane: B:application.' + suffix,
                reviewCapabilities: { ...getDefaultReviewCapabilities(), api: false }
            }), /Do not remove or narrow task review requirements/u);
        }
    });

    it('fails closed for malformed, repeated or unknown legacy declarations', () => {
        for (const notes of ['Reviews: ; Lane: app.', 'Reviews: code, code.', 'Reviews: ux.',
            'Reviews: api. Reviews: code.', 'Required reviews: code. Required reviews: api.']) {
            assert.throws(() => resolveTaskRequiredReviewDeclaration({
                taskId: 'T-bad', notes, reviewCapabilities: getDefaultReviewCapabilities()
            }), /invalid TASK.md required-review declaration/u);
        }
        assert.equal(resolveTaskRequiredReviewDeclaration({
            taskId: 'T-prose', notes: 'The prior reviews were accepted. See reviews: in the documentation.',
            reviewCapabilities: getDefaultReviewCapabilities()
        }), null);
    });

    it('applies an exact task-owned review declaration', () => {
        const declaration = resolveTaskRequiredReviewDeclaration({
            taskId: 'T-979-33-3',
            notes: 'Scope: guarded UI flow. Required reviews: code, api, test. Parent guard preserved.',
            reviewCapabilities: getDefaultReviewCapabilities()
        });
        const requiredReviews = { code: false, api: false, test: false };

        applyTaskRequiredReviewDeclaration(requiredReviews, declaration);

        assert.deepEqual(declaration, {
            source: 'task_queue_notes',
            declared_reviews: ['code', 'api', 'test'],
            applied_reviews: ['code', 'api', 'test']
        });
        assert.deepEqual(requiredReviews, { code: true, api: true, test: true });
    });

    it('ignores incidental prose that is not an explicit declaration sentence', () => {
        assert.equal(resolveTaskRequiredReviewDeclaration({
            taskId: 'T-1',
            notes: 'No required reviews are declared for this documentation note.',
            reviewCapabilities: getDefaultReviewCapabilities()
        }), null);
    });

    it('fails closed with an exact reason for unknown, duplicate, and malformed lanes', () => {
        const capabilities = getDefaultReviewCapabilities();
        assert.throws(
            () => resolveTaskRequiredReviewDeclaration({
                taskId: 'T-unknown',
                notes: 'Required reviews: code, ux.',
                reviewCapabilities: capabilities
            }),
            /Task 'T-unknown' has invalid TASK\.md required-review declaration: unknown lane 'ux'\. Allowed lanes:/
        );
        assert.throws(
            () => resolveTaskRequiredReviewDeclaration({
                taskId: 'T-duplicate',
                notes: 'Required reviews: code, code.',
                reviewCapabilities: capabilities
            }),
            /lane 'code' is declared more than once/
        );
        assert.throws(
            () => resolveTaskRequiredReviewDeclaration({
                taskId: 'T-malformed',
                notes: 'Required reviews code, api.',
                reviewCapabilities: capabilities
            }),
            /expected the exact form "Required reviews: lane, lane\."/
        );
    });

    it('fails closed when a declared lane is unavailable', () => {
        assert.throws(
            () => resolveTaskRequiredReviewDeclaration({
                taskId: 'T-unavailable',
                notes: 'Required reviews: code, api.',
                reviewCapabilities: { ...getDefaultReviewCapabilities(), api: false }
            }),
            /review lane 'api' is unavailable because review-capabilities\.api is not enabled/
        );
    });
    it('exempts only an empty no-reviewable preflight from declared review lanes', () => {
        const notes = 'Reviews: api, db.';
        const empty = {
            changed_files: [],
            profile_guardrails: { zero_diff_no_reviewable_scope: true },
            zero_diff_guard: { zero_diff_detected: true, status: 'BASELINE_ONLY', completion_requires_audited_no_op: true }
        };
        assert.doesNotThrow(() => assertTaskRequiredReviewSelection('T-1', notes, {}, empty));
        // A real diff, or a zero diff that still counts as reviewable, keeps every declared lane.
        for (const preflight of [undefined, { ...empty, changed_files: ['src/app.ts'] },
            { ...empty, profile_guardrails: { zero_diff_no_reviewable_scope: false } },
            { ...empty, zero_diff_guard: { ...empty.zero_diff_guard, status: 'CHANGED' } }]) {
            assert.throws(() => assertTaskRequiredReviewSelection('T-1', notes, { api: true }, preflight),
                (error: unknown) => error instanceof TaskRequiredReviewSelectionError && /db/u.test(error.message));
        }
    });

    it('applies only code and test lanes of a review follow-up task declaration', () => {
        const declaration = resolveTaskRequiredReviewDeclaration({
            taskId: 'T-014-2-F1',
            notes: 'Child of `T-014-2`. Required reviews: security, test.',
            reviewCapabilities: { ...getDefaultReviewCapabilities(), security: false }
        });
        assert.deepEqual(declaration?.declared_reviews, ['security', 'test']);
        assert.deepEqual(declaration?.applied_reviews, ['test']);
        const plan = resolveTaskPlanRequiredReviewDeclaration({
            taskId: 'T-014-2-F1', requiredReviews: ['api', 'code'], reviewCapabilities: getDefaultReviewCapabilities()
        });
        assert.deepEqual(mergeTaskRequiredReviewDeclarations(declaration, plan)?.applied_reviews, ['test', 'code']);
        // The preflight of a follow-up task need not carry the dropped domain lanes.
        assert.doesNotThrow(() => assertTaskRequiredReviewSelection('T-014-2-F1',
            'Required reviews: security, test.', { code: true, test: true }));
        assert.throws(() => assertTaskRequiredReviewSelection('T-014-2-F1',
            'Required reviews: security, test.', { code: true }), TaskRequiredReviewSelectionError);
    });

    it('drops every lane except code and test from a review follow-up task only', () => {
        const followUp = { code: true, test: true, security: true, api: true, db: false };
        restrictReviewFollowUpTaskRequiredReviews('T-014-2-F1', followUp);
        assert.deepEqual(followUp, { code: true, test: true, security: false, api: false, db: false });
        const ordinary = { code: true, security: true };
        restrictReviewFollowUpTaskRequiredReviews('T-014-2', ordinary);
        assert.deepEqual(ordinary, { code: true, security: true });
    });
});
