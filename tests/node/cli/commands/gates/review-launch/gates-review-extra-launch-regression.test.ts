import test from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { compareWalk, createWalkTemplate, walkTaskFamily, type WalkScenario } from '../../../../synthetic/engine/navigator-walk';
import { WALK_SCENARIOS } from '../../../../synthetic/engine/walk-scenarios';
import { removeWalkDirectory } from '../../../../synthetic/engine/walk-checkpoint';

test('real review gates keep the unaffected result and return corrupt output to its open reviewer',
    { timeout: 7_200_000 }, async t => {
        const baseline = WALK_SCENARIOS.find(entry => entry.id === 'clean-pass');
        assert.ok(baseline);
        const variants: WalkScenario[] = [
            { ...baseline, id: 'kept-test-after-lost-code-disposition', expectedReviews: {}, expectedModes: [],
                injection: { seed: 1785881697, baseline: baseline.id, step: 26, gate: 'required-reviews-check',
                    disturbances: [{ kind: 'delete-artifact', artifact: {
                        path: 'garda-agent-orchestrator/runtime/reviews/T-WALK-code-findings-disposition.json', kind: 'report'
                    } }] } },
            { ...baseline, id: 'corrupt-open-code-review-output', expectedReviews: {}, expectedModes: [],
                injection: { seed: 1785881697, baseline: baseline.id, step: 19, gate: 'record-review-result',
                    disturbances: [{ kind: 'corrupt-artifact', artifact: {
                        path: 'garda-agent-orchestrator/runtime/tmp/reviews/T-WALK/code/review-output-aaaaaaaaaaaaaaaa.md', kind: 'report'
                    } }] } }
        ];
        const template = await createWalkTemplate(path.resolve('.'));
        try {
            for (const variant of variants) {
                const results = await walkTaskFamily(template, baseline, [variant]);
                await t.test(variant.id, () => {
                    const result = results.find(entry => entry.scenarioId === variant.id);
                    assert.ok(result);
                    assert.equal(result.outcome, 'done', result.detail);
                    const kept = variant.id.startsWith('kept-');
                    assert.deepEqual(result.reviewsByLane, kept ? { code: 2, test: 1 } : { code: 1, test: 1 });
                    assert.deepEqual(compareWalk(variant, result).map(finding => finding.id + ': ' + finding.summary), []);
                    if (kept) {
                        assert.ok(result.steps.some(step => step.gate === 'restart-review-cycle'
                            && step.command?.includes('--review-evidence-only')));
                        assert.equal(result.steps.filter(step => step.gate === 'completion-gate').length, 1);
                    } else {
                        assert.ok(result.events.some(event => event.type === 'REVIEW_OUTPUT_CORRECTION_REQUIRED'));
                        assert.ok(result.events.some(event => event.type === 'REVIEW_OUTPUT_CORRECTION_LIVE_CONTINUATION'));
                    }
                });
            }
        } finally {
            removeWalkDirectory(template);
        }
    });
