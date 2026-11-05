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
    const route = resolveNextStepStartupRoute(baseOptions({
        // The failed POST_PREFLIGHT load also leaves the rule-pack gate unpassed.
        loadRulePackPassed: false,
        rulePackStage: 'POST_PREFLIGHT',
        preflightExists: true,
        profilePolicyReentryReason: refusal
    }));

    assert.ok(route);
    assert.equal(route.nextGate, 'enter-task-mode');
    assert.ok(route.reason.startsWith(refusal));
    assert.match(route.reason, /Revert the change[\s\S]*ask the operator/u);
    assert.equal(route.commands[0].command, 'node bin/garda.js gate enter-task-mode --task-id "T-1" '
        + '--adopt-changed-review-policy --operator-confirmed yes --operator-confirmed-at-utc "<ISO-8601 timestamp>"');

    // A command that already carries the operator confirmation (for example for unfinished tasks) gets only the flag.
    const confirmed = 'node bin/garda.js gate enter-task-mode --task-id "T-1" --operator-confirmed yes '
        + '--operator-confirmed-at-utc "<ISO-8601 timestamp>" --repo-root "."';
    const confirmedRoute = resolveNextStepStartupRoute(baseOptions({
        enterTaskModeCommand: confirmed, loadRulePackPassed: false, profilePolicyReentryReason: refusal
    }));
    assert.equal(confirmedRoute?.commands[0].command, confirmed + ' --adopt-changed-review-policy');
});

test('resolveNextStepStartupRoute returns null after startup gates are satisfied', () => {
    assert.equal(resolveNextStepStartupRoute(baseOptions()), null);
});
