import test from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { compareWalk, createWalkTemplate, walkTaskFamily, type WalkScenario, type WalkResult } from '../../../../synthetic/engine/navigator-walk';
import { WALK_SCENARIOS } from '../../../../synthetic/engine/walk-scenarios';
import { removeWalkDirectory } from '../../../../synthetic/engine/walk-checkpoint';
import type { SweepDisturbance } from '../../../../synthetic/engine/walk-sweep';

const snapshotDigest = 'a'.repeat(64); // resolveSweepArtifact binds the actual fresh snapshot of the restored checkpoint.
const cases = [
    { group: 'handoff-prepared', step: 17, gate: 'record-reviewer-delegation-started', file: 'code-role-prompt.md' },
    { group: 'handoff-started', step: 18, gate: 'complete-reviewer-launch', file: 'code-prompt-template.md' },
    { group: 'handoff-finished', step: 19, gate: 'record-review-result', file: 'code-review-context.md' },
    { group: 'rebuilt-context', step: 18, gate: 'complete-reviewer-launch', file: 'code-review-context.json' },
    { group: 'prepared-context', step: 17, gate: 'record-reviewer-delegation-started', file: 'code-review-context.json' },
    { group: 'finished-context', step: 19, gate: 'record-review-result', file: 'code-review-context.json' },
    { group: 'recompiled-task-evidence', step: 19, gate: 'record-review-result', file: 'compile-gate.json' },
    { group: 'lost-launch-control', step: 17, gate: 'record-reviewer-delegation-started', file: 'code-reviewer-launch.json',
        inputPath: 'garda-agent-orchestrator/runtime/tmp/reviews/T-WALK/code/reviewer-launch.json', operatorControl: true },
    { group: 'lost-launch-input', step: 17, gate: 'record-reviewer-delegation-started', file: 'code-reviewer-launch-input.json',
        inputPath: 'garda-agent-orchestrator/runtime/tmp/reviews/T-WALK/code/reviewer-launch-input.json' },
    { group: 'recorded-report', step: 20, gate: 'build-review-context', file: 'code.md', repeat: 'code' },
    { group: 'recorded-receipt', step: 20, gate: 'build-review-context', file: 'code-receipt.json', repeat: 'code' },
    { group: 'recorded-validation', step: 20, gate: 'build-review-context', file: 'code-findings-validation.json', repeat: 'code' },
    { group: 'immutable-report', step: 26, gate: 'required-reviews-check', file: `test-artifact-${snapshotDigest}.md`, operator: true },
    { group: 'immutable-receipt', step: 26, gate: 'required-reviews-check', file: `test-receipt-${snapshotDigest}.json`, operator: true },
    { group: 'immutable-validation', step: 26, gate: 'required-reviews-check', file: `test-findings-validation-${snapshotDigest}.json`, operator: true },
    { group: 'upstream-build', step: 20, gate: 'build-review-context', file: 'code-review-context.md' },
    { group: 'upstream-launch', step: 22, gate: 'prepare-reviewer-launch', file: 'code-review-context.md' },
    { group: 'disposition', step: 26, gate: 'required-reviews-check', file: 'test-findings-disposition.json', repeat: 'test' },
    { group: 'disposition-snapshot', step: 26, gate: 'required-reviews-check', file: `test-findings-disposition-${snapshotDigest}.json`, repeat: 'test' }
];

for (const kind of ['delete-artifact', 'corrupt-artifact'] as const) {
    test(`${kind}: real review gates recover each evidence group without loops or unrelated reviewers`,
        { timeout: 7_200_000, concurrency: false }, async t => {
            const baseline = WALK_SCENARIOS.find(entry => entry.id === 'clean-pass');
            assert.ok(baseline);
            const variants: WalkScenario[] = cases.map(entry => ({
                ...baseline, id: `review-recovery-${kind}-${entry.group}`, expectedReviews: {}, expectedModes: [],
                injection: { seed: 0, baseline: baseline.id, step: entry.step, gate: entry.gate,
                    disturbances: [{ kind, artifact: { path: entry.inputPath || 'garda-agent-orchestrator/runtime/reviews/T-WALK-' + entry.file,
                        kind: 'report' } } satisfies SweepDisturbance] }
            }));
            const template = await createWalkTemplate(path.resolve('.'));
            try {
                const results: WalkResult[] = [];
                for (const step of new Set(cases.map(entry => entry.step))) {
                    results.push(...await walkTaskFamily(template, baseline, variants.filter(variant => variant.injection?.step === step)));
                }
                for (const [index, entry] of cases.entries()) {
                    await t.test(entry.group, () => {
                        const variant = variants[index];
                        const result = results.find(result => result.scenarioId === variant.id);
                        assert.ok(result, variant.id);
                        assert.equal(result.outcome, entry.operator || entry.operatorControl ? 'blocked' : 'done', variant.id + ': ' + result.detail.slice(0, 1200));
                        assert.deepEqual(result.reviewsByLane, entry.operatorControl ? {} : { code: entry.repeat === 'code' ? 2 : 1, test: entry.repeat === 'test' ? 2 : 1 }, variant.id);
                        assert.deepEqual(compareWalk(variant, result).map(finding => finding.id + ': ' + finding.summary), [], variant.id);
                        if (entry.operator) {
                            const last = result.steps.at(-1)!;
                            assert.equal(last.gate, 'review-cycle-attempt-guard');
                            assert.match(last.reason, /timeline_integrity=1>0.*Ask the operator.*exact authenticated bytes.*task-reset/u);
                            assert.equal(last.command, null);
                        }
                        if (entry.operatorControl) assert.match(result.detail, /Ask the operator.*task-reset/u);
                        const restarts = result.steps.filter(step => step.gate === 'restart-review-cycle');
                        if (['rebuilt-context', 'prepared-context', 'finished-context'].includes(entry.group)) {
                            assert.equal(restarts.length, 0, variant.id + ': the authenticated context copy keeps the review attempt');
                        } else if (entry.group === 'lost-launch-input' || entry.repeat) {
                            assert.ok(restarts.length, variant.id);
                            assert.ok(restarts.every(step => step.command?.includes('--review-evidence-only')), variant.id);
                        }
                    });
                }
            } finally { removeWalkDirectory(template); }
        });
}

test('reset applies the whole recreated artifact batch before an honest startup-evidence handoff',
    { timeout: 7_200_000 }, async () => {
        const baseline = WALK_SCENARIOS.find(entry => entry.id === 'clean-pass');
        assert.ok(baseline);
        const variant: WalkScenario = { ...baseline, id: 'review-recovery-reset-artifact-batch', expectedReviews: {}, expectedModes: [],
            injection: { seed: 1785881697, baseline: baseline.id, step: 9, gate: 'load-rule-pack', disturbances: [
                { kind: 'corrupt-artifact', artifact: { path: 'garda-agent-orchestrator/runtime/reviews/T-WALK-preflight.json', kind: 'preflight' } },
                { kind: 'corrupt-artifact', artifact: { path: 'garda-agent-orchestrator/runtime/reviews/T-WALK-handshake.json', kind: 'report' } },
                { kind: 'stale-artifact', artifact: { path: 'garda-agent-orchestrator/runtime/reviews/T-WALK-task-mode.json', kind: 'report' } },
                { kind: 'reset-task' }
            ] } };
        const template = await createWalkTemplate(path.resolve('.'));
        try {
            const results = await walkTaskFamily(template, baseline, [variant]);
            const result = results.find(result => result.scenarioId === variant.id);
            assert.ok(result);
            assert.equal(result.sweep?.applied.length, 4);
            assert.deepEqual(compareWalk(variant, result).map(finding => finding.id + ': ' + finding.summary), []);
        } finally { removeWalkDirectory(template); }
    });

test('upstream prompt loss without an exact recovery copy repeats only that review',
    { timeout: 7_200_000 }, async t => {
        const baseline = WALK_SCENARIOS.find(entry => entry.id === 'clean-pass');
        assert.ok(baseline);
        const removed = new Set<string>();
        const variants: WalkScenario[] = (['delete-artifact', 'corrupt-artifact'] as const).map(kind => ({
            ...baseline, id: 'review-recovery-uncached-upstream-' + kind, expectedReviews: {}, expectedModes: [],
            injection: { seed: 1785881697, baseline: baseline.id, step: 20, gate: 'build-review-context',
                disturbances: [{ kind, artifact: { path: 'garda-agent-orchestrator/runtime/reviews/T-WALK-code-review-context.md', kind: 'context' } }] },
            prepare: async (repoRoot, steps, run) => {
                await baseline.prepare?.(repoRoot, steps, run);
                if (steps.length !== 20 || removed.has(kind)) return;
                const context = JSON.parse(fs.readFileSync(path.join(repoRoot,
                    'garda-agent-orchestrator/runtime/reviews/T-WALK-code-review-context.json'), 'utf8'));
                const digest = String(context.rule_context.artifact_sha256);
                assert.match(digest, /^[0-9a-f]{64}$/u);
                const cache = path.join(repoRoot, 'garda-agent-orchestrator/runtime/tmp/.reviewer-input-cache', digest);
                assert.ok(fs.existsSync(cache), 'the original native prepare kept the exact bytes');
                fs.unlinkSync(cache); // Model a task prepared before these disposable copies existed.
                removed.add(kind);
            }
        }));
        const template = await createWalkTemplate(path.resolve('.'));
        try {
            const results = await walkTaskFamily(template, baseline, variants);
            for (const variant of variants) await t.test(variant.id, () => {
                const result = results.find(result => result.scenarioId === variant.id);
                assert.ok(result);
                assert.equal(removed.size, 2);
                assert.equal(result.outcome, 'done', result.detail);
                assert.deepEqual(result.reviewsByLane, { code: 2, test: 1 });
                assert.ok(result.events.some(event => event.type === 'REVIEWER_HANDOFF_INPUTS_REJECTED'
                    && event.details?.upstream_review_type === 'code'));
                assert.ok(result.steps.some(step => step.gate === 'restart-review-cycle'
                    && step.command?.includes('--review-evidence-only')));
                assert.deepEqual(compareWalk(variant, result).map(finding => finding.id + ': ' + finding.summary), []);
            });
        } finally { removeWalkDirectory(template); }
    });
