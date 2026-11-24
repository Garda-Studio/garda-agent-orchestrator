import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { WalkScenario, WalkStep } from './navigator-walk';
import { runOperatorApprovedCommand } from './walk-operator-approval';

const WORKFLOW_CONFIGS = ['garda-agent-orchestrator/live/config/workflow-config.json', 'garda-agent-orchestrator/template/config/workflow-config.json'];
/** A manifest-covered installed rule file outside the workflow-config files and the loaded rule pack: the control-plane variant. */
const CONTROL_PLANE_FILES = ['garda-agent-orchestrator/live/docs/agent-rules/70-security.md'];

export const OP056_FIELD_CASE_IDS = ['field-onlinesample-op056-config-drift-resolved', 'field-onlinesample-op056-retry-while-drifted-resolved',
    'field-onlinesample-op056-control-plane-retry-while-drifted-resolved'] as const;

interface DriftVariant {
    files: readonly string[];
    /** The failed step names the drifted files. */
    output: RegExp;
    /** The rollback keeps the original modification times (Explorer copy, robocopy, `cp -p`). */
    keepTimes: boolean;
}

/** Runs the printed gate during a simulated Garda update of the protected files, then the operator's rollback. */
async function runDuringProtectedUpdate(root: string, step: WalkStep, attempts: number, variant: DriftVariant): Promise<void> {
    const originals = variant.files.map(file => {
        const absolute = path.join(root, file);
        const bytes = fs.readFileSync(absolute);
        const stat = fs.statSync(absolute);
        // The newer build rewrites the files; their content is irrelevant to the task.
        fs.writeFileSync(absolute, bytes.toString('utf8').trimEnd() + '\n\n');
        return { absolute, bytes, atime: stat.atime, mtime: stat.mtime };
    });
    // Each attempt fails while the files are still drifted; the agent may retry before anyone rolls back.
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
        try {
            await runOperatorApprovedCommand(step, []);
        } catch (error) {
            // A native gate may refuse by throwing; the walk records it as a failed step.
            step.exitCode = 1; step.threw = true;
            step.output = error instanceof Error ? error.message : String(error);
        }
        assert.notEqual(step.exitCode, 0, 'The drifted protected files must fail attempt ' + attempt + ': ' + step.output);
        assert.match(step.output, variant.output, step.output);
    }
    // The operator rolls the update back: the files regain the bytes the task-mode baseline and manifest pinned.
    for (const original of originals) {
        fs.writeFileSync(original.absolute, original.bytes);
        if (variant.keepTimes) fs.utimesSync(original.absolute, original.atime, original.mtime);
    }
}

/**
 * OP-056 (OnlineSample T-014-1-2, 2026-11-23), dead-end class (a): a Garda update changed both workflow-config files
 * under the active task, so the preflight classification failed with a protected workflow-config signal; the operator
 * rolled the update back. The latest PREFLIGHT_FAILED event must no longer pin the navigator to the self-guard
 * maintenance route (doctor only): next-step re-checks the cause against the current files and offers the failed
 * step again, and that retry progresses to DONE. The field's drift hit the classification inside a coherent restart; in the
 * walk the same drift fails task-mode re-entry first and leaves no PREFLIGHT_FAILED latch, so the first classification is used.
 * `retry-while-drifted`: the agent retried the classification before the rollback, so the failure repeats while the cause
 * is still present; the rollback is a new resolution and must be re-offered once (a retry failing after it must not be).
 * `control-plane-retry-while-drifted`: the same with a manifest-covered installed rule file instead of the workflow-config
 * files, rolled back with its original modification time kept: the resolution is seen by content, not by time.
 */
export function workflowConfigDriftResolvedScenario(id: typeof OP056_FIELD_CASE_IDS[number]): WalkScenario {
    const failingGate = 'classify-change';
    const attempts = id === OP056_FIELD_CASE_IDS[0] ? 1 : 2;
    const variant: DriftVariant = id === OP056_FIELD_CASE_IDS[2]
        ? { files: CONTROL_PLANE_FILES, output: /70-security\.md/u, keepTimes: true }
        : { files: WORKFLOW_CONFIGS, output: /workflow-config\.json/u, keepTimes: false };
    let drifted = false, retryOffered = false, failedIndex = -1;
    return {
        id,
        edits: [{ path: 'src/app.ts', append: '// Product change.\n' }, { path: 'tests/app.test.ts', append: '// Task regression.\n' }],
        expectedReviews: { code: 1, test: 1 }, expectedModes: ['code:FULL', 'test:FULL'], enforceReviewExpectations: true,
        expectedFailingGates: [failingGate],
        disturbanceReason: 'OP-056: a Garda update changes the pinned ' + (variant.files === WORKFLOW_CONFIGS ? 'workflow-config' : 'control-plane')
            + ' files during ' + failingGate + '; the operator rolls it back.',
        configure: () => { drifted = false; retryOffered = false; failedIndex = -1; },
        execute: async (root, step) => {
            if (drifted || step.gate !== failingGate) return false;
            drifted = true;
            failedIndex = step.index;
            await runDuringProtectedUpdate(root, step, attempts, variant);
            return true;
        },
        inspectNavigation: (result, steps) => {
            // The navigation right after the failed step, before anything else ran.
            if (!drifted || retryOffered || steps.at(-1)?.index !== failedIndex) return;
            retryOffered = true;
            const command = result.commands[0]?.command ?? '';
            assert.notEqual(result.next_gate, 'operator-maintenance', 'A resolved cause must not stay on maintenance: ' + result.reason);
            assert.ok(command.includes(' gate ' + failingGate + ' '), 'The resolved failure offers the failed step again: ' + command);
        },
        inspectResult: (_root, result) => {
            assert.equal(result.outcome, 'done', result.detail);
            assert.ok(retryOffered, 'The navigation after the rollback was observed');
            const retried = result.steps.find(step => step.index > failedIndex && step.gate === failingGate);
            assert.equal(retried?.exitCode, 0, 'The offered retry is accepted by its handler: ' + (retried?.output ?? ''));
            assert.ok(!result.steps.some(step => / doctor /u.test(step.command ?? '')), 'No maintenance-only route is taken');
            assert.equal(result.events.filter(event => event.type === 'PREFLIGHT_FAILED').length, attempts, 'Only the drifted attempts failed');
        }
    };
}
