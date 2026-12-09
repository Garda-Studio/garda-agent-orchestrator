import test from 'node:test';
import assert from 'node:assert/strict';

import {
    resolveNextStepCompileGateRoute,
    resolveNextStepPreGuardRoute,
    type NextStepPreGuardRoutingOptions
} from '../../../../src/gates/next-step/next-step-pre-review-routing';

function basePreGuardOptions(overrides?: Partial<NextStepPreGuardRoutingOptions>): NextStepPreGuardRoutingOptions {
    return {
        preflightCycleReadiness: {
            ready: true,
            reason: 'preflight cycle ready'
        },
        preflightCycleRefreshCommand: 'node bin/garda.js gate classify-change --task-id "T-1"',
        protectedControlPlane: {
            touched: false,
            taskModeHasOrchestratorWork: false,
            selfGuardDeny: false,
            selfGuardGuidance: 'operator maintenance required',
            maintenanceInspectionCommand: 'node bin/garda.js doctor --target-root "."',
            orchestratorWorkRestartCommand: 'node bin/garda.js gate enter-task-mode --orchestrator-work'
        },
        workspaceReadiness: {
            ready: true,
            reason: 'workspace ready'
        },
        workspaceRefreshCommand: 'node bin/garda.js gate classify-change --changed-file src/gates/next-step/next-step.ts',
        coherentCycleReadiness: {
            ready: true,
            reason: 'coherent'
        },
        navigatorCommand: 'node bin/garda.js next-step "T-1" --repo-root "."',
        postPreflightRulePack: {
            stage: 'POST_PREFLIGHT',
            ready: true,
            reason: 'post-preflight ready',
            canBind: false,
            loadCommand: 'node bin/garda.js gate load-rule-pack --stage POST_PREFLIGHT',
            bindCommand: 'node bin/garda.js gate bind-rule-pack-to-preflight'
        },
        ...overrides
    };
}

test('resolveNextStepPreGuardRoute prioritizes task-cycle preflight refresh before protected-scope routing', () => {
    const route = resolveNextStepPreGuardRoute(basePreGuardOptions({
        preflightCycleReadiness: {
            ready: false,
            reason: 'preflight is stale for latest task mode'
        },
        protectedControlPlane: {
            ...basePreGuardOptions().protectedControlPlane,
            touched: true
        }
    }));

    assert.ok(route);
    assert.equal(route.nextGate, 'classify-change');
    assert.equal(route.title, 'Refresh preflight for the current task cycle.');
    assert.equal(route.commands[0].label, 'Refresh preflight');
});

test('resolveNextStepPreGuardRoute routes protected control-plane scope through operator maintenance when self-guard denies entry', () => {
    const route = resolveNextStepPreGuardRoute(basePreGuardOptions({
        protectedControlPlane: {
            ...basePreGuardOptions().protectedControlPlane,
            touched: true,
            selfGuardDeny: true
        }
    }));

    assert.ok(route);
    assert.equal(route.nextGate, 'operator-maintenance');
    assert.equal(route.commands[0].label, 'Inspect Garda installation');
    assert.match(route.reason, /protected Garda control-plane files/);
});

test('resolveNextStepPreGuardRoute blocks frozen deferred findings before ordinary workspace refresh', () => {
    const route = resolveNextStepPreGuardRoute(basePreGuardOptions({
        postReviewSourceMutationGuard: {
            blocked: true,
            reason: 'accepted create_follow_up evidence freezes parent source remediation'
        },
        workspaceReadiness: {
            ready: false,
            reason: 'workspace source hash changed'
        }
    }));

    assert.ok(route);
    assert.equal(route.nextGate, 'post-review-source-mutation-guard');
    assert.equal(route.title, 'Stop unauthorized post-review source mutation.');
    // Without an operator intent-change command the guard still names the restore route.
    assert.equal(route.commands.length, 1);
    assert.equal(route.commands[0].command, 'node bin/garda.js next-step "T-1" --repo-root "."');
    assert.match(route.commands[0].label, /restore source, test and config to the frozen preflight state/u);
    assert.match(route.reason, /freezes parent source remediation/);
});

test('a blocked post-review source mutation guard always names a route (meta-check)', () => {
    const operatorCommand = 'node bin/garda.js gate restart-coherent-cycle --task-id "T-1" --task-intent "<operator-stated task intent>" '
        + '--operator-confirmed yes --operator-confirmed-at-utc "<ISO-8601 timestamp>"';
    const variants: NonNullable<NextStepPreGuardRoutingOptions['postReviewSourceMutationGuard']>[] = [
        { blocked: true, reason: 'frozen deferred finding' },
        { blocked: true, reason: 'frozen deferred finding', navigatorCommand: 'node bin/garda.js next-step "T-1"' },
        { blocked: true, reason: 'frozen deferred finding', operatorIntentChangeCommand: operatorCommand },
        { blocked: true, reason: 'frozen deferred finding', operatorIntentChangeCommand: operatorCommand,
            navigatorCommand: 'node bin/garda.js next-step "T-1"' }
    ];
    for (const guard of variants) {
        for (const workspaceReady of [true, false]) {
            const route = resolveNextStepPreGuardRoute(basePreGuardOptions({
                postReviewSourceMutationGuard: guard,
                workspaceReadiness: { ready: workspaceReady, reason: 'workspace source hash changed' }
            }));
            assert.ok(route);
            assert.equal(route.status, 'BLOCKED');
            assert.equal(route.nextGate, 'post-review-source-mutation-guard');
            assert.ok(route.commands.length > 0, 'A blocked guard must never return commands: [].');
            assert.ok(route.commands.every((entry) => entry.command.trim().length > 0));
            if (guard.operatorIntentChangeCommand) {
                assert.equal(route.commands[0].command, operatorCommand);
                assert.match(route.commands[0].label, /Only after the operator approves/u);
            }
            assert.match(route.commands.at(-1)!.command, /next-step/u);
        }
    }
});

test('resolveNextStepPreGuardRoute keeps authenticated failed-review remediation ahead of ordinary workspace refresh', () => {
    const route = resolveNextStepPreGuardRoute(basePreGuardOptions({
        postReviewSourceMutationGuard: {
            blocked: false,
            reason: 'current fix_now transition is authenticated'
        },
        workspaceReadiness: {
            ready: false,
            reason: 'workspace source hash changed'
        },
        failedReviewRemediation: {
            reviewType: 'test',
            verdictToken: 'TEST REVIEW FAILED',
            restartReviewCycleCommand: 'node bin/garda.js gate restart-review-cycle --task-id "T-1"'
        }
    }));

    assert.ok(route);
    assert.equal(route.nextGate, 'restart-review-cycle');
    assert.match(route.reason, /failed 'test' review verdict/);
});

test('resolveNextStepPreGuardRoute uses coherent restart after a closed review boundary', () => {
    const route = resolveNextStepPreGuardRoute(basePreGuardOptions({
        workspaceReadiness: {
            ready: false,
            reason: 'workspace source hash changed'
        },
        failedReviewRemediation: {
            reviewType: 'code',
            verdictToken: 'CODE REVIEW FAILED',
            restartReviewCycleCommand: 'node bin/garda.js gate restart-review-cycle --task-id "T-1"',
            closedCycleRestart: {
                boundary: 'REVIEW_GATE_PASSED',
                command: 'node bin/garda.js gate restart-coherent-cycle --task-id "T-1"'
            }
        }
    }));

    assert.ok(route);
    assert.equal(route.nextGate, 'restart-coherent-cycle');
    assert.match(route.reason, /already crossed REVIEW_GATE_PASSED/u);
    assert.match(route.commands[0]?.command || '', /gate restart-coherent-cycle/u);
    assert.doesNotMatch(route.commands[0]?.command || '', /gate restart-review-cycle/u);
});

test('resolveNextStepPreGuardRoute keeps expanded remediation on the all-FULL review restart', () => {
    const route = resolveNextStepPreGuardRoute(basePreGuardOptions({
        workspaceReadiness: { ready: false, reason: 'workspace scope changed' },
        failedReviewRemediation: {
            reviewType: 'test',
            verdictToken: 'TEST REVIEW FAILED',
            restartReviewCycleCommand: 'node bin/garda.js gate restart-review-cycle --task-id "T-1"',
            expandedNonTestFiles: ['tests/package.json']
        }
    }));

    assert.ok(route);
    assert.equal(route.nextGate, 'restart-review-cycle');
    assert.match(route.reason, /requires every review in FULL/u);
    assert.match(route.reason, /tests\/package\.json/u);
    assert.match(route.commands[0]?.command || '', /gate restart-review-cycle/u);
});

test('resolveNextStepPreGuardRoute repairs an incoherent diagnostic prefix before stale workspace reclassification', () => {
    const command = 'node bin/garda.js gate restart-coherent-cycle --task-id "T-1"';
    const route = resolveNextStepPreGuardRoute(basePreGuardOptions({
        workspaceReadiness: { ready: false, reason: 'scope changed after the last preflight' },
        coherentCycleReadiness: { ready: false, reason: 'handshake and shell smoke are missing inside the current cycle', command }
    }));
    assert.ok(route);
    assert.equal(route.nextGate, 'restart-coherent-cycle');
    assert.equal(route.commands.length, 1);
    assert.equal(route.commands[0].command, command);
    assert.doesNotMatch(route.commands[0].command, /gate classify-change/u);
});

test('resolveNextStepPreGuardRoute preserves POST_PREFLIGHT rebind route wording and command label', () => {
    const route = resolveNextStepPreGuardRoute(basePreGuardOptions({
        postPreflightRulePack: {
            ...basePreGuardOptions().postPreflightRulePack,
            stage: 'POST_PREFLIGHT',
            ready: false,
            canBind: true,
            rebindReason: 'Rule file hashes match.'
        }
    }));

    assert.ok(route);
    assert.equal(route.nextGate, 'bind-rule-pack-to-preflight');
    assert.equal(route.title, 'Bind existing POST_PREFLIGHT rule-pack evidence to the current preflight.');
    assert.equal(route.commands[0].label, 'Bind POST_PREFLIGHT rules to current preflight');
    assert.match(route.reason, /Rule file hashes match/);
});

test('resolveNextStepPreGuardRoute replaces the unmaterialized planned-scope guidance for an expected-red task', () => {
    const workspaceReadiness = { ready: false, awaitingMaterializedPlannedScope: true,
        reason: 'Implement or create the planned files first, then rerun next-step.' };
    const command = { label: 'Classify only the failing task test',
        command: 'node bin/garda.js gate classify-change --task-id "T-1" --changed-files "<task-test-source>" --repo-root "."' };
    const expectedRed = resolveNextStepPreGuardRoute(basePreGuardOptions({ workspaceReadiness,
        expectedRedTestFirst: { title: 'Write the failing test first for this expected-red task.', reason: 'Write only the failing test.', command } }));
    assert.equal(expectedRed?.nextGate, 'materialize-planned-scope');
    assert.equal(expectedRed?.title, 'Write the failing test first for this expected-red task.');
    assert.equal(expectedRed?.reason, 'Write only the failing test.');
    assert.deepEqual(expectedRed?.commands, [command]);

    const ordinary = resolveNextStepPreGuardRoute(basePreGuardOptions({ workspaceReadiness, expectedRedTestFirst: null }));
    assert.equal(ordinary?.nextGate, 'materialize-planned-scope');
    assert.equal(ordinary?.title, 'Materialize planned task changes before refreshing preflight.');
    assert.equal(ordinary?.reason, workspaceReadiness.reason);
    assert.deepEqual(ordinary?.commands, []);

    // Any other unready workspace keeps its ordinary refresh even for an expected-red task.
    const refresh = resolveNextStepPreGuardRoute(basePreGuardOptions({ workspaceReadiness: { ready: false, reason: 'diff changed' },
        expectedRedTestFirst: { title: 'x', reason: 'y', command } }));
    assert.equal(refresh?.nextGate, 'classify-change');
});

test('resolveNextStepCompileGateRoute returns preflight refresh for compile scope drift', () => {
    const route = resolveNextStepCompileGateRoute({
        compileGatePassed: false,
        ready: false,
        reason: 'Compile gate failed because the preflight scope is stale.',
        recoveryGate: 'classify-change',
        restartTaskModeCommand: 'node bin/garda.js gate enter-task-mode --orchestrator-work',
        refreshPreflightCommand: 'node bin/garda.js gate classify-change --changed-file src/gates/next-step/next-step.ts',
        compileCommand: 'node bin/garda.js gate compile-gate --task-id "T-1"'
    });

    assert.ok(route);
    assert.equal(route.nextGate, 'classify-change');
    assert.equal(route.title, 'Refresh preflight after compile scope drift.');
    assert.equal(route.commands[0].label, 'Refresh preflight');
});

test('resolveNextStepCompileGateRoute returns null only when compile gate passed and readiness is current', () => {
    assert.equal(resolveNextStepCompileGateRoute({
        compileGatePassed: true,
        ready: true,
        reason: 'ready',
        restartTaskModeCommand: 'restart',
        refreshPreflightCommand: 'refresh',
        compileCommand: 'compile'
    }), null);
});

test('an unconfigured compile failure offers task-local command and N/A without a retry loop', () => {
    const route = resolveNextStepCompileGateRoute({ compileGatePassed: false, ready: false,
        reason: 'Compile gate command is unconfigured in workflow-config.json.',
        restartTaskModeCommand: 'restart', refreshPreflightCommand: 'refresh', compileCommand: 'garda gate compile-gate --task-id "T-1"' });
    assert.ok(route);
    assert.match(route.commands[0].command, /--compile-command/u);
    assert.match(route.commands[1].command, /--compile-not-applicable-reason/u);
    assert.doesNotMatch(route.commands.map(command => command.command).join('\n'), /workflow set|operator/u);
});

test('a failed required task compile has an executable rerun rather than an N/A loop', () => {
    const route = resolveNextStepCompileGateRoute({ compileGatePassed: false, ready: false,
        reason: 'Not-applicable cannot close a failed required compile. Fix and rerun the task compile command.',
        restartTaskModeCommand: 'restart', refreshPreflightCommand: 'refresh', compileCommand: 'garda gate compile-gate --task-id "T-1"' });
    assert.ok(route);
    assert.equal(route.commands.length, 1);
    assert.match(route.commands[0].command, /--compile-command/u);
    assert.doesNotMatch(route.commands[0].command, /--compile-not-applicable/u);
});

test('an unset project compile offers the declaration before any failed artifact exists', () => {
    const route = resolveNextStepCompileGateRoute({ compileGatePassed: false, ready: false,
        compileCommandUnconfigured: true, reason: 'Compile gate evidence missing: T-1-compile-gate.json.',
        restartTaskModeCommand: 'restart', refreshPreflightCommand: 'refresh', compileCommand: 'garda gate compile-gate' });
    assert.ok(route);
    assert.match(route.commands[0].command, /--compile-command "<task-compile-command>"/u);
    assert.match(route.commands[1].command, /--compile-not-applicable-reason/u);
});

test('resolveNextStepCompileGateRoute offers the plan-drift override after a plan drift failure', () => {
    const options = {
        compileGatePassed: false,
        ready: false,
        reason: 'Compile gate failed.',
        restartTaskModeCommand: 'node bin/garda.js gate enter-task-mode --orchestrator-work',
        refreshPreflightCommand: 'node bin/garda.js gate classify-change --task-id "T-1"',
        compileCommand: 'node bin/garda.js gate compile-gate --task-id "T-1"'
    };
    const route = resolveNextStepCompileGateRoute({ ...options, planDriftExtraFiles: ['scripts/release-security-evidence.cjs'] });
    assert.ok(route);
    assert.equal(route.nextGate, 'compile-gate');
    assert.equal(route.title, 'Resolve plan drift before compile.');
    assert.match(route.reason, /scripts\/release-security-evidence\.cjs/u);
    assert.match(route.commands[0].command, /--allow-plan-drift --allow-plan-drift-reason "<why these files belong to this task>"$/u);
    const plain = resolveNextStepCompileGateRoute({ ...options, planDriftExtraFiles: [] });
    assert.equal(plain?.commands[0].command, options.compileCommand);
});

test('a change after passed reviews routes to the review-cycle restart or records a finished review first', () => {
    const stale = { ready: false, reason: 'Workspace changed after preflight.' };
    const restart = resolveNextStepPreGuardRoute(basePreGuardOptions({
        workspaceReadiness: stale,
        coherentCycleReadiness: { ready: false, reason: 'boundary crossed', command: 'node bin/garda.js gate restart-coherent-cycle' },
        workspaceRefreshRecovery: {
            nextGate: 'restart-review-cycle',
            title: 'Restart the review cycle for the change made after passed reviews.',
            label: 'Restart the review cycle for the change',
            reason: 'Measured against the passed code review baseline.',
            command: 'node bin/garda.js gate restart-review-cycle --review-type "code"'
        }
    }));
    assert.ok(restart);
    assert.equal(restart.nextGate, 'restart-review-cycle');
    assert.equal(restart.title, 'Restart the review cycle for the change made after passed reviews.');
    assert.equal(restart.reason, 'Measured against the passed code review baseline. Workspace changed after preflight.');
    assert.deepEqual(restart.commands.map(command => [command.label, command.command]),
        [['Restart the review cycle for the change', 'node bin/garda.js gate restart-review-cycle --review-type "code"']]);

    const record = resolveNextStepPreGuardRoute(basePreGuardOptions({
        workspaceReadiness: stale,
        workspaceRefreshRecovery: { nextGate: 'record-review-result', title: 'Record the finished review first.', label: 'Record it',
            reason: 'The reviewer finished before the change.', command: 'node bin/garda.js gate record-review-result --review-type "code"' }
    }));
    assert.equal(record?.nextGate, 'record-review-result');
    assert.equal(record?.commands[0].label, 'Record it');

    const diagnostic = resolveNextStepPreGuardRoute(basePreGuardOptions({
        workspaceReadiness: stale,
        workspaceRefreshRecovery: { nextGate: 'handshake-diagnostics', reason: 'Refresh handshake.', command: 'node bin/garda.js gate handshake-diagnostics' }
    }));
    assert.equal(diagnostic?.title, 'Prepare the diagnostic sequence before refreshing workspace scope.', 'Other recoveries keep their wording');
    assert.equal(diagnostic?.commands[0].label, 'Refresh current task cycle');
});
