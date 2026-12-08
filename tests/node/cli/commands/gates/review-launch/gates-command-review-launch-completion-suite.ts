import { spawn } from 'node:child_process';
import { splitCommandLine } from '../../../../../../src/core/command-line';
import type { NextStepResult } from '../../../../../../src/gates/next-step';

import {
    assert,
    createTempRepo,
    describe,
    fileSha256ForTest,
    getOrchestratorRoot,
    fs,
    it as nodeIt,
    launchArtifactInputArgsForTest,
    path,
    prepareReviewerLaunchForTest,
    readTaskTimelineEvents,
    recordReviewerDelegationStartedForTest,
    reviewerLaunchInputArtifactForTest,
    runGit,
    runCliMainWithHandling,
    runCliWithCapturedOutput,
    seedPromptBoundReviewFixture,
    seedRoutedReviewerLaunchFixture
} from './gates-command-review-launch-fixtures';
import { createPartitionedTestRegistrar } from '../../gate-test-partition';
import {
    buildCompleteReviewerLaunchCommand,
    buildRecordReviewResultCommand
} from '../../../../../../src/cli/commands/gate-review-handlers/launch/reviewer-handoff-support';
import {
    persistReviewerLaunchCompletionTransition
} from '../../../../../../src/cli/commands/gate-review-handlers/launch/review-launch-complete-handler';
import {
    persistReviewerDelegationStartedTransition
} from '../../../../../../src/cli/commands/gate-review-handlers/launch/review-launch-delegation-started-handler';
import {
    persistReviewerLaunchFailedTransition
} from '../../../../../../src/cli/commands/gate-review-handlers/launch/review-launch-failed-handler';
import {
    recoverReviewArtifactFamilyRollbackIfPresent,
    restoreReviewArtifactFile,
    restoreReviewArtifactFamily,
    restoreReviewerLaunchArtifactTextForResultRollback
} from '../../../../../../src/cli/commands/gate-review-handlers/result/review-result-handlers';
import { stringSha256 } from '../../../../../../src/cli/commands/gate-review-handlers/launch/review-launch-input-attestation';
import { GARDA_NO_DELEGATE_ENV } from '../../../../../../src/core/review-delegation-policy';
import {
    withFilesystemLockAsync
} from '../../../../../../src/gate-runtime/timeline/task-events-locking';
import { resolveReviewExecutionRuntimeBindings } from '../../../../../../src/cli/commands/gate-review-handlers/context/review-context-runtime-validation';

const it = createPartitionedTestRegistrar(
    nodeIt,
    'GARDA_REVIEW_LAUNCH_COMPLETION_PART',
    6
);

interface ReviewerLaunchChildResult {
    exitCode: number | null;
    stdout: string;
    stderr: string;
}

function spawnReviewerLaunchCliChild(
    repoRoot: string,
    argv: string[]
): {
    child: ReturnType<typeof spawn>;
    result: Promise<ReviewerLaunchChildResult>;
} {
    const cliMainModulePath = path.resolve(__dirname, '../../../../../../src/cli/main.js');
    const packageRoot = path.resolve(__dirname, '../../../../../../..');
    const workerScript = [
        "const { runCliMainWithHandling } = require(process.argv[1]);",
        "const argv = JSON.parse(Buffer.from(process.argv[2], 'base64').toString('utf8'));",
        'runCliMainWithHandling(argv, process.argv[3]).then(',
        '  () => process.exit(Number(process.exitCode || 0)),',
        '  (error) => { console.error(error && error.stack ? error.stack : String(error)); process.exit(1); }',
        ');'
    ].join('\n');
    const child = spawn(process.execPath, [
        '--input-type=commonjs',
        '--eval',
        workerScript,
        cliMainModulePath,
        Buffer.from(JSON.stringify(argv), 'utf8').toString('base64'),
        packageRoot
    ], {
        cwd: repoRoot,
        stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => {
        stdout += String(chunk);
    });
    child.stderr?.on('data', (chunk) => {
        stderr += String(chunk);
    });
    const result = new Promise<ReviewerLaunchChildResult>((resolve, reject) => {
        const timeout = setTimeout(() => {
            child.kill();
            reject(new Error(`Timed out waiting for reviewer launch CLI child: ${stderr || stdout}`));
        }, 30_000);
        child.once('error', (error) => {
            clearTimeout(timeout);
            reject(error);
        });
        child.once('exit', (exitCode) => {
            clearTimeout(timeout);
            resolve({ exitCode, stdout, stderr });
        });
    });
    return { child, result };
}

function runReviewerLaunchCliChild(
    repoRoot: string,
    argv: string[]
): Promise<ReviewerLaunchChildResult> {
    return spawnReviewerLaunchCliChild(repoRoot, argv).result;
}

function disableOptionalQualityChecklistForRecoveryNavigation(repoRoot: string): void {
    const workflowConfigPath = path.join(
        repoRoot,
        'garda-agent-orchestrator',
        'live',
        'config',
        'workflow-config.json'
    );
    const workflowConfig = JSON.parse(
        fs.readFileSync(workflowConfigPath, 'utf8')
    ) as Record<string, unknown>;
    const optionalQualityChecks = workflowConfig.optional_quality_checks as Record<string, unknown>;
    optionalQualityChecks.enabled = false;
    fs.writeFileSync(workflowConfigPath, `${JSON.stringify(workflowConfig, null, 2)}\n`, 'utf8');
}

async function waitForReviewerLaunchArtifactState(
    artifactPath: string,
    expectedState: string,
    timeoutMs = 30_000
): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (fs.existsSync(artifactPath)) {
            try {
                const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8')) as Record<string, unknown>;
                if (artifact.attestation_state === expectedState) {
                    return;
                }
            } catch {
                // The writer may be between atomic replacement steps; retry until the deadline.
            }
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Timed out waiting for reviewer launch artifact state '${expectedState}'.`);
}

describe('cli/commands/gates review launch completion', () => {
    it('restores the delegation-started artifact when completion telemetry append fails', async () => {
        const repoRoot = createTempRepo();
        const artifactPath = path.join(repoRoot, 'reviewer-launch.json');
        const originalArtifactText = JSON.stringify({
            schema_version: 1,
            attestation_state: 'delegation_started',
            evidence_type: 'delegated_reviewer_launch_preparation'
        }, null, 2) + '\n';
        fs.writeFileSync(artifactPath, originalArtifactText, 'utf8');

        const realFs = require('node:fs');
        const originalRenameSync = realFs.renameSync;
        let artifactRenameAttempts = 0;
        let rollbackContentionInjected = false;
        try {
            realFs.renameSync = function (...args: any[]) {
                const destinationPath = String(args[1] || '');
                if (path.resolve(destinationPath) === path.resolve(artifactPath)) {
                    artifactRenameAttempts += 1;
                    if (artifactRenameAttempts === 2) {
                        rollbackContentionInjected = true;
                        const error = new Error('EPERM: simulated transient completion rollback contention') as NodeJS.ErrnoException;
                        error.code = 'EPERM';
                        throw error;
                    }
                }
                return originalRenameSync.apply(realFs, args);
            };
            await assert.rejects(
                persistReviewerLaunchCompletionTransition({
                    artifactPath,
                    originalArtifactText,
                    completedArtifact: {
                        schema_version: 1,
                        attestation_state: 'launched',
                        evidence_type: 'delegated_reviewer_launch'
                    },
                    recoveringPersistedCompletion: false,
                    reviewType: 'code',
                    emitCompletedEvent: async () => false,
                    hasMatchingCompletedEvent: () => false
                }),
                /original delegation-started artifact was restored/i
            );
        } finally {
            realFs.renameSync = originalRenameSync;
        }
        assert.equal(rollbackContentionInjected, true);
        assert.equal(artifactRenameAttempts, 3);
        assert.equal(fs.readFileSync(artifactPath, 'utf8'), originalArtifactText);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('restores the prepared artifact when delegation-start telemetry append fails', async () => {
        const repoRoot = createTempRepo();
        const artifactPath = path.join(repoRoot, 'reviewer-launch.json');
        const originalArtifactText = JSON.stringify({
            schema_version: 1,
            attestation_state: 'prepared',
            evidence_type: 'delegated_reviewer_launch_preparation'
        }, null, 2) + '\n';
        fs.writeFileSync(artifactPath, originalArtifactText, 'utf8');

        const realFs = require('node:fs');
        const originalRenameSync = realFs.renameSync;
        let artifactRenameAttempts = 0;
        let rollbackContentionInjected = false;
        try {
            realFs.renameSync = function (...args: any[]) {
                const destinationPath = String(args[1] || '');
                if (path.resolve(destinationPath) === path.resolve(artifactPath)) {
                    artifactRenameAttempts += 1;
                    if (artifactRenameAttempts === 2) {
                        rollbackContentionInjected = true;
                        const error = new Error('EPERM: simulated transient delegation rollback contention') as NodeJS.ErrnoException;
                        error.code = 'EPERM';
                        throw error;
                    }
                }
                return originalRenameSync.apply(realFs, args);
            };
            await assert.rejects(
                persistReviewerDelegationStartedTransition({
                    artifactPath,
                    originalArtifactText,
                    startedArtifact: {
                        schema_version: 1,
                        attestation_state: 'delegation_started',
                        evidence_type: 'delegated_reviewer_launch_preparation'
                    },
                    recoveringPersistedDelegationStart: false,
                    reviewType: 'code',
                    emitStartedEvent: async () => false,
                    hasMatchingStartedEvent: () => false
                }),
                /original prepared artifact was restored/i
            );
        } finally {
            realFs.renameSync = originalRenameSync;
        }
        assert.equal(rollbackContentionInjected, true);
        assert.equal(artifactRenameAttempts, 3);
        assert.equal(fs.readFileSync(artifactPath, 'utf8'), originalArtifactText);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('atomically restores the delegation-started artifact when failed-launch telemetry append fails', async () => {
        const repoRoot = createTempRepo();
        const artifactPath = path.join(repoRoot, 'reviewer-launch.json');
        const originalArtifactText = JSON.stringify({
            schema_version: 1,
            attestation_state: 'delegation_started',
            evidence_type: 'delegated_reviewer_launch_preparation'
        }, null, 2) + '\n';
        fs.writeFileSync(artifactPath, originalArtifactText, 'utf8');

        const realFs = require('node:fs');
        const originalRenameSync = realFs.renameSync;
        let artifactRenameAttempts = 0;
        let rollbackContentionInjected = false;
        try {
            realFs.renameSync = function (...args: any[]) {
                const destinationPath = String(args[1] || '');
                if (path.resolve(destinationPath) === path.resolve(artifactPath)) {
                    artifactRenameAttempts += 1;
                    if (artifactRenameAttempts === 2) {
                        rollbackContentionInjected = true;
                        const error = new Error('EPERM: simulated transient failed-launch rollback contention') as NodeJS.ErrnoException;
                        error.code = 'EPERM';
                        throw error;
                    }
                }
                return originalRenameSync.apply(realFs, args);
            };
            await assert.rejects(
                persistReviewerLaunchFailedTransition({
                    artifactPath,
                    originalArtifactText,
                    failedArtifact: {
                        schema_version: 1,
                        attestation_state: 'launch_failed',
                        evidence_type: 'delegated_reviewer_launch_preparation'
                    },
                    recoveringPersistedFailure: false,
                    reviewType: 'code',
                    emitFailedEvent: async () => undefined,
                    getMatchingFailedEventCount: () => 0,
                    validatePostAppendFailedEventEvidence: () => undefined
                }),
                /delegation-started artifact was restored/i
            );
        } finally {
            realFs.renameSync = originalRenameSync;
        }
        assert.equal(rollbackContentionInjected, true);
        assert.equal(artifactRenameAttempts, 3);
        assert.equal(fs.readFileSync(artifactPath, 'utf8'), originalArtifactText);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('atomically restores exact launch bytes for rejected-findings result rollback', () => {
        const repoRoot = createTempRepo();
        const artifactPath = path.join(repoRoot, 'reviewer-launch.json');
        const originalArtifactText = '{"attestation_state":"launched","sentinel":"exact"}\n';
        fs.writeFileSync(
            artifactPath,
            '{"attestation_state":"launch_failed","sentinel":"temporary"}\n',
            'utf8'
        );

        const realFs = require('node:fs');
        const originalRenameSync = realFs.renameSync;
        let artifactRenameAttempts = 0;
        try {
            realFs.renameSync = function (...args: any[]) {
                const destinationPath = String(args[1] || '');
                if (path.resolve(destinationPath) === path.resolve(artifactPath)) {
                    artifactRenameAttempts += 1;
                    if (artifactRenameAttempts === 1) {
                        const error = new Error('EACCES: simulated transient result rollback contention') as NodeJS.ErrnoException;
                        error.code = 'EACCES';
                        throw error;
                    }
                }
                return originalRenameSync.apply(realFs, args);
            };
            restoreReviewerLaunchArtifactTextForResultRollback(
                artifactPath,
                originalArtifactText
            );
        } finally {
            realFs.renameSync = originalRenameSync;
        }
        assert.equal(artifactRenameAttempts, 2);
        assert.equal(fs.readFileSync(artifactPath, 'utf8'), originalArtifactText);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('atomically restores an existing empty review artifact snapshot without deleting it', () => {
        const repoRoot = createTempRepo();
        const artifactPath = path.join(repoRoot, 'empty-review-output.md');
        fs.writeFileSync(artifactPath, 'temporary output', 'utf8');

        const realFs = require('node:fs');
        const originalRenameSync = realFs.renameSync;
        let artifactRenameAttempts = 0;
        try {
            realFs.renameSync = function (...args: any[]) {
                const destinationPath = String(args[1] || '');
                if (path.resolve(destinationPath) === path.resolve(artifactPath)) {
                    artifactRenameAttempts += 1;
                }
                return originalRenameSync.apply(realFs, args);
            };
            restoreReviewArtifactFile(repoRoot, {
                path: artifactPath,
                existed: true,
                content: Buffer.alloc(0)
            });
        } finally {
            realFs.renameSync = originalRenameSync;
        }

        assert.equal(artifactRenameAttempts, 1);
        assert.equal(fs.existsSync(artifactPath), true);
        assert.equal(fs.readFileSync(artifactPath).length, 0);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('recovers a multi-file review artifact family from its durable rollback journal', () => {
        const repoRoot = createTempRepo();
        const artifactPath = path.join(repoRoot, 'review-findings.json');
        const emptyArtifactPath = path.join(repoRoot, 'review-findings-empty.json');
        const generatedArtifactPath = path.join(repoRoot, 'review-findings-generated.json');
        const journalPath = path.join(repoRoot, '.review-findings.json.rollback.json');
        const originalArtifactBytes = Buffer.from('{"state":"original"}\n', 'utf8');
        fs.writeFileSync(artifactPath, '{"state":"temporary"}\n', 'utf8');
        fs.writeFileSync(emptyArtifactPath, 'temporary empty replacement', 'utf8');
        fs.writeFileSync(generatedArtifactPath, '{"generated":true}\n', 'utf8');

        const realFs = require('node:fs');
        const originalRenameSync = realFs.renameSync;
        let injectedFailure = false;
        try {
            realFs.renameSync = function (...args: any[]) {
                const destinationPath = String(args[1] || '');
                if (
                    !injectedFailure
                    && path.resolve(destinationPath) === path.resolve(emptyArtifactPath)
                ) {
                    injectedFailure = true;
                    const error = new Error(
                        'EIO: simulated multi-file rollback interruption'
                    ) as NodeJS.ErrnoException;
                    error.code = 'EIO';
                    throw error;
                }
                return originalRenameSync.apply(realFs, args);
            };
            assert.throws(
                () => restoreReviewArtifactFamily(repoRoot, artifactPath, [
                    {
                        path: artifactPath,
                        existed: true,
                        content: originalArtifactBytes
                    },
                    {
                        path: emptyArtifactPath,
                        existed: true,
                        content: Buffer.alloc(0)
                    }
                ]),
                /simulated multi-file rollback interruption/i
            );
        } finally {
            realFs.renameSync = originalRenameSync;
        }

        assert.equal(injectedFailure, true);
        assert.equal(fs.existsSync(journalPath), true);
        assert.equal(
            recoverReviewArtifactFamilyRollbackIfPresent(repoRoot, artifactPath),
            true
        );
        assert.deepEqual(fs.readFileSync(artifactPath), originalArtifactBytes);
        assert.equal(fs.existsSync(emptyArtifactPath), true);
        assert.equal(fs.readFileSync(emptyArtifactPath).length, 0);
        assert.equal(fs.existsSync(generatedArtifactPath), false);
        assert.equal(fs.existsSync(journalPath), false);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('record-review-result handoff command single-quotes shell-substitution metacharacters', () => {
        const escapedApostrophe = process.platform === 'win32' ? "''" : "'\\''";
        const command = buildRecordReviewResultCommand({
            repoRoot: 'D:/repo',
            taskId: 'T-716',
            reviewType: 'security',
            reviewerExecutionMode: 'delegated_subagent',
            reviewerIdentity: 'agent:reviewer-$(whoami)`x`"q";echo pwn;\'tail',
            preflightPath: 'D:/repo/garda-agent-orchestrator/runtime/reviews/T-716-preflight.json',
            reviewContextPath: 'D:/repo/garda-agent-orchestrator/runtime/reviews/T-716-security-review-context.json',
            reviewOutputPath: 'D:/repo/garda-agent-orchestrator/runtime/tmp/reviews/T-716/security/review-output-$(whoami)`x`"q";touch pwn;\'tail.md'
        });

        assert.ok(command.includes(`--review-output-path 'garda-agent-orchestrator/runtime/tmp/reviews/T-716/security/review-output-$(whoami)\`x\`"q";touch pwn;${escapedApostrophe}tail.md'`));
        assert.ok(command.includes(`--reviewer-identity 'agent:reviewer-$(whoami)\`x\`"q";echo pwn;${escapedApostrophe}tail'`));
        assert.ok(!command.includes('--review-output-path "'));
        assert.ok(!command.includes('--reviewer-identity "'));
    });

    it('complete-reviewer-launch never restores a prompt the launched reviewer may have read, even with an exact copy', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-265-stale-prompt-complete';
        const fixture = await seedPromptBoundReviewFixture({ repoRoot, taskId });
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath: fixture.launchArtifactPath
        });

        const originalPrompt = fs.readFileSync(fixture.reviewerPromptPath);
        const originalLaunch = fs.readFileSync(fixture.launchArtifactPath);
        const damagedPrompt = 'stale reviewer prompt payload before completion\n';
        const copyPath = path.join(getOrchestratorRoot(repoRoot), 'runtime', 'tmp', '.reviewer-input-cache', taskId,
            fileSha256ForTest(fixture.reviewerPromptPath));
        assert.deepEqual(fs.readFileSync(copyPath), originalPrompt, 'prepare keeps an exact per-task copy');
        fs.writeFileSync(fixture.reviewerPromptPath, damagedPrompt, 'utf8');
        const complete = await runCliWithCapturedOutput([
            'gate',
            'complete-reviewer-launch',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', fixture.reviewerIdentity,
            '--reviewer-launch-artifact-path', fixture.launchArtifactPath,
            '--provider-invocation-id', 'test-invocation-265-complete',
            '--attestation-source', 'test_provider_controller',
            '--fork-context', 'false'
        ], { cwd: repoRoot });

        assert.notEqual(complete.exitCode, 0);
        assert.ok(
            complete.errors.some((line) => line.includes('complete-reviewer-launch cannot continue because reviewer prompt artifact is stale')),
            complete.errors.join('\n')
        );
        const launchArtifact = JSON.parse(fs.readFileSync(fixture.launchArtifactPath, 'utf8')) as Record<string, unknown>;
        assert.equal(launchArtifact.attestation_state, 'prepared');
        // No recorded result proved the prompt intact after the run: the damaged file stays, only this review repeats.
        assert.equal(fs.readFileSync(fixture.reviewerPromptPath, 'utf8'), damagedPrompt);
        assert.deepEqual(fs.readFileSync(copyPath), originalPrompt);
        assert.deepEqual(fs.readFileSync(fixture.launchArtifactPath), originalLaunch);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch completes a prepared artifact that record-review-invocation accepts', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-305-complete-launch-valid';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        const launchArtifactPath = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'tmp', 'reviews', taskId, 'code', 'reviewer-launch.json');

        const previousPrepareExitCode = process.exitCode;
        const previousPrepareCwd = process.cwd();
        process.exitCode = 0;
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'prepare-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath
            ]);
            assert.equal(process.exitCode ?? 0, 0);
        } finally {
            process.chdir(previousPrepareCwd);
            process.exitCode = previousPrepareExitCode;
        }
        await recordReviewerDelegationStartedForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath,
            providerInvocationId: 'test-invocation-305',
            attestationSource: 'claude_task_tool_launch'
        });

        const capturedLines: string[] = [];
        const originalConsoleLog = console.log;
        const previousCompleteExitCode = process.exitCode;
        const previousCompleteCwd = process.cwd();
        process.exitCode = 0;
        let observedCompleteExitCode = 0;
        console.log = (...args: unknown[]) => capturedLines.push(args.map(String).join(' '));
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'complete-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath,
                '--provider-invocation-id', 'test-invocation-305',
                '--attestation-source', 'claude_task_tool_launch',
                ...launchArtifactInputArgsForTest(launchArtifactPath),
                '--fork-context', 'false'
            ]);
            observedCompleteExitCode = process.exitCode ?? 0;
        } finally {
            console.log = originalConsoleLog;
            process.chdir(previousCompleteCwd);
            process.exitCode = previousCompleteExitCode;
        }

        assert.equal(observedCompleteExitCode, 0, `complete-reviewer-launch should succeed, got exit code ${observedCompleteExitCode}`);
        const completeOutput = capturedLines.join('\n');
        assert.ok(capturedLines[0]?.startsWith('Next action:\n'));
        assert.ok(completeOutput.includes('  Gate: complete-reviewer-launch'));
        assert.ok(completeOutput.includes('  Do: Record delegated review invocation'));
        assert.ok(completeOutput.includes('  Command: node '));
        assert.equal(capturedLines.some((line) => line.startsWith('NextAction:')), false);
        assert.ok(capturedLines.some((line) => line.includes('REVIEWER_LAUNCH_COMPLETED: code')));

        const completedArtifact = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8'));
        const reviewExecutionBindings = resolveReviewExecutionRuntimeBindings(
            JSON.parse(fs.readFileSync(fixture.reviewContextPath, 'utf8')) as Record<string, unknown>
        );
        assert.equal(completedArtifact.attestation_state, 'launched', 'Artifact state should be launched');
        assert.equal(completedArtifact.evidence_type, 'delegated_reviewer_launch', 'Evidence type should be updated');
        assert.equal(completedArtifact.attestation_source, 'claude_task_tool_launch', 'Attestation source should be set');
        assert.equal(completedArtifact.provider_invocation_id, 'test-invocation-305', 'Provider invocation ID should be set');
        assert.equal(typeof completedArtifact.launched_at_utc, 'string', 'Launched timestamp should be set by the gate');
        assert.equal(Number.isNaN(Date.parse(completedArtifact.launched_at_utc)), false);
        assert.equal(typeof completedArtifact.launch_prepared_at_utc, 'string');
        assert.equal(Number.isNaN(Date.parse(completedArtifact.launch_prepared_at_utc)), false);
        assert.equal(typeof completedArtifact.launch_completed_at_utc, 'string');
        assert.equal(Number.isNaN(Date.parse(completedArtifact.launch_completed_at_utc)), false);
        assert.equal(completedArtifact.fork_context, false, 'Fork context should be false');
        assert.equal(completedArtifact.launch_input_mode, 'launch_artifact_path');
        const launchInputArtifact = reviewerLaunchInputArtifactForTest(launchArtifactPath);
        assert.equal(completedArtifact.launch_input_artifact_path, launchInputArtifact.normalizedPath);
        assert.equal(completedArtifact.launch_input_sha256, launchInputArtifact.sha256);
        assert.equal(completedArtifact.launch_input_artifact_sha256, launchInputArtifact.sha256);
        assert.equal(completedArtifact.launch_input_sha256, completedArtifact.prepared_reviewer_launch_artifact_sha256);
        assert.equal(completedArtifact.launch_input_artifact_sha256, completedArtifact.prepared_reviewer_launch_artifact_sha256);
        assert.equal(typeof completedArtifact.copy_paste_reviewer_launch_prompt_sha256, 'string');
        assert.equal(completedArtifact.launch_input_copy_paste_reviewer_launch_prompt_sha256, completedArtifact.copy_paste_reviewer_launch_prompt_sha256);
        assert.ok(capturedLines.some((line) => line.includes('LaunchInputMode: launch_artifact_path')));
        assert.ok(capturedLines.some((line) => line.includes(`LaunchInputArtifactPath: ${launchInputArtifact.normalizedPath}`)));
        const completedEvent = [...readTaskTimelineEvents(repoRoot, taskId)]
            .reverse()
            .find((event) => event.event_type === 'REVIEWER_LAUNCH_COMPLETED');
        assert.ok(completedEvent?.details);
        for (const [field, expectedValue] of Object.entries(reviewExecutionBindings)) {
            assert.equal(completedArtifact[field], expectedValue);
            assert.equal((completedEvent.details as Record<string, unknown>)[field], expectedValue);
        }

        const previousInvokeExitCode = process.exitCode;
        const previousInvokeCwd = process.cwd();
        process.exitCode = 0;
        let observedInvokeExitCode = 0;
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'record-review-invocation',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath
            ]);
            observedInvokeExitCode = process.exitCode ?? 0;
        } finally {
            process.chdir(previousInvokeCwd);
            process.exitCode = previousInvokeExitCode;
        }

        assert.equal(observedInvokeExitCode, 0, `record-review-invocation should accept the completed artifact, got exit code ${observedInvokeExitCode}`);
        const events = readTaskTimelineEvents(repoRoot, taskId);
        assert.equal(events.filter((event) => event.event_type === 'REVIEWER_INVOCATION_ATTESTED').length, 1);
        const invocationEvent = events.find((event) => event.event_type === 'REVIEWER_INVOCATION_ATTESTED');
        const invocationDetails = invocationEvent?.details as Record<string, unknown> | undefined;
        assert.equal(invocationDetails?.launch_prepared_at_utc, completedArtifact.launch_prepared_at_utc);
        assert.equal(invocationDetails?.launched_at_utc, completedArtifact.launched_at_utc);
        assert.equal(invocationDetails?.launch_completed_at_utc, completedArtifact.launch_completed_at_utc);
        assert.equal(invocationDetails?.launch_input_mode, completedArtifact.launch_input_mode);
        assert.equal(invocationDetails?.launch_input_sha256, completedArtifact.launch_input_sha256);
        assert.equal(
            invocationDetails?.copy_paste_reviewer_launch_prompt_sha256,
            completedArtifact.copy_paste_reviewer_launch_prompt_sha256
        );
        assert.equal(typeof invocationDetails?.invocation_attested_at_utc, 'string');
        assert.equal(Number.isNaN(Date.parse(String(invocationDetails?.invocation_attested_at_utc))), false);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('record-reviewer-delegation-started records real reviewer start before launch completion', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-693-delegation-started';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        const launchArtifactPath = fixture.launchArtifactPath;
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath
        });

        const started = await runCliWithCapturedOutput([
            'gate',
            'record-reviewer-delegation-started',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', fixture.reviewerIdentity,
            '--reviewer-launch-artifact-path', launchArtifactPath,
            '--provider-invocation-id', 'cursor-subagent-T-693-code',
            '--attestation-source', 'cursor_subagent',
            ...launchArtifactInputArgsForTest(launchArtifactPath),
            '--fork-context', 'false'
        ], { cwd: repoRoot });

        assert.equal(started.exitCode, 0, started.errors.join('\n'));
        const startedOutput = started.logs.join('\n');
        assert.ok(started.logs[0]?.startsWith('Next action:\n'));
        assert.ok(startedOutput.includes('  Gate: record-reviewer-delegation-started'));
        assert.ok(startedOutput.includes('  Do: Wait for delegated reviewer completion'));
        assert.ok(startedOutput.includes('  Command: node garda-agent-orchestrator/bin/garda.js gate complete-reviewer-launch'));
        assert.ok(startedOutput.includes(`--reviewer-identity '${fixture.reviewerIdentity}'`));
        assert.ok(startedOutput.includes("--provider-invocation-id 'cursor-subagent-T-693-code'"));
        assert.ok(startedOutput.includes("--attestation-source 'cursor_subagent'"));
        assert.ok(startedOutput.includes("--launch-input-mode 'launch_artifact_path'"));
        assert.ok(startedOutput.includes('--launch-input-artifact-path'));
        assert.ok(startedOutput.includes('--record-invocation'));
        assert.ok(started.logs.some((line) => line.startsWith('CompleteReviewerLaunchCommand: node garda-agent-orchestrator/bin/garda.js gate complete-reviewer-launch')));
        assert.ok(started.logs.some((line) => line.startsWith('RecordReviewerLaunchFailedCommand: node garda-agent-orchestrator/bin/garda.js gate record-reviewer-launch-failed')));
        assert.ok(started.logs.some((line) => line.includes('If the reviewer returns a transport or runtime error')));
        assert.ok(started.logs.some((line) => line.includes('do not run complete-reviewer-launch')));
        assert.equal(started.logs.some((line) => line.startsWith('NextAction:')), false);
        assert.ok(started.logs.some((line) => line.includes('REVIEWER_DELEGATION_STARTED: code')));
        const startedArtifact = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8')) as Record<string, unknown>;
        assert.equal(startedArtifact.attestation_state, 'delegation_started');
        assert.equal(startedArtifact.provider_invocation_id, 'cursor-subagent-T-693-code');
        assert.equal(typeof startedArtifact.delegation_started_at_utc, 'string');
        assert.equal(startedArtifact.launched_at_utc, startedArtifact.delegation_started_at_utc);
        assert.equal(startedArtifact.launch_input_mode, 'launch_artifact_path');

        const events = readTaskTimelineEvents(repoRoot, taskId);
        const startedEvent = events.find((event) => event.event_type === 'REVIEWER_DELEGATION_STARTED');
        assert.ok(startedEvent);
        assert.equal((startedEvent.details as Record<string, unknown>).provider_invocation_id, 'cursor-subagent-T-693-code');
        const reviewExecutionBindings = resolveReviewExecutionRuntimeBindings(
            JSON.parse(fs.readFileSync(fixture.reviewContextPath, 'utf8')) as Record<string, unknown>
        );
        for (const [field, expectedValue] of Object.entries(reviewExecutionBindings)) {
            assert.equal(startedArtifact[field], expectedValue);
            assert.equal((startedEvent.details as Record<string, unknown>)[field], expectedValue);
        }
        assert.equal(
            (startedEvent.details as Record<string, unknown>).delegation_started_at_utc,
            startedArtifact.delegation_started_at_utc
        );

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('record-reviewer-delegation-started rejects a substituted review execution contract binding', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-992-delegation-start-execution-binding-tamper';
        const fixture = await seedPromptBoundReviewFixture({ repoRoot, taskId });
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath: fixture.launchArtifactPath
        });
        const preparedArtifact = JSON.parse(
            fs.readFileSync(fixture.launchArtifactPath, 'utf8')
        ) as Record<string, unknown>;
        fs.writeFileSync(fixture.launchArtifactPath, `${JSON.stringify({
            ...preparedArtifact,
            review_execution_contract_sha256: '0'.repeat(64)
        }, null, 2)}\n`, 'utf8');

        const started = await runCliWithCapturedOutput([
            'gate', 'record-reviewer-delegation-started',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', fixture.reviewerIdentity,
            '--reviewer-launch-artifact-path', fixture.launchArtifactPath,
            '--provider-invocation-id', 'test-invocation-delegation-execution-tamper',
            '--attestation-source', 'test_provider_controller',
            ...launchArtifactInputArgsForTest(fixture.launchArtifactPath),
            '--fork-context', 'false'
        ], { cwd: repoRoot });

        assert.notEqual(started.exitCode, 0);
        assert.ok(
            started.errors.some((line) => line.includes(
                'Reviewer launch artifact review_execution_contract_sha256 does not match the current authenticated review context'
            )),
            started.errors.join('\n')
        );
        const artifactAfterRejection = JSON.parse(
            fs.readFileSync(fixture.launchArtifactPath, 'utf8')
        ) as Record<string, unknown>;
        assert.equal(artifactAfterRejection.attestation_state, 'prepared');
        assert.equal(artifactAfterRejection.provider_invocation_id, undefined);
        assert.equal(
            readTaskTimelineEvents(repoRoot, taskId)
                .some((event) => event.event_type === 'REVIEWER_DELEGATION_STARTED'),
            false
        );

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('serializes concurrent reviewer delegation-start transitions for one immutable attempt', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-693-concurrent-delegation-start';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath: fixture.launchArtifactPath
        });
        const commonArgs = [
            'gate',
            'record-reviewer-delegation-started',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', fixture.reviewerIdentity,
            '--reviewer-launch-artifact-path', fixture.launchArtifactPath,
            '--attestation-source', 'test_provider_controller',
            ...launchArtifactInputArgsForTest(fixture.launchArtifactPath),
            '--fork-context', 'false'
        ];

        const results = await Promise.all([
            runReviewerLaunchCliChild(repoRoot, [
                ...commonArgs,
                '--provider-invocation-id', 'concurrent-start-a'
            ]),
            runReviewerLaunchCliChild(repoRoot, [
                ...commonArgs,
                '--provider-invocation-id', 'concurrent-start-b'
            ])
        ]);

        assert.equal(results.filter((result) => result.exitCode === 0).length, 1);
        assert.equal(results.filter((result) => result.exitCode !== 0).length, 1);
        const launchArtifact = JSON.parse(
            fs.readFileSync(fixture.launchArtifactPath, 'utf8')
        ) as Record<string, unknown>;
        assert.equal(launchArtifact.attestation_state, 'delegation_started');
        assert.ok(
            launchArtifact.provider_invocation_id === 'concurrent-start-a'
            || launchArtifact.provider_invocation_id === 'concurrent-start-b'
        );
        const events = readTaskTimelineEvents(repoRoot, taskId);
        assert.equal(events.filter((event) => event.event_type === 'REVIEWER_DELEGATION_STARTED').length, 1);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('recovers the same delegation start through next-step after the process dies before event append', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-693-delegation-start-crash-recovery';
        disableOptionalQualityChecklistForRecoveryNavigation(repoRoot);
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        runGit(repoRoot, ['add', 'TASK.md']);
        runGit(repoRoot, ['commit', '-m', 'test: baseline task queue']);
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath: fixture.launchArtifactPath
        });
        const delegationStartArgs = [
            'gate',
            'record-reviewer-delegation-started',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', fixture.reviewerIdentity,
            '--reviewer-launch-artifact-path', fixture.launchArtifactPath,
            '--provider-invocation-id', 'delegation-start-crash-recovery-invocation',
            '--attestation-source', 'test_provider_controller',
            ...launchArtifactInputArgsForTest(fixture.launchArtifactPath),
            '--fork-context', 'false'
        ];
        const preparedText = fs.readFileSync(fixture.launchArtifactPath, 'utf8');
        const malformedRecovery = await runCliWithCapturedOutput([
            ...delegationStartArgs, '--recover-publication-sha256', 'A'.repeat(64)
        ], { cwd: repoRoot });
        assert.notEqual(malformedRecovery.exitCode, 0);
        assert.match(malformedRecovery.errors.join('\n'), /requires 64 lowercase hexadecimal characters\. Run next-step again/u);

        const prematureRecovery = await runCliWithCapturedOutput([
            ...delegationStartArgs, '--recover-publication-sha256', fileSha256ForTest(fixture.launchArtifactPath)
        ], { cwd: repoRoot });
        assert.notEqual(prematureRecovery.exitCode, 0);
        assert.match(prematureRecovery.errors.join('\n'), /requires a persisted 'delegation_started' transition\. Run next-step again/u);
        assert.equal(fs.readFileSync(fixture.launchArtifactPath, 'utf8'), preparedText);
        assert.equal(readTaskTimelineEvents(repoRoot, taskId)
            .filter((event) => event.event_type === 'REVIEWER_DELEGATION_STARTED').length, 0);

        const taskEventLockPath = path.join(
            repoRoot,
            'garda-agent-orchestrator',
            'runtime',
            'task-events',
            `.${taskId}.lock`
        );

        const { result: crashedChildResult } = await withFilesystemLockAsync(
            taskEventLockPath,
            {
                timeoutMs: 5_000,
                retryMs: 10,
                staleMs: 60_000,
                ownerLabel: 'delegation-start-crash-recovery-test'
            },
            async () => {
                const execution = spawnReviewerLaunchCliChild(repoRoot, delegationStartArgs);
                await Promise.race([
                    waitForReviewerLaunchArtifactState(
                        fixture.launchArtifactPath,
                        'delegation_started'
                    ),
                    execution.result.then((result) => {
                        throw new Error(
                            `Delegation-start child exited before persisting control state: ` +
                            `${result.stderr || result.stdout}`
                        );
                    })
                ]);
                execution.child.kill();
                return await execution.result;
            }
        );
        assert.notEqual(crashedChildResult.exitCode, 0);
        const persistedStartedArtifactText = fs.readFileSync(
            fixture.launchArtifactPath,
            'utf8'
        );
        assert.equal(
            readTaskTimelineEvents(repoRoot, taskId)
                .filter((event) => event.event_type === 'REVIEWER_DELEGATION_STARTED')
                .length,
            0
        );

        const navigation = await runCliWithCapturedOutput([
            'next-step',
            taskId,
            '--repo-root', repoRoot, '--as-json'
        ], { cwd: repoRoot });
        assert.equal(navigation.exitCode, 0, navigation.errors.join('\n'));
        const route = JSON.parse(navigation.logs.join('\n')) as NextStepResult;
        assert.equal(route.next_gate, 'record-reviewer-delegation-started');
        const command = route.commands[0].command;
        assert.match(
            command,
            /--provider-invocation-id "delegation-start-crash-recovery-invocation"/
        );
        assert.match(command, /--attestation-source "test_provider_controller"/);
        const argv = splitCommandLine(command);
        const recoveryArgs = argv.slice(argv.indexOf('gate'));
        const digestIndex = recoveryArgs.indexOf('--recover-publication-sha256') + 1;
        assert.ok(digestIndex > 0, command);
        assert.equal(recoveryArgs[digestIndex], fileSha256ForTest(fixture.launchArtifactPath));

        const parkedArtifactPath = fixture.launchArtifactPath + '.parked-test';
        fs.renameSync(fixture.launchArtifactPath, parkedArtifactPath);
        try {
            const missingRecovery = await runCliWithCapturedOutput(recoveryArgs, { cwd: repoRoot });
            assert.notEqual(missingRecovery.exitCode, 0);
            assert.match(missingRecovery.errors.join('\n'), /cannot read and hash the launch artifact\. Run next-step again/u);
            assert.equal(fs.existsSync(fixture.launchArtifactPath), false);
        } finally {
            fs.renameSync(parkedArtifactPath, fixture.launchArtifactPath);
        }

        // Even a semantically identical replacement is not the persisted publication the navigator observed.
        fs.writeFileSync(fixture.launchArtifactPath, persistedStartedArtifactText + '\n', 'utf8');
        const staleRecovery = await runCliWithCapturedOutput(recoveryArgs, { cwd: repoRoot });
        assert.notEqual(staleRecovery.exitCode, 0);
        assert.match(staleRecovery.errors.join('\n'), /refused changed artifact bytes\. Run next-step again/u);
        assert.equal(fs.readFileSync(fixture.launchArtifactPath, 'utf8'), persistedStartedArtifactText + '\n');
        assert.equal(readTaskTimelineEvents(repoRoot, taskId)
            .filter((event) => event.event_type === 'REVIEWER_DELEGATION_STARTED').length, 0);
        fs.writeFileSync(fixture.launchArtifactPath, persistedStartedArtifactText, 'utf8');

        const recovered = await runCliWithCapturedOutput(recoveryArgs, { cwd: repoRoot });
        assert.equal(recovered.exitCode, 0, recovered.errors.join('\n'));
        assert.equal(
            fs.readFileSync(fixture.launchArtifactPath, 'utf8'),
            persistedStartedArtifactText,
            'Recovery must retain the original delegation-started artifact and timestamp byte-for-byte.'
        );
        assert.equal(
            readTaskTimelineEvents(repoRoot, taskId)
                .filter((event) => event.event_type === 'REVIEWER_DELEGATION_STARTED')
                .length,
            1
        );

        const idempotentRetry = await runCliWithCapturedOutput(delegationStartArgs, { cwd: repoRoot });
        assert.equal(idempotentRetry.exitCode, 0, idempotentRetry.errors.join('\n'));
        assert.equal(
            readTaskTimelineEvents(repoRoot, taskId)
                .filter((event) => event.event_type === 'REVIEWER_DELEGATION_STARTED')
                .length,
            1
        );

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('serializes concurrent complete and failed terminal transitions for one immutable attempt', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-693-concurrent-terminal-transition';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath: fixture.launchArtifactPath
        });
        await recordReviewerDelegationStartedForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath: fixture.launchArtifactPath,
            providerInvocationId: 'concurrent-terminal-invocation'
        });

        const results = await Promise.all([
            runReviewerLaunchCliChild(repoRoot, [
                'gate',
                'complete-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', fixture.launchArtifactPath,
                '--provider-invocation-id', 'concurrent-terminal-invocation',
                '--attestation-source', 'test_provider_controller',
                ...launchArtifactInputArgsForTest(fixture.launchArtifactPath),
                '--fork-context', 'false'
            ]),
            runReviewerLaunchCliChild(repoRoot, [
                'gate',
                'record-reviewer-launch-failed',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', fixture.launchArtifactPath,
                '--provider-invocation-id', 'concurrent-terminal-invocation',
                '--failure-reason', 'Provider transport failed during concurrent terminal transition.'
            ])
        ]);

        assert.equal(results.filter((result) => result.exitCode === 0).length, 1);
        assert.equal(results.filter((result) => result.exitCode !== 0).length, 1);
        const launchArtifact = JSON.parse(
            fs.readFileSync(fixture.launchArtifactPath, 'utf8')
        ) as Record<string, unknown>;
        assert.ok(
            launchArtifact.attestation_state === 'launched'
            || launchArtifact.attestation_state === 'launch_failed'
        );
        const events = readTaskTimelineEvents(repoRoot, taskId);
        assert.equal(
            events.filter((event) => (
                event.event_type === 'REVIEWER_LAUNCH_COMPLETED'
                || event.event_type === 'REVIEWER_LAUNCH_FAILED'
            )).length,
            1
        );

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('recovers the same completion after the process dies between artifact write and event append', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-693-completion-crash-recovery';
        disableOptionalQualityChecklistForRecoveryNavigation(repoRoot);
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        runGit(repoRoot, ['add', 'TASK.md']);
        runGit(repoRoot, ['commit', '-m', 'test: baseline task queue']);
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath: fixture.launchArtifactPath
        });
        await recordReviewerDelegationStartedForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath: fixture.launchArtifactPath,
            providerInvocationId: 'completion-crash-recovery-invocation',
            attestationSource: 'test_provider_controller'
        });
        const completionArgs = [
            'gate',
            'complete-reviewer-launch',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', fixture.reviewerIdentity,
            '--reviewer-launch-artifact-path', fixture.launchArtifactPath,
            '--provider-invocation-id', 'completion-crash-recovery-invocation',
            '--attestation-source', 'test_provider_controller',
            ...launchArtifactInputArgsForTest(fixture.launchArtifactPath),
            '--fork-context', 'false'
        ];
        const startedText = fs.readFileSync(fixture.launchArtifactPath, 'utf8');
        const prematureRecovery = await runCliWithCapturedOutput([
            ...completionArgs, '--recover-publication-sha256', fileSha256ForTest(fixture.launchArtifactPath)
        ], { cwd: repoRoot });
        assert.notEqual(prematureRecovery.exitCode, 0);
        assert.match(prematureRecovery.errors.join('\n'), /requires a persisted 'launched' transition\. Run next-step again/u);
        assert.equal(fs.readFileSync(fixture.launchArtifactPath, 'utf8'), startedText);
        assert.equal(readTaskTimelineEvents(repoRoot, taskId)
            .filter((event) => event.event_type === 'REVIEWER_LAUNCH_COMPLETED').length, 0);

        const outputPath = String((JSON.parse(startedText) as Record<string, unknown>).review_output_path);
        assert.ok(path.isAbsolute(outputPath));
        fs.writeFileSync(outputPath, '# Returned reviewer report\n', 'utf8');
        const taskEventLockPath = path.join(
            repoRoot,
            'garda-agent-orchestrator',
            'runtime',
            'task-events',
            `.${taskId}.lock`
        );

        const { result: crashedChildResult } = await withFilesystemLockAsync(
            taskEventLockPath,
            {
                timeoutMs: 5_000,
                retryMs: 10,
                staleMs: 60_000,
                ownerLabel: 'completion-crash-recovery-test'
            },
            async () => {
                const execution = spawnReviewerLaunchCliChild(repoRoot, completionArgs);
                await Promise.race([
                    waitForReviewerLaunchArtifactState(
                        fixture.launchArtifactPath,
                        'launched'
                    ),
                    execution.result.then((result) => {
                        throw new Error(
                            `Completion child exited before persisting control state: ` +
                            `${result.stderr || result.stdout}`
                        );
                    })
                ]);
                execution.child.kill();
                return await execution.result;
            }
        );
        assert.notEqual(crashedChildResult.exitCode, 0);
        const persistedLaunchedArtifactText = fs.readFileSync(
            fixture.launchArtifactPath,
            'utf8'
        );
        const persistedLaunchedArtifact = JSON.parse(
            persistedLaunchedArtifactText
        ) as Record<string, unknown>;
        assert.equal(persistedLaunchedArtifact.attestation_state, 'launched');
        assert.equal(
            readTaskTimelineEvents(repoRoot, taskId)
                .filter((event) => event.event_type === 'REVIEWER_LAUNCH_COMPLETED')
                .length,
            0
        );

        const navigation = await runCliWithCapturedOutput([
            'next-step',
            taskId,
            '--repo-root', repoRoot, '--as-json'
        ], { cwd: repoRoot });
        assert.equal(navigation.exitCode, 0, navigation.errors.join('\n'));
        const route = JSON.parse(navigation.logs.join('\n')) as NextStepResult;
        assert.equal(route.next_gate, 'complete-reviewer-launch');
        const command = route.commands[0].command;
        assert.match(
            command,
            /--provider-invocation-id "completion-crash-recovery-invocation"/
        );
        assert.match(command, /--attestation-source "test_provider_controller"/);
        const argv = splitCommandLine(command);
        const recoveryArgs = argv.slice(argv.indexOf('gate'));
        const digestIndex = recoveryArgs.indexOf('--recover-publication-sha256') + 1;
        assert.ok(digestIndex > 0, command);
        assert.equal(recoveryArgs[digestIndex], fileSha256ForTest(fixture.launchArtifactPath));

        fs.writeFileSync(fixture.launchArtifactPath, persistedLaunchedArtifactText + '\n', 'utf8');
        const staleRecovery = await runCliWithCapturedOutput(recoveryArgs, { cwd: repoRoot });
        assert.notEqual(staleRecovery.exitCode, 0);
        assert.match(staleRecovery.errors.join('\n'), /refused changed artifact bytes\. Run next-step again/u);
        assert.equal(fs.readFileSync(fixture.launchArtifactPath, 'utf8'), persistedLaunchedArtifactText + '\n');
        assert.equal(readTaskTimelineEvents(repoRoot, taskId)
            .filter((event) => event.event_type === 'REVIEWER_LAUNCH_COMPLETED').length, 0);
        fs.writeFileSync(fixture.launchArtifactPath, persistedLaunchedArtifactText, 'utf8');

        const recovered = await runCliWithCapturedOutput(recoveryArgs, { cwd: repoRoot });
        assert.equal(recovered.exitCode, 0, recovered.errors.join('\n'));
        assert.equal(
            fs.readFileSync(fixture.launchArtifactPath, 'utf8'),
            persistedLaunchedArtifactText,
            'Recovery must retain the original completed artifact and timestamp byte-for-byte.'
        );
        assert.equal(
            readTaskTimelineEvents(repoRoot, taskId)
                .filter((event) => event.event_type === 'REVIEWER_LAUNCH_COMPLETED')
                .length,
            1
        );

        const idempotentRetry = await runCliWithCapturedOutput(completionArgs, { cwd: repoRoot });
        assert.equal(idempotentRetry.exitCode, 0, idempotentRetry.errors.join('\n'));
        assert.equal(
            readTaskTimelineEvents(repoRoot, taskId)
                .filter((event) => event.event_type === 'REVIEWER_LAUNCH_COMPLETED')
                .length,
            1,
            'Retry after durable completion telemetry must not append a duplicate event.'
        );

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('record-reviewer-delegation-started rejects control and handoff hash substitution after the input was pinned', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-693-delegation-started-pinned-input-tamper';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath: fixture.launchArtifactPath
        });
        const preparedArtifact = JSON.parse(
            fs.readFileSync(fixture.launchArtifactPath, 'utf8')
        ) as Record<string, unknown>;
        const launchInputArtifactPath = String(preparedArtifact.reviewer_launch_input_artifact_path)
            .replace(/\//g, path.sep);
        const launchInputArtifact = JSON.parse(
            fs.readFileSync(launchInputArtifactPath, 'utf8')
        ) as Record<string, unknown>;
        fs.writeFileSync(
            launchInputArtifactPath,
            `${JSON.stringify({ ...launchInputArtifact, substituted_after_pin: true }, null, 2)}\n`,
            'utf8'
        );
        const substitutedInputSha256 = fileSha256ForTest(launchInputArtifactPath);
        fs.writeFileSync(
            fixture.launchArtifactPath,
            `${JSON.stringify({
                ...preparedArtifact,
                reviewer_launch_input_artifact_sha256: substitutedInputSha256
            }, null, 2)}\n`,
            'utf8'
        );

        const started = await runCliWithCapturedOutput([
            'gate',
            'record-reviewer-delegation-started',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', fixture.reviewerIdentity,
            '--reviewer-launch-artifact-path', fixture.launchArtifactPath,
            '--provider-invocation-id', 'cursor-subagent-pinned-input-tamper',
            '--attestation-source', 'cursor_subagent',
            '--launch-input-mode', 'launch_artifact_path',
            '--launch-input-sha256', substitutedInputSha256,
            '--launch-input-artifact-path', launchInputArtifactPath,
            '--fork-context', 'false'
        ], { cwd: repoRoot });

        assert.notEqual(started.exitCode, 0);
        assert.ok(
            started.errors.some((line) => line.includes('reviewer launch input pin telemetry mismatch')),
            started.errors.join('\n')
        );
        const artifactAfterRejection = JSON.parse(
            fs.readFileSync(fixture.launchArtifactPath, 'utf8')
        ) as Record<string, unknown>;
        assert.equal(artifactAfterRejection.attestation_state, 'prepared');
        assert.equal(artifactAfterRejection.provider_invocation_id, undefined);
        assert.equal(
            readTaskTimelineEvents(repoRoot, taskId)
                .some((event) => event.event_type === 'REVIEWER_DELEGATION_STARTED'),
            false
        );

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch rejects control and handoff hash substitution after delegation started', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-693-complete-pinned-input-tamper';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath: fixture.launchArtifactPath
        });
        await recordReviewerDelegationStartedForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath: fixture.launchArtifactPath,
            providerInvocationId: 'cursor-subagent-complete-pinned-input-tamper',
            attestationSource: 'cursor_subagent'
        });
        const startedArtifact = JSON.parse(
            fs.readFileSync(fixture.launchArtifactPath, 'utf8')
        ) as Record<string, unknown>;
        const launchInputArtifactPath = String(startedArtifact.reviewer_launch_input_artifact_path)
            .replace(/\//g, path.sep);
        const launchInputArtifact = JSON.parse(
            fs.readFileSync(launchInputArtifactPath, 'utf8')
        ) as Record<string, unknown>;
        fs.writeFileSync(
            launchInputArtifactPath,
            `${JSON.stringify({ ...launchInputArtifact, substituted_after_delegation_start: true }, null, 2)}\n`,
            'utf8'
        );
        const substitutedInputSha256 = fileSha256ForTest(launchInputArtifactPath);
        fs.writeFileSync(
            fixture.launchArtifactPath,
            `${JSON.stringify({
                ...startedArtifact,
                reviewer_launch_input_artifact_sha256: substitutedInputSha256,
                launch_input_sha256: substitutedInputSha256,
                launch_input_artifact_sha256: substitutedInputSha256
            }, null, 2)}\n`,
            'utf8'
        );

        const complete = await runCliWithCapturedOutput([
            'gate',
            'complete-reviewer-launch',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', fixture.reviewerIdentity,
            '--reviewer-launch-artifact-path', fixture.launchArtifactPath,
            '--provider-invocation-id', 'cursor-subagent-complete-pinned-input-tamper',
            '--attestation-source', 'cursor_subagent',
            '--launch-input-mode', 'launch_artifact_path',
            '--launch-input-sha256', substitutedInputSha256,
            '--launch-input-artifact-path', launchInputArtifactPath,
            '--fork-context', 'false'
        ], { cwd: repoRoot });

        assert.notEqual(complete.exitCode, 0);
        assert.ok(
            complete.errors.some((line) => line.includes('reviewer launch input pin telemetry mismatch')),
            complete.errors.join('\n')
        );
        const artifactAfterRejection = JSON.parse(
            fs.readFileSync(fixture.launchArtifactPath, 'utf8')
        ) as Record<string, unknown>;
        assert.equal(artifactAfterRejection.attestation_state, 'delegation_started');
        assert.equal(
            readTaskTimelineEvents(repoRoot, taskId)
                .some((event) => event.event_type === 'REVIEWER_LAUNCH_COMPLETED'),
            false
        );

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('record-reviewer-launch-failed terminally closes the immutable attempt before recovery', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-979-22-explicit-launch-failure';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath: fixture.launchArtifactPath
        });
        const preparedArtifact = JSON.parse(fs.readFileSync(fixture.launchArtifactPath, 'utf8')) as Record<string, unknown>;
        const attemptId = String(preparedArtifact.reviewer_launch_attempt_id);
        await recordReviewerDelegationStartedForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath: fixture.launchArtifactPath,
            providerInvocationId: 'test-invocation-explicit-failure'
        });

        const failure = await runCliWithCapturedOutput([
            'gate',
            'record-reviewer-launch-failed',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', fixture.reviewerIdentity,
            '--reviewer-launch-artifact-path', fixture.launchArtifactPath,
            '--provider-invocation-id', 'test-invocation-explicit-failure',
            '--failure-reason', 'Provider terminated the delegated reviewer before output was available.'
        ], { cwd: repoRoot });

        assert.equal(failure.exitCode, 0, failure.errors.join('\n'));
        assert.ok(failure.logs.some((line) => line.includes('REVIEWER_LAUNCH_FAILED: code')));
        const failedArtifact = JSON.parse(fs.readFileSync(fixture.launchArtifactPath, 'utf8')) as Record<string, unknown>;
        assert.equal(failedArtifact.attestation_state, 'launch_failed');
        assert.equal(failedArtifact.reviewer_launch_attempt_id, attemptId);
        assert.equal(failedArtifact.provider_invocation_id, 'test-invocation-explicit-failure');
        assert.equal(
            failedArtifact.launch_failure_reason,
            'Provider terminated the delegated reviewer before output was available.'
        );
        assert.equal(Number.isNaN(Date.parse(String(failedArtifact.launch_failed_at_utc))), false);
        const failureEvent = readTaskTimelineEvents(repoRoot, taskId)
            .find((event) => event.event_type === 'REVIEWER_LAUNCH_FAILED');
        assert.ok(failureEvent);
        assert.equal((failureEvent.details as Record<string, unknown>).reviewer_launch_attempt_id, attemptId);
        const reviewExecutionBindings = resolveReviewExecutionRuntimeBindings(
            JSON.parse(fs.readFileSync(fixture.reviewContextPath, 'utf8')) as Record<string, unknown>
        );
        for (const [field, expectedValue] of Object.entries(reviewExecutionBindings)) {
            assert.equal(failedArtifact[field], expectedValue);
            assert.equal((failureEvent.details as Record<string, unknown>)[field], expectedValue);
        }

        const complete = await runCliWithCapturedOutput([
            'gate',
            'complete-reviewer-launch',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', fixture.reviewerIdentity,
            '--reviewer-launch-artifact-path', fixture.launchArtifactPath,
            '--provider-invocation-id', 'test-invocation-explicit-failure',
            '--attestation-source', 'test_provider_controller',
            ...launchArtifactInputArgsForTest(fixture.launchArtifactPath),
            '--fork-context', 'false'
        ], { cwd: repoRoot });
        assert.notEqual(complete.exitCode, 0);
        assert.ok(
            complete.errors.some((line) => line.includes('attestation_state must be one of: delegation_started')),
            complete.errors.join('\n')
        );

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('record-reviewer-launch-failed rejects a substituted review execution contract binding', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-992-launch-failed-execution-binding-tamper';
        const fixture = await seedPromptBoundReviewFixture({ repoRoot, taskId });
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath: fixture.launchArtifactPath
        });
        await recordReviewerDelegationStartedForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath: fixture.launchArtifactPath,
            providerInvocationId: 'test-invocation-failure-execution-tamper'
        });
        const startedArtifact = JSON.parse(
            fs.readFileSync(fixture.launchArtifactPath, 'utf8')
        ) as Record<string, unknown>;
        fs.writeFileSync(fixture.launchArtifactPath, `${JSON.stringify({
            ...startedArtifact,
            review_execution_contract_sha256: '0'.repeat(64)
        }, null, 2)}\n`, 'utf8');

        const failure = await runCliWithCapturedOutput([
            'gate', 'record-reviewer-launch-failed',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', fixture.reviewerIdentity,
            '--reviewer-launch-artifact-path', fixture.launchArtifactPath,
            '--provider-invocation-id', 'test-invocation-failure-execution-tamper',
            '--failure-reason', 'Provider terminated before reviewer output was available.'
        ], { cwd: repoRoot });

        assert.notEqual(failure.exitCode, 0);
        assert.ok(
            failure.errors.some((line) => line.includes(
                'Reviewer launch artifact review_execution_contract_sha256 does not match the current authenticated review context'
            )),
            failure.errors.join('\n')
        );
        const artifactAfterRejection = JSON.parse(
            fs.readFileSync(fixture.launchArtifactPath, 'utf8')
        ) as Record<string, unknown>;
        assert.equal(artifactAfterRejection.attestation_state, 'delegation_started');
        assert.equal(
            readTaskTimelineEvents(repoRoot, taskId)
                .some((event) => event.event_type === 'REVIEWER_LAUNCH_FAILED'),
            false
        );

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('recovers a durable failed artifact without duplicating failed-launch telemetry', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-979-22-failed-transition-recovery';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath: fixture.launchArtifactPath
        });
        await recordReviewerDelegationStartedForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath: fixture.launchArtifactPath,
            providerInvocationId: 'test-invocation-failed-transition-recovery'
        });

        const failureReason = 'Provider terminated before failed-launch telemetry could be appended.';
        const launchFailedAtUtc = '2026-07-29T12:00:00.000Z';
        const startedArtifact = JSON.parse(
            fs.readFileSync(fixture.launchArtifactPath, 'utf8')
        ) as Record<string, unknown>;
        const persistedFailedArtifact = {
            ...startedArtifact,
            attestation_state: 'launch_failed',
            launch_failure_reason: failureReason,
            launch_failed_at_utc: launchFailedAtUtc,
            launch_failure_recorded_by: 'record-reviewer-launch-failed'
        };
        const failureArgs = [
            'gate',
            'record-reviewer-launch-failed',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', fixture.reviewerIdentity,
            '--reviewer-launch-artifact-path', fixture.launchArtifactPath,
            '--provider-invocation-id', 'test-invocation-failed-transition-recovery',
            '--failure-reason', failureReason
        ];

        const forgedRecoveryArtifactText = `${JSON.stringify({
            ...persistedFailedArtifact,
            launch_failure_recorded_by: 'forged-recovery-writer'
        }, null, 2)}\n`;
        fs.writeFileSync(fixture.launchArtifactPath, forgedRecoveryArtifactText, 'utf8');
        const forgedRecoveryProvenance = await runCliWithCapturedOutput(failureArgs, { cwd: repoRoot });
        assert.notEqual(forgedRecoveryProvenance.exitCode, 0);
        assert.ok(
            forgedRecoveryProvenance.errors.some((line) => line.includes(
                'invalid immutable launch_failure_recorded_by'
            )),
            forgedRecoveryProvenance.errors.join('\n')
        );
        assert.equal(
            readTaskTimelineEvents(repoRoot, taskId)
                .filter((event) => event.event_type === 'REVIEWER_LAUNCH_FAILED')
                .length,
            0
        );
        assert.equal(fs.readFileSync(fixture.launchArtifactPath, 'utf8'), forgedRecoveryArtifactText);

        fs.writeFileSync(
            fixture.launchArtifactPath,
            `${JSON.stringify(persistedFailedArtifact, null, 2)}\n`,
            'utf8'
        );

        const recovered = await runCliWithCapturedOutput(failureArgs, { cwd: repoRoot });
        assert.equal(recovered.exitCode, 0, recovered.errors.join('\n'));
        assert.equal(
            readTaskTimelineEvents(repoRoot, taskId)
                .filter((event) => event.event_type === 'REVIEWER_LAUNCH_FAILED')
                .length,
            1
        );
        const recoveredArtifactText = fs.readFileSync(fixture.launchArtifactPath, 'utf8');
        const recoveredArtifact = JSON.parse(recoveredArtifactText) as Record<string, unknown>;
        assert.equal(recoveredArtifact.launch_failed_at_utc, launchFailedAtUtc);

        const repeated = await runCliWithCapturedOutput(failureArgs, { cwd: repoRoot });
        assert.equal(repeated.exitCode, 0, repeated.errors.join('\n'));
        assert.equal(fs.readFileSync(fixture.launchArtifactPath, 'utf8'), recoveredArtifactText);
        assert.equal(
            readTaskTimelineEvents(repoRoot, taskId)
                .filter((event) => event.event_type === 'REVIEWER_LAUNCH_FAILED')
                .length,
            1
        );

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('record-reviewer-launch-failed closes an immutable attempt after the canonical context is superseded', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-979-33-superseded-launch-context';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath: fixture.launchArtifactPath
        });
        await recordReviewerDelegationStartedForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath: fixture.launchArtifactPath,
            providerInvocationId: 'test-invocation-superseded-context'
        });
        const startedArtifact = JSON.parse(fs.readFileSync(fixture.launchArtifactPath, 'utf8')) as Record<string, unknown>;
        const launchContextSha256 = String(startedArtifact.review_context_sha256);

        fs.writeFileSync(fixture.reviewContextPath, '{"superseded":true}\n', 'utf8');
        const currentContextSha256 = fileSha256ForTest(fixture.reviewContextPath);
        assert.notEqual(currentContextSha256, launchContextSha256);

        const failure = await runCliWithCapturedOutput([
            'gate',
            'record-reviewer-launch-failed',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', fixture.reviewerIdentity,
            '--reviewer-launch-artifact-path', fixture.launchArtifactPath,
            '--provider-invocation-id', 'test-invocation-superseded-context',
            '--failure-reason', 'The delegated reviewer stopped before the canonical context was rebuilt.'
        ], { cwd: repoRoot });

        assert.equal(failure.exitCode, 0, failure.errors.join('\n'));
        const failedArtifact = JSON.parse(fs.readFileSync(fixture.launchArtifactPath, 'utf8')) as Record<string, unknown>;
        assert.equal(failedArtifact.attestation_state, 'launch_failed');
        const failureEvent = readTaskTimelineEvents(repoRoot, taskId)
            .find((event) => event.event_type === 'REVIEWER_LAUNCH_FAILED');
        assert.ok(failureEvent);
        assert.equal(
            (failureEvent.details as Record<string, unknown>).review_context_sha256,
            launchContextSha256
        );
        assert.notEqual(
            (failureEvent.details as Record<string, unknown>).review_context_sha256,
            currentContextSha256
        );

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('record-reviewer-delegation-started preserves copy-paste launch mode in completion command', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-693-delegation-copy-paste-command';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        const launchArtifactPath = fixture.launchArtifactPath;
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath
        });
        const preparedArtifact = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8')) as Record<string, unknown>;
        const copyPastePrompt = String(preparedArtifact.copy_paste_reviewer_launch_prompt);
        const copyPastePromptSha256 = stringSha256(copyPastePrompt);

        const started = await runCliWithCapturedOutput([
            'gate',
            'record-reviewer-delegation-started',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', fixture.reviewerIdentity,
            '--reviewer-launch-artifact-path', launchArtifactPath,
            '--provider-invocation-id', 'cursor-copy-paste-693',
            '--attestation-source', 'cursor_subagent',
            '--launch-input-mode', 'copy_paste_prompt',
            '--launch-input-sha256', copyPastePromptSha256,
            '--fork-context', 'false'
        ], { cwd: repoRoot });

        assert.equal(started.exitCode, 0, started.errors.join('\n'));
        const startedOutput = started.logs.join('\n');
        assert.ok(startedOutput.includes('  Command: node garda-agent-orchestrator/bin/garda.js gate complete-reviewer-launch'));
        assert.ok(startedOutput.includes("--launch-input-mode 'copy_paste_prompt'"));
        assert.ok(startedOutput.includes(`--launch-input-sha256 '${copyPastePromptSha256}'`));
        assert.equal(startedOutput.includes('--launch-input-artifact-path'), false);
        const startedArtifact = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8')) as Record<string, unknown>;
        assert.equal(startedArtifact.launch_input_mode, 'copy_paste_prompt');
        assert.equal(startedArtifact.launch_input_sha256, copyPastePromptSha256);
        assert.equal(startedArtifact.launch_input_artifact_path, undefined);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch handoff command single-quotes shell-substitution metacharacters', () => {
        const escapedApostrophe = process.platform === 'win32' ? "''" : "'\\''";
        const command = buildCompleteReviewerLaunchCommand({
            repoRoot: 'D:/repo',
            taskId: 'T-693',
            reviewType: 'code',
            reviewerExecutionMode: 'delegated_subagent',
            reviewerIdentity: 'agent:reviewer-$(whoami)`x`"q";echo pwn;\'tail',
            reviewContextPath: 'D:/repo/garda-agent-orchestrator/runtime/reviews/T-693-code-review-context.json',
            reviewerLaunchArtifactPath: 'D:/repo/garda-agent-orchestrator/runtime/tmp/reviews/T-693/code/reviewer-launch.json',
            providerInvocationId: 'provider-$(whoami)`x`"q";echo pwn;\'tail',
            attestationSource: 'codex_$(whoami)`x`"q";echo pwn;\'tail',
            launchInputMode: 'copy_paste_prompt',
            launchInputSha256: 'a'.repeat(64),
            forkContext: false,
            recordInvocation: true
        });

        assert.ok(command.includes(`--reviewer-identity 'agent:reviewer-$(whoami)\`x\`"q";echo pwn;${escapedApostrophe}tail'`));
        assert.ok(command.includes(`--provider-invocation-id 'provider-$(whoami)\`x\`"q";echo pwn;${escapedApostrophe}tail'`));
        assert.ok(command.includes(`--attestation-source 'codex_$(whoami)\`x\`"q";echo pwn;${escapedApostrophe}tail'`));
        assert.ok(command.includes("--launch-input-mode 'copy_paste_prompt'"));
        assert.equal(command.includes('--launch-input-artifact-path'), false);
        assert.ok(!command.includes('--reviewer-identity "'));
        assert.ok(!command.includes('--provider-invocation-id "'));
        assert.ok(!command.includes('--attestation-source "'));
    });

    it('record-reviewer-delegation-started fails closed when no-delegate mode is active', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-693-delegation-started-no-delegate';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        const launchArtifactPath = fixture.launchArtifactPath;
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath
        });

        const previousNoDelegate = process.env[GARDA_NO_DELEGATE_ENV];
        process.env[GARDA_NO_DELEGATE_ENV] = '1';
        try {
            const started = await runCliWithCapturedOutput([
                'gate',
                'record-reviewer-delegation-started',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath,
                '--provider-invocation-id', 'cursor-subagent-T-693-no-delegate-code',
                '--attestation-source', 'cursor_subagent',
                ...launchArtifactInputArgsForTest(launchArtifactPath),
                '--fork-context', 'false'
            ], { cwd: repoRoot });

            assert.notEqual(started.exitCode, 0);
            assert.ok(
                started.errors.some((line) => line.includes("Reviewer delegation start for review 'code' is blocked")),
                started.errors.join('\n')
            );
            assert.ok(
                started.errors.some((line) => line.includes('GARDA_NO_DELEGATE is active')),
                started.errors.join('\n')
            );
        } finally {
            if (previousNoDelegate === undefined) {
                delete process.env[GARDA_NO_DELEGATE_ENV];
            } else {
                process.env[GARDA_NO_DELEGATE_ENV] = previousNoDelegate;
            }
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('complete-reviewer-launch accepts planned routing identity after delegation rebind', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-776-F1-planned-complete';
        const plannedReviewerIdentity = `agent:pending:${taskId}-code`;
        const resolvedReviewerIdentity = 'agent:cursor-planned-complete-reviewer';
        const fixture = await seedRoutedReviewerLaunchFixture({
            repoRoot,
            taskId,
            reviewerIdentity: plannedReviewerIdentity
        });
        const launchArtifactPath = fixture.launchArtifactPath;

        const prepare = await runCliWithCapturedOutput([
            'gate',
            'prepare-reviewer-launch',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-launch-artifact-path', launchArtifactPath
        ], { cwd: repoRoot });
        assert.equal(prepare.exitCode, 0, prepare.errors.join('\n'));

        const launchInputArtifactPath = path.join(path.dirname(launchArtifactPath), 'reviewer-launch-input.json');
        const launchInputSha256 = fileSha256ForTest(launchInputArtifactPath);
        const started = await runCliWithCapturedOutput([
            'gate',
            'record-reviewer-delegation-started',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', resolvedReviewerIdentity,
            '--reviewer-launch-artifact-path', launchArtifactPath,
            '--provider-invocation-id', 'cursor-subagent-planned-complete',
            '--attestation-source', 'cursor_subagent',
            '--launch-input-mode', 'launch_artifact_path',
            '--launch-input-artifact-path', launchInputArtifactPath,
            '--launch-input-sha256', launchInputSha256,
            '--fork-context', 'false'
        ], { cwd: repoRoot });
        assert.equal(started.exitCode, 0, started.errors.join('\n'));
        const startedArtifact = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8')) as Record<string, unknown>;
        assert.ok(
            String(startedArtifact.record_invocation_command).includes(resolvedReviewerIdentity),
            'delegation rebind must refresh record_invocation_command with resolved reviewer identity'
        );
        assert.ok(
            !String(startedArtifact.record_invocation_command).includes(plannedReviewerIdentity),
            'delegation rebind must not leave planned identity in record_invocation_command'
        );

        const complete = await runCliWithCapturedOutput([
            'gate',
            'complete-reviewer-launch',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', resolvedReviewerIdentity,
            '--reviewer-launch-artifact-path', launchArtifactPath,
            '--attestation-source', 'cursor_subagent',
            '--launch-input-mode', 'launch_artifact_path',
            '--launch-input-artifact-path', launchInputArtifactPath,
            '--launch-input-sha256', launchInputSha256,
            '--fork-context', 'false',
            '--record-invocation'
        ], { cwd: repoRoot });

        assert.equal(complete.exitCode, 0, complete.errors.join('\n'));
        const completeOutput = complete.logs.join('\n');
        assert.ok(complete.logs[0]?.startsWith('Next action:\n'));
        assert.ok(completeOutput.includes('  Gate: complete-reviewer-launch'));
        assert.ok(completeOutput.includes('  Do: Record delegated review result'));
        assert.ok(completeOutput.includes('  Command: node garda-agent-orchestrator/bin/garda.js gate record-review-result'));
        assert.equal(complete.logs.some((line) => line.startsWith('NextAction:')), false);
        assert.ok(complete.logs.some((line) => line.includes('REVIEWER_LAUNCH_COMPLETED: code')));
        const completedArtifact = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8')) as Record<string, unknown>;
        assert.equal(completedArtifact.attestation_state, 'launched');
        assert.equal(completedArtifact.reviewer_identity, resolvedReviewerIdentity);
        assert.equal(completedArtifact.planned_reviewer_identity, plannedReviewerIdentity);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch preserves immutable launch input artifact provenance', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-680-launch-input-artifact';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        const launchArtifactPath = fixture.launchArtifactPath;
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath
        });

        const preparedLaunchArtifactSha256 = fileSha256ForTest(launchArtifactPath);
        const preparedArtifact = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8')) as Record<string, unknown>;
        const launchInputArtifactPath = String(preparedArtifact.reviewer_launch_input_artifact_path);
        const pinnedInputArtifactSha256 = String(preparedArtifact.reviewer_launch_input_artifact_sha256);
        assert.ok(launchInputArtifactPath.endsWith('/reviewer-launch-input.json'));
        assert.equal(fileSha256ForTest(launchInputArtifactPath), pinnedInputArtifactSha256);
        assert.notEqual(preparedLaunchArtifactSha256, pinnedInputArtifactSha256);
        await recordReviewerDelegationStartedForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath,
            providerInvocationId: 'test-invocation-680-input',
            attestationSource: 'codex_spawn_agent'
        });

        const complete = await runCliWithCapturedOutput([
            'gate',
            'complete-reviewer-launch',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', fixture.reviewerIdentity,
            '--reviewer-launch-artifact-path', launchArtifactPath,
            '--provider-invocation-id', 'test-invocation-680-input',
            '--attestation-source', 'codex_spawn_agent',
            '--launch-input-mode', 'launch_artifact_path',
            '--launch-input-artifact-path', launchInputArtifactPath,
            '--launch-input-sha256', pinnedInputArtifactSha256,
            '--fork-context', 'false',
            '--record-invocation'
        ], { cwd: repoRoot });

        assert.equal(complete.exitCode, 0, complete.errors.join('\n'));
        const completeOutput = complete.logs.join('\n');
        assert.ok(complete.logs[0]?.startsWith('Next action:\n'));
        assert.ok(completeOutput.includes('  Gate: complete-reviewer-launch'));
        assert.ok(completeOutput.includes('  Command: node garda-agent-orchestrator/bin/garda.js gate record-review-result'));
        assert.equal(complete.logs.some((line) => line.startsWith('NextAction:')), false);
        const completedArtifact = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8')) as Record<string, unknown>;
        const completedLaunchArtifactSha256 = fileSha256ForTest(launchArtifactPath);
        assert.notEqual(completedLaunchArtifactSha256, preparedLaunchArtifactSha256);
        assert.equal(fileSha256ForTest(launchInputArtifactPath), pinnedInputArtifactSha256);
        assert.equal(completedArtifact.launch_input_artifact_path, launchInputArtifactPath);
        assert.equal(completedArtifact.launch_input_artifact_sha256, pinnedInputArtifactSha256);
        assert.equal(completedArtifact.prepared_reviewer_launch_artifact_sha256, pinnedInputArtifactSha256);
        assert.ok(complete.logs.some((line) => line.includes(`LaunchArtifactSha256: ${completedLaunchArtifactSha256}`)));
        assert.ok(complete.logs.some((line) => line.includes(`LaunchInputArtifactPath: ${launchInputArtifactPath}`)));
        assert.ok(complete.logs.some((line) => line.includes(`LaunchInputArtifactSha256: ${pinnedInputArtifactSha256}`)));
        const recordResultCommand = complete.logs.find((line) => line.startsWith('RecordReviewResultCommand: ')) || '';
        const reviewOutputPath = String(completedArtifact.review_output_path);
        assert.ok(recordResultCommand.includes('node garda-agent-orchestrator/bin/garda.js gate record-review-result'));
        assert.ok(recordResultCommand.includes(`--task-id "${taskId}"`));
        assert.ok(recordResultCommand.includes('--review-type "code"'));
        assert.ok(recordResultCommand.includes(`--preflight-path "${path.relative(repoRoot, fixture.preflightPath).replace(/\\/g, '/')}"`));
        assert.ok(recordResultCommand.includes(`--review-context-path "${path.relative(repoRoot, fixture.reviewContextPath).replace(/\\/g, '/')}"`));
        assert.ok(recordResultCommand.includes(`--review-output-path "${path.relative(repoRoot, reviewOutputPath).replace(/\\/g, '/')}"`));
        assert.ok(recordResultCommand.includes('--reviewer-execution-mode "delegated_subagent"'));
        assert.ok(recordResultCommand.includes(`--reviewer-identity "${fixture.reviewerIdentity}"`));
        const events = readTaskTimelineEvents(repoRoot, taskId);
        assert.equal(events.filter((event) => event.event_type === 'REVIEWER_INVOCATION_ATTESTED').length, 1);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch prints an explicit placeholder when review output path is missing', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-716-missing-output-source';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        const launchArtifactPath = fixture.launchArtifactPath;
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath
        });
        await recordReviewerDelegationStartedForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath,
            providerInvocationId: 'test-invocation-716-missing-output',
            attestationSource: 'codex_spawn_agent'
        });

        const artifactWithoutOutputPath = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8')) as Record<string, unknown>;
        delete artifactWithoutOutputPath.review_output_path;
        delete artifactWithoutOutputPath.reviewOutputPath;
        fs.writeFileSync(launchArtifactPath, JSON.stringify(artifactWithoutOutputPath, null, 2) + '\n', 'utf8');

        const complete = await runCliWithCapturedOutput([
            'gate',
            'complete-reviewer-launch',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', fixture.reviewerIdentity,
            '--reviewer-launch-artifact-path', launchArtifactPath,
            '--provider-invocation-id', 'test-invocation-716-missing-output',
            '--attestation-source', 'codex_spawn_agent',
            ...launchArtifactInputArgsForTest(launchArtifactPath),
            '--fork-context', 'false',
            '--record-invocation'
        ], { cwd: repoRoot });

        assert.equal(complete.exitCode, 0, complete.errors.join('\n'));
        const recordResultCommand = complete.logs.find((line) => line.startsWith('RecordReviewResultCommand: ')) || '';
        assert.ok(recordResultCommand.includes('--review-output-path "<ReviewOutputPath>"'), recordResultCommand);
        assert.ok(!recordResultCommand.includes('--review-output-stdin'));

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch does not print record-review-result when canonical preflight is missing', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-716-missing-preflight';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        const launchArtifactPath = fixture.launchArtifactPath;
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath
        });
        await recordReviewerDelegationStartedForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath,
            providerInvocationId: 'test-invocation-716-missing-preflight',
            attestationSource: 'codex_spawn_agent'
        });
        fs.rmSync(fixture.preflightPath, { force: true });

        const complete = await runCliWithCapturedOutput([
            'gate',
            'complete-reviewer-launch',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', fixture.reviewerIdentity,
            '--reviewer-launch-artifact-path', launchArtifactPath,
            '--provider-invocation-id', 'test-invocation-716-missing-preflight',
            '--attestation-source', 'codex_spawn_agent',
            ...launchArtifactInputArgsForTest(launchArtifactPath),
            '--fork-context', 'false',
            '--record-invocation'
        ], { cwd: repoRoot });

        assert.notEqual(complete.exitCode, 0);
        assert.equal(complete.logs.some((line) => line.startsWith('RecordReviewResultCommand: ')), false);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch rejects missing reviewer identity before printing record-review-result', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-716-missing-reviewer-identity';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        const launchArtifactPath = fixture.launchArtifactPath;
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath
        });
        await recordReviewerDelegationStartedForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath,
            providerInvocationId: 'test-invocation-716-missing-identity',
            attestationSource: 'codex_spawn_agent'
        });

        const complete = await runCliWithCapturedOutput([
            'gate',
            'complete-reviewer-launch',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-launch-artifact-path', launchArtifactPath,
            '--provider-invocation-id', 'test-invocation-716-missing-identity',
            '--attestation-source', 'codex_spawn_agent',
            ...launchArtifactInputArgsForTest(launchArtifactPath),
            '--fork-context', 'false',
            '--record-invocation'
        ], { cwd: repoRoot });

        assert.notEqual(complete.exitCode, 0);
        assert.equal(complete.logs.some((line) => line.startsWith('RecordReviewResultCommand: ')), false);
        assert.ok(complete.errors.some((line) => line.includes('ReviewerIdentity is required')), complete.errors.join('\n'));

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch rejects missing launch input evidence for prepared prompts', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-677-launch-input-missing';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        const launchArtifactPath = fixture.launchArtifactPath;
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath
        });
        await recordReviewerDelegationStartedForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath,
            providerInvocationId: 'test-invocation-677-missing',
            attestationSource: 'codex_spawn_agent'
        });
        const artifactWithoutLaunchInput = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8')) as Record<string, unknown>;
        delete artifactWithoutLaunchInput.launch_input_mode;
        delete artifactWithoutLaunchInput.launch_input_sha256;
        fs.writeFileSync(launchArtifactPath, JSON.stringify(artifactWithoutLaunchInput, null, 2) + '\n', 'utf8');

        const complete = await runCliWithCapturedOutput([
            'gate',
            'complete-reviewer-launch',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', fixture.reviewerIdentity,
            '--reviewer-launch-artifact-path', launchArtifactPath,
            '--provider-invocation-id', 'test-invocation-677-missing',
            '--attestation-source', 'codex_spawn_agent',
            '--fork-context', 'false'
        ], { cwd: repoRoot });

        assert.notEqual(complete.exitCode, 0);
        assert.ok(complete.errors.some((line) => line.includes('launch_input_mode is required')), complete.errors.join('\n'));
        assert.ok(complete.errors.some((line) => line.includes('launch_input_sha256 is required')), complete.errors.join('\n'));
        const artifact = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8')) as Record<string, unknown>;
        assert.equal(artifact.attestation_state, 'delegation_started');
        assert.equal(artifact.provider_invocation_id, 'test-invocation-677-missing');

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch rejects mismatched launch artifact input hash', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-677-launch-input-stale';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        const launchArtifactPath = fixture.launchArtifactPath;
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath
        });
        await recordReviewerDelegationStartedForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath,
            providerInvocationId: 'test-invocation-677-stale',
            attestationSource: 'codex_spawn_agent'
        });
        const launchInputArtifact = reviewerLaunchInputArtifactForTest(launchArtifactPath);

        const complete = await runCliWithCapturedOutput([
            'gate',
            'complete-reviewer-launch',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', fixture.reviewerIdentity,
            '--reviewer-launch-artifact-path', launchArtifactPath,
            '--provider-invocation-id', 'test-invocation-677-stale',
            '--attestation-source', 'codex_spawn_agent',
            '--launch-input-mode', 'launch_artifact_path',
            '--launch-input-artifact-path', launchInputArtifact.path,
            '--launch-input-sha256', '0'.repeat(64),
            '--fork-context', 'false'
        ], { cwd: repoRoot });

        assert.notEqual(complete.exitCode, 0);
        assert.ok(
            complete.errors.some((line) => line.includes('launch_input_sha256 must match the selected reviewer launch input artifact sha256')),
            complete.errors.join('\n')
        );
        const artifact = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8')) as Record<string, unknown>;
        assert.equal(artifact.attestation_state, 'delegation_started');
        assert.equal(artifact.provider_invocation_id, 'test-invocation-677-stale');

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch can immediately attest invocation for provider-native launches', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-660-complete-launch-records-invocation';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        const launchArtifactPath = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'tmp', 'reviews', taskId, 'code', 'reviewer-launch.json');

        const previousPrepareExitCode = process.exitCode;
        const previousPrepareCwd = process.cwd();
        process.exitCode = 0;
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'prepare-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath
            ]);
            assert.equal(process.exitCode ?? 0, 0);
        } finally {
            process.chdir(previousPrepareCwd);
            process.exitCode = previousPrepareExitCode;
        }
        await recordReviewerDelegationStartedForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath,
            providerInvocationId: 'test-invocation-660',
            attestationSource: 'copilot_task_tool_launch'
        });

        const capturedLines: string[] = [];
        const originalConsoleLog = console.log;
        const previousCompleteExitCode = process.exitCode;
        const previousCompleteCwd = process.cwd();
        process.exitCode = 0;
        let observedCompleteExitCode = 0;
        console.log = (...args: unknown[]) => capturedLines.push(args.map(String).join(' '));
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'complete-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath,
                '--provider-invocation-id', 'test-invocation-660',
                '--attestation-source', 'copilot_task_tool_launch',
                ...launchArtifactInputArgsForTest(launchArtifactPath),
                '--fork-context', 'false',
                '--record-invocation'
            ]);
            observedCompleteExitCode = process.exitCode ?? 0;
        } finally {
            console.log = originalConsoleLog;
            process.chdir(previousCompleteCwd);
            process.exitCode = previousCompleteExitCode;
        }

        assert.equal(observedCompleteExitCode, 0);
        assert.ok(capturedLines.some((line) => line.includes('REVIEWER_LAUNCH_COMPLETED: code')));
        assert.ok(capturedLines.some((line) => line.includes('REVIEWER_INVOCATION_ATTESTED: code')));
        assert.ok(capturedLines.some((line) => line.includes('record-review-invocation was attested by complete-reviewer-launch')));
        const events = readTaskTimelineEvents(repoRoot, taskId);
        assert.equal(events.filter((event) => event.event_type === 'REVIEWER_INVOCATION_ATTESTED').length, 1);
        const completedArtifact = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8'));
        assert.equal(completedArtifact.provider_invocation_id, 'test-invocation-660');
        assert.equal(completedArtifact.fork_context, false);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch rejects tampered prepared launch bindings and leaves artifact unchanged', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-265-complete-launch-binding-tamper';
        const fixture = await seedPromptBoundReviewFixture({ repoRoot, taskId });
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath: fixture.launchArtifactPath
        });
        const preparedArtifact = JSON.parse(fs.readFileSync(fixture.launchArtifactPath, 'utf8')) as Record<string, unknown>;
        fs.writeFileSync(fixture.launchArtifactPath, JSON.stringify({
            ...preparedArtifact,
            launch_binding_sha256: '0'.repeat(64)
        }, null, 2) + '\n', 'utf8');

        const complete = await runCliWithCapturedOutput([
            'gate',
            'complete-reviewer-launch',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', fixture.reviewerIdentity,
            '--reviewer-launch-artifact-path', fixture.launchArtifactPath,
            '--provider-invocation-id', 'test-invocation-265-binding',
            '--attestation-source', 'test_provider_controller',
            '--fork-context', 'false'
        ], { cwd: repoRoot });

        assert.notEqual(complete.exitCode, 0);
        assert.ok(
            complete.errors.some((line) => line.includes('launch_binding_sha256 must match the current prepared launch binding')),
            complete.errors.join('\n')
        );
        const artifact = JSON.parse(fs.readFileSync(fixture.launchArtifactPath, 'utf8')) as Record<string, unknown>;
        assert.equal(artifact.attestation_state, 'prepared');
        assert.equal(artifact.provider_invocation_id, undefined);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch rejects a forged earlier launch_prepared_at_utc after delegation started', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-016-complete-forged-prepared-time';
        const fixture = await seedPromptBoundReviewFixture({ repoRoot, taskId });
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath: fixture.launchArtifactPath
        });
        await recordReviewerDelegationStartedForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath: fixture.launchArtifactPath,
            providerInvocationId: 'test-invocation-016-forged'
        });
        const startedArtifact = JSON.parse(fs.readFileSync(fixture.launchArtifactPath, 'utf8')) as Record<string, unknown>;
        // An early prepared time would let an old copied report pass the output-age check and stretch the work windows.
        fs.writeFileSync(fixture.launchArtifactPath, JSON.stringify({
            ...startedArtifact,
            launch_prepared_at_utc: '2000-01-01T00:00:00.000Z'
        }, null, 2) + '\n', 'utf8');
        const forgedArtifactText = fs.readFileSync(fixture.launchArtifactPath, 'utf8');

        const complete = await runCliWithCapturedOutput([
            'gate',
            'complete-reviewer-launch',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', fixture.reviewerIdentity,
            '--reviewer-launch-artifact-path', fixture.launchArtifactPath,
            '--provider-invocation-id', 'test-invocation-016-forged',
            '--attestation-source', 'test_provider_controller',
            ...launchArtifactInputArgsForTest(fixture.launchArtifactPath),
            '--fork-context', 'false'
        ], { cwd: repoRoot });

        assert.notEqual(complete.exitCode, 0);
        assert.match(complete.errors.join('\n'), /launch_prepared_at_utc/);
        assert.equal(fs.readFileSync(fixture.launchArtifactPath, 'utf8'), forgedArtifactText);
        assert.equal(readTaskTimelineEvents(repoRoot, taskId).some((event) => event.event_type === 'REVIEWER_LAUNCH_COMPLETED'), false);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch rejects a substituted review execution contract binding', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-992-review-execution-binding-tamper';
        const fixture = await seedPromptBoundReviewFixture({ repoRoot, taskId });
        await prepareReviewerLaunchForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath: fixture.launchArtifactPath
        });
        const preparedArtifact = JSON.parse(
            fs.readFileSync(fixture.launchArtifactPath, 'utf8')
        ) as Record<string, unknown>;
        fs.writeFileSync(fixture.launchArtifactPath, `${JSON.stringify({
            ...preparedArtifact,
            review_execution_contract_sha256: '0'.repeat(64)
        }, null, 2)}\n`, 'utf8');

        const complete = await runCliWithCapturedOutput([
            'gate', 'complete-reviewer-launch',
            '--task-id', taskId,
            '--review-type', 'code',
            '--repo-root', repoRoot,
            '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', fixture.reviewerIdentity,
            '--reviewer-launch-artifact-path', fixture.launchArtifactPath,
            '--provider-invocation-id', 'test-invocation-execution-tamper',
            '--attestation-source', 'test_provider_controller',
            '--fork-context', 'false'
        ], { cwd: repoRoot });

        assert.notEqual(complete.exitCode, 0);
        assert.ok(
            complete.errors.some((line) => line.includes(
                'Reviewer launch artifact review_execution_contract_sha256 does not match the current authenticated review context'
            )),
            complete.errors.join('\n')
        );
        const artifact = JSON.parse(
            fs.readFileSync(fixture.launchArtifactPath, 'utf8')
        ) as Record<string, unknown>;
        assert.equal(artifact.attestation_state, 'prepared');
        assert.equal(artifact.provider_invocation_id, undefined);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch rejects missing provider invocation id and leaves artifact unchanged', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-305-complete-launch-missing-id';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        const launchArtifactPath = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'tmp', 'reviews', taskId, 'code', 'reviewer-launch.json');

        const previousPrepareExitCode = process.exitCode;
        const previousPrepareCwd = process.cwd();
        process.exitCode = 0;
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'prepare-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath
            ]);
            assert.equal(process.exitCode ?? 0, 0);
        } finally {
            process.chdir(previousPrepareCwd);
            process.exitCode = previousPrepareExitCode;
        }
        await recordReviewerDelegationStartedForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath,
            providerInvocationId: 'test-invocation-305',
            attestationSource: 'claude_task_tool_launch'
        });
        const artifactWithoutInvocationId = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8')) as Record<string, unknown>;
        delete artifactWithoutInvocationId.provider_invocation_id;
        delete artifactWithoutInvocationId.controller_invocation_id;
        fs.writeFileSync(launchArtifactPath, JSON.stringify(artifactWithoutInvocationId, null, 2) + '\n', 'utf8');

        const capturedErrors: string[] = [];
        const originalConsoleError = console.error;
        const previousExitCode = process.exitCode;
        const previousCwd = process.cwd();
        process.exitCode = 0;
        let observedExitCode = 0;
        console.error = (...args: unknown[]) => capturedErrors.push(args.map(String).join(' '));
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'complete-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath,
                '--attestation-source', 'claude_task_tool_launch',
                '--fork-context', 'false'
            ]);
            observedExitCode = process.exitCode ?? 0;
        } finally {
            console.error = originalConsoleError;
            process.chdir(previousCwd);
            process.exitCode = previousExitCode;
        }

        assert.ok(observedExitCode !== 0, `Expected non-zero exit code, got ${observedExitCode}`);
        assert.ok(capturedErrors.some((line) => line.includes('ProviderInvocationId or ControllerInvocationId is required')));
        const artifact = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8'));
        assert.equal(artifact.attestation_state, 'delegation_started', 'Artifact should remain in delegation_started state after failed complete');

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch rejects stale context hash when review context changed after prepare', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-305-complete-launch-stale-hash';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        const launchArtifactPath = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'tmp', 'reviews', taskId, 'code', 'reviewer-launch.json');

        const previousPrepareExitCode = process.exitCode;
        const previousPrepareCwd = process.cwd();
        process.exitCode = 0;
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'prepare-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath
            ]);
            assert.equal(process.exitCode ?? 0, 0);
        } finally {
            process.chdir(previousPrepareCwd);
            process.exitCode = previousPrepareExitCode;
        }

        // Mutate the review context so its SHA256 no longer matches the prepared artifact
        fs.writeFileSync(fixture.reviewContextPath, fs.readFileSync(fixture.reviewContextPath, 'utf8') + '\n', 'utf8');

        const capturedErrors: string[] = [];
        const originalConsoleError = console.error;
        const previousExitCode = process.exitCode;
        const previousCwd = process.cwd();
        process.exitCode = 0;
        let observedExitCode = 0;
        console.error = (...args: unknown[]) => capturedErrors.push(args.map(String).join(' '));
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'complete-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath,
                '--provider-invocation-id', 'test-invocation-305',
                '--attestation-source', 'claude_task_tool_launch',
                '--fork-context', 'false'
            ]);
            observedExitCode = process.exitCode ?? 0;
        } finally {
            console.error = originalConsoleError;
            process.chdir(previousCwd);
            process.exitCode = previousExitCode;
        }

        assert.ok(observedExitCode !== 0, `Expected non-zero exit code, got ${observedExitCode}`);
        assert.ok(
            capturedErrors.some((line) => line.includes('review_context_sha256 must match the current review context')),
            'Expected error about stale review context sha256'
        );
        const artifact = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8'));
        assert.equal(artifact.attestation_state, 'prepared', 'Artifact should remain in prepared state after failed complete');

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch rejects stale routing hash when prepared artifact no longer matches routing telemetry', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-305-complete-launch-stale-routing';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        const launchArtifactPath = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'tmp', 'reviews', taskId, 'code', 'reviewer-launch.json');

        const previousPrepareExitCode = process.exitCode;
        const previousPrepareCwd = process.cwd();
        process.exitCode = 0;
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'prepare-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath
            ]);
            assert.equal(process.exitCode ?? 0, 0);
        } finally {
            process.chdir(previousPrepareCwd);
            process.exitCode = previousPrepareExitCode;
        }

        const preparedArtifact = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8'));
        fs.writeFileSync(
            launchArtifactPath,
            JSON.stringify({ ...preparedArtifact, routing_event_sha256: '0'.repeat(64) }, null, 2),
            'utf8'
        );

        const capturedErrors: string[] = [];
        const originalConsoleError = console.error;
        const previousExitCode = process.exitCode;
        const previousCwd = process.cwd();
        process.exitCode = 0;
        let observedExitCode = 0;
        console.error = (...args: unknown[]) => capturedErrors.push(args.map(String).join(' '));
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'complete-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath,
                '--provider-invocation-id', 'test-invocation-305',
                '--attestation-source', 'claude_task_tool_launch',
                '--fork-context', 'false'
            ]);
            observedExitCode = process.exitCode ?? 0;
        } finally {
            console.error = originalConsoleError;
            process.chdir(previousCwd);
            process.exitCode = previousExitCode;
        }

        assert.ok(observedExitCode !== 0, `Expected non-zero exit code, got ${observedExitCode}`);
        assert.ok(
            capturedErrors.some((line) => line.includes('routing_event_sha256 must match the current routing event')),
            'Expected error about stale routing event sha256'
        );
        const artifact = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8'));
        assert.equal(artifact.attestation_state, 'prepared', 'Artifact should remain in prepared state after failed complete');

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch rejects when both provider and controller invocation ids are provided', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-305-complete-launch-both-ids';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        const launchArtifactPath = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'tmp', 'reviews', taskId, 'code', 'reviewer-launch.json');

        const previousPrepareExitCode = process.exitCode;
        const previousPrepareCwd = process.cwd();
        process.exitCode = 0;
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'prepare-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath
            ]);
            assert.equal(process.exitCode ?? 0, 0);
        } finally {
            process.chdir(previousPrepareCwd);
            process.exitCode = previousPrepareExitCode;
        }

        const capturedErrors: string[] = [];
        const originalConsoleError = console.error;
        const previousExitCode = process.exitCode;
        const previousCwd = process.cwd();
        process.exitCode = 0;
        let observedExitCode = 0;
        console.error = (...args: unknown[]) => capturedErrors.push(args.map(String).join(' '));
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'complete-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath,
                '--provider-invocation-id', 'provider-id-305',
                '--controller-invocation-id', 'controller-id-305',
                '--attestation-source', 'claude_task_tool_launch',
                '--fork-context', 'false'
            ]);
            observedExitCode = process.exitCode ?? 0;
        } finally {
            console.error = originalConsoleError;
            process.chdir(previousCwd);
            process.exitCode = previousExitCode;
        }

        assert.ok(observedExitCode !== 0, `Expected non-zero exit code, got ${observedExitCode}`);
        assert.ok(capturedErrors.some((line) => line.includes('not both')));
        const artifact = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8'));
        assert.equal(artifact.attestation_state, 'prepared', 'Artifact should remain in prepared state after failed complete');

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch rejects forbidden attestation source', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-305-complete-launch-bad-source';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        const launchArtifactPath = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'tmp', 'reviews', taskId, 'code', 'reviewer-launch.json');

        const previousPrepareExitCode = process.exitCode;
        const previousPrepareCwd = process.cwd();
        process.exitCode = 0;
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'prepare-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath
            ]);
            assert.equal(process.exitCode ?? 0, 0);
        } finally {
            process.chdir(previousPrepareCwd);
            process.exitCode = previousPrepareExitCode;
        }

        const capturedErrors: string[] = [];
        const originalConsoleError = console.error;
        const previousExitCode = process.exitCode;
        const previousCwd = process.cwd();
        process.exitCode = 0;
        let observedExitCode = 0;
        console.error = (...args: unknown[]) => capturedErrors.push(args.map(String).join(' '));
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'complete-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath,
                '--provider-invocation-id', 'test-invocation-305',
                '--attestation-source', 'Manual',
                '--fork-context', 'false'
            ]);
            observedExitCode = process.exitCode ?? 0;
        } finally {
            console.error = originalConsoleError;
            process.chdir(previousCwd);
            process.exitCode = previousExitCode;
        }

        assert.ok(observedExitCode !== 0, `Expected non-zero exit code, got ${observedExitCode}`);
        assert.ok(capturedErrors.some((line) => line.includes('not a valid provider/controller-owned attestation source')));
        const artifact = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8'));
        assert.equal(artifact.attestation_state, 'prepared', 'Artifact should remain in prepared state after failed complete');

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch rejects missing attestation source', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-305-complete-launch-missing-source';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        const launchArtifactPath = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'tmp', 'reviews', taskId, 'code', 'reviewer-launch.json');

        const previousPrepareExitCode = process.exitCode;
        const previousPrepareCwd = process.cwd();
        process.exitCode = 0;
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'prepare-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath
            ]);
            assert.equal(process.exitCode ?? 0, 0);
        } finally {
            process.chdir(previousPrepareCwd);
            process.exitCode = previousPrepareExitCode;
        }

        const capturedErrors: string[] = [];
        const originalConsoleError = console.error;
        const previousExitCode = process.exitCode;
        const previousCwd = process.cwd();
        process.exitCode = 0;
        let observedExitCode = 0;
        console.error = (...args: unknown[]) => capturedErrors.push(args.map(String).join(' '));
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'complete-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath,
                '--provider-invocation-id', 'test-invocation-305',
                '--fork-context', 'false'
            ]);
            observedExitCode = process.exitCode ?? 0;
        } finally {
            console.error = originalConsoleError;
            process.chdir(previousCwd);
            process.exitCode = previousExitCode;
        }

        assert.ok(observedExitCode !== 0, `Expected non-zero exit code, got ${observedExitCode}`);
        assert.ok(capturedErrors.some((line) => line.includes('AttestationSource is required')));
        const artifact = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8'));
        assert.equal(artifact.attestation_state, 'prepared', 'Artifact should remain in prepared state after failed complete');

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch rejects when no fresh-context flag is provided', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-305-complete-launch-no-ctx';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        const launchArtifactPath = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'tmp', 'reviews', taskId, 'code', 'reviewer-launch.json');

        const previousPrepareExitCode = process.exitCode;
        const previousPrepareCwd = process.cwd();
        process.exitCode = 0;
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'prepare-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath
            ]);
            assert.equal(process.exitCode ?? 0, 0);
        } finally {
            process.chdir(previousPrepareCwd);
            process.exitCode = previousPrepareExitCode;
        }

        const capturedErrors: string[] = [];
        const originalConsoleError = console.error;
        const previousExitCode = process.exitCode;
        const previousCwd = process.cwd();
        process.exitCode = 0;
        let observedExitCode = 0;
        console.error = (...args: unknown[]) => capturedErrors.push(args.map(String).join(' '));
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'complete-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath,
                '--provider-invocation-id', 'test-invocation-305',
                '--attestation-source', 'claude_task_tool_launch'
            ]);
            observedExitCode = process.exitCode ?? 0;
        } finally {
            console.error = originalConsoleError;
            process.chdir(previousCwd);
            process.exitCode = previousExitCode;
        }

        assert.ok(observedExitCode !== 0, `Expected non-zero exit code, got ${observedExitCode}`);
        assert.ok(capturedErrors.some((line) => line.includes('At least one of --fresh-context, --isolated-context, or --fork-context false')));
        const artifact = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8'));
        assert.equal(artifact.attestation_state, 'prepared', 'Artifact should remain in prepared state after failed complete');

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch succeeds with controller-invocation-id and writes correct artifact field', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-305-complete-launch-controller-id';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        const launchArtifactPath = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'tmp', 'reviews', taskId, 'code', 'reviewer-launch.json');

        const previousPrepareExitCode = process.exitCode;
        const previousPrepareCwd = process.cwd();
        process.exitCode = 0;
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'prepare-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath
            ]);
            assert.equal(process.exitCode ?? 0, 0);
        } finally {
            process.chdir(previousPrepareCwd);
            process.exitCode = previousPrepareExitCode;
        }
        await recordReviewerDelegationStartedForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath,
            controllerInvocationId: 'ctrl-invocation-305',
            attestationSource: 'claude_task_tool_launch'
        });

        const previousExitCode = process.exitCode;
        const previousCwd = process.cwd();
        process.exitCode = 0;
        let observedExitCode = 0;
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'complete-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath,
                '--controller-invocation-id', 'ctrl-invocation-305',
                '--attestation-source', 'claude_task_tool_launch',
                ...launchArtifactInputArgsForTest(launchArtifactPath),
                '--fork-context', 'false'
            ]);
            observedExitCode = process.exitCode ?? 0;
        } finally {
            process.chdir(previousCwd);
            process.exitCode = previousExitCode;
        }

        assert.equal(observedExitCode, 0, `complete-reviewer-launch with controller id should succeed, got ${observedExitCode}`);
        const completedArtifact = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8'));
        assert.equal(completedArtifact.attestation_state, 'launched');
        assert.equal(completedArtifact.controller_invocation_id, 'ctrl-invocation-305', 'Controller invocation ID should be set');
        assert.equal(completedArtifact.provider_invocation_id, undefined, 'Provider invocation ID should not be set');

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch writes fresh_context and isolated_context fields when flags provided', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-305-complete-launch-ctx-flags';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        const launchArtifactPath = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'tmp', 'reviews', taskId, 'code', 'reviewer-launch.json');

        const previousPrepareExitCode = process.exitCode;
        const previousPrepareCwd = process.cwd();
        process.exitCode = 0;
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'prepare-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath
            ]);
            assert.equal(process.exitCode ?? 0, 0);
        } finally {
            process.chdir(previousPrepareCwd);
            process.exitCode = previousPrepareExitCode;
        }
        await recordReviewerDelegationStartedForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath,
            providerInvocationId: 'test-invocation-305',
            attestationSource: 'claude_task_tool_launch'
        });

        const previousExitCode = process.exitCode;
        const previousCwd = process.cwd();
        process.exitCode = 0;
        let observedExitCode = 0;
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'complete-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath,
                '--provider-invocation-id', 'test-invocation-305',
                '--attestation-source', 'claude_task_tool_launch',
                ...launchArtifactInputArgsForTest(launchArtifactPath),
                '--fresh-context',
                '--isolated-context'
            ]);
            observedExitCode = process.exitCode ?? 0;
        } finally {
            process.chdir(previousCwd);
            process.exitCode = previousExitCode;
        }

        assert.equal(observedExitCode, 0, `complete-reviewer-launch with fresh+isolated context should succeed, got ${observedExitCode}`);
        const completedArtifact = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8'));
        assert.equal(completedArtifact.attestation_state, 'launched');
        assert.equal(completedArtifact.fresh_context, true, 'fresh_context should be set to true');
        assert.equal(completedArtifact.isolated_context, true, 'isolated_context should be set to true');

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch records gate-owned launched-at-utc when the flag is omitted', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-305-complete-launch-no-utc';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        const launchArtifactPath = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'tmp', 'reviews', taskId, 'code', 'reviewer-launch.json');

        const previousPrepareExitCode = process.exitCode;
        const previousPrepareCwd = process.cwd();
        process.exitCode = 0;
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'prepare-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath
            ]);
            assert.equal(process.exitCode ?? 0, 0);
        } finally {
            process.chdir(previousPrepareCwd);
            process.exitCode = previousPrepareExitCode;
        }
        await recordReviewerDelegationStartedForTest({
            repoRoot,
            taskId,
            reviewerIdentity: fixture.reviewerIdentity,
            launchArtifactPath,
            providerInvocationId: 'test-invocation-305',
            attestationSource: 'claude_task_tool_launch'
        });

        const capturedErrors: string[] = [];
        const originalConsoleError = console.error;
        const previousExitCode = process.exitCode;
        const previousCwd = process.cwd();
        process.exitCode = 0;
        let observedExitCode = 0;
        console.error = (...args: unknown[]) => capturedErrors.push(args.map(String).join(' '));
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'complete-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath,
                '--provider-invocation-id', 'test-invocation-305',
                '--attestation-source', 'claude_task_tool_launch',
                ...launchArtifactInputArgsForTest(launchArtifactPath),
                '--fork-context', 'false'
            ]);
            observedExitCode = process.exitCode ?? 0;
        } finally {
            console.error = originalConsoleError;
            process.chdir(previousCwd);
            process.exitCode = previousExitCode;
        }

        assert.equal(observedExitCode, 0, `Expected complete-reviewer-launch to succeed, got ${observedExitCode}: ${capturedErrors.join('\n')}`);
        const artifact = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8'));
        assert.equal(artifact.attestation_state, 'launched', 'Artifact should be completed');
        assert.equal(typeof artifact.launched_at_utc, 'string', 'Gate should write launched_at_utc');
        assert.equal(Number.isNaN(Date.parse(artifact.launched_at_utc)), false);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('complete-reviewer-launch rejects caller-supplied launched-at-utc as spoof-like input', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-257-complete-launch-spoof-utc';
        const fixture = await seedRoutedReviewerLaunchFixture({ repoRoot, taskId });
        const launchArtifactPath = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'tmp', 'reviews', taskId, 'code', 'reviewer-launch.json');

        const previousPrepareExitCode = process.exitCode;
        const previousPrepareCwd = process.cwd();
        process.exitCode = 0;
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'prepare-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath
            ]);
            assert.equal(process.exitCode ?? 0, 0);
        } finally {
            process.chdir(previousPrepareCwd);
            process.exitCode = previousPrepareExitCode;
        }

        const capturedErrors: string[] = [];
        const originalConsoleError = console.error;
        const previousExitCode = process.exitCode;
        const previousCwd = process.cwd();
        process.exitCode = 0;
        let observedExitCode = 0;
        console.error = (...args: unknown[]) => capturedErrors.push(args.map(String).join(' '));
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate', 'complete-reviewer-launch',
                '--task-id', taskId,
                '--review-type', 'code',
                '--repo-root', repoRoot,
                '--reviewer-execution-mode', 'delegated_subagent',
                '--reviewer-identity', fixture.reviewerIdentity,
                '--reviewer-launch-artifact-path', launchArtifactPath,
                '--provider-invocation-id', 'test-invocation-305',
                '--launched-at-utc', '2026-05-18T12:34:56.789Z',
                '--attestation-source', 'claude_task_tool_launch',
                '--fork-context', 'false'
            ]);
            observedExitCode = process.exitCode ?? 0;
        } finally {
            console.error = originalConsoleError;
            process.chdir(previousCwd);
            process.exitCode = previousExitCode;
        }

        assert.notEqual(observedExitCode, 0, 'Expected complete-reviewer-launch to reject caller-owned launched-at-utc');
        assert.match(capturedErrors.join('\n'), /spoof-like launch freshness input/i);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });
});
