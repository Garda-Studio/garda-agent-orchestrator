import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { compareWalk, createWalkTemplate, walkTask, type WalkScenario } from '../../../../synthetic/engine/navigator-walk';
import { validationDigest } from '../../../../../../src/core/project-validation-identity';
import { fullSuiteArtifactSnapshotPath } from '../../../../../../src/gates/full-suite/full-suite-report-evidence';
import { removeWalkDirectory } from '../../../../synthetic/engine/walk-checkpoint';
import { STACK_MANIFESTS } from '../../../../synthetic/engine/walk-stack-fixtures';
import { stackCompactReviewScenario } from '../../../../synthetic/engine/walk-stack-review-scenarios';

test('lost task-test results preserve passed reviews through closeout', async t => {
    const stack = STACK_MANIFESTS.find(entry => entry.id === 'node')!;
    const template = await createWalkTemplate(path.resolve('.'), stackCompactReviewScenario(stack, 'lost-evidence').fixture);
    try {
        for (const retained of [false, true]) await t.test(retained ? 'corrupt with authenticated copy' : 'missing without copy', async () => {
            const base = stackCompactReviewScenario(stack, 'lost-evidence');
            const suite = 'garda-agent-orchestrator/runtime/reviews/T-WALK-full-suite-validation.json';
            const scenario: WalkScenario = { ...base, prepare: async (root, steps, run) => {
                const artifact = path.join(root, suite);
                const bytes = retained && fs.existsSync(artifact) ? fs.readFileSync(artifact) : null;
                await base.prepare?.(root, steps, run);
                if (bytes && !fs.existsSync(artifact)) {
                    const copy = fullSuiteArtifactSnapshotPath(artifact, validationDigest(bytes));
                    fs.mkdirSync(path.dirname(copy), { recursive: true });
                    fs.writeFileSync(copy, bytes);
                    fs.writeFileSync(artifact, '{invalid JSON');
                }
            } };
            const result = await walkTask(template, scenario);
            assert.equal(result.outcome, 'done', result.detail);
            assert.deepEqual(compareWalk(scenario, result).map(finding => finding.id + ': ' + finding.summary), []);
            assert.equal(result.events.filter(event => event.type === 'FULL_SUITE_VALIDATION_PASSED').length, retained ? 1 : 2);
        });
    } finally {
        removeWalkDirectory(template);
    }
});
