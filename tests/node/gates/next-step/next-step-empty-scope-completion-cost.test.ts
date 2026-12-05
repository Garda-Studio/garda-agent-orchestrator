import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { withNextStepMeasurement, type NextStepMeasurement } from '../../../../src/core/next-step-measurement';
import { executeNextStepEffects, resolveNextStep } from '../../../../src/gates/next-step';
import { createTempRepo, initializeGitRepo } from '../../cli/commands/gate-test-repo-bootstrap';
import {
    loadTaskEntryRulePack, readTaskTimelineEvents, runEnterTaskMode, runExplicitPreflight,
    runHandshakeForTask, runShellSmokeForTask, seedInitAnswers, seedTaskQueue
} from '../../cli/commands/gate-test-seed-helpers';

test('an unplanned task entry before completion does not merge lifecycle event lists on every next-step', t => {
    const repoRoot = createTempRepo(t);
    const taskId = 'T-990';
    seedTaskQueue(repoRoot, taskId);
    seedInitAnswers(repoRoot);
    initializeGitRepo(repoRoot);
    fs.writeFileSync(path.join(repoRoot, 'src', 'app.ts'), 'const a = 2;\nconst b = 2;\nconsole.log(a + b);\n', 'utf8');
    assert.equal(runEnterTaskMode({ repoRoot, taskId, taskSummary: 'Update app flow' }).exitCode, 0);
    assert.equal(loadTaskEntryRulePack(repoRoot, taskId).exitCode, 0);
    runHandshakeForTask(repoRoot, taskId);
    runShellSmokeForTask(repoRoot, taskId);
    runExplicitPreflight(repoRoot, taskId, 'Update app flow', ['src/app.ts']);
    const types = readTaskTimelineEvents(repoRoot, taskId).map(event => event.event_type);
    assert.ok(types.includes('PREFLIGHT_STARTED') && types.includes('PREFLIGHT_CLASSIFIED'), types.join(','));
    assert.ok(!types.includes('COMPLETION_GATE_PASSED'));

    // Apply the pending checklist effects so the next inspection reaches the workspace snapshot.
    const pending = resolveNextStep({ repoRoot, taskId });
    const planSha256 = /--effect-plan-sha256 "([0-9a-f]{64})"/.exec(pending.commands.map(entry => entry.command).join(' '))?.[1];
    assert.ok(planSha256, pending.reason);
    executeNextStepEffects({ repoRoot, taskId }, planSha256);
    let measured: NextStepMeasurement | undefined;
    const result = withNextStepMeasurement(() => resolveNextStep({ repoRoot, taskId }), value => { measured = value; });
    assert.notEqual(result.next_gate, 'next-step-effect', result.reason);
    assert.equal(measured!.work.timeline_verify, 1);
    // The completed-entry check reads each type's last event from the shared views instead of
    // visiting PREFLIGHT_STARTED and PREFLIGHT_CLASSIFIED into a merged selection per call.
    assert.equal(measured!.work['visit:verified_timeline_selected_event'] ?? 0, 0);
});
