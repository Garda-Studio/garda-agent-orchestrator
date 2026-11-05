import test from 'node:test';
import assert from 'node:assert/strict';

import {
    resolveNextStepStartupRoute,
    type NextStepStartupRouteOptions
} from '../../../../src/gates/next-step/next-step-startup-routing';

function baseOptions(overrides?: Partial<NextStepStartupRouteOptions>): NextStepStartupRouteOptions {
    return {
        enterTaskModePassed: true,
        defaultExecutionProvider: 'Codex',
        enterTaskModeCommand: 'node bin/garda.js gate enter-task-mode --task-id "T-1"',
        startupCycleReadiness: {
            ready: true,
            nextGate: 'none',
            title: 'ready',
            reason: 'ready'
        },
        loadRulePackPassed: true,
        rulePackStage: 'TASK_ENTRY',
        preflightExists: false,
        taskEntryRulePackCommand: 'node bin/garda.js gate load-rule-pack --task-id "T-1"',
        handshakeDiagnosticsPassed: true,
        handshakeDiagnosticsCommand: 'node bin/garda.js gate handshake-diagnostics --task-id "T-1"',
        shellSmokePreflightPassed: true,
        shellSmokePreflightCommand: 'node bin/garda.js gate shell-smoke-preflight --task-id "T-1"',
        ...overrides
    };
}

test('resolveNextStepStartupRoute routes missing task mode before startup diagnostics', () => {
    const route = resolveNextStepStartupRoute(baseOptions({
        enterTaskModePassed: false,
        startupCycleReadiness: {
            ready: false,
            nextGate: 'load-rule-pack',
            title: 'Load rules',
            reason: 'rules missing'
        }
    }));

    assert.ok(route);
    assert.equal(route.status, 'BLOCKED');
    assert.equal(route.nextGate, 'enter-task-mode');
    assert.equal(route.commands[0].label, 'Enter task mode');
    assert.equal(route.commands[0].command, 'node bin/garda.js gate enter-task-mode --task-id "T-1"');
});

test('resolveNextStepStartupRoute delegates current startup cycle gate commands', () => {
    const route = resolveNextStepStartupRoute(baseOptions({
        startupCycleReadiness: {
            ready: false,
            nextGate: 'handshake-diagnostics',
            title: 'Run handshake diagnostics for the current task-mode cycle.',
            reason: 'handshake missing'
        }
    }));

    assert.ok(route);
    assert.equal(route.nextGate, 'handshake-diagnostics');
    assert.equal(route.title, 'Run handshake diagnostics for the current task-mode cycle.');
    assert.equal(route.reason, 'handshake missing');
    assert.equal(route.commands[0].label, 'Run handshake diagnostics');
    assert.equal(route.commands[0].command, 'node bin/garda.js gate handshake-diagnostics --task-id "T-1"');
});

test('resolveNextStepStartupRoute preserves legacy task-entry fallbacks after startup readiness', () => {
    const route = resolveNextStepStartupRoute(baseOptions({
        loadRulePackPassed: false
    }));

    assert.ok(route);
    assert.equal(route.nextGate, 'load-rule-pack');
    assert.equal(route.title, 'Record TASK_ENTRY rule files.');
    assert.equal(route.reason, 'Task execution must record the loaded core workflow rule pack before preflight.');
    assert.equal(route.commands[0].label, 'Load TASK_ENTRY rules');
});

test('resolveNextStepStartupRoute asks the operator about a changed review policy instead of reloading rules', () => {
    const refusal = 'Task profile policy inputs changed after preflight (review lane policy). '
        + 'The task keeps the review policy frozen at task-mode entry.';
    // The failed POST_PREFLIGHT load also leaves the rule-pack gate unpassed.
    const refused = { loadRulePackPassed: false, rulePackStage: 'POST_PREFLIGHT', preflightExists: true };
    const command = 'node bin/garda.js gate enter-task-mode --task-id "T-1" --adopt-changed-review-policy "<digest>" '
        + '--operator-confirmed yes --operator-confirmed-at-utc "<ISO-8601 timestamp>" --repo-root "."';
    const route = resolveNextStepStartupRoute(baseOptions({
        ...refused,
        profilePolicyAdoption: { reason: refusal, laneChanges: ['code: true -> "auto"'], unadoptableChanges: [], command }
    }));

    assert.ok(route);
    assert.equal(route.nextGate, 'enter-task-mode');
    assert.ok(route.reason.startsWith(refusal));
    assert.match(route.reason, /Review lanes would change: code: true -> "auto"\. [\s\S]*Revert the change[\s\S]*digest/u);
    assert.equal(route.commands[0].command, command);

    // A change beyond review lanes offers no adoption command: revert it or reset the task.
    const unadoptable = resolveNextStepStartupRoute(baseOptions({
        ...refused,
        profilePolicyAdoption: { reason: refusal, laneChanges: [], unadoptableChanges: ['finding_policy', 'review_finding_policy'], command }
    }));
    assert.equal(unadoptable?.nextGate, 'enter-task-mode');
    assert.match(unadoptable?.reason ?? '', /also alters finding_policy, review_finding_policy[\s\S]*reset the task/u);
    assert.deepEqual(unadoptable?.commands, []);

    // Without a current drift (for example after a revert) the ordinary rule reload resumes.
    assert.equal(resolveNextStepStartupRoute(baseOptions({ ...refused, profilePolicyAdoption: null }))?.nextGate, 'load-rule-pack');
});

test('startup finishes an authenticated pending review before policy adoption, but never before task-mode recovery', () => {
    const pending = { status: 'BLOCKED' as const, nextGate: 'complete-reviewer-launch', title: 'Finish review',
        reason: 'Frozen context is current', commands: [{ label: 'Finish review', command: 'complete' }] };
    const adoption = { reason: 'policy changed', laneChanges: ['code: true -> auto'], unadoptableChanges: [], command: 'adopt' };
    assert.deepEqual(resolveNextStepStartupRoute(baseOptions({ profilePolicyAdoption: adoption,
        pendingPolicyReview: () => pending })), pending);
    assert.equal(resolveNextStepStartupRoute(baseOptions({ profilePolicyAdoption: adoption,
        pendingPolicyReview: () => null }))?.nextGate, 'enter-task-mode');
    assert.equal(resolveNextStepStartupRoute(baseOptions({ enterTaskModePassed: false,
        profilePolicyAdoption: adoption, pendingPolicyReview: () => pending }))?.nextGate, 'enter-task-mode');
    assert.equal(resolveNextStepStartupRoute(baseOptions({ unapprovedActiveTaskOwners: ['T-2'],
        profilePolicyAdoption: adoption, pendingPolicyReview: () => pending }))?.nextGate, 'enter-task-mode');
});

test('resolveNextStepStartupRoute returns null after startup gates are satisfied', () => {
    assert.equal(resolveNextStepStartupRoute(baseOptions()), null);
});
