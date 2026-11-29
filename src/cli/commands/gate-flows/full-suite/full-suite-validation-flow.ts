import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { validationDigest } from '../../../../core/project-validation-identity';
import { type TaskValidationProcess } from '../../../../core/task-validation-plan';
import { inspectValidationCommand } from '../../../../core/validation-command-contract';
import { readTaskTimelineJsonlEntries } from '../../../../gate-runtime/task-events';
import { isPlainRecord } from '../../../../core/records';
import { UNCONFIGURED_FULL_SUITE_VALIDATION_COMMAND } from '../../../../core/constants';
import { loadDeclaredBaselineChecks } from '../../../../core/full-suite-validation-config';
import { VALIDATION_REPO_ROOT_ENV, VALIDATION_TASK_ID_ENV } from '../../../../core/validation-output-retention';
import * as gateHelpers from '../../../../gates/shared/helpers';
import { redactSecretText } from '../../../../core/redaction';
import { startFullSuiteReports, completeFullSuiteReports, type FullSuiteReportAttempt } from '../../../../gates/full-suite/full-suite-report-evidence';
import {
    buildFullSuiteDurationHistoryComparison,
    buildFullSuiteValidationOutputTelemetry,
    buildFullSuiteTimeoutForecast,
    buildFullSuiteTimeoutRepairTaskProposal,
    buildDocsOnlyNotRequiredResult,
    buildSkippedResult,
    buildValidationResult,
    buildZeroDiffNoReviewableNotRequiredResult,
    formatFullSuiteValidationResult,
    isFullSuiteNotRequiredForDocsOnlyScope,
    isFullSuiteNotRequiredForZeroDiffNoReviewableScope,
    loadFullSuiteValidationConfig,
    persistFullSuiteFailureEvidence,
    recordFullSuiteValidationDuration,
    resolveFullSuiteTimeoutBlockerEvidence,
    type FullSuiteValidationResult,
    type FullSuiteTimeoutAttemptEvidence
} from '../../../../gates/full-suite/full-suite-validation';
import {
    buildRawOutputRetentionEvidence,
    serializeCapturedOutputLines
} from '../../../../gate-runtime/output-log-retention';
import {
    getCurrentWorkflowConfigChanges,
    getWorkflowConfigWorkViolations
} from '../../../../gates/workflow-config/workflow-config-work';
import { executeCommandAsync } from '../../../gate-cli/gates-subprocess';
import { EXIT_GATE_FAILURE, EXIT_GENERAL_FAILURE } from '../../../exit-codes';
import {
    type FullSuiteValidationCommandOptions,
    type FullSuiteValidationCommandResult
} from './full-suite-validation-flow-types';
import {
    tryReadRebindableFullSuiteValidationArtifact
} from './full-suite-validation-cycle-binding';
import { writeArtifactThenEmitMandatoryFullSuiteEvent } from './full-suite-validation-lifecycle';
import { readPendingRecordedFailureRecheck, type PendingRecordedFailureRecheck } from '../../../../gates/full-suite/recorded-out-of-scope-follow-ups';
import { readRecordedFailureRecheckResults } from '../../../../gates/full-suite/recorded-out-of-scope-failures';
import {
    normalizeSuccessfulFullSuiteOutputRetention,
    shouldOmitSuccessfulFullSuiteOutput
} from './full-suite-validation-output-retention';
import {
    cleanupGeneratedLocksAfterTimedOutFullSuite,
    formatGeneratedLockCleanupObservation
} from './full-suite-validation-lock-cleanup';
import { getFullSuiteTestSelectionViolations } from '../../../../gates/full-suite/full-suite-test-selection';
import { loadTaskFullSuiteConfig, MISSING_TASK_TEST_SELECTION, STALE_TASK_TEST_SELECTION } from '../../../../gates/full-suite/task-full-suite-config';
import { startTaskTestExecutionProof, completeTaskTestExecutionProof, taskTestProcessEvidenceViolations } from '../../../../gates/full-suite/task-test-execution-proof';
import { readReusableIntermediateTaskTestRun } from '../../../../gates/full-suite/task-test-intermediate-reuse';
import { validateFullSuiteCommandContract } from './full-suite-command-contract';
import { evaluateBaselineChecks } from '../../../../gates/full-suite/baseline-checks';
import { buildWorkflowConfigWorkBlockedResult } from './full-suite-validation-workflow-config';
import {
    clearFullSuiteValidationRunMarker,
    updateFullSuiteValidationRunMarkerChildProcess,
    writeFullSuiteValidationRunMarker
} from '../../../../gates/full-suite/full-suite-validation-run-marker';
import {
    runFullSuiteValidationPreflightPipeline, type FullSuiteValidationPreflightPipelineOutput
} from './full-suite-validation-preflight-pipeline';

export { shouldOmitSuccessfulFullSuiteOutput } from './full-suite-validation-output-retention';
export type {
    FullSuiteValidationCommandOptions,
    FullSuiteValidationCommandResult
} from './full-suite-validation-flow-types';

const BUILD_SCRIPTS_PROCESS_TIMEOUT_MS_ENV = 'GARDA_BUILD_SCRIPTS_PROCESS_TIMEOUT_MS';
const NODE_FOUNDATION_TEST_SHARD_TIMEOUT_MS_ENV = 'GARDA_NODE_FOUNDATION_TEST_SHARD_TIMEOUT_MS';

function readPositiveIntegerEnv(name: string): number | null {
    const rawValue = String(process.env[name] || '').trim();
    if (!rawValue) {
        return null;
    }
    const parsedValue = Number(rawValue);
    return Number.isSafeInteger(parsedValue) && parsedValue > 0 ? parsedValue : null;
}

function resolvePropagatedMinimumTimeoutEnvValue(name: string, timeoutMs: number): string {
    const inheritedTimeoutMs = readPositiveIntegerEnv(name);
    return String(Math.max(timeoutMs, inheritedTimeoutMs || 0));
}

function buildFullSuiteValidationCommandEnv(timeoutMs: number): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {
        GARDA_NODE_FOUNDATION_REUSE_PUBLISH_RUNTIME: '1',
        GARDA_NODE_FOUNDATION_TEST_PREBUILT: '1',
        [BUILD_SCRIPTS_PROCESS_TIMEOUT_MS_ENV]: resolvePropagatedMinimumTimeoutEnvValue(
            BUILD_SCRIPTS_PROCESS_TIMEOUT_MS_ENV,
            timeoutMs
        )
    };
    const inheritedShardTimeoutMs = readPositiveIntegerEnv(NODE_FOUNDATION_TEST_SHARD_TIMEOUT_MS_ENV);
    if (inheritedShardTimeoutMs !== null) {
        env[NODE_FOUNDATION_TEST_SHARD_TIMEOUT_MS_ENV] = String(inheritedShardTimeoutMs);
    }
    return env;
}

function resolveEffectiveFullSuiteValidationConfig(
    repoRoot: string,
    config: ReturnType<typeof loadFullSuiteValidationConfig>
): ReturnType<typeof loadFullSuiteValidationConfig> {
    const timeoutForecast = buildFullSuiteTimeoutForecast(repoRoot, config);
    const effectiveTimeoutMs = Math.max(config.timeout_ms, timeoutForecast.recommended_timeout_seconds * 1000);
    return effectiveTimeoutMs === config.timeout_ms
        ? config
        : { ...config, timeout_ms: effectiveTimeoutMs };
}

function buildCompileReadinessBlockedResult(
    config: ReturnType<typeof loadFullSuiteValidationConfig>,
    cycleBinding: FullSuiteValidationResult['cycle_binding'],
    violations: readonly string[]
): FullSuiteValidationResult {
    return {
        status: 'FAILED',
        enabled: true,
        command: config.command,
        placement: config.placement,
        exit_code: null,
        command_executed: false,
        timed_out: false,
        output_artifact_path: null,
        compact_summary: ['Full-suite validation requires current compile evidence.'],
        failure_chunks: [],
        out_of_scope_failure_policy: config.out_of_scope_failure_policy,
        out_of_scope_failure_detected: false,
        out_of_scope_audit_verdict: 'NOT_APPLICABLE',
        violations: [...violations],
        warnings: [],
        cycle_binding: cycleBinding
    };
}

/**
 * Task test validation, then the declared baseline checks on the current tree. A check that is this task's failure
 * fails the gate even when the selected task tests passed; the result is recorded for next-step and completion.
 */
export async function runFullSuiteValidationCommand(
    options: FullSuiteValidationCommandOptions
): Promise<FullSuiteValidationCommandResult> {
    const preflight = runFullSuiteValidationPreflightPipeline(options);
    if (options.recheckRecordedFailure === true) return runRecordedFailureRecheck(preflight);
    const { workflowConfigRefused, ...result } = await runSelectedTaskTestValidation(preflight);
    // A refused workflow-config authority check stops before any declared command runs.
    if (workflowConfigRefused) return result;
    if (!preflight.timelineReadiness.compileEvidenceCurrent) {
        if (result.exitCode !== 0 || !loadDeclaredBaselineChecks(preflight.repoRoot).length) return result;
        return {
            outputText: `${result.outputText}BaselineChecks: FAILED; run compile-gate before task test validation.\n`,
            exitCode: EXIT_GATE_FAILURE
        };
    }
    const checks = await evaluateBaselineChecks(preflight.repoRoot, preflight.taskId);
    if (!checks.lines.length) return result;
    return {
        outputText: `${result.outputText}${checks.lines.join('\n')}\n`,
        exitCode: result.exitCode === 0 && checks.failed ? EXIT_GATE_FAILURE : result.exitCode
    };
}

/**
 * Run a recorded failing command the task narrowed away from exactly once through this flow, with its authenticated
 * mappings and the same command contract, freshness and attribution. The result has its own artifact and events, so
 * the task's own validation evidence stays untouched. Only an executed run with current inputs is a recheck result.
 */
async function runRecordedFailureRecheck(
    pipeline: FullSuiteValidationPreflightPipelineOutput
): Promise<FullSuiteValidationCommandResult> {
    const recheck = readPendingRecordedFailureRecheck(pipeline.repoRoot, pipeline.taskId);
    if (!recheck) {
        return { outputText: 'RECORDED_FAILURE_RECHECK_NOT_REQUIRED: no recorded failing command awaits its recheck.\n', exitCode: 0 };
    }
    const { outputText } = await runSelectedTaskTestValidation(pipeline, recheck);
    const result = readRecordedFailureRecheckResults(pipeline.repoRoot, pipeline.taskId).get(recheck.failure_event_sha256s[0]);
    const summary = result?.outcome === 'PASSED'
        ? `RECORDED_FAILURE_RECHECK_PASSED: '${recheck.command}' failed, then passed on recheck; no follow-up task is needed.`
        : result?.outcome === 'FAILED'
            ? `RECORDED_FAILURE_RECHECK_FAILED: '${recheck.command}' failed again; run next-step to materialize its follow-up from this fresh evidence.`
            : `RECORDED_FAILURE_RECHECK_NOT_EXECUTED: '${recheck.command}' did not produce a current result, which is not a pass. Fix or refresh the reported cause, then run next-step; the recheck is still required.`;
    return { outputText: `${outputText}${summary}\n`, exitCode: result?.outcome === 'PASSED' ? 0 : EXIT_GATE_FAILURE };
}

async function runSelectedTaskTestValidation(
    pipeline: FullSuiteValidationPreflightPipelineOutput,
    recheck?: PendingRecordedFailureRecheck
): Promise<FullSuiteValidationCommandResult & { workflowConfigRefused?: true }> {
    const {
        repoRoot,
        taskId,
        preflight,
        cycleBinding,
        taskModeEvidence,
        timelineReadiness
    } = pipeline;

    const taskConfig = loadTaskFullSuiteConfig(repoRoot, taskId);
    const executionPlan = recheck ? recheck.plan ?? undefined : taskConfig.selection.plan ?? taskConfig.selection.legacyPlan;
    const config = recheck ? { ...taskConfig.config, command: recheck.command } : taskConfig.config;
    const recheckId = recheck ? recheck.failure_event_sha256s[0].slice(0, 16) : null;
    const reviewsRoot = gateHelpers.joinOrchestratorPath(repoRoot, path.join('runtime', 'reviews'));
    const eventsRoot = gateHelpers.joinOrchestratorPath(repoRoot, path.join('runtime', 'task-events'));
    fs.mkdirSync(reviewsRoot, { recursive: true });
    const artifactPath = path.join(reviewsRoot, recheck ? `${taskId}-recorded-failure-recheck-${recheckId}.json` : `${taskId}-full-suite-validation.json`);
    const emission = recheck ? { failure_event_sha256s: recheck.failure_event_sha256s } : undefined;
    const emit = (status: Parameters<typeof writeArtifactThenEmitMandatoryFullSuiteEvent>[4], artifact: unknown, details: Record<string, unknown>) =>
        writeArtifactThenEmitMandatoryFullSuiteEvent(repoRoot, eventsRoot, taskId, artifactPath, status, artifact, details, emission);
    const timelineEntries = readTaskTimelineJsonlEntries(path.join(eventsRoot, `${taskId}.jsonl`));
    const defaultOutputPath = path.join(reviewsRoot, `${taskId}-full-suite-output.log`);
    const retainedFailureOutput = timelineEntries.some(entry => entry.record?.event_type === 'FULL_SUITE_VALIDATION_FAILED'
        && entry.record.outcome === 'FAIL' && entry.record.actor === 'gate' && isPlainRecord(entry.record.details)
        && typeof entry.record.details.output_artifact_path === 'string'
        && path.resolve(repoRoot, entry.record.details.output_artifact_path) === defaultOutputPath);
    // A retained failure still owns its raw bytes. Neither execution nor PASS cleanup may overwrite them.
    const outputArtifactPath = recheck ? path.join(reviewsRoot, `${taskId}-recorded-failure-recheck-${recheckId}-output-${randomUUID()}.log`)
        : retainedFailureOutput ? path.join(reviewsRoot, `${taskId}-full-suite-output-${randomUUID()}.log`) : defaultOutputPath;
    const changedFiles = Array.isArray(preflight.changed_files)
        ? preflight.changed_files.map((entry) => String(entry || '').trim()).filter(Boolean)
        : [];
    let workflowConfigBaseline = taskModeEvidence.workflow_config_file_hashes;
    const workflowConfigChanges = getCurrentWorkflowConfigChanges(repoRoot, workflowConfigBaseline, {
        allowProtectedManifestFallback: false
    });
    workflowConfigBaseline = workflowConfigChanges.baseline_file_hashes;
    const workflowConfigViolations = getWorkflowConfigWorkViolations({
        repoRoot,
        changedFiles: workflowConfigChanges.changed_files,
        taskModeEvidence,
        phaseLabel: 'full-suite validation',
        baselineFileHashes: workflowConfigChanges.baseline_file_hashes,
        currentFileHashes: workflowConfigChanges.current_file_hashes
    });
    if (workflowConfigViolations.length > 0) {
        const blockedResult = buildWorkflowConfigWorkBlockedResult(
            config,
            cycleBinding,
            workflowConfigViolations,
            workflowConfigChanges.scan_error
        );
        blockedResult.command_executed = false;
        await emit(blockedResult.status, blockedResult, {
            status: blockedResult.status,
            enabled: blockedResult.enabled,
            command: blockedResult.command,
            placement: blockedResult.placement,
            exit_code: blockedResult.exit_code,
            timed_out: blockedResult.timed_out,
            preflight_path: cycleBinding.preflight_path,
            artifact_path: gateHelpers.normalizePath(artifactPath),
            cycle_binding: blockedResult.cycle_binding,
            violations: blockedResult.violations,
            warnings: blockedResult.warnings
        });
        return {
            outputText: `${formatFullSuiteValidationResult(blockedResult)}\n`,
            exitCode: EXIT_GATE_FAILURE,
            workflowConfigRefused: true
        };
    }

    if (recheck && (taskConfig.selection.status !== 'current' || !config.enabled
        || isFullSuiteNotRequiredForDocsOnlyScope(preflight) || isFullSuiteNotRequiredForZeroDiffNoReviewableScope(preflight))) {
        const refusedResult = {
            status: 'FAILED' as const,
            enabled: config.enabled,
            command: config.command,
            placement: config.placement,
            exit_code: null,
            command_executed: false as const,
            timed_out: false,
            output_artifact_path: null,
            compact_summary: ['The recorded failure recheck did not run.'],
            failure_chunks: [],
            out_of_scope_failure_policy: config.out_of_scope_failure_policy,
            out_of_scope_failure_detected: false,
            out_of_scope_audit_verdict: 'NOT_APPLICABLE' as const,
            violations: [taskConfig.selection.status !== 'current'
                ? `${taskConfig.selection.reason || STALE_TASK_TEST_SELECTION} The recorded failure recheck runs after this task's own current selection.`
                : 'Task test validation is not required for the current scope, so the recorded failure recheck cannot run.'],
            warnings: [],
            cycle_binding: cycleBinding
        };
        await emit(refusedResult.status, refusedResult, {
            status: refusedResult.status,
            enabled: refusedResult.enabled,
            command: refusedResult.command,
            placement: refusedResult.placement,
            exit_code: refusedResult.exit_code,
            timed_out: refusedResult.timed_out,
            preflight_path: cycleBinding.preflight_path,
            artifact_path: gateHelpers.normalizePath(artifactPath),
            cycle_binding: refusedResult.cycle_binding,
            violations: refusedResult.violations,
            warnings: refusedResult.warnings
        });
        return {
            outputText: `${formatFullSuiteValidationResult(refusedResult)}\n`,
            exitCode: EXIT_GATE_FAILURE
        };
    }

    if (!config.enabled) {
        const skippedResult = buildSkippedResult(config, cycleBinding);
        await emit(skippedResult.status, skippedResult, {
            status: skippedResult.status,
            enabled: skippedResult.enabled,
            command: skippedResult.command,
            placement: skippedResult.placement,
            required: skippedResult.required,
            skip_reason: skippedResult.skip_reason,
            preflight_path: cycleBinding.preflight_path,
            artifact_path: gateHelpers.normalizePath(artifactPath),
            cycle_binding: skippedResult.cycle_binding
        });
        return {
            outputText: `${formatFullSuiteValidationResult(skippedResult)}\n`,
            exitCode: 0
        };
    }

    if (isFullSuiteNotRequiredForDocsOnlyScope(preflight)) {
        const skippedResult = buildDocsOnlyNotRequiredResult(config, cycleBinding);
        await emit(skippedResult.status, skippedResult, {
            status: skippedResult.status,
            enabled: skippedResult.enabled,
            command: skippedResult.command,
            placement: skippedResult.placement,
            required: skippedResult.required,
            skip_reason: skippedResult.skip_reason,
            preflight_path: cycleBinding.preflight_path,
            artifact_path: gateHelpers.normalizePath(artifactPath),
            cycle_binding: skippedResult.cycle_binding
        });
        return {
            outputText: `${formatFullSuiteValidationResult(skippedResult)}\n`,
            exitCode: 0
        };
    }

    if (isFullSuiteNotRequiredForZeroDiffNoReviewableScope(preflight)) {
        const skippedResult = buildZeroDiffNoReviewableNotRequiredResult(config, cycleBinding);
        await emit(skippedResult.status, skippedResult, {
            status: skippedResult.status,
            enabled: skippedResult.enabled,
            command: skippedResult.command,
            placement: skippedResult.placement,
            required: skippedResult.required,
            skip_reason: skippedResult.skip_reason,
            preflight_path: cycleBinding.preflight_path,
            artifact_path: gateHelpers.normalizePath(artifactPath),
            cycle_binding: skippedResult.cycle_binding
        });
        return {
            outputText: `${formatFullSuiteValidationResult(skippedResult)}\n`,
            exitCode: 0
        };
    }

    const commandIsUnconfigured = String(config.command || '').trim() === UNCONFIGURED_FULL_SUITE_VALIDATION_COMMAND;
    const commandContract = commandIsUnconfigured
        ? null
        : validateFullSuiteCommandContract(config.command);
    if (commandContract && taskConfig.selection.status === 'current' && !recheck) {
        commandContract.provenance.source = 'task_scoped_test_selection';
    }
    if (commandContract?.supported) {
        // A recheck reruns the recorded command, not this task's selection; the selection itself is current.
        const selectionViolations = recheck ? [] : taskConfig.selection.status === 'stale' ? [taskConfig.selection.reason || STALE_TASK_TEST_SELECTION]
            : taskConfig.selection.status === 'missing' ? [MISSING_TASK_TEST_SELECTION]
            : executionPlan ? [] : getFullSuiteTestSelectionViolations(repoRoot, config.command, changedFiles);
        if (selectionViolations.length) {
            commandContract.supported = false;
            commandContract.violation = selectionViolations.join(' ');
            commandContract.provenance.validation_status = 'REJECTED';
        }
    }
    const reboundResult = !recheck && commandContract?.supported === true
        && timelineReadiness.compileEvidenceCurrent
        ? tryReadRebindableFullSuiteValidationArtifact({
            artifactPath,
            repoRoot,
            taskId,
            configCommand: config.command,
            configPlacement: config.placement,
            cycleBinding
        })
        : null;
    // A mutable old artifact cannot promote itself into new authenticated execution authority.
    const retainedNative = reboundResult ? [...timelineEntries].reverse()
        .find(entry => /^FULL_SUITE_VALIDATION_(?:PASSED|WARNED|FAILED|SKIPPED)$/u.test(String(entry.record?.event_type)))?.record : null;
    const retainedDetails = isPlainRecord(retainedNative?.details) ? retainedNative.details : null;
    if (reboundResult && commandContract && retainedNative?.actor === 'gate'
        && retainedDetails?.artifact_sha256 === gateHelpers.fileSha256(artifactPath)
        && retainedDetails?.command === config.command
        && !taskTestProcessEvidenceViolations(taskConfig.selection.plan, reboundResult, taskConfig.selection.legacyPlan).length) {
        const retainedReboundResult = normalizeSuccessfulFullSuiteOutputRetention(repoRoot, outputArtifactPath, reboundResult);
        retainedReboundResult.command_provenance = commandContract.provenance;
        await emit(retainedReboundResult.status, retainedReboundResult, {
            status: retainedReboundResult.status,
            enabled: retainedReboundResult.enabled,
            command: retainedReboundResult.command,
            placement: retainedReboundResult.placement,
            exit_code: retainedReboundResult.exit_code,
            timed_out: retainedReboundResult.timed_out,
            preflight_path: cycleBinding.preflight_path,
            artifact_path: gateHelpers.normalizePath(artifactPath),
            cycle_binding: retainedReboundResult.cycle_binding,
            out_of_scope_audit_verdict: retainedReboundResult.out_of_scope_audit_verdict,
            violations: retainedReboundResult.violations,
            warnings: retainedReboundResult.warnings,
            output_retention: retainedReboundResult.output_retention,
            ...(retainedDetails.review_reuse_eligible === false ? { review_reuse_eligible: false } : {}),
            reused_existing_evidence: true
        });
        return {
            outputText:
                `${formatFullSuiteValidationResult(retainedReboundResult)}\n`
                + 'Rebound existing full-suite evidence to the current compile/preflight cycle without rerunning the configured command.\n',
            exitCode: 0
        };
    }

    if (commandIsUnconfigured) {
        const unconfiguredResult = {
            status: 'FAILED' as const,
            enabled: true,
            command: config.command,
            placement: config.placement,
            exit_code: null,
            command_executed: false as const,
            timed_out: false,
            output_artifact_path: null,
            compact_summary: ['Full-suite validation command is not configured.'],
            failure_chunks: [],
            out_of_scope_failure_policy: config.out_of_scope_failure_policy,
            out_of_scope_failure_detected: false,
            out_of_scope_audit_verdict: 'NOT_APPLICABLE' as const,
            violations: [
                'Full-suite validation command is not configured. Run agent-init to seed a project-appropriate default or set workflow-config.full_suite_validation.command explicitly.'
            ],
            warnings: [],
            cycle_binding: cycleBinding
        };
        await emit(unconfiguredResult.status, unconfiguredResult, {
            status: unconfiguredResult.status,
            enabled: unconfiguredResult.enabled,
            command: unconfiguredResult.command,
            placement: unconfiguredResult.placement,
            exit_code: unconfiguredResult.exit_code,
            timed_out: unconfiguredResult.timed_out,
            preflight_path: cycleBinding.preflight_path,
            artifact_path: gateHelpers.normalizePath(artifactPath),
            cycle_binding: unconfiguredResult.cycle_binding,
            out_of_scope_audit_verdict: unconfiguredResult.out_of_scope_audit_verdict,
            violations: unconfiguredResult.violations,
            warnings: unconfiguredResult.warnings
        });
        return {
            outputText: `${formatFullSuiteValidationResult(unconfiguredResult)}\n`,
            exitCode: EXIT_GATE_FAILURE
        };
    }

    if (!commandContract) {
        throw new Error('Full-suite command contract was not evaluated.');
    }
    if (!commandContract.supported) {
        const invalidCommandResult = {
            status: 'FAILED' as const,
            enabled: true,
            command: config.command,
            placement: config.placement,
            exit_code: null,
            command_executed: false as const,
            timed_out: false,
            output_artifact_path: null,
            compact_summary: ['Full-suite validation command violates the direct argv execution contract.'],
            failure_chunks: [],
            out_of_scope_failure_policy: config.out_of_scope_failure_policy,
            out_of_scope_failure_detected: false,
            out_of_scope_audit_verdict: 'NOT_APPLICABLE' as const,
            violations: commandContract.violation ? [commandContract.violation] : [],
            warnings: [],
            command_provenance: commandContract.provenance,
            cycle_binding: cycleBinding
        };
        await emit(
            invalidCommandResult.status,
            invalidCommandResult,
            {
                status: invalidCommandResult.status,
                enabled: invalidCommandResult.enabled,
                command: invalidCommandResult.command,
                placement: invalidCommandResult.placement,
                exit_code: invalidCommandResult.exit_code,
                timed_out: invalidCommandResult.timed_out,
                preflight_path: cycleBinding.preflight_path,
                artifact_path: gateHelpers.normalizePath(artifactPath),
                cycle_binding: invalidCommandResult.cycle_binding,
                violations: invalidCommandResult.violations,
                warnings: invalidCommandResult.warnings
            }
        );
        return {
            outputText: `${formatFullSuiteValidationResult(invalidCommandResult)}\n`,
            exitCode: EXIT_GATE_FAILURE
        };
    }

    if (!timelineReadiness.compileEvidenceCurrent) {
        const readinessBlockedResult = buildCompileReadinessBlockedResult(
            config,
            cycleBinding,
            timelineReadiness.violations
        );
        await emit(
            readinessBlockedResult.status,
            readinessBlockedResult,
            {
                status: readinessBlockedResult.status,
                enabled: readinessBlockedResult.enabled,
                command: readinessBlockedResult.command,
                placement: readinessBlockedResult.placement,
                exit_code: readinessBlockedResult.exit_code,
                timed_out: readinessBlockedResult.timed_out,
                preflight_path: cycleBinding.preflight_path,
                artifact_path: gateHelpers.normalizePath(artifactPath),
                cycle_binding: readinessBlockedResult.cycle_binding,
                violations: readinessBlockedResult.violations,
                warnings: readinessBlockedResult.warnings
            }
        );
        return {
            outputText: `${formatFullSuiteValidationResult(readinessBlockedResult)}\n`,
            exitCode: EXIT_GATE_FAILURE
        };
    }

    let commandExitCode = EXIT_GENERAL_FAILURE;
    let timedOut = false;
    let cancelled = false;
    let outputLines: string[] = [];
    const executionConfig = resolveEffectiveFullSuiteValidationConfig(repoRoot, config);
    const startedAtMs = Date.now();
    const timeoutRetryCount = Number.isSafeInteger(executionConfig.timeout_retry_count)
        && (executionConfig.timeout_retry_count ?? 0) >= 0
        ? executionConfig.timeout_retry_count ?? 0
        : 1;
    const maxAttempts = Math.max(1, 1 + timeoutRetryCount);
    const timeoutCleanupObservations: string[] = [];
    const timeoutAttempts: FullSuiteTimeoutAttemptEvidence[] = [];
    const reportAttempts: FullSuiteReportAttempt[] = [];
    const adapterFindings: string[] = [];
    let taskProof: ReturnType<typeof completeTaskTestExecutionProof> = { reports: [], violations: [] };
    let processEvidence: TaskValidationProcess[] = [];
    let launchFailed = false;
    // A passing intermediate run of exactly this selection is its execution; any mismatch runs the command.
    const reusedRun = !recheck && taskConfig.selection.status === 'current' && !config.report_files?.length
        ? readReusableIntermediateTaskTestRun({ repoRoot, taskId, reviewsRoot, eventsRoot, command: config.command,
            plan: taskConfig.selection.plan, preflightPath: cycleBinding.preflight_path,
            preflightSha256: cycleBinding.preflight_sha256, compileGateTimestamp: cycleBinding.compile_gate_timestamp })
        : null;
    // Failed admission must never enter another run's terminal cleanup.
    const runMarkerOwner = writeFullSuiteValidationRunMarker({
        repoRoot,
        taskId,
        command: config.command,
        cwd: repoRoot,
        timeoutMs: executionConfig.timeout_ms,
        cycleBinding
    });
    try {
        if (reusedRun) {
            const scope = validationDigest([cycleBinding.scope_binding, executionPlan]);
            processEvidence = [{ ...reusedRun.process, scope_before: scope, scope_after: scope }];
            commandExitCode = 0;
            outputLines = [...reusedRun.outputLines];
            timeoutAttempts.push({ attempt: 1, exit_code: 0, timed_out: false, cancelled: false });
        } else for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
            let reportStart: Awaited<ReturnType<typeof startFullSuiteReports>> = null;
            const reportExecutionIds: string[] = [];
            let failingChildObserved = false;
            launchFailed = false;
            try {
                const proofStart = startTaskTestExecutionProof(repoRoot, config.command, recheck ? recheck.targets : taskConfig.selection.targets);
                try { reportStart = await startFullSuiteReports({ repoRoot, taskId, reviewsRoot, eventsRoot, command: config.command,
                    declarations: config.report_files, attempt, changedFiles }); }
                catch (error) {
                    if (!executionPlan) throw error;
                    adapterFindings.push(`Optional report adapter finding: capture unavailable (${String(error)}).`);
                }
                const invocations = inspectValidationCommand(config.command, 'test', { allowConjunction: true }).descriptor!.invocations;
                // A timeout in a later invocation does not repeat successful task commands.
                processEvidence = processEvidence.filter(process => process.exit_code === 0 && !process.timed_out && !process.cancelled);
                const execution = { exitCode: 0, timedOut: false, cancelled: false, outputLines: [] as string[] };
                for (const [index, invocation] of invocations.entries()) {
                    if (index < processEvidence.length) continue;
                    const executionId = randomUUID();
                    const attemptedAt = new Date().toISOString();
                    let processWindow: { started_at: string; completed_at: string } | undefined;
                    const outcome = await executeCommandAsync([invocation.executable, ...invocation.argv].map(token => JSON.stringify(token)).join(' '), {
                        cwd: executionPlan?.binding?.workspace_root ?? repoRoot,
                        env: {
                            ...buildFullSuiteValidationCommandEnv(executionConfig.timeout_ms),
                            [VALIDATION_REPO_ROOT_ENV]: path.resolve(repoRoot),
                            [VALIDATION_TASK_ID_ENV]: taskId
                        },
                        timeoutMs: executionConfig.timeout_ms,
                        onSpawn: (child) => updateFullSuiteValidationRunMarkerChildProcess(repoRoot, taskId, child, runMarkerOwner),
                        onExit: (started_at, completed_at) => { processWindow = { started_at, completed_at }; }
                    });
                    if (processWindow) reportExecutionIds.push(executionId);
                    if (processWindow && (outcome.exitCode !== 0 || outcome.timedOut || outcome.cancelled)) failingChildObserved = true;
                    const scope = validationDigest([cycleBinding.scope_binding, executionPlan]);
                    processEvidence.push({ execution_id: executionId, invocation: index, ...invocation,
                        cwd: executionPlan?.binding?.workspace_root ?? repoRoot,
                        ...(processWindow ?? { started_at: attemptedAt, completed_at: new Date().toISOString() }),
                        exit_code: outcome.exitCode,
                        timed_out: outcome.timedOut, cancelled: outcome.cancelled,
                        output_sha256: gateHelpers.stringSha256(serializeCapturedOutputLines(outcome.outputLines.map(line => redactSecretText(line))))!,
                        scope_before: scope, scope_after: scope });
                    execution.outputLines.push(...outcome.outputLines);
                    execution.exitCode = outcome.exitCode; execution.timedOut = outcome.timedOut; execution.cancelled = outcome.cancelled;
                    if (outcome.exitCode !== 0 || outcome.timedOut || outcome.cancelled) break;
                }
                commandExitCode = execution.exitCode;
                timedOut = execution.timedOut;
                cancelled = execution.cancelled;
                taskProof = completeTaskTestExecutionProof(repoRoot, proofStart, reportExecutionIds);
                const attemptLines = maxAttempts > 1 && (attempt > 1 || execution.timedOut)
                    ? [`FULL_SUITE_ATTEMPT ${attempt}/${maxAttempts}`]
                    : [];
                outputLines = [
                    ...outputLines,
                    ...attemptLines,
                    ...execution.outputLines
                ];
            } catch (error: unknown) {
                const message = error instanceof Error ? error.message : String(error);
                launchFailed = !failingChildObserved;
                commandExitCode = EXIT_GENERAL_FAILURE;
                timedOut = false;
                cancelled = false;
                const attemptLines = maxAttempts > 1 && attempt > 1
                    ? [`FULL_SUITE_ATTEMPT ${attempt}/${maxAttempts}`]
                    : [];
                outputLines = [
                    ...outputLines,
                    ...attemptLines,
                    message
                ];
            }
            let reportAttempt: FullSuiteReportAttempt | null = null;
            try { reportAttempt = completeFullSuiteReports(reportStart, reportExecutionIds); }
            catch (error) {
                if (!executionPlan) throw error;
                adapterFindings.push(`Optional report adapter finding: capture incomplete (${String(error)}).`);
            }
            if (reportAttempt) reportAttempts.push(reportAttempt);
            timeoutAttempts.push({
                attempt,
                exit_code: commandExitCode,
                timed_out: timedOut,
                cancelled
            });

            if (timedOut) {
                const generatedLockCleanup = cleanupGeneratedLocksAfterTimedOutFullSuite(repoRoot);
                if (generatedLockCleanup.length > 0) {
                    const cleanupObservations = generatedLockCleanup.map(formatGeneratedLockCleanupObservation);
                    timeoutCleanupObservations.push(...cleanupObservations);
                    outputLines = [
                        ...outputLines,
                        ...cleanupObservations
                    ];
                }
            }

            if (!timedOut || attempt >= maxAttempts) {
                break;
            }

            outputLines.push(
                `FULL_SUITE_TIMEOUT_RETRY attempt=${attempt} next_attempt=${attempt + 1} max_attempts=${maxAttempts} timeout_ms=${executionConfig.timeout_ms}`
            );
        }
        const durationMs = Math.max(1, Date.now() - startedAtMs);
        const retryContaminated = timeoutAttempts.some((attempt) => attempt.timed_out || attempt.cancelled === true);
        outputLines = outputLines.map((line) => redactSecretText(line));
        const rawOutputText = serializeCapturedOutputLines(outputLines);
        const result = buildValidationResult(
            executionConfig,
            commandExitCode,
            timedOut,
            outputLines,
            outputArtifactPath,
            [...new Set([...changedFiles, ...taskConfig.selection.targets])],
            cycleBinding,
            repoRoot
        );
        result.command_provenance = commandContract.provenance;
        if (launchFailed) result.command_executed = false;
        if (executionPlan && (commandExitCode !== 0 || timedOut || cancelled)) {
            result.status = 'FAILED';
            if (!result.violations.length) result.violations.push('The selected task test process failed, timed out or was cancelled. Fix the task tests or retain a broad failure through audited narrowing.');
        }
        result.warnings.push(...adapterFindings);
        if (executionPlan) result.warnings.push(...getFullSuiteTestSelectionViolations(repoRoot, config.command, changedFiles)
            .map(reason => `Selection adapter finding for independent review: ${reason}`));
        if (executionPlan) result.task_test_validation_plan = executionPlan;
        if (executionPlan) result.task_test_process_evidence = { schema_version: 1,
            selection_sha256: validationDigest(executionPlan), invocations: processEvidence };
        if (reusedRun) result.reused_intermediate_execution = reusedRun.reuse;
        if (taskProof.reports.length) result.task_test_execution_proof = taskProof.reports;
        if (taskProof.violations.length) {
            result.warnings.push(...taskProof.violations);
        }
        if (config.report_files?.length) {
            result.report_attempts = reportAttempts;
            const reportViolations = reportAttempts.at(-1)?.violations ?? ['Declared full-suite report observation did not complete.'];
            if (reportViolations.length) {
                if (executionPlan) result.warnings.push(...reportViolations.map(reason => `Optional report adapter finding: ${reason}`));
                else {
                result.status = 'FAILED';
                result.violations.push(...reportViolations);
                result.failure_chunks.push(reportViolations);
                result.compact_summary = reportViolations.slice(0, executionConfig.green_summary_max_lines);
                }
            }
        }
        const timeoutAttemptsExhausted = timedOut && timeoutAttempts.length >= maxAttempts;
        const timeoutBlockerEvidence = timeoutAttemptsExhausted && executionConfig.timeout_blocker !== false
            ? resolveFullSuiteTimeoutBlockerEvidence({
                repoRoot,
                taskId,
                cycleBinding
            })
            : null;
        result.timeout_policy = {
            timeout_blocker: executionConfig.timeout_blocker !== false,
            timeout_retry_count: timeoutRetryCount,
            max_attempts: maxAttempts,
            attempts: timeoutAttempts,
            attempts_exhausted: timeoutAttemptsExhausted,
            warning_only_continuation: timedOut && executionConfig.timeout_blocker === false,
            repair_task_proposal: timeoutAttemptsExhausted && executionConfig.timeout_blocker !== false
                ? buildFullSuiteTimeoutRepairTaskProposal(taskId)
                : null,
            blocker_identity: timeoutBlockerEvidence?.blocker_identity || null,
            repeated_blocker_analysis: timeoutBlockerEvidence?.repeated_blocker_analysis || null
        };
        if (result.timeout_policy.repair_task_proposal) {
            result.violations.push(
                'Full-suite timeout blocker exhausted the configured retry policy; materialize the proposed repair follow-up before reviewer launch.'
            );
        }
        if (result.timeout_policy.repeated_blocker_analysis) {
            result.violations.push(
                'Repeated full-suite blocker fingerprint matches a repair ancestor; do not create another automatic nested repair child. '
                + 'Record a true multi-child decomposition or an explicit recovery decision.'
            );
        }
        fs.writeFileSync(outputArtifactPath, rawOutputText, 'utf8');
        result.output_retention = buildRawOutputRetentionEvidence(rawOutputText, true);
        // A recheck keeps its evidence in its own artifact; the task's failure evidence directory stays intact.
        result.failure_evidence = recheck ? null : persistFullSuiteFailureEvidence({
            repoRoot,
            reviewsRoot,
            taskId,
            result,
            outputLines
        });
        if (timeoutCleanupObservations.length > 0) {
            result.warnings.push(...timeoutCleanupObservations);
        }
        result.duration_ms = durationMs;
        result.output_telemetry = buildFullSuiteValidationOutputTelemetry(outputLines, result);
        const postWorkflowConfigChanges = getCurrentWorkflowConfigChanges(repoRoot, workflowConfigBaseline, {
            allowProtectedManifestFallback: false
        });
        const postWorkflowConfigViolations = getWorkflowConfigWorkViolations({
            repoRoot,
            changedFiles: postWorkflowConfigChanges.changed_files,
            taskModeEvidence,
            phaseLabel: 'full-suite validation output validation',
            baselineFileHashes: postWorkflowConfigChanges.baseline_file_hashes,
            currentFileHashes: postWorkflowConfigChanges.current_file_hashes
        });
        if (taskConfig.selection.status === 'current') {
            const after = loadTaskFullSuiteConfig(repoRoot, taskId);
            const recheckAfter = recheck ? readPendingRecordedFailureRecheck(repoRoot, taskId) : null;
            if (result.task_test_process_evidence) {
                const scopeAfter = validationDigest([cycleBinding.scope_binding,
                    recheck ? recheckAfter?.plan ?? undefined : after.selection.plan ?? after.selection.legacyPlan]);
                for (const process of result.task_test_process_evidence.invocations) process.scope_after = scopeAfter;
            }
            if (after.selection.status !== 'current' || after.config.command !== taskConfig.config.command) {
                postWorkflowConfigViolations.push(after.selection.reason || STALE_TASK_TEST_SELECTION);
            }
            if (recheck && (recheckAfter?.command !== recheck.command
                || validationDigest([recheckAfter.plan]) !== validationDigest([recheck.plan]))) {
                postWorkflowConfigViolations.push('The recorded failure recheck inputs changed during the run. Rerun the recheck on a stable tree.');
            }
        }
        if (postWorkflowConfigViolations.length > 0) {
            const blockedResult = buildWorkflowConfigWorkBlockedResult(
                config,
                cycleBinding,
                postWorkflowConfigViolations,
                postWorkflowConfigChanges.scan_error
            );
            blockedResult.exit_code = result.exit_code;
            blockedResult.out_of_scope_failure_detected = result.out_of_scope_failure_detected;
            blockedResult.out_of_scope_failure_refs = result.out_of_scope_failure_refs;
            blockedResult.out_of_scope_failed_tests = result.out_of_scope_failed_tests;
            if (result.command_executed === false) blockedResult.command_executed = false;
            // A follow-up of this executed run must still reconstruct its target and support mappings.
            if (result.task_test_validation_plan) blockedResult.task_test_validation_plan = result.task_test_validation_plan;
            blockedResult.command_provenance = commandContract.provenance;
            if (result.task_test_process_evidence) blockedResult.task_test_process_evidence = result.task_test_process_evidence;
            if (result.report_attempts) blockedResult.report_attempts = result.report_attempts;
            blockedResult.output_artifact_path = gateHelpers.normalizePath(outputArtifactPath);
            blockedResult.output_retention = buildRawOutputRetentionEvidence(rawOutputText, true);
            blockedResult.duration_ms = durationMs;
            blockedResult.duration_history_comparison = buildFullSuiteDurationHistoryComparison(repoRoot, config, durationMs);
            blockedResult.failure_evidence = recheck ? null : persistFullSuiteFailureEvidence({
                repoRoot,
                reviewsRoot,
                taskId,
                result: blockedResult,
                outputLines
            });
            if (blockedResult.status !== 'SKIPPED' && !recheck) {
                recordFullSuiteValidationDuration(repoRoot, config, {
                    timestamp_utc: new Date().toISOString(),
                    task_id: taskId,
                    status: blockedResult.status,
                    duration_ms: durationMs,
                    timed_out: timedOut,
                    cancelled,
                    retry_contaminated: retryContaminated,
                    exit_code: commandExitCode
                });
            }
            blockedResult.timeout_forecast = buildFullSuiteTimeoutForecast(repoRoot, config);
            blockedResult.output_telemetry = buildFullSuiteValidationOutputTelemetry(outputLines, blockedResult);
            await emit(blockedResult.status, blockedResult, {
                status: blockedResult.status,
                enabled: blockedResult.enabled,
                command: blockedResult.command,
                placement: blockedResult.placement,
                exit_code: blockedResult.exit_code,
                timed_out: blockedResult.timed_out,
                preflight_path: cycleBinding.preflight_path,
                artifact_path: gateHelpers.normalizePath(artifactPath),
                output_artifact_path: gateHelpers.normalizePath(outputArtifactPath),
                duration_ms: blockedResult.duration_ms,
                duration_history_comparison: blockedResult.duration_history_comparison,
                timeout_forecast: blockedResult.timeout_forecast,
                cycle_binding: blockedResult.cycle_binding,
                out_of_scope_failure_detected: blockedResult.out_of_scope_failure_detected,
                out_of_scope_failure_refs: blockedResult.out_of_scope_failure_refs,
                ...(recheck ? { recheck_outcome: 'REJECTED' } : {}),
                violations: blockedResult.violations,
                warnings: blockedResult.warnings,
                output_telemetry: blockedResult.output_telemetry,
                output_retention: blockedResult.output_retention,
                timeout_policy: blockedResult.timeout_policy,
                failure_evidence: blockedResult.failure_evidence
            });
            // The final authority check refused (for example a selected test changed workflow config): no declared check runs.
            return {
                outputText: `${formatFullSuiteValidationResult(blockedResult)}\n`,
                exitCode: EXIT_GATE_FAILURE,
                workflowConfigRefused: true
            };
        }
        // A reused run did not execute here; its gate time must not shorten the duration forecast.
        if (result.status !== 'SKIPPED' && !reusedRun && !recheck) {
            result.duration_history_comparison = buildFullSuiteDurationHistoryComparison(repoRoot, config, durationMs);
            recordFullSuiteValidationDuration(repoRoot, config, {
                timestamp_utc: new Date().toISOString(),
                task_id: taskId,
                status: result.status,
                duration_ms: durationMs,
                timed_out: timedOut,
                cancelled,
                retry_contaminated: retryContaminated,
                exit_code: commandExitCode
            });
        }
        if (shouldOmitSuccessfulFullSuiteOutput(result)) {
            fs.rmSync(outputArtifactPath, { force: true });
            result.output_artifact_path = null;
            result.output_retention = buildRawOutputRetentionEvidence(rawOutputText, false);
        }
        result.timeout_forecast = buildFullSuiteTimeoutForecast(repoRoot, config);
        result.output_telemetry = buildFullSuiteValidationOutputTelemetry(outputLines, result);
        await emit(result.status, result, {
            status: result.status,
            enabled: result.enabled,
            command: result.command,
            placement: result.placement,
            exit_code: result.exit_code,
            timed_out: result.timed_out,
            preflight_path: cycleBinding.preflight_path,
            artifact_path: gateHelpers.normalizePath(artifactPath),
            output_artifact_path: result.output_artifact_path,
            duration_ms: result.duration_ms,
            duration_history_comparison: result.duration_history_comparison,
            timeout_forecast: result.timeout_forecast,
            cycle_binding: result.cycle_binding,
            out_of_scope_audit_verdict: result.out_of_scope_audit_verdict,
            out_of_scope_failure_detected: result.out_of_scope_failure_detected,
            out_of_scope_failure_policy: result.out_of_scope_failure_policy,
            out_of_scope_failure_refs: result.out_of_scope_failure_refs,
            violations: result.violations,
            warnings: result.warnings,
            output_telemetry: result.output_telemetry,
            output_retention: result.output_retention,
            timeout_policy: result.timeout_policy,
            failure_evidence: result.failure_evidence,
            ...(result.reused_intermediate_execution ? { reused_intermediate_execution: result.reused_intermediate_execution } : {})
        });

        return {
            outputText: `${formatFullSuiteValidationResult(result)}\n`
                + (reusedRun ? `Reused the passing intermediate run ${reusedRun.reuse.artifact_path} `
                    + `(sha256 ${reusedRun.reuse.artifact_sha256}) of the selected command instead of executing it again.\n` : ''),
            exitCode: result.status === 'FAILED' ? EXIT_GATE_FAILURE : 0
        };
    } finally {
        clearFullSuiteValidationRunMarker(repoRoot, taskId, runMarkerOwner);
    }
}
