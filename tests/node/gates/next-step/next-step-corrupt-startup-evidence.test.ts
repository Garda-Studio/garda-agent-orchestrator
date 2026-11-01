import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { compareWalk, createWalkTemplate, walkTask, type WalkScenario } from '../../synthetic/engine/navigator-walk';
import { WALK_SCENARIOS } from '../../synthetic/engine/walk-scenarios';
import { hasHumanRecovery, type SweepDisturbance } from '../../synthetic/engine/walk-sweep';

// Corrupt startup evidence is never regenerated silently. classify-change and compile-gate keep refusing,
// and the refusal names one way out instead of a raw JSON or hash error the agent can only repeat.
test('corrupt startup evidence is refused with a named way out before and after preflight', { timeout: 1_800_000, concurrency: false }, async () => {
    const template = await createWalkTemplate(path.resolve('.'));
    try {
        const clean = WALK_SCENARIOS.find(entry => entry.id === 'clean-pass')!;
        const baseline = await walkTask(template, clean);
        assert.equal(baseline.outcome, 'done', baseline.detail);
        const classify = baseline.steps.find(step => step.gate === 'classify-change')!;
        const compile = baseline.steps.find(step => step.gate === 'compile-gate')!;
        const handshake = classify.reads?.find(read => /handshake/u.test(read.path));
        assert.ok(handshake, 'classify-change must read the handshake artifact: ' + JSON.stringify(classify.reads));
        const cases: Array<{ step: typeof classify; gate: string; expected: RegExp }> = [
            { step: classify, gate: 'classify-change', expected: /Ask the operator to preserve the task evidence and source work, reset the task \(garda gate task-reset\), then enter it again\./u },
            { step: compile, gate: 'compile-gate', expected: /Ask the operator to preserve the task evidence and source work, reset the task \(garda gate task-reset\), then enter it again\./u }
        ];
        for (const entry of cases) {
            const disturbance: SweepDisturbance = { kind: 'corrupt-artifact', artifact: handshake };
            const scenario: WalkScenario = { ...clean, id: 'corrupt-startup-' + entry.gate, expectedReviews: {}, expectedModes: [],
                injection: { seed: 1, baseline: 'clean-pass', step: entry.step.index, gate: entry.gate, disturbances: [disturbance] } };
            const result = await walkTask(template, scenario);
            const refusal = result.steps.find(step => step.index >= entry.step.index && step.exitCode);
            assert.ok(refusal, entry.gate + ': the corrupt evidence must be refused');
            assert.equal(refusal.gate, entry.gate);
            assert.match(refusal.output, /Handshake diagnostics evidence is invalid JSON/u, entry.gate + ': ' + refusal.output);
            assert.match(refusal.output, entry.expected, entry.gate);
            assert.ok(hasHumanRecovery(refusal.output, entry.gate), entry.gate);
            assert.equal(result.outcome, 'blocked', entry.gate + ': ' + result.detail);
            assert.deepEqual(compareWalk(scenario, result).map(finding => finding.id), [], entry.gate);
        }
    } finally {
        fs.rmSync(template, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
});
