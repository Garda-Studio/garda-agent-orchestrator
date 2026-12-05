import { baselineCheckReviewAdmissionViolations } from '../full-suite/baseline-checks';
import * as fs from 'node:fs';
import { getFullSuiteTestSelectionViolations } from '../full-suite/full-suite-test-selection';
import { fullSuiteReportIdentity, type FullSuiteReportDeclarations } from './full-suite-report-identity';
import { loadTaskFullSuiteConfig, MISSING_TASK_TEST_SELECTION, STALE_TASK_TEST_SELECTION } from '../full-suite/task-full-suite-config';
import { taskTestProcessEvidenceViolations } from '../full-suite/task-test-execution-proof';
import * as path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fullSuiteArtifactSnapshotPath, inspectFullSuiteReports, type FullSuiteReportAttempt } from '../full-suite/full-suite-report-evidence';
import { readValidationFile, validationDigest } from '../../core/project-validation-identity';
import { readBoundedTaskPlanFile } from '../../core/task-plan-read';
import { type FullSuiteValidationPlacement } from '../../core/workflow-config';
import { loadFullSuiteValidationConfig } from '../../core/full-suite-validation-config';
import { isFullSuiteNotRequiredForDocsOnlyScope } from '../full-suite/full-suite-validation-results';
import { collectOrderedTimelineEvents, type TimelineEventEntry } from '../completion/completion-evidence';
import { inspectTaskEventFile } from '../../gate-runtime/task-events';
import { readAuthenticatedCompileReplay } from '../review/review-artifact-recovery';
import { readReviewValidationBytes } from './review-validation-invocation';
import type { TaskValidationPlan, TaskValidationProcessEvidence } from '../../core/task-validation-plan';
import type { ValidationReportCapture } from '../../core/validation-report-contract';
import {
    type FullSuiteValidationResult
} from '../full-suite/full-suite-validation';
import {
    getCycleBindingSnapshotFromPayload,
    normalizeTaskCycleScopeBinding,
    resolveTaskCycleBindingSnapshot,
    taskCycleScopeBindingsMatch,
    type TaskCycleBindingSnapshot
} from '../task-events-summary/task-events-summary';
import {
    fileSha256,
    stringSha256,
    joinOrchestratorPath,
    normalizePath,
    toStringArray
} from '../shared/helpers';

export interface ReviewContextFullSuiteValidationEvidence {
    review_type: string;
    required_for_review: boolean;
    placement: FullSuiteValidationPlacement | null;
    artifact_path: string | null;
    artifact_sha256: string | null;
    artifact_freshness: string;
    available: boolean;
    status: FullSuiteValidationResult['status'] | null;
    enabled: boolean | null;
    command: string | null;
    exit_code: number | null;
    timed_out: boolean | null;
    duration_ms: number | null;
    duration_human: string | null;
    output_artifact_path: string | null;
    output_retention: Record<string, unknown> | null;
    report_attempts?: FullSuiteReportAttempt[];
    validation_plan?: TaskValidationPlan;
    validation_plan_origin?: 'task_selection' | 'authenticated_legacy_projection';
    task_test_process_evidence?: TaskValidationProcessEvidence;
    task_test_adapter_reports?: ValidationReportCapture[];
    compact_summary: string[];
    violations: string[];
    warnings: string[];
    cycle_binding: FullSuiteValidationResult['cycle_binding'] | null;
    matches_current_preflight: boolean | null;
    compile_gate_artifact_path: string | null;
    compile_gate_timestamp_utc: string | null;
    compile_gate_status: string | null;
    matches_current_compile_gate: boolean | null;
    cycle_binding_valid: boolean | null;
    mismatch_reason: string | null;
    parse_error?: string;
}

export interface CurrentCompileGateEvidence {
    artifact_path: string | null;
    artifact_timestamp_utc: string | null;
    timeline_timestamp_utc: string | null;
    status: string | null;
    cycle_binding: TaskCycleBindingSnapshot | null;
    full_suite_event?: TimelineEventEntry;
}

interface FullSuiteValidationEvidenceOptions {
    repoRoot: string;
    taskId: string | null;
    reviewType: string;
    preflightPath: string;
    preflightSha256: string | null;
    /** Only inspection of an existing context may use its authenticated reviewed-tree selection. */
    reviewedPreflightSha256?: string | null;
}

const SUITE_SCOPE_PREFLIGHT_MAX_BYTES = 1024 * 1024;

function asPlainRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null;
}

function normalizeFullSuiteValidationStatus(value: unknown): FullSuiteValidationResult['status'] | null {
    const text = String(value || '').trim().toUpperCase();
    if (text === 'PASSED' || text === 'FAILED' || text === 'WARNED' || text === 'SKIPPED') {
        return text;
    }
    return null;
}

function normalizeNullableNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function normalizePositiveDurationMs(value: unknown): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        return null;
    }
    return Math.round(value);
}

function formatDurationMsForReviewContext(durationMs: number | null): string | null {
    if (durationMs == null) {
        return null;
    }
    if (durationMs < 1000) {
        return `${durationMs} ms`;
    }
    const trimSeconds = (seconds: number): string => seconds.toFixed(1).replace(/\.0$/, '');
    const totalSeconds = durationMs / 1000;
    if (totalSeconds < 60) {
        return `${trimSeconds(totalSeconds)}s`;
    }
    const totalMinutes = Math.floor(totalSeconds / 60);
    const remainingSeconds = totalSeconds - totalMinutes * 60;
    if (totalMinutes < 60) {
        return `${totalMinutes}m ${trimSeconds(remainingSeconds)}s`;
    }
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return `${hours}h ${minutes}m ${trimSeconds(remainingSeconds)}s`;
}

function normalizeNullableBoolean(value: unknown): boolean | null {
    return typeof value === 'boolean' ? value : null;
}

function normalizeNullablePath(value: unknown): string | null {
    const text = String(value || '').trim();
    return text ? normalizePath(text) : null;
}

function normalizeNullableString(value: unknown): string | null {
    const text = String(value || '').trim();
    return text || null;
}

function normalizeEvidenceSha256(value: unknown): string | null {
    const text = String(value || '').trim().toLowerCase();
    return /^[0-9a-f]{64}$/u.test(text) ? text : null;
}

function normalizeFullSuiteValidationPlacementEvidence(value: unknown): FullSuiteValidationPlacement | null {
    const text = String(value || '').trim();
    if (
        text === 'before_completion'
        || text === 'before_test_review'
        || text === 'after_compile_before_reviews'
    ) {
        return text;
    }
    return null;
}

function isReviewReadyFullSuiteStatus(status: FullSuiteValidationResult['status'] | null): boolean {
    return status === 'PASSED' || status === 'WARNED';
}

function formatFullSuiteEvidenceReference(
    label: string,
    evidence: Pick<ReviewContextFullSuiteValidationEvidence, 'artifact_path' | 'artifact_sha256' | 'status' | 'artifact_freshness' | 'cycle_binding_valid' | 'mismatch_reason'>
): string {
    return `${label} artifact_path='${evidence.artifact_path || 'missing'}', ` +
        `artifact_sha256=${evidence.artifact_sha256 || 'missing'}, ` +
        `status=${evidence.status || 'missing'}, freshness=${evidence.artifact_freshness || 'missing'}, ` +
        `cycle_binding_valid=${evidence.cycle_binding_valid == null ? 'unknown' : String(evidence.cycle_binding_valid)}` +
        `${evidence.mismatch_reason ? `, mismatch_reason='${evidence.mismatch_reason}'` : ''}`;
}

function executedFullSuiteResultIdentity(repoRoot: string, artifact: Partial<FullSuiteValidationResult>,
    declarations: FullSuiteReportDeclarations, allowProcessOnly = false): unknown {
    const processEvidence = artifact.task_test_process_evidence;
    const processOnly = allowProcessOnly && !declarations.reportFiles.length && artifact.report_attempts === undefined
        && artifact.task_test_execution_proof === undefined && !!artifact.task_test_validation_plan && !!processEvidence?.invocations.length;
    const reports = processOnly ? new Map() : fullSuiteReportIdentity(repoRoot, declarations, { attempts: artifact.report_attempts,
        adapterCaptures: artifact.task_test_execution_proof, process: processEvidence });
    if (reports === null) return null;
    return {
        validation_plan: artifact.task_test_validation_plan ?? null,
        process: processEvidence ? {
            selection_sha256: processEvidence.selection_sha256 ?? null,
            invocations: (processEvidence.invocations ?? []).map(process => ({
                invocation: process.invocation, executable: process.executable, argv: process.argv,
                cwd: process.cwd,
                exit_code: process.exit_code, timed_out: process.timed_out, cancelled: process.cancelled,
                scope_before: process.scope_before, scope_after: process.scope_after
            }))
        } : null,
        reports
    };
}

function matchesContextReportEvidence(context: Record<string, unknown>, reportEvidence: {
    report_attempts?: unknown;
    task_test_process_evidence?: unknown;
    task_test_adapter_reports?: unknown;
}): boolean {
    return isDeepStrictEqual(context.report_attempts, reportEvidence.report_attempts)
        && isDeepStrictEqual(context.task_test_process_evidence, reportEvidence.task_test_process_evidence)
        && isDeepStrictEqual(context.task_test_adapter_reports, reportEvidence.task_test_adapter_reports);
}

function readMatchingFullSuiteSnapshot(repoRoot: string, artifactPath: string, sha256: string,
    context: Record<string, unknown>): FullSuiteValidationResult | null {
    const snapshotPath = fullSuiteArtifactSnapshotPath(artifactPath, sha256);
    const snapshot = readValidationFile(repoRoot, normalizePath(path.relative(repoRoot, snapshotPath)));
    if (snapshot.identity.sha256 !== sha256) return null;
    const artifact = JSON.parse(snapshot.bytes.toString('utf8')) as FullSuiteValidationResult;
    return matchesContextReportEvidence(context, {
        report_attempts: artifact.report_attempts,
        task_test_process_evidence: artifact.task_test_process_evidence,
        task_test_adapter_reports: artifact.task_test_execution_proof
    }) ? artifact : null;
}

/** The context digest comes from the original authenticated review receipt. */
export function hasHistoricalFullSuitePass(repoRoot: string, taskId: string, reviewedContext: Record<string, unknown> | null,
    invocationSequence: number): boolean {
    const suite = asPlainRecord(reviewedContext?.full_suite_validation);
    const artifactPath = joinOrchestratorPath(repoRoot, path.join('runtime', 'reviews', `${taskId}-full-suite-validation.json`));
    const sha256 = normalizeEvidenceSha256(suite?.artifact_sha256);
    const cycle = asPlainRecord(suite?.cycle_binding);
    if (!suite || suite.required_for_review !== true || suite.available !== true || suite.enabled !== true
        || suite.status !== 'PASSED' || suite.exit_code !== 0 || suite.timed_out !== false
        || suite.artifact_freshness !== 'current' || suite.cycle_binding_valid !== true
        || !sha256 || normalizeNullablePath(suite.artifact_path) !== normalizePath(artifactPath)
        || !normalizeNullableString(suite.command) || !normalizeFullSuiteValidationPlacementEvidence(suite.placement)
        || cycle?.task_id !== taskId) return false;
    try {
        const artifact = readMatchingFullSuiteSnapshot(repoRoot, artifactPath, sha256, suite);
        if (!artifact || artifact.status !== suite.status || artifact.enabled !== suite.enabled
            || artifact.command !== suite.command || artifact.placement !== suite.placement
            || artifact.exit_code !== suite.exit_code || artifact.timed_out !== suite.timed_out
            || !isDeepStrictEqual(artifact.cycle_binding, cycle)) return false;
        if ((artifact.report_attempts !== undefined || artifact.task_test_execution_proof !== undefined)
            && executedFullSuiteResultIdentity(repoRoot, artifact, {
                command: artifact.command,
                targets: artifact.task_test_validation_plan?.targets.map(target => target.path) ?? [],
                reportFiles: loadFullSuiteValidationConfig(repoRoot).report_files ?? []
            }) === null) return false;
    } catch {
        return false;
    }

    const timelinePath = joinOrchestratorPath(repoRoot, path.join('runtime', 'task-events', `${taskId}.jsonl`));
    let authenticated = false;
    const inspection = inspectTaskEventFile(timelinePath, taskId, { onIntegrityEvent: event => {
        const details = asPlainRecord(event.details);
        if (event.event_type === 'FULL_SUITE_VALIDATION_PASSED' && event.actor === 'gate' && event.outcome === 'PASS'
            && Number(asPlainRecord(event.integrity)?.task_sequence) < invocationSequence
            && details?.artifact_sha256 === sha256 && normalizeNullablePath(details.artifact_path) === normalizePath(artifactPath)
            && details.command === suite.command && details.exit_code === 0 && details.timed_out === false
            && isDeepStrictEqual(details.cycle_binding, cycle)) {
            authenticated = details.review_reuse_eligible !== false;
        }
    } });
    return authenticated && (inspection.status === 'PASS' || inspection.status === 'PASS_WITH_LEGACY_PREFIX');
}

/**
 * Compare authenticated executions. For suites without reports, the recorded review context binds the original process proof.
 */
function isEquivalentRebuiltFullSuite(options: {
    repoRoot: string;
    taskId: string | null;
    previous: ReviewContextFullSuiteValidationEvidence;
    previousContext: Record<string, unknown>;
    current: ReviewContextFullSuiteValidationEvidence;
    reportDeclarations: FullSuiteReportDeclarations;
}): boolean {
    const { previous, previousContext, current, repoRoot, taskId, reportDeclarations } = options;
    if (!taskId || previous.status !== 'PASSED' || current.status !== 'PASSED'
        || previous.exit_code !== 0 || current.exit_code !== 0
        || previous.timed_out !== false || current.timed_out !== false
        || !previous.available || !current.available
        || previous.artifact_freshness !== 'current' || current.artifact_freshness !== 'current'
        || previous.cycle_binding_valid !== true || current.cycle_binding_valid !== true
        || !previous.artifact_sha256 || !current.artifact_sha256 || !current.artifact_path
        || previous.artifact_path !== current.artifact_path || current.report_attempts?.length === 0
        || !previous.command || previous.command !== current.command
        || previous.enabled !== true || current.enabled !== true
        || previous.placement !== current.placement
        || !previous.cycle_binding || !current.cycle_binding
        || !isDeepStrictEqual(previous.violations, current.violations)
        || !isDeepStrictEqual(previous.warnings, current.warnings)) {
        return false;
    }
    const timelinePath = joinOrchestratorPath(repoRoot, path.join('runtime', 'task-events', `${taskId}.jsonl`));
    const sameCycle = isDeepStrictEqual(previous.cycle_binding, current.cycle_binding);
    if (!sameCycle) {
        if (previous.cycle_binding.preflight_path !== current.cycle_binding.preflight_path
            || !previous.cycle_binding.preflight_sha256
            || previous.cycle_binding.preflight_sha256 !== current.cycle_binding.preflight_sha256
            || !taskCycleScopeBindingsMatch(previous.cycle_binding, current.cycle_binding)) return false;
        const replay = readAuthenticatedCompileReplay(timelinePath, taskId);
        if (!replay?.timestamps.includes(previous.cycle_binding.compile_gate_timestamp || '')
            || replay.timestamps.at(-1) !== current.cycle_binding.compile_gate_timestamp) return false;
    }
    let latest: Readonly<Record<string, unknown>> | null = null;
    let previousNativeResult = false;
    let recordedReview: Record<string, unknown> | null = null;
    const inspection = inspectTaskEventFile(timelinePath, taskId, {
        onIntegrityEvent: event => {
            if (/^FULL_SUITE_VALIDATION_(?:PASSED|WARNED|FAILED|SKIPPED)$/u.test(String(event.event_type))) {
                latest = event;
            }
            const details = asPlainRecord(event.details);
            if (event.event_type === 'FULL_SUITE_VALIDATION_PASSED' && event.actor === 'gate' && event.outcome === 'PASS'
                && details?.artifact_sha256 === previous.artifact_sha256
                && normalizeNullablePath(details.artifact_path) === previous.artifact_path
                && details.command === previous.command && details.exit_code === 0 && details.timed_out === false
                && isDeepStrictEqual(details.cycle_binding, previous.cycle_binding)) {
                previousNativeResult = details.review_reuse_eligible !== false;
            }
            if (previousNativeResult && event.event_type === 'REVIEW_RECORDED' && event.actor === 'gate'
                && details?.review_type === previous.review_type
                && asPlainRecord(latest?.details)?.artifact_sha256 === previous.artifact_sha256) {
                recordedReview = event.outcome === 'PASS' ? details : null;
            }
        }
    });
    const event = latest as Readonly<Record<string, unknown>> | null;
    const details = asPlainRecord(event?.details);
    const authenticated = inspection.status === 'PASS'
        && previousNativeResult
        && event?.event_type === 'FULL_SUITE_VALIDATION_PASSED'
        && event.actor === 'gate'
        && event.outcome === 'PASS'
        && details?.artifact_sha256 === current.artifact_sha256
        && details.review_reuse_eligible !== false
        && normalizeNullablePath(details.artifact_path) === current.artifact_path
        && details.command === current.command
        && details.exit_code === 0
        && details.timed_out === false
        && isDeepStrictEqual(details.cycle_binding, current.cycle_binding);
    if (!authenticated) return false;

    try {
        const currentFile = readValidationFile(repoRoot, normalizePath(path.relative(repoRoot, current.artifact_path)));
        if (currentFile.identity.sha256 !== current.artifact_sha256) return false;
        const currentArtifact = JSON.parse(currentFile.bytes.toString('utf8')) as FullSuiteValidationResult;
        let previousArtifact: Partial<FullSuiteValidationResult> | null;
        const recorded = recordedReview as Record<string, unknown> | null;
        const reviewedPath = normalizeNullablePath(recorded?.review_context_path);
        const processOnly = sameCycle && !reportDeclarations.reportFiles.length && previousContext.report_attempts === undefined
            && previousContext.task_test_adapter_reports === undefined && !!reviewedPath;
        if (processOnly) {
            const reviewed = readValidationFile(repoRoot, normalizePath(path.relative(repoRoot, path.resolve(repoRoot, reviewedPath))));
            if (reviewed.identity.sha256 !== recorded?.review_context_sha256
                || !isDeepStrictEqual(JSON.parse(reviewed.bytes.toString('utf8')).full_suite_validation, previousContext)) return false;
            previousArtifact = {
                task_test_validation_plan: previousContext.validation_plan as TaskValidationPlan,
                task_test_process_evidence: previousContext.task_test_process_evidence as TaskValidationProcessEvidence
            };
        } else {
            previousArtifact = readMatchingFullSuiteSnapshot(repoRoot, current.artifact_path, previous.artifact_sha256, previousContext);
        }
        if (!previousArtifact) return false;
        const before = executedFullSuiteResultIdentity(repoRoot, previousArtifact, reportDeclarations, processOnly);
        const after = executedFullSuiteResultIdentity(repoRoot, currentArtifact, reportDeclarations, processOnly);
        return before !== null && after !== null && isDeepStrictEqual(before, after);
    } catch {
        return false;
    }
}

export function readCurrentCompileGateEvidence(repoRoot: string, taskId: string | null): CurrentCompileGateEvidence {
    if (!taskId) {
        return {
            artifact_path: null,
            artifact_timestamp_utc: null,
            timeline_timestamp_utc: null,
            status: null,
            cycle_binding: null
        };
    }
    const compileGateArtifactPath = joinOrchestratorPath(repoRoot, path.join('runtime', 'reviews', `${taskId}-compile-gate.json`));
    const normalizedArtifactPath = normalizePath(compileGateArtifactPath);
    const timelinePath = joinOrchestratorPath(repoRoot, path.join('runtime', 'task-events', `${taskId}.jsonl`));
    const timelineErrors: string[] = [];
    const timelineEvents = collectOrderedTimelineEvents(timelinePath, timelineErrors);
    const latestCompileGatePassedTimestamp = [...timelineEvents]
        .reverse()
        .find((entry) => entry.event_type === 'COMPILE_GATE_PASSED')
        ?.timestamp_utc || null;
    const currentCycle = resolveTaskCycleBindingSnapshot(
        taskId,
        timelineEvents as unknown as ReadonlyArray<Record<string, unknown>>,
        repoRoot,
        path.dirname(compileGateArtifactPath)
    );
    const fullSuiteEvent = [...timelineEvents].reverse().find(entry => /^FULL_SUITE_VALIDATION_(?:PASSED|WARNED|FAILED|SKIPPED)$/u.test(entry.event_type));
    if (!fs.existsSync(compileGateArtifactPath) || !fs.statSync(compileGateArtifactPath).isFile()) {
        return {
            artifact_path: normalizedArtifactPath,
            artifact_timestamp_utc: null,
            timeline_timestamp_utc: latestCompileGatePassedTimestamp,
            status: null,
            cycle_binding: currentCycle
        };
    }
    try {
        const raw = asPlainRecord(JSON.parse(readInvocationTextFile(compileGateArtifactPath))) || {};
        return {
            artifact_path: normalizedArtifactPath,
            artifact_timestamp_utc: String(raw.timestamp_utc || '').trim() || null,
            timeline_timestamp_utc: latestCompileGatePassedTimestamp,
            status: String(raw.status || '').trim() || null,
            full_suite_event: fullSuiteEvent,
            cycle_binding: currentCycle || {
                preflight_path: normalizeNullablePath(raw.preflight_path),
                preflight_sha256: typeof raw.preflight_hash_sha256 === 'string' ? raw.preflight_hash_sha256 : null,
                compile_gate_timestamp: latestCompileGatePassedTimestamp,
                scope_binding: normalizeTaskCycleScopeBinding(raw)
            }
        };
    } catch {
        return {
            artifact_path: normalizedArtifactPath,
            artifact_timestamp_utc: null,
            timeline_timestamp_utc: latestCompileGatePassedTimestamp,
            status: null,
            cycle_binding: currentCycle
        };
    }
}

function isCurrentCompiledDocsOnlyScope(
    options: FullSuiteValidationEvidenceOptions,
    compile: CurrentCompileGateEvidence
): boolean {
    const expectedSha256 = normalizeEvidenceSha256(options.preflightSha256);
    const preflightPath = path.resolve(options.repoRoot, options.preflightPath);
    const cycle = compile.cycle_binding;
    if (!options.taskId || !expectedSha256 || !cycle
        || normalizeNullablePath(cycle.preflight_path) !== normalizePath(preflightPath)
        || cycle.preflight_sha256 !== expectedSha256
        || compile.status !== 'PASSED' || !compile.timeline_timestamp_utc
        || cycle.compile_gate_timestamp !== compile.timeline_timestamp_utc) {
        return false;
    }
    try {
        const content = readBoundedTaskPlanFile(options.repoRoot, preflightPath, SUITE_SCOPE_PREFLIGHT_MAX_BYTES);
        if (content == null || stringSha256(content) !== expectedSha256) return false;
        const preflight = asPlainRecord(JSON.parse(content));
        return preflight?.task_id === options.taskId
            && isFullSuiteNotRequiredForDocsOnlyScope(preflight);
    } catch {
        return false;
    }
}

/**
 * Review admission: task test validation binding, plus a green result for every declared baseline check until all
 * required reviews passed (also when the task test suite itself is disabled).
 */
export function getReviewContextFullSuiteValidationViolations(options: {
    repoRoot: string;
    taskId: string | null;
    reviewType: string;
    preflightPath: string;
    preflightSha256: string | null;
    reviewContext: Record<string, unknown> | null;
}): string[] {
    return [...baselineCheckReviewAdmissionViolations(options.repoRoot, options.taskId ?? ''), ...getFullSuiteBindingViolations(options)];
}

function getFullSuiteBindingViolations(options: {
    repoRoot: string;
    taskId: string | null;
    reviewType: string;
    preflightPath: string;
    preflightSha256: string | null;
    reviewContext: Record<string, unknown> | null;
}): string[] {
    const reviewContext = asPlainRecord(options.reviewContext);
    const rawContextEvidence = asPlainRecord(reviewContext?.full_suite_validation);
    const reviewedPreflightSha256 = reviewContext?.preflight_sha256 === options.preflightSha256
        && rawContextEvidence?.available === true
        && isReviewReadyFullSuiteStatus(normalizeFullSuiteValidationStatus(rawContextEvidence.status))
        ? options.preflightSha256 : null;
    const currentEvidence = buildFullSuiteValidationEvidence({
        repoRoot: options.repoRoot,
        taskId: options.taskId,
        reviewType: options.reviewType,
        preflightPath: options.preflightPath,
        preflightSha256: options.preflightSha256,
        reviewedPreflightSha256
    });
    const currentTaskFullSuite = loadTaskFullSuiteConfig(options.repoRoot, options.taskId, reviewedPreflightSha256);
    const currentConfig = currentTaskFullSuite.config;
    const currentRequiresPreReviewBinding = currentEvidence?.required_for_review === true;
    if (!currentEvidence && !rawContextEvidence) {
        return [];
    }

    const currentEvidenceFailures: string[] = [];
    if (currentRequiresPreReviewBinding && !currentEvidence.available) {
        currentEvidenceFailures.push('current full-suite artifact is missing or unreadable');
    }
    if (currentRequiresPreReviewBinding && !isReviewReadyFullSuiteStatus(currentEvidence.status)) {
        currentEvidenceFailures.push(`current full-suite status is '${currentEvidence.status || 'missing'}'`);
    }
    if (currentRequiresPreReviewBinding && currentEvidence.artifact_sha256 == null) {
        currentEvidenceFailures.push('current full-suite artifact sha256 is missing');
    }
    if (currentRequiresPreReviewBinding && currentEvidence.cycle_binding_valid !== true) {
        currentEvidenceFailures.push('current full-suite cycle binding is not valid');
    }
    if (currentRequiresPreReviewBinding && currentEvidence.command !== currentConfig.command) {
        currentEvidenceFailures.push(
            `current full-suite command '${currentEvidence.command || 'missing'}' does not match effective task command '${currentConfig.command || 'missing'}'`
        );
    }
    if (currentRequiresPreReviewBinding && currentEvidence.enabled !== currentConfig.enabled) {
        currentEvidenceFailures.push(
            `current full-suite enabled flag '${currentEvidence.enabled == null ? 'missing' : String(currentEvidence.enabled)}' does not match workflow-config enabled flag '${String(currentConfig.enabled)}'`
        );
    }
    if (currentRequiresPreReviewBinding && currentEvidence.placement !== currentConfig.placement) {
        currentEvidenceFailures.push(
            `current full-suite placement '${currentEvidence.placement || 'missing'}' does not match workflow-config placement '${currentConfig.placement}'`
        );
    }
    if (currentEvidenceFailures.length > 0) {
        return [
            'review context task test validation binding cannot be trusted because current full-suite evidence is not a valid pre-review PASS/WARNED binding ' +
            `(${currentEvidenceFailures.join('; ')}; ${
                currentEvidence
                    ? formatFullSuiteEvidenceReference('current', currentEvidence)
                    : `current workflow-config enabled=${String(currentConfig.enabled)}, placement='${currentConfig.placement}', command='${currentConfig.command || 'missing'}'`
            }).`
        ];
    }

    if (!rawContextEvidence) {
        if (currentRequiresPreReviewBinding) {
            return [
                'review context task test validation binding is missing even though task test validation is required before this review ' +
                `(${formatFullSuiteEvidenceReference('current', currentEvidence)}).`
            ];
        }
        return [];
    }

    const contextEvidence: ReviewContextFullSuiteValidationEvidence = {
        review_type: normalizeNullableString(rawContextEvidence.review_type) || options.reviewType,
        required_for_review: rawContextEvidence.required_for_review === true,
        placement: normalizeFullSuiteValidationPlacementEvidence(rawContextEvidence.placement),
        artifact_path: normalizeNullablePath(rawContextEvidence.artifact_path),
        artifact_sha256: normalizeEvidenceSha256(rawContextEvidence.artifact_sha256),
        artifact_freshness: normalizeNullableString(rawContextEvidence.artifact_freshness) || 'missing',
        available: rawContextEvidence.available === true,
        status: normalizeFullSuiteValidationStatus(rawContextEvidence.status),
        enabled: normalizeNullableBoolean(rawContextEvidence.enabled),
        command: normalizeNullableString(rawContextEvidence.command),
        exit_code: normalizeNullableNumber(rawContextEvidence.exit_code),
        timed_out: normalizeNullableBoolean(rawContextEvidence.timed_out),
        duration_ms: normalizeNullableNumber(rawContextEvidence.duration_ms),
        duration_human: normalizeNullableString(rawContextEvidence.duration_human),
        output_artifact_path: normalizeNullablePath(rawContextEvidence.output_artifact_path),
        output_retention: asPlainRecord(rawContextEvidence.output_retention),
        ...(Array.isArray(rawContextEvidence.report_attempts)
            ? { report_attempts: rawContextEvidence.report_attempts as FullSuiteReportAttempt[] } : {}),
        compact_summary: toStringArray(rawContextEvidence.compact_summary, { trimValues: true }),
        violations: toStringArray(rawContextEvidence.violations, { trimValues: true }),
        warnings: toStringArray(rawContextEvidence.warnings, { trimValues: true }),
        cycle_binding: asPlainRecord(rawContextEvidence.cycle_binding) as FullSuiteValidationResult['cycle_binding'] | null,
        matches_current_preflight: normalizeNullableBoolean(rawContextEvidence.matches_current_preflight),
        compile_gate_artifact_path: normalizeNullablePath(rawContextEvidence.compile_gate_artifact_path),
        compile_gate_timestamp_utc: normalizeNullableString(rawContextEvidence.compile_gate_timestamp_utc),
        compile_gate_status: normalizeNullableString(rawContextEvidence.compile_gate_status),
        matches_current_compile_gate: normalizeNullableBoolean(rawContextEvidence.matches_current_compile_gate),
        cycle_binding_valid: normalizeNullableBoolean(rawContextEvidence.cycle_binding_valid),
        mismatch_reason: normalizeNullableString(rawContextEvidence.mismatch_reason),
        parse_error: normalizeNullableString(rawContextEvidence.parse_error) || undefined
    };

    const staleReasons: string[] = [];
    if (currentRequiresPreReviewBinding && contextEvidence.required_for_review !== true) {
        staleReasons.push('context says full-suite is not required before this review');
    }
    if (!currentRequiresPreReviewBinding && contextEvidence.required_for_review === true) {
        staleReasons.push('context says full-suite is required before this review but current scope or workflow config does not require it');
    }
    if (currentRequiresPreReviewBinding && !contextEvidence.available) {
        staleReasons.push('context full-suite artifact was unavailable when the review context was built');
    }
    if (currentRequiresPreReviewBinding && !isReviewReadyFullSuiteStatus(contextEvidence.status)) {
        staleReasons.push(`context full-suite status is '${contextEvidence.status || 'missing'}'`);
    }
    if (currentRequiresPreReviewBinding && contextEvidence.artifact_freshness !== 'current') {
        staleReasons.push(`context full-suite freshness is '${contextEvidence.artifact_freshness}'`);
    }
    if (currentRequiresPreReviewBinding && contextEvidence.cycle_binding_valid !== true) {
        staleReasons.push('context full-suite cycle binding is not valid');
    }
    if (currentRequiresPreReviewBinding && !contextEvidence.artifact_sha256) {
        staleReasons.push('context full-suite artifact sha256 is missing');
    } else if (currentRequiresPreReviewBinding && currentEvidence && contextEvidence.artifact_sha256 !== currentEvidence.artifact_sha256
        && !isEquivalentRebuiltFullSuite({ repoRoot: options.repoRoot, taskId: options.taskId,
            previous: contextEvidence, previousContext: rawContextEvidence, current: currentEvidence, reportDeclarations: { command: currentConfig.command,
                targets: currentTaskFullSuite.selection.targets, reportFiles: currentConfig.report_files ?? [] } })) {
        staleReasons.push('context full-suite artifact sha256 does not match the current full-suite artifact');
    } else if (currentRequiresPreReviewBinding && contextEvidence.artifact_sha256 === currentEvidence.artifact_sha256
        && !matchesContextReportEvidence(rawContextEvidence, currentEvidence)) {
        staleReasons.push('context full-suite report or process evidence does not match the authenticated full-suite artifact');
    }
    const contextArtifactPath = contextEvidence.artifact_path == null
        ? null
        : normalizePath(contextEvidence.artifact_path).toLowerCase();
    const currentArtifactPath = currentEvidence?.artifact_path == null
        ? null
        : normalizePath(currentEvidence.artifact_path).toLowerCase();
    if (currentRequiresPreReviewBinding && !contextArtifactPath) {
        staleReasons.push('context full-suite artifact path is missing');
    } else if (currentRequiresPreReviewBinding && currentArtifactPath && contextArtifactPath !== currentArtifactPath) {
        staleReasons.push('context full-suite artifact path does not match the current full-suite artifact');
    }
    // Task tests turned off mid-task: the rebuilt context copies enabled/placement from the old run artifact, so
    // comparing them would refuse every rebuild. Like the command check, bind them while tests are enabled or are
    // required before this review (now or by the context); turning tests back on still demands a fresh run above.
    const configBindingApplies = currentConfig.enabled === true || currentRequiresPreReviewBinding
        || contextEvidence.required_for_review === true;
    if (configBindingApplies && contextEvidence.enabled !== currentConfig.enabled) {
        staleReasons.push(
            `context full-suite enabled flag '${contextEvidence.enabled == null ? 'missing' : String(contextEvidence.enabled)}' does not match workflow-config enabled flag '${String(currentConfig.enabled)}'`
        );
    }
    if (contextEvidence.command !== currentConfig.command && (currentRequiresPreReviewBinding
        || !isAuthenticatedNonGatingTaskTestCommand(options.repoRoot, contextEvidence.command, currentTaskFullSuite.selection))) {
        staleReasons.push(
            `context full-suite command '${contextEvidence.command || 'missing'}' does not match effective task command '${currentConfig.command || 'missing'}'`
        );
    }
    if (configBindingApplies && contextEvidence.placement !== currentConfig.placement) {
        staleReasons.push(
            `context full-suite placement '${contextEvidence.placement || 'missing'}' does not match workflow-config placement '${currentConfig.placement}'`
        );
    }
    if (staleReasons.length === 0) {
        return [];
    }

    return [
        'review context task test validation binding is stale ' +
        `(${staleReasons.join('; ')}; ${formatFullSuiteEvidenceReference('context', contextEvidence)}; ` +
        `${currentEvidence ? formatFullSuiteEvidenceReference('current', currentEvidence) : `current workflow-config enabled=${String(currentConfig.enabled)}, placement='${currentConfig.placement}', command='${currentConfig.command || 'missing'}'`}). ` +
        'Rebuild the review context after the latest task test validation evidence before launching the reviewer.'
    ];
}

/**
 * A lane that does not wait for task tests may keep a context built before the task narrowed its
 * selection. Its command still stays bound: only the configured workflow command or the latest
 * authenticated task selection is accepted, never an arbitrary context value.
 */
function isAuthenticatedNonGatingTaskTestCommand(repoRoot: string, command: string | null,
    selection: ReturnType<typeof loadTaskFullSuiteConfig>['selection']): boolean {
    if (command !== null && command === selection.reviewedPreflight?.command) return true;
    return command === loadFullSuiteValidationConfig(repoRoot).command;
}

export function buildFullSuiteValidationEvidence(options: FullSuiteValidationEvidenceOptions): ReviewContextFullSuiteValidationEvidence | null {
    const taskFullSuite = loadTaskFullSuiteConfig(options.repoRoot, options.taskId, options.reviewedPreflightSha256);
    const validationPlan = taskFullSuite.selection.plan ?? taskFullSuite.selection.legacyPlan;
    const fullSuiteValidationConfig = taskFullSuite.config;
    const shouldRenderEvidence = fullSuiteValidationConfig.enabled === true || options.reviewType === 'test';
    if (!shouldRenderEvidence) {
        return null;
    }
    const compileGateEvidence = readCurrentCompileGateEvidence(options.repoRoot, options.taskId);
    const configuredPreReviewSuite = fullSuiteValidationConfig.enabled === true
        && (
            fullSuiteValidationConfig.placement === 'after_compile_before_reviews'
            || (
                fullSuiteValidationConfig.placement === 'before_test_review'
                && options.reviewType === 'test'
            )
        );
    const docsOnlyExemption = configuredPreReviewSuite
        && isCurrentCompiledDocsOnlyScope(options, compileGateEvidence);
    const requiredForReview = configuredPreReviewSuite && !docsOnlyExemption;

    const artifactPath = options.taskId
        ? joinOrchestratorPath(options.repoRoot, path.join('runtime', 'reviews', `${options.taskId}-full-suite-validation.json`))
        : null;
    if (!artifactPath) {
        return {
            review_type: options.reviewType,
            required_for_review: requiredForReview,
            placement: fullSuiteValidationConfig.placement,
            artifact_path: null,
            artifact_sha256: null,
            artifact_freshness: requiredForReview ? 'missing' : 'not_required_for_review',
            available: false,
            status: null,
            enabled: fullSuiteValidationConfig.enabled,
            command: fullSuiteValidationConfig.command,
            exit_code: null,
            timed_out: null,
            duration_ms: null,
            duration_human: null,
            output_artifact_path: null,
            output_retention: null,
            compact_summary: [],
            violations: [],
            warnings: [],
            cycle_binding: null,
            matches_current_preflight: null,
            compile_gate_artifact_path: compileGateEvidence.artifact_path,
            compile_gate_timestamp_utc: compileGateEvidence.timeline_timestamp_utc,
            compile_gate_status: compileGateEvidence.status,
            matches_current_compile_gate: null,
            cycle_binding_valid: null,
            mismatch_reason: requiredForReview
                ? 'Task id is unavailable, so task test validation evidence cannot be resolved.'
                : null
        };
    }

    const normalizedArtifactPath = normalizePath(artifactPath);
    if (!fs.existsSync(artifactPath) || !fs.statSync(artifactPath).isFile()) {
        return {
            review_type: options.reviewType,
            required_for_review: requiredForReview,
            placement: fullSuiteValidationConfig.placement,
            artifact_path: normalizedArtifactPath,
            artifact_sha256: null,
            artifact_freshness: requiredForReview ? 'missing' : 'not_required_for_review',
            available: false,
            status: null,
            enabled: fullSuiteValidationConfig.enabled,
            command: fullSuiteValidationConfig.command,
            exit_code: null,
            timed_out: null,
            duration_ms: null,
            duration_human: null,
            output_artifact_path: null,
            output_retention: null,
            compact_summary: [],
            violations: [],
            warnings: [],
            cycle_binding: null,
            matches_current_preflight: null,
            compile_gate_artifact_path: compileGateEvidence.artifact_path,
            compile_gate_timestamp_utc: compileGateEvidence.timeline_timestamp_utc,
            compile_gate_status: compileGateEvidence.status,
            matches_current_compile_gate: null,
            cycle_binding_valid: null,
            mismatch_reason: requiredForReview
                ? 'Task test validation evidence artifact is missing.'
                : null
        };
    }

    try {
        const artifactBytes = readReviewValidationBytes(artifactPath);
        const raw = asPlainRecord(JSON.parse(artifactBytes.toString('utf8'))) || {};
        const artifactHash = validationDigest(artifactBytes);
        const artifactPlacement = normalizeFullSuiteValidationPlacementEvidence(raw.placement);
        const cycleBinding = asPlainRecord(raw.cycle_binding) as FullSuiteValidationResult['cycle_binding'] | null;
        let matchesCurrentPreflight: boolean | null = null;
        let matchesCurrentCompileGate: boolean | null = null;
        let cycleBindingValid: boolean | null = null;
        let mismatchReason: string | null = null;
        if (cycleBinding) {
            const expectedPreflightPath = normalizePath(options.preflightPath);
            const actualPreflightPath = normalizeNullablePath(cycleBinding.preflight_path);
            const actualPreflightSha256 = String(cycleBinding.preflight_sha256 || '').trim().toLowerCase();
            const actualTaskId = String(cycleBinding.task_id || '').trim();
            const actualCompileGateTimestamp = cycleBinding.compile_gate_timestamp == null
                ? null
                : String(cycleBinding.compile_gate_timestamp || '').trim() || null;
            const currentCycle = compileGateEvidence.cycle_binding;
            const candidateCycle = getCycleBindingSnapshotFromPayload({ cycle_binding: cycleBinding }, options.repoRoot);
            const sameScopeBinding = taskCycleScopeBindingsMatch(currentCycle, candidateCycle);
            matchesCurrentPreflight = actualPreflightPath === expectedPreflightPath
                && !!actualPreflightSha256
                && actualPreflightSha256 === String(options.preflightSha256 || '').trim().toLowerCase();
            matchesCurrentCompileGate = !!compileGateEvidence.timeline_timestamp_utc
                && actualCompileGateTimestamp === compileGateEvidence.timeline_timestamp_utc;
            cycleBindingValid = actualTaskId === String(options.taskId || '').trim()
                && (
                    (matchesCurrentPreflight === true && matchesCurrentCompileGate === true)
                    || (
                        sameScopeBinding === true
                        && actualPreflightPath === expectedPreflightPath
                    )
                );
            const mismatchReasons: string[] = [];
            if (actualTaskId !== String(options.taskId || '').trim()) {
                mismatchReasons.push('task id');
            }
            if (!matchesCurrentPreflight && !cycleBindingValid) {
                mismatchReasons.push('preflight artifact');
            }
            if (!matchesCurrentCompileGate && !cycleBindingValid) {
                mismatchReasons.push('compile gate cycle');
            }
            if (mismatchReasons.length > 0) {
                mismatchReason = `Task test validation cycle binding does not match the current ${mismatchReasons.join(', ')}.`;
            }
        } else {
            matchesCurrentPreflight = false;
            matchesCurrentCompileGate = false;
            cycleBindingValid = false;
            mismatchReason = 'Task test validation artifact is missing cycle_binding.';
        }

        if (cycleBindingValid && !docsOnlyExemption) {
            const preflight = asPlainRecord(JSON.parse(readReviewValidationBytes(options.preflightPath).toString('utf8')));
            const tests = Array.isArray(preflight?.changed_files) ? preflight.changed_files.map(String) : [];
            const exclusions = taskFullSuite.selection.status === 'stale' ? [taskFullSuite.selection.reason || STALE_TASK_TEST_SELECTION]
                : taskFullSuite.selection.status === 'missing' ? [MISSING_TASK_TEST_SELECTION]
                : String(raw.command || '').trim() !== fullSuiteValidationConfig.command
                    ? ['Full-suite artifact command does not match the current task command.']
                    : validationPlan ? [] : getFullSuiteTestSelectionViolations(options.repoRoot, fullSuiteValidationConfig.command, tests);
            if (exclusions.length) { cycleBindingValid = false; mismatchReason = exclusions.join(' '); }
            const processViolations = taskTestProcessEvidenceViolations(taskFullSuite.selection.plan, raw, taskFullSuite.selection.legacyPlan);
            const native = compileGateEvidence.full_suite_event;
            if (native?.actor !== 'gate' || native.details?.artifact_sha256 !== artifactHash
                || native.details?.command !== raw.command) processViolations.push('Task test artifact integrity: hash or authenticated execution binding is missing or differs. Select current own tests and rerun full-suite-validation.');
            if (processViolations.length) {
                cycleBindingValid = false; mismatchReason = processViolations.join(' ');
            }
        }
        let reports: ReturnType<typeof inspectFullSuiteReports> | null = null;
        if (['PASSED', 'WARNED'].includes(String(raw.status))) {
            try { reports = inspectFullSuiteReports({ repoRoot: options.repoRoot, taskId: String(options.taskId),
                reviewsRoot: path.dirname(artifactPath), artifact: raw, declarations: fullSuiteValidationConfig.report_files }); }
            catch (error) {
                if (!validationPlan) throw error;
                raw.warnings = [...toStringArray(raw.warnings), `Optional report adapter finding: ${String(error)}`];
            }
        }
        const artifactFreshness = cycleBindingValid === true
            ? 'current'
            : cycleBindingValid === false
                ? 'stale'
                : 'unknown';
        const durationMs = normalizePositiveDurationMs(raw.duration_ms);
        return {
            review_type: options.reviewType,
            required_for_review: requiredForReview,
            placement: docsOnlyExemption ? fullSuiteValidationConfig.placement : artifactPlacement,
            artifact_path: normalizedArtifactPath,
            artifact_sha256: artifactHash,
            artifact_freshness: artifactFreshness,
            available: true,
            status: normalizeFullSuiteValidationStatus(raw.status),
            enabled: docsOnlyExemption ? fullSuiteValidationConfig.enabled : normalizeNullableBoolean(raw.enabled),
            command: docsOnlyExemption ? fullSuiteValidationConfig.command
                : typeof raw.command === 'string' ? raw.command : null,
            exit_code: normalizeNullableNumber(raw.exit_code),
            timed_out: normalizeNullableBoolean(raw.timed_out),
            duration_ms: durationMs,
            duration_human: formatDurationMsForReviewContext(durationMs),
            output_artifact_path: normalizeNullablePath(raw.output_artifact_path),
            output_retention: asPlainRecord(raw.output_retention),
            // An empty list records that declared evidence was present but could not be authenticated.
            ...(reports?.attempts.length ? { report_attempts: reports.attempts }
                : raw.report_attempts !== undefined ? { report_attempts: [] } : {}),
            ...(validationPlan ? { validation_plan: validationPlan, validation_plan_origin: taskFullSuite.selection.plan
                ? 'task_selection' as const : 'authenticated_legacy_projection' as const } : {}),
            ...(asPlainRecord(raw.task_test_process_evidence) ? { task_test_process_evidence: raw.task_test_process_evidence as unknown as TaskValidationProcessEvidence } : {}),
            ...(Array.isArray(raw.task_test_execution_proof) ? { task_test_adapter_reports: raw.task_test_execution_proof as ValidationReportCapture[] } : {}),
            compact_summary: toStringArray(raw.compact_summary, { trimValues: true }),
            violations: toStringArray(raw.violations, { trimValues: true }),
            warnings: toStringArray(raw.warnings, { trimValues: true }),
            cycle_binding: cycleBinding,
            matches_current_preflight: matchesCurrentPreflight,
            compile_gate_artifact_path: compileGateEvidence.artifact_path,
            compile_gate_timestamp_utc: compileGateEvidence.timeline_timestamp_utc,
            compile_gate_status: compileGateEvidence.status,
            matches_current_compile_gate: matchesCurrentCompileGate,
            cycle_binding_valid: cycleBindingValid,
            mismatch_reason: requiredForReview ? mismatchReason : null
        };
    } catch (error) {
        return {
            review_type: options.reviewType,
            required_for_review: requiredForReview,
            placement: fullSuiteValidationConfig.placement,
            artifact_path: normalizedArtifactPath,
            artifact_sha256: fileSha256(artifactPath),
            artifact_freshness: 'unavailable',
            available: false,
            status: null,
            enabled: docsOnlyExemption ? fullSuiteValidationConfig.enabled : null,
            command: docsOnlyExemption ? fullSuiteValidationConfig.command : null,
            exit_code: null,
            timed_out: null,
            duration_ms: null,
            duration_human: null,
            output_artifact_path: null,
            output_retention: null,
            compact_summary: [],
            violations: [],
            warnings: [],
            cycle_binding: null,
            matches_current_preflight: null,
            compile_gate_artifact_path: compileGateEvidence.artifact_path,
            compile_gate_timestamp_utc: compileGateEvidence.timeline_timestamp_utc,
            compile_gate_status: compileGateEvidence.status,
            matches_current_compile_gate: null,
            cycle_binding_valid: null,
            mismatch_reason: requiredForReview
                ? 'Task test validation evidence artifact could not be parsed.'
                : null,
            parse_error: error instanceof Error ? error.message : String(error)
        };
    }
}

const REVIEWER_FOCUSED_VALIDATION_REMINDER =
    'If the narrow missing-focused-execution exception applies, follow the focused-self-validation contract in this handoff ' +
    'with one direct safe local target command; never invoke Garda or write task-owned validation logs.';

export function buildFullSuiteValidationEvidenceMarkdown(evidence: ReviewContextFullSuiteValidationEvidence): string[] {
    const lines = [
        '## Full-Suite Validation Evidence',
        `- Required before this review: ${evidence.required_for_review ? 'yes' : 'no'}`,
        `- Placement: ${evidence.placement || 'unknown'}`,
        `- Evidence artifact: ${evidence.artifact_path || 'unavailable'}`,
        `- Evidence sha256: ${evidence.artifact_sha256 || 'unavailable'}`,
        `- Artifact freshness: ${evidence.artifact_freshness}`,
        `- Status: ${evidence.status || 'unavailable'}`,
        `- Enabled: ${evidence.enabled == null ? 'unknown' : String(evidence.enabled)}`,
        `- Command: ${evidence.command || 'unavailable'}`,
        `- Exit code: ${evidence.exit_code == null ? 'unknown' : String(evidence.exit_code)}`,
        `- Timed out: ${evidence.timed_out == null ? 'unknown' : String(evidence.timed_out)}`,
        `- Duration: ${evidence.duration_human || 'unavailable'}${evidence.duration_ms == null ? '' : ` (${evidence.duration_ms} ms)`}`,
        `- Output artifact: ${evidence.output_artifact_path
            || (evidence.output_retention?.raw_output_retained === false
                ? 'intentionally omitted for clean success retention policy'
                : 'unavailable')}`,
        `- Matches current preflight: ${evidence.matches_current_preflight == null ? 'unknown' : String(evidence.matches_current_preflight)}`,
        `- Compile gate artifact: ${evidence.compile_gate_artifact_path || 'unavailable'}`,
        `- Compile gate timestamp: ${evidence.compile_gate_timestamp_utc || 'unavailable'}`,
        `- Compile gate status: ${evidence.compile_gate_status || 'unavailable'}`,
        `- Matches current compile gate: ${evidence.matches_current_compile_gate == null ? 'unknown' : String(evidence.matches_current_compile_gate)}`,
        `- Cycle binding valid: ${evidence.cycle_binding_valid == null ? 'unknown' : String(evidence.cycle_binding_valid)}`
    ];
    for (const attempt of evidence.report_attempts ?? []) {
        lines.push(`- Retained report attempt ${attempt.attempt}: ${attempt.output_path} (sha256=${attempt.output_sha256}). `
            + 'Inspect report_capture.reports content_base64; these are retained bytes, independent of later mutable output files.');
    }
    if (evidence.validation_plan) {
        if (evidence.validation_plan_origin === 'authenticated_legacy_projection')
            lines.push('- Selection facts are projected from authenticated legacy evidence. This projection alone does not claim a new execution.');
        lines.push('- Task-local validation plan (process identity is mechanical; relevance and assertions require this lane\'s independent review):');
        for (const [index, invocation] of evidence.validation_plan.descriptor.invocations.entries()) {
            lines.push(`  - Command ${index + 1}: ${JSON.stringify([invocation.executable, ...invocation.argv])}`);
            for (const target of evidence.validation_plan.targets.filter(target => target.invocation === index))
                lines.push(`    - ${target.path} (sha256=${target.sha256}; ${target.association} mapping=${JSON.stringify(target.selector)}${target.reason ? `; ${target.reason}` : ''})`);
        }
        for (const support of evidence.validation_plan.support)
            lines.push(`  - ${support.role}: ${support.path} (sha256=${support.sha256}) supports ${support.targets.join(', ')}`);
        lines.push('- Review every invocation and target against the task criteria, runner/config and changed tests. A zero exit or a recognized adapter is not a semantic verdict. Resolve missing/skipped/zero-case adapter findings in this existing review lane.');
    }
    if (evidence.task_test_adapter_reports?.length) lines.push(`- Optional adapter captures: ${evidence.task_test_adapter_reports.length}. Inspect task_test_adapter_reports retained content_base64 and findings, including skipped/failed/zero-case observations; process success is checked separately.`);
    if (
        evidence.required_for_review === true
        && (evidence.status === 'PASSED' || evidence.status === 'WARNED')
        && evidence.cycle_binding_valid === true
    ) {
        lines.push(
            '- Reviewer instruction: The configured test command passed for this cycle; this does not prove it covers the task. Compare its selectors and executed cases with every changed test and acceptance criterion. Report exclusions or missing deliverables; do not equate test source or Mockito verification statements with execution evidence. Do not duplicate a relevant current test run. ' +
            REVIEWER_FOCUSED_VALIDATION_REMINDER
        );
    }
    if (
        evidence.enabled === true
        && evidence.required_for_review === false
        && evidence.placement === 'after_compile_before_reviews'
    ) {
        lines.push(
            '- Reviewer note: the current hash-bound compiled docs-only scope does not require an executed pre-review suite. ' +
            `Completion still requires the gate-owned not-required artifact. ${REVIEWER_FOCUSED_VALIDATION_REMINDER}`
        );
    }
    if (
        evidence.enabled === true
        && evidence.required_for_review === false
        && evidence.placement === 'before_test_review'
        && evidence.review_type !== 'test'
    ) {
        lines.push(
            `- Reviewer note: before_test_review placement reserves full-suite evidence for the test review; this ${evidence.review_type} ` +
            `review must not demand pre-review full-suite evidence or run it manually. ${REVIEWER_FOCUSED_VALIDATION_REMINDER}`
        );
    }
    if (
        evidence.enabled === true
        && evidence.required_for_review === false
        && evidence.placement === 'before_completion'
    ) {
        lines.push(
            '- Reviewer note: before_completion placement does not require pre-review full-suite evidence; do not demand or run a suite rerun ' +
            `for this review because completion still enforces task test validation later. ${REVIEWER_FOCUSED_VALIDATION_REMINDER}`
        );
    }
    if (evidence.mismatch_reason) {
        lines.push(`- Mismatch reason: ${evidence.mismatch_reason}`);
    }
    lines.push('- Compact summary:');
    if (evidence.compact_summary.length === 0) {
        lines.push('  - none');
    } else {
        for (const summaryLine of evidence.compact_summary) {
            lines.push(`  - ${summaryLine}`);
        }
    }
    if (evidence.output_retention) {
        lines.push(
            `- Output retention: retained=${String(evidence.output_retention.raw_output_retained)}; `
            + `reason=${String(evidence.output_retention.retention_reason || 'unknown')}; `
            + `sha256=${String(evidence.output_retention.raw_output_sha256 || 'null')}; `
            + `lines=${String(evidence.output_retention.raw_output_line_count || 0)}; `
            + `chars=${String(evidence.output_retention.raw_output_char_count || 0)}`
        );
    }
    if (evidence.violations.length > 0) {
        lines.push('- Violations:');
        for (const violation of evidence.violations) {
            lines.push(`  - ${violation}`);
        }
    }
    if (evidence.warnings.length > 0) {
        lines.push('- Warnings:');
        for (const warning of evidence.warnings) {
            lines.push(`  - ${warning}`);
        }
    }
    return lines;
}
import { readInvocationTextFile } from '../../core/invocation-file-observation';
