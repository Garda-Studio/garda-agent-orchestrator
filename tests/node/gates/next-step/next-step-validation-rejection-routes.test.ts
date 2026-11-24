import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveDeclaredValidationDecisionRoute } from '../../../../src/gates/next-step/next-step-validation-routes';
import type { NextStepQualityChecklistReadiness } from '../../../../src/gates/next-step/next-step-quality-checklist-readiness';
import {
    SAFE_EXIT_LABEL,
    applyNextStepSafeExit,
    findNextStepProgressViolation
} from '../../../../src/gates/next-step/next-step-progress-invariant';
import { resolveGroupedFollowUpAuditBlockedRoute } from '../../../../src/gates/next-step/next-step-closeout-routing';
import type { NextStepDecisionRoutePayload } from '../../../../src/gates/next-step/next-step-decision-route-groups';

const CLI = 'node garda-agent-orchestrator/bin/garda.js';
const TASK_ID = 'T-9';
const NAVIGATOR = `${CLI} next-step "${TASK_ID}" --repo-root "."`;

function route(readiness: Partial<NextStepQualityChecklistReadiness>): NextStepDecisionRoutePayload {
    const resolved = resolveDeclaredValidationDecisionRoute({ cliPrefix: CLI, taskId: TASK_ID,
        readiness: readiness as NextStepQualityChecklistReadiness });
    assert.ok(resolved, 'a rejection always resolves to a route');
    return resolved;
}

function subject(payload: NextStepDecisionRoutePayload) {
    return { taskId: TASK_ID, navigatorCommand: NAVIGATOR, status: payload.status, nextGate: payload.nextGate,
        reason: payload.reason, commands: payload.commands, decision: payload.decision ?? null };
}

/** Agent-recoverable: a real progressing command (or the agent's stated work), no operator marker, no reopen preview. */
function assertAgentRecoverable(payload: NextStepDecisionRoutePayload): void {
    assert.equal(payload.decision ?? null, null, payload.reason);
    assert.equal(findNextStepProgressViolation(subject(payload)), null, payload.reason);
    const rendered = applyNextStepSafeExit(subject(payload));
    assert.ok(!rendered.commands.some(entry => entry.label === SAFE_EXIT_LABEL), 'no preview where the agent can progress');
    assert.doesNotMatch(rendered.reason, /No agent command can progress this state/u);
}

/** Operator-only: the marker, a reason naming the decision, and the read-only preview as the only stated command. */
function assertOperatorDecision(payload: NextStepDecisionRoutePayload, decision: RegExp): void {
    assert.equal(payload.decision, 'operator', payload.reason);
    assert.deepEqual(payload.commands, []);
    assert.match(payload.reason, decision);
    assert.equal(findNextStepProgressViolation(subject(payload)), null, payload.reason);
    assert.deepEqual(applyNextStepSafeExit(subject(payload)).commands.map(entry => entry.label), [SAFE_EXIT_LABEL]);
}

test('a rejected admitted recipe carries the fresh-run command for that recipe, as an agent step', () => {
    for (const rejection of ['Recipe neutral retained CANCELLED.', 'Recipe neutral retained FAILED.',
        'Recipe neutral evidence rejected: Error: Foreign validation quality snapshot']) {
        const payload = route({ validationRejection: rejection, validationRejectionFacts: { source: 'phases',
            executionKind: 'declared', structural: 'BOUND', rejectedRecipeIds: ['neutral'] } });
        assert.equal(payload.nextGate, 'project-validation-evidence');
        assert.deepEqual(payload.commands.map(entry => entry.command),
            [`${CLI} gate run-intermediate-command --task-id "T-9" --recipe-id "neutral" --repo-root "."`]);
        assert.match(payload.reason, /record a genuine fresh run of the admitted recipe/u);
        assertAgentRecoverable(payload);
    }
    const several = route({ validationRejection: 'Recipe a retained FAILED. Recipe b retained FAILED.',
        validationRejectionFacts: { source: 'phases', executionKind: 'declared', structural: 'BOUND', rejectedRecipeIds: ['a', 'b'] } });
    assert.deepEqual(several.commands.map(entry => /--recipe-id "(\w+)"/u.exec(entry.command)?.[1]), ['a', 'b']);
});

test('a rejected native check routes to the focused run the agent declares', () => {
    const payload = route({ validationRejection: 'Foreign or stale execution facts.', validationRejectionFacts: {
        source: 'phases', executionKind: 'task-command', structural: 'BOUND', rejectedRecipeIds: [] } });
    assert.equal(payload.nextGate, 'run-intermediate-command');
    assert.match(payload.reason, /gate run-intermediate-command --task-id "T-9" --command-source targeted-test/u);
    assertAgentRecoverable(payload);
});

test('an invalid trust-boundary matrix routes to the checklist correction and names the answers file', () => {
    const payload = route({ validationRejection: 'Matrix-selected case tests/app.test.ts#status has no declared validation target.',
        answersTemplatePath: 'garda-agent-orchestrator/runtime/tmp/T-9-quality-checklist-answers.json',
        validationRejectionFacts: { source: 'phases', executionKind: 'declared', structural: 'INVALID', rejectedRecipeIds: [] } });
    assert.equal(payload.nextGate, 'quality-checklist');
    assert.match(payload.reason, /answer in "garda-agent-orchestrator\/runtime\/tmp\/T-9-quality-checklist-answers\.json"/u);
    assert.match(payload.reason, /resubmit it through quality-checklist/u);
    assertAgentRecoverable(payload);
});

test('contract conflicts, authority and approval changes, and uninspectable evidence are marked operator decisions', () => {
    assertOperatorDecision(route({ validationRejection: 'Error: Declared validation requires capable mandatory code or test review lanes. '
        + 'Task/validation contract conflict: the frozen task policy selects no mandatory code/test lane.',
    validationRejectionFacts: { source: 'review-lanes' } }), /operator decides the task scope, review lanes or validation contract/u);
    assertOperatorDecision(route({ validationRejection: 'Error: Project validation authority changed',
        validationRejectionFacts: { source: 'authority' } }), /operator must confirm or re-approve the project validation contract/u);
    // An approval change found while reading recipe evidence is not fixed by a fresh run.
    assertOperatorDecision(route({ validationRejection: 'Recipe neutral evidence rejected: Error: Approved dependency changed: driver.cjs',
        validationRejectionFacts: { source: 'phases', executionKind: 'declared', structural: 'BOUND', rejectedRecipeIds: ['neutral'] } }),
    /workflow set --project-validation-contract/u);
    assertOperatorDecision(route({ validationRejection: 'Error: Validation quality preflight changed',
        validationRejectionFacts: { source: 'inspection' } }), /Ask the operator to repair the reported evidence/u);
    // A rejection without structural facts is never guessed into an agent run.
    assertOperatorDecision(route({ validationRejection: 'Foreign or stale execution facts.' }), /Ask the operator/u);
});

test('current phases without a pending execution retry the rejected recipe instead of stopping', () => {
    const payload = route({ ready: true, evidenceStatus: 'current', validationPhases: {
        execution: 'REJECTED', structural: 'BOUND',
        executions: [{ recipe_id: 'neutral', snapshot_sha256: 'a', execution: 'REJECTED', attempt_id: 'x', result_status: null, result_sha256: null }]
    } as never });
    assert.match(payload.commands[0].command, /--recipe-id "neutral"/u);
    assertAgentRecoverable(payload);
});

test('the blocked grouped follow-up audit is a marked operator decision with a stated decision', () => {
    const payload = resolveGroupedFollowUpAuditBlockedRoute('Review integrity blocked final closeout: lost binding.');
    assert.equal(payload.nextGate, 'task-audit-summary');
    assertOperatorDecision(payload as NextStepDecisionRoutePayload, /Ask the operator to decide how the reported closeout evidence is repaired/u);
    assert.match(resolveGroupedFollowUpAuditBlockedRoute(null).reason, /^Final audit is blocked\./u);
});
