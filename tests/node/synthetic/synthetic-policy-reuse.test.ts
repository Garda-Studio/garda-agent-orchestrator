import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createWalkTemplate, walkTask } from './engine/navigator-walk';
import { WALK_SCENARIOS } from './engine/walk-scenarios';

test('a policy change finishes and reuses an already-started reviewer', { timeout: 7200000 }, async () => {
    const base = WALK_SCENARIOS.find(scenario => scenario.id === 'clean-pass');
    assert.ok(base);
    const template = await createWalkTemplate(path.resolve('.'));
    try {
        const result = await walkTask(template, { ...base, id: 'pending-review-policy-change',
            injection: { seed: 1785881697, baseline: base.id, step: 18, gate: 'complete-reviewer-launch',
                disturbances: [{ kind: 'change-policy' }] } });
        assert.equal(result.outcome, 'done', result.detail);
        assert.deepEqual(result.sweep?.applied, ['change-policy']);
        assert.equal(result.reviewsByLane.code, 1, 'the in-flight code review must not launch again');
        assert.equal(result.reviewsByLane.test, 1);
        assert.ok(result.events.some(event => event.type === 'REVIEW_RECORDED'
            && event.details.reused_existing_review === true && event.details.review_type === 'code'));
        const recorded = result.steps.findIndex(step => step.index >= 18 && step.gate === 'record-review-result' && step.exitCode === 0);
        const adopted = result.steps.findIndex(step => step.gate === 'enter-task-mode' && step.userApproval);
        assert.ok(recorded >= 0 && adopted > recorded, 'record the frozen review before policy adoption');
    } finally {
        fs.rmSync(template, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
});

test('an approved code-policy change keeps an already recorded custom review', { timeout: 7200000 }, async () => {
    const base = WALK_SCENARIOS.find(scenario => scenario.id === 'custom-trigger-reopens-passed-lane');
    assert.ok(base);
    const template = await createWalkTemplate(path.resolve('.'));
    try {
        const result = await walkTask(template, { ...base, id: 'custom-policy-preserves-review', failures: {}, fix: undefined,
            injection: { seed: 1785881697, baseline: base.id, step: 27, gate: 'build-review-context',
                disturbances: [{ kind: 'change-policy' }] } });
        assert.equal(result.outcome, 'done', result.detail);
        assert.deepEqual(result.sweep?.applied, ['change-policy']);
        assert.ok(result.steps.some(step => step.index < 27 && step.gate === 'record-review-result'
            && step.command?.includes('--review-type "custom-quality"') && step.exitCode === 0));
        assert.ok(result.steps.some(step => step.gate === 'enter-task-mode' && step.userApproval));
        assert.equal(result.reviewsByLane['custom-quality'], 1, 'the passed custom lane must not launch again');
        assert.ok(result.events.some(event => event.type === 'REVIEW_RECORDED'
            && event.details.reused_existing_review === true && event.details.review_type === 'custom-quality'));
    } finally {
        fs.rmSync(template, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
});
