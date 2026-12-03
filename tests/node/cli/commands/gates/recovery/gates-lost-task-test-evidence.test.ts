import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { compareWalk, createWalkTemplate, walkTask, type WalkScenario } from '../../../../synthetic/engine/navigator-walk';
import { restoreRetainedFullSuitePass } from '../../../../../../src/cli/commands/gate-flows/full-suite/full-suite-validation-lifecycle';
import { validationDigest } from '../../../../../../src/core/project-validation-identity';
import { fullSuiteArtifactSnapshotPath } from '../../../../../../src/gates/full-suite/full-suite-report-evidence';
import type { FullSuiteValidationResult } from '../../../../../../src/gates/full-suite/full-suite-validation-types';
import { loadTaskFullSuiteConfig } from '../../../../../../src/gates/full-suite/task-full-suite-config';
import { removeWalkDirectory } from '../../../../synthetic/engine/walk-checkpoint';
import { STACK_MANIFESTS } from '../../../../synthetic/engine/walk-stack-fixtures';
import { stackCompactReviewScenario } from '../../../../synthetic/engine/walk-stack-review-scenarios';

test('lost task-test results preserve passed reviews through closeout', async t => {
    const stack = STACK_MANIFESTS.find(entry => entry.id === 'node')!;
    const template = await createWalkTemplate(path.resolve('.'), stackCompactReviewScenario(stack, 'lost-evidence').fixture);
    try {
        for (const retained of [false, true]) await t.test(retained ? 'missing with authenticated copy' : 'missing without copy', async t => {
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
                    const previous = JSON.parse(bytes.toString('utf8')) as FullSuiteValidationResult;
                    const taskId = 'T-WALK';
                    assert.ok(previous.cycle_binding);
                    const options = { repoRoot: root, taskId, cycleBinding: previous.cycle_binding };

                    for (const [label, occupied] of [
                        ['newer', JSON.stringify({ ...previous, status: 'FAILED' })],
                        ['foreign', JSON.stringify({ ...previous, cycle_binding: { ...previous.cycle_binding, task_id: 'T-OTHER' } })],
                        ['corrupt', '{invalid JSON']
                    ]) {
                        fs.writeFileSync(artifact, occupied);
                        assert.ok(restoreRetainedFullSuitePass(options) === null, label);
                        assert.equal(fs.readFileSync(artifact, 'utf8'), occupied, label);
                        fs.unlinkSync(artifact);
                    }

                    const { selection } = loadTaskFullSuiteConfig(root, taskId);
                    assert.equal(selection.status, 'current');
                    assert.ok(selection.targets.length);
                    const target = path.join(root, selection.targets[0]);
                    const targetBytes = fs.readFileSync(target);
                    try {
                        fs.appendFileSync(target, '\n// source changed after validation\n');
                        assert.equal(restoreRetainedFullSuitePass(options), null);
                        assert.equal(fs.existsSync(artifact), false);
                    } finally {
                        fs.writeFileSync(target, targetBytes);
                    }

                    const filesystem = require('node:fs') as typeof fs;
                    const link = filesystem.linkSync;
                    const race = t.mock.method(filesystem, 'linkSync', (source: fs.PathLike, destination: fs.PathLike) => {
                        if (destination === artifact) fs.writeFileSync(artifact, 'concurrent result');
                        link(source, destination);
                    });
                    try {
                        assert.equal(restoreRetainedFullSuitePass(options), null);
                        assert.equal(race.mock.callCount(), 1);
                        assert.equal(fs.readFileSync(artifact, 'utf8'), 'concurrent result');
                        fs.unlinkSync(artifact);
                    } finally {
                        race.mock.restore();
                    }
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
