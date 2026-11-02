import { countNextStepWork, describeProcessInputs } from '../../core/next-step-measurement';
import * as fs from 'node:fs';
import { createHash } from 'node:crypto';
import { cloneFrozenJson, cloneJson } from '../../core/immutable-json';
import { readInvocationFileContent } from '../../core/invocation-file-observation';
import { createInvocationReadMemoKey, isInvocationReadObservationActive, memoizeInvocationRead } from '../../core/invocation-read-observation';
import { readInvocationVerifiedTaskEventTimeline, type InvocationVerifiedTaskEventTimeline } from '../../gate-runtime/timeline/task-events-integrity';
import * as path from 'node:path';

import { parseJsonText, readJsonFile } from '../../core/json';
import { isPlainRecord } from '../../core/records';
import { inspectTaskEventFile } from '../../gate-runtime/task-events';
import type {
    ReviewRemediationReviewContract,
    ReviewRemediationReviewContractValidationAuthority
} from './review-remediation-review-contract';
import { reviewEvidenceRequiresFindingsValidation } from './review-remediation-review-contract';
import { getAuthoritativeReviewRemediationDecisionViolations, resolvePersistedReviewRemediationLaneDecision,
    type ReviewRemediationLaneDecision, type ReviewRemediationDecisionClassification } from './review-remediation-recovery-routing';
import { sha256RedactedJsonPayload } from '../../core/redaction';
import { pathsEqual } from '../review-reuse/review-reuse-telemetry-normalization';
import { fileSha256 } from '../shared/helpers';
import { readRestartReviewClassification } from './review-remediation-classification-evidence';

interface PersistedRemediationReviewExecutionAuthorityOptions {
    reviewsRoot: string;
    taskId: string;
    reviewType: string;
    preflightSha256: string;
    preflightPath?: string;
    fullReviewScope: readonly string[];
    reviewExecution: ReviewRemediationReviewContract;
    reviewContextPath?: string;
    receiptPath?: string;
    /**
     * Set only by the current PASS reuse step, which is what records the replacement telemetry:
     * a preserved lane still needs fresh authenticated REVIEW_RECORDED evidence after the newest
     * restart. Only the subsequent reuse-accepted telemetry may be absent at this step.
     */
    acceptPreservedPendingReuse?: boolean;
    /** Materialization-only: validate an unchanged FULL origin before writing new-cycle reuse telemetry. */
    acceptPreservedOriginReuse?: boolean;
}

function normalizeSha256(value: unknown): string {
    const normalized = String(value || '').trim().toLowerCase();
    return /^[0-9a-f]{64}$/u.test(normalized) ? normalized : '';
}

function taskEventSequence(event: Readonly<Record<string, unknown>>): number {
    const integrity = isPlainRecord(event.integrity) ? event.integrity : null;
    const sequence = Number(integrity?.task_sequence);
    return Number.isInteger(sequence) && sequence > 0 ? sequence : 0;
}

function readJsonRecord(filePath: string): Readonly<Record<string, unknown>> | null {
    try {
        const content = readInvocationFileContent(filePath);
        let value: unknown;
        if (!content) value = readJsonFile(filePath);
        else {
            // Preserve the original unbounded UTF-8 reader for the rare oversized input.
            const bytes = content.size <= 128 * 1024 * 1024 ? content.copyBytes() : fs.readFileSync(filePath);
            if (content.size > 128 * 1024 * 1024
                && createHash('sha256').update(bytes).digest('hex') !== content.sha256) {
                throw new Error('Remediation authority JSON changed after its invocation observation: ' + filePath);
            }
            value = parseJsonText(bytes.toString('utf8'), filePath);
        }
        return isPlainRecord(value) ? value : null;
    } catch {
        return null;
    }
}

function hasAuthenticatedFreshCurrentPassReplacement(options: {
    events: readonly { readonly event: Readonly<Record<string, unknown>> }[];
    restartIndex: number;
    restartSequence: number;
    authorityOptions: PersistedRemediationReviewExecutionAuthorityOptions;
    acceptRecordedOnly?: boolean;
    preservedOriginVerified?: boolean;
}): boolean {
    const authorityOptions = options.authorityOptions;
    const reviewContextPath = authorityOptions.reviewContextPath || '';
    const receiptPath = authorityOptions.receiptPath || '';
    const preflightPath = authorityOptions.preflightPath || '';
    if (!reviewContextPath || !receiptPath || !preflightPath || !/-receipt\.json$/u.test(receiptPath)) {
        return false;
    }
    const reviewArtifactPath = receiptPath.replace(/-receipt\.json$/u, '.md');
    const findingsValidationArtifactPath = reviewArtifactPath.replace(/\.md$/u, '-findings-validation.json');
    const findingsDispositionArtifactPath = reviewArtifactPath.replace(/\.md$/u, '-findings-disposition.json');
    const receipt = readJsonRecord(receiptPath);
    const reviewContext = readJsonRecord(reviewContextPath);
    if (!receipt || !reviewContext) {
        return false;
    }
    const findingsValidationRequired = reviewEvidenceRequiresFindingsValidation(receipt, reviewContext);
    const currentHashes = {
        reviewContext: fileSha256(reviewContextPath),
        receipt: fileSha256(receiptPath),
        reviewArtifact: fileSha256(reviewArtifactPath),
        findingsValidation: findingsValidationRequired
            ? fileSha256(findingsValidationArtifactPath)
            : null,
        findingsDisposition: findingsValidationRequired
            ? fileSha256(findingsDispositionArtifactPath)
            : null
    };
    if (
        !normalizeSha256(currentHashes.reviewContext)
        || !normalizeSha256(currentHashes.receipt)
        || !normalizeSha256(currentHashes.reviewArtifact)
        || (findingsValidationRequired && (
            !normalizeSha256(currentHashes.findingsValidation)
            || !normalizeSha256(currentHashes.findingsDisposition)
        ))
    ) {
        return false;
    }
    const normalizedPreflightSha256 = normalizeSha256(authorityOptions.preflightSha256);
    const normalizedDecisionSha256 = normalizeSha256(
        authorityOptions.reviewExecution.authoritative_decision_sha256
    );
    const normalizedClassificationSha256 = normalizeSha256(
        authorityOptions.reviewExecution.classification_sha256
    );
    function matchesRecordedEvidence(reviewRecordedEvent: Readonly<Record<string, unknown>> | undefined): boolean {
        const reviewRecordedDetails = isPlainRecord(reviewRecordedEvent?.details)
            ? reviewRecordedEvent.details
            : null;
        return reviewRecordedEvent?.event_type === 'REVIEW_RECORDED'
            && reviewRecordedEvent.actor === 'gate'
            && reviewRecordedEvent.outcome === 'PASS'
            && reviewRecordedDetails?.review_type === authorityOptions.reviewType
            && normalizeSha256(reviewRecordedDetails.preflight_sha256) === normalizedPreflightSha256
            && pathsEqual(String(reviewRecordedDetails.review_context_path || ''), reviewContextPath)
            && normalizeSha256(reviewRecordedDetails.review_context_sha256) === currentHashes.reviewContext
            && pathsEqual(String(reviewRecordedDetails.receipt_path || ''), receiptPath)
            && normalizeSha256(reviewRecordedDetails.receipt_sha256) === currentHashes.receipt
            && pathsEqual(String(reviewRecordedDetails.review_artifact_path || ''), reviewArtifactPath)
            && normalizeSha256(
                reviewRecordedDetails.review_artifact_sha256
                || reviewRecordedDetails.review_artifact_snapshot_sha256
            ) === currentHashes.reviewArtifact;
    }
    const reviewRecordedEventsBySequence = new Map<number, Readonly<Record<string, unknown>>>();
    for (let eventIndex = options.restartIndex + 1; eventIndex < options.events.length; eventIndex += 1) {
        countNextStepWork('visit:remediation_query_event');
        const event = options.events[eventIndex].event;
        const details = isPlainRecord(event.details) ? event.details : null;
        const acceptedSequence = taskEventSequence(event);
        if (event.event_type === 'REVIEW_RECORDED' && acceptedSequence > options.restartSequence) {
            reviewRecordedEventsBySequence.set(acceptedSequence, event);
            if (options.acceptRecordedOnly === true && matchesRecordedEvidence(event)) return true;
            continue;
        }
        const reviewRecordedSequence = Number(details?.review_recorded_sequence);
        const reviewRecordedEventSha256 = normalizeSha256(details?.review_recorded_event_sha256);
        const recordedFindingsValidationPath = String(details?.findings_validation_artifact_path || '');
        const recordedFindingsValidationSha256 = normalizeSha256(
            details?.findings_validation_artifact_sha256
        );
        const recordedFindingsDispositionPath = String(details?.findings_disposition_artifact_path || '');
        const recordedFindingsDispositionSha256 = normalizeSha256(
            details?.findings_disposition_artifact_sha256
        );
        const findingsArtifactsMatch = findingsValidationRequired
            ? pathsEqual(recordedFindingsValidationPath, findingsValidationArtifactPath)
                && recordedFindingsValidationSha256
                    === normalizeSha256(currentHashes.findingsValidation)
                && pathsEqual(recordedFindingsDispositionPath, findingsDispositionArtifactPath)
                && recordedFindingsDispositionSha256
                    === normalizeSha256(currentHashes.findingsDisposition)
            : !recordedFindingsValidationPath
                && !recordedFindingsValidationSha256
                && !recordedFindingsDispositionPath
                && !recordedFindingsDispositionSha256;
        const preservedCarryForward = options.preservedOriginVerified === true
            && details?.preserved_current_pass_origin === true
            && reviewRecordedSequence <= options.restartSequence;
        if (
            event.event_type !== 'REVIEW_CONTEXT_REUSE_ACCEPTED'
            || event.actor !== 'gate'
            || event.outcome !== 'PASS'
            || !details
            || acceptedSequence <= options.restartSequence
            || !Number.isInteger(reviewRecordedSequence)
            || (reviewRecordedSequence <= options.restartSequence && !preservedCarryForward)
            || reviewRecordedSequence >= acceptedSequence
            || !reviewRecordedEventSha256
            || details.current_pass_review_evidence !== true
            || details.findings_validation_required !== findingsValidationRequired
            || details.review_reuse_evidence !== 'FRESH'
            || details.reused_existing_review !== false
            || details.remediation_authority_eligible !== true
            || details.review_type !== authorityOptions.reviewType
            || details.remediation_mode !== authorityOptions.reviewExecution.mode
            || normalizeSha256(details.remediation_authoritative_decision_sha256) !== normalizedDecisionSha256
            || normalizeSha256(details.remediation_classification_sha256) !== normalizedClassificationSha256
            || !pathsEqual(String(details.preflight_path || ''), preflightPath)
            || normalizeSha256(details.preflight_sha256) !== normalizedPreflightSha256
            || !pathsEqual(String(details.review_context_path || details.output_path || ''), reviewContextPath)
            || normalizeSha256(details.review_context_sha256) !== currentHashes.reviewContext
            || !pathsEqual(String(details.receipt_path || ''), receiptPath)
            || normalizeSha256(details.receipt_sha256) !== currentHashes.receipt
            || !pathsEqual(String(details.review_artifact_path || ''), reviewArtifactPath)
            || normalizeSha256(details.review_artifact_sha256) !== currentHashes.reviewArtifact
            || !findingsArtifactsMatch
        ) {
            continue;
        }
        const reviewRecordedEvent = reviewRecordedEventsBySequence.get(reviewRecordedSequence)
            || (preservedCarryForward
                ? options.events.find(entry => taskEventSequence(entry.event) === reviewRecordedSequence)?.event : undefined);
        const reviewRecordedIntegrity = isPlainRecord(reviewRecordedEvent?.integrity) ? reviewRecordedEvent.integrity : null;
        if (normalizeSha256(reviewRecordedIntegrity?.event_sha256) === reviewRecordedEventSha256
            && matchesRecordedEvidence(reviewRecordedEvent)) {
            return true;
        }
    }
    return false;
}

function buildAuthority(
    options: PersistedRemediationReviewExecutionAuthorityOptions,
    decision: Record<string, unknown>,
    classification: ReviewRemediationDecisionClassification,
    acceptedCurrentPassReplacement = false
): ReviewRemediationReviewContractValidationAuthority {
    const decisionSha256 = normalizeSha256(decision.decision_sha256);
    return {
        taskId: options.taskId,
        reviewType: options.reviewType,
        preflightSha256: options.preflightSha256.trim().toLowerCase(),
        mode: options.reviewExecution.mode,
        fullReviewScope: options.fullReviewScope,
        persistedDecisionSha256: decisionSha256,
        authoritativeDecisionSha256: decisionSha256,
        authoritativeClassificationSha256: normalizeSha256(decision.classification_sha256),
        authoritativeDecision: decision as unknown as ReviewRemediationReviewContractValidationAuthority['authoritativeDecision'],
        authoritativeClassification: classification,
        acceptedCurrentPassReplacement
    };
}

function resolvePreservedFullOrigin(
    options: PersistedRemediationReviewExecutionAuthorityOptions,
    events: readonly { readonly event: Readonly<Record<string, unknown>> }[]
): ReviewRemediationReviewContractValidationAuthority | null {
    if (options.acceptPreservedOriginReuse !== true || options.reviewExecution.mode !== 'FULL') return null;
    let compilePath = '';
    let compileSha256 = '';
    let policyGraphSha256 = '';
    let latestRecordedSequence: number | null = null;
    for (let index = events.length - 1; index >= 0; index -= 1) {
        countNextStepWork('visit:remediation_query_event');
        const event = events[index].event;
        const details = isPlainRecord(event.details) ? event.details : null;
        if (['TASK_MODE_ENTERED', 'TASK_RESET', 'PREFLIGHT_CLASSIFIED', 'COMPILE_GATE_PASSED', 'COMPILE_GATE_FAILED'].includes(String(event.event_type))) return null;
        if (details?.review_type === options.reviewType) {
            if (event.event_type === 'REVIEW_RECORDED' && latestRecordedSequence === null) {
                if (event.actor !== 'gate' || event.outcome !== 'PASS') return null;
                latestRecordedSequence = taskEventSequence(event);
            }
            if (latestRecordedSequence === null && ['REVIEWER_DELEGATION_STARTED', 'REVIEWER_LAUNCH_FAILED'].includes(String(event.event_type))) return null;
        }
        if (event.event_type !== 'REVIEW_CYCLE_RESTARTED') continue;
        if (!details || details.task_id !== options.taskId || details.event_type !== 'REVIEW_CYCLE_RESTARTED'
            || details.status !== 'PASSED' || event.outcome !== 'PASS'
            || normalizeSha256(details.preflight_sha256) !== normalizeSha256(options.preflightSha256)) return null;
        const decision = isPlainRecord(details.authoritative_review_decision) ? details.authoritative_review_decision : null;
        if (!decision || getAuthoritativeReviewRemediationDecisionViolations(decision, { expectedTaskId: options.taskId }).length > 0
            || decision.preflight_sha256 !== normalizeSha256(options.preflightSha256)) return null;
        const currentPolicyGraphSha256 = sha256RedactedJsonPayload({
            profile_policy_snapshot_sha256: decision.profile_policy_snapshot_sha256,
            policy_id: decision.policy_id,
            policy_legacy_fallback: decision.policy_legacy_fallback,
            dependency_edges: decision.dependency_edges
        });
        if (!policyGraphSha256) policyGraphSha256 = currentPolicyGraphSha256;
        else if (policyGraphSha256 !== currentPolicyGraphSha256) return null;
        const currentCompilePath = String(details.compile_evidence_path || '');
        const currentCompileSha256 = normalizeSha256(details.compile_evidence_sha256);
        if (!currentCompilePath || !currentCompileSha256) return null;
        if (!compilePath) {
            compilePath = currentCompilePath;
            compileSha256 = currentCompileSha256;
            if (fileSha256(compilePath) !== compileSha256) return null;
        } else if (!pathsEqual(compilePath, currentCompilePath) || compileSha256 !== currentCompileSha256) return null;
        let classification: unknown;
        try { classification = readRestartReviewClassification({ reviewsRoot: options.reviewsRoot, taskId: options.taskId, details }); }
        catch { return null; }
        if (!isPlainRecord(classification)) return null;
        const classificationSha256 = classification.source === 'runtime_fix' && isPlainRecord(classification.classification)
            ? sha256RedactedJsonPayload(classification.classification)
            : classification.source === 'delta' && isPlainRecord(classification.delta)
                ? normalizeSha256(classification.delta.classification_sha256) : '';
        if (!classificationSha256 || normalizeSha256(decision.classification_sha256) !== classificationSha256) return null;
        const lane = Array.isArray(decision.lane_decisions)
            ? decision.lane_decisions.find(value => isPlainRecord(value) && value.review_type === options.reviewType) : null;
        if (!isPlainRecord(lane) || lane.mode !== 'FULL') return null;
        if (normalizeSha256(decision.decision_sha256) === normalizeSha256(options.reviewExecution.authoritative_decision_sha256)
            && normalizeSha256(decision.classification_sha256) === normalizeSha256(options.reviewExecution.classification_sha256)) {
            if (latestRecordedSequence === null || latestRecordedSequence <= taskEventSequence(event)) return null;
            if (!hasAuthenticatedFreshCurrentPassReplacement({
                events, restartIndex: index, restartSequence: latestRecordedSequence - 1,
                authorityOptions: options, acceptRecordedOnly: true
            })) return null;
            return buildAuthority(options, decision, classification as unknown as ReviewRemediationDecisionClassification);
        }
        const runtime = isPlainRecord(classification.classification) ? classification.classification : null;
        if (classification.source !== 'runtime_fix' || runtime?.category !== 'review_evidence_only'
            || runtime.blocked_before_reuse === true || !Array.isArray(runtime.invalidated_review_types)
            || lane.reuse_eligible !== true || lane.invalidated !== false || lane.satisfied !== false
            || lane.reason_code !== 'authoritative_reuse_pending') return null;
        const invalidated = new Set(runtime.invalidated_review_types);
        const edges = decision.dependency_edges as Array<{ review_type: string; depends_on: string[] }>;
        for (let pass = 0; pass < edges.length; pass += 1) {
            for (const edge of edges) {
                if (edge.depends_on.some(upstream => invalidated.has(upstream))) invalidated.add(edge.review_type);
            }
        }
        if (invalidated.has(options.reviewType)) return null;
    }
    return null;
}

const AUTHORITY_OBSERVATIONS = createInvocationReadMemoKey<ReviewRemediationReviewContractValidationAuthority | null>(
    'persisted-remediation-review-execution-authority'
);

export function resolvePersistedRemediationReviewExecutionAuthority(
    options: PersistedRemediationReviewExecutionAuthorityOptions
): ReviewRemediationReviewContractValidationAuthority | null {
    if (!isInvocationReadObservationActive()) {
        return derivePersistedRemediationReviewExecutionAuthority(options);
    }
    const key = describeProcessInputs(options);
    if (key.opaque) return derivePersistedRemediationReviewExecutionAuthority(options);
    if (options.reviewExecution.source === 'initial_full') {
        return memoizeInvocationRead(AUTHORITY_OBSERVATIONS, 'initial:' + key.text,
            () => derivePersistedRemediationReviewExecutionAuthority(options)).value;
    }
    const timelinePath = path.join(path.dirname(options.reviewsRoot), 'task-events', `${options.taskId}.jsonl`);
    const verified = readInvocationVerifiedTaskEventTimeline(timelinePath, options.taskId);
    if (!verified) return derivePersistedRemediationReviewExecutionAuthority(options);
    // Authenticated appends replace the snapshot digest, so they never reuse an old authority result.
    const memoKey = JSON.stringify([path.resolve(timelinePath), verified.sha256, key.text]);
    const retained = memoizeInvocationRead(AUTHORITY_OBSERVATIONS, memoKey, () => cloneFrozenJson(
        derivePersistedRemediationReviewExecutionAuthority(options, verified)
    )).value;
    return cloneJson(retained);
}

function derivePersistedRemediationReviewExecutionAuthority(
    options: PersistedRemediationReviewExecutionAuthorityOptions,
    verified?: InvocationVerifiedTaskEventTimeline
): ReviewRemediationReviewContractValidationAuthority | null {
    countNextStepWork('derive:resolvePersistedRemediationReviewExecutionAuthority');
    if (options.reviewExecution.source === 'initial_full') {
        return null;
    }
    const timelinePath = path.join(
        path.dirname(options.reviewsRoot),
        'task-events',
        `${options.taskId}.jsonl`
    );
    const deliveredEvents: Array<{ event: Readonly<Record<string, unknown>> }> = [];
    const inspection = verified?.result ?? inspectTaskEventFile(timelinePath, options.taskId, {
        onIntegrityEvent: (event) => { countNextStepWork('visit:remediation_observer_event'); return deliveredEvents.push({ event }); }
    });
    const events = verified?.events ?? deliveredEvents;
    if (!inspection.status.startsWith('PASS')) {
        return null;
    }
    const normalizedPreflightSha256 = options.preflightSha256.trim().toLowerCase();
    for (let index = events.length - 1; index >= 0; index -= 1) {
        countNextStepWork('visit:remediation_query_event');
        const event = events[index].event;
        const details = isPlainRecord(event.details) ? event.details : null;
        if (
            event.event_type !== 'REVIEW_CYCLE_RESTARTED'
            || !details
            || details.task_id !== options.taskId
            || details.event_type !== 'REVIEW_CYCLE_RESTARTED'
            || details.status !== 'PASSED'
            || String(details.preflight_sha256 || '').trim().toLowerCase() !== normalizedPreflightSha256
            || !isPlainRecord(details.authoritative_review_decision)
        ) {
            continue;
        }
        const decision = details.authoritative_review_decision;
        let classification: unknown;
        try {
            classification = readRestartReviewClassification({ reviewsRoot: options.reviewsRoot, taskId: options.taskId, details });
        } catch { return null; }
        if (!isPlainRecord(classification)) continue;
        const recordedLane = Array.isArray(decision.lane_decisions)
            ? decision.lane_decisions.find((value) => (
                isPlainRecord(value) && value.review_type === options.reviewType
            ))
            : null;
        const lane = isPlainRecord(recordedLane) ? resolvePersistedReviewRemediationLaneDecision(
            classification as unknown as ReviewRemediationDecisionClassification,
            recordedLane as unknown as ReviewRemediationLaneDecision) : null;
        if (!lane || lane.mode !== options.reviewExecution.mode
            || decision.preflight_sha256 !== normalizedPreflightSha256) {
            return null;
        }
        if (
            normalizeSha256(options.reviewExecution.authoritative_decision_sha256)
                === normalizeSha256(decision.decision_sha256)
            && normalizeSha256(options.reviewExecution.classification_sha256)
                === normalizeSha256(decision.classification_sha256)
        ) {
            return buildAuthority(
                options,
                decision,
                classification as unknown as ReviewRemediationDecisionClassification,
                hasAuthenticatedFreshCurrentPassReplacement({
                    events,
                    restartIndex: index,
                    restartSequence: taskEventSequence(event),
                    authorityOptions: options
                })
            );
        }

        const preservedPending = lane.mode === 'FULL'
            && lane.reuse_eligible === true
            && lane.invalidated === false
            && lane.satisfied === false
            && lane.reason_code === 'authoritative_reuse_pending';
        const preservedOrigin = preservedPending
            ? resolvePreservedFullOrigin({ ...options, acceptPreservedOriginReuse: true }, events) : null;
        const acceptedAfterRestart = preservedPending && hasAuthenticatedFreshCurrentPassReplacement({
            events,
            restartIndex: index,
            restartSequence: taskEventSequence(event),
            authorityOptions: options,
            acceptRecordedOnly: options.acceptPreservedPendingReuse,
            preservedOriginVerified: Boolean(preservedOrigin)
        });
        if (!acceptedAfterRestart) {
            return options.acceptPreservedOriginReuse === true ? preservedOrigin : null;
        }

        for (let priorIndex = index - 1; priorIndex >= 0; priorIndex -= 1) {
            countNextStepWork('visit:remediation_query_event');
            const priorEvent = events[priorIndex].event;
            const priorDetails = isPlainRecord(priorEvent.details) ? priorEvent.details : null;
            const priorDecision = isPlainRecord(priorDetails?.authoritative_review_decision)
                ? priorDetails.authoritative_review_decision
                : null;
            const recordedPriorLane = priorDecision && Array.isArray(priorDecision.lane_decisions)
                ? priorDecision.lane_decisions.find((value) => (
                    isPlainRecord(value) && value.review_type === options.reviewType
                ))
                : null;
            if (priorEvent.event_type !== 'REVIEW_CYCLE_RESTARTED' || priorDetails?.task_id !== options.taskId
                || priorDetails.event_type !== 'REVIEW_CYCLE_RESTARTED' || priorDetails.status !== 'PASSED') continue;
            // An unreadable classification keeps the recorded lane; only the matching restart must be readable.
            let priorClassification: unknown;
            try {
                priorClassification = readRestartReviewClassification({
                    reviewsRoot: options.reviewsRoot, taskId: options.taskId, details: priorDetails
                });
            } catch { priorClassification = undefined; }
            const priorLane = isPlainRecord(recordedPriorLane) ? resolvePersistedReviewRemediationLaneDecision(
                isPlainRecord(priorClassification)
                    ? priorClassification as unknown as ReviewRemediationDecisionClassification : undefined,
                recordedPriorLane as unknown as ReviewRemediationLaneDecision) : null;
            if (
                priorEvent.event_type === 'REVIEW_CYCLE_RESTARTED'
                && priorDetails?.task_id === options.taskId
                && priorDetails.event_type === 'REVIEW_CYCLE_RESTARTED'
                && priorDetails.status === 'PASSED'
                && normalizeSha256(priorDetails.preflight_sha256) === normalizedPreflightSha256
                && priorDecision
                && isPlainRecord(priorLane)
                && priorLane.mode === options.reviewExecution.mode
                && normalizeSha256(priorDecision.decision_sha256)
                    === normalizeSha256(options.reviewExecution.authoritative_decision_sha256)
                && normalizeSha256(priorDecision.classification_sha256)
                    === normalizeSha256(options.reviewExecution.classification_sha256)
            ) {
                if (!isPlainRecord(priorClassification)) return null;
                return buildAuthority(
                    options,
                    priorDecision,
                    priorClassification as unknown as ReviewRemediationDecisionClassification
                );
            }
            if (!isPlainRecord(priorLane) || priorLane.invalidated === true
                || priorLane.mode !== options.reviewExecution.mode) return null;
        }
        return null;
    }
    return null;
}
