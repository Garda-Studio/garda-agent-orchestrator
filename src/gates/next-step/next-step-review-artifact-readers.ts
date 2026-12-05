import { checkGroupedPublicationRegistry, latestPublishedLanes, readGroupedPublications } from '../review/review-follow-up-lineage';
import { buildObligations } from '../review/review-findings-follow-up-tasks';
import { countNextStepWork, countNextStepArrayCopy, measureNextStepPhase } from '../../core/next-step-measurement';
import type { ValidationEvidenceInspection } from '../project-validation/attempt-evidence';
import { hasAuthenticatedIntermediateGroupedReceiptSource } from '../review/review-grouped-receipt-source';
import * as fs from 'node:fs';
import * as path from 'node:path';

import {
    buildReviewVerdictTokenSet,
    formatReviewVerdictTokenList
} from '../../gate-runtime/review-context';
import {
    readReviewArtifactFileSha256,
    readReviewArtifactJsonFile,
    readReviewArtifactTextFile,
    withReviewArtifactReadSnapshot
} from '../../gate-runtime/review-artifacts';
import {
    inspectTaskEventFile
} from '../../gate-runtime/timeline/task-events-integrity';
import {
    safeReadJson
} from '../task-audit/task-audit-summary-collectors';
import {
    isPathRealpathInsideRoot,
    joinOrchestratorPath,
    normalizePath,
    resolvePathInsideRepo
} from '../shared/helpers';
import {
    buildReviewContextPreflightDiffExpectations,
    getReviewContextContractViolations,
    getScopedDiffMetadataContractViolations
} from '../review-context/review-context-contract';
import type { ReviewRemediationReviewContract } from '../review-remediation/review-remediation-review-contract';
import {
    resolvePersistedRemediationReviewExecutionAuthority
} from '../review-remediation/review-remediation-execution-authority';
import {
    getReviewContextFullSuiteValidationViolations
} from '../review-context/review-context-validation-evidence';
import {
    reviewContextLaneScopeMatchesCurrentPreflight
} from '../scope/domain-scope-fingerprints';
import {
    buildReviewTrustSummary,
    type ReviewTrustSummary
} from '../review/review-trust-summary';
import {
    reviewContextRequiresFindingsOnlyArtifact,
    resolveReviewFindingsArtifactVerdictToken
} from '../review/review-findings-artifact-verdict';
import {
    getReviewFindingsValidationArtifactPath,
    getReviewFindingsValidationArtifactSnapshotPath,
    validateReviewFindingsValidationArtifact,
    validateReviewFindingsValidationArtifactForReceipt,
    type ReviewFindingsValidationArtifact
} from '../review/review-findings-validation-artifact';
import {
    evaluateReviewFindingsValidationArtifactDispositions,
    type ReviewFindingsDispositionEvaluation,
    resolveLockedReviewFindingPolicyFromPreflight,
    resolveLockedReviewFindingPolicyFromReceiptDisposition,
    resolveLockedReviewFindingPolicyFromReceiptDispositionEvidence,
    reviewFindingsValidationArtifactHasBlockingFindings
} from '../review/review-finding-disposition';
import {
    validateReviewFindingsDispositionEvidence
} from '../review/review-findings-disposition-evidence';
import {
    buildReviewFindingsDispositionArtifact,
    getReviewFindingsDispositionArtifactPath,
    getReviewFindingsDispositionArtifactSnapshotPath,
    type ReviewFindingsDispositionArtifact
} from '../review/review-findings-disposition-artifact';
import { sha256RedactedJsonPayload } from '../../core/redaction';
import {
    resolveReviewCoverageEvidenceSnapshotCommit,
    type ReviewCoverageContract
} from '../review/review-coverage-ledger';
import {
    normalizeReviewEvidenceSha256,
    normalizeReviewReceiptEvidenceFields,
    validateReviewReceiptEvidenceContract
} from '../review/review-evidence-contract';
import {
    computeReviewRelevantScopeFingerprint,
    computeReviewReuseCodeScopeFingerprint,
    isNonTestReviewScope
} from '../review-reuse/review-reuse';
import {
    type ReviewReuseTelemetryEventLike,
    validateHistoricalReviewRecordedTelemetryEventMatch,
    validateStrictReusedReviewEvidence
} from '../review-reuse/review-reuse-telemetry';
import {
    readTaskQueueEntries,
    type TaskQueueEntry
} from '../../core/task-queue-read';
import {
    detectMissingFocusedValidationEvidenceFailureReason,
    detectMissingValidationEvidenceFailureReason,
    detectReviewLaunchPackageFailureReason,
    detectStaleValidationEvidenceFailureReason
} from './next-step-review-artifact-failure-detection';
import { isPlainRecord } from '../../core/records';
import type { ReviewFollowUpMaterializationMode } from '../../policy/profile-resolver';
import {
    getReviewOutputCorrectionArtifactPath,
    getReviewOutputCorrectionLaunchArtifactPath,
    hasPendingLegacyOriginalReviewerCorrection,
    readReviewOutputCorrectionArtifact
} from '../review/review-output-correction';
import {
    readImmutableTaskTimelineEventLikes,
    readImmutableTaskTimelineEventWindow,
    withNextStepReviewEvidenceSnapshot
} from './next-step-review-timeline-evidence';
import {
    reviewCorrectionPackageWasRecorded,
    reviewCorrectionWasSuperseded
} from './next-step-review-correction-supersession';
import { resolveNextStepReviewVerdictAuthority } from './next-step-review-verdict-authority';
import {
    buildTaskQueueFollowUpFingerprintIndex,
    extractGroupedReviewFollowUpCycleId,
    extractGroupedReviewFollowUpSnapshotHash,
    publishedFollowUpArtifactMatchesCurrentTaskQueue,
    normalizeSha256,
    readTaskQueueFollowUpFingerprintIndex,
    sha256JsonPayload,
    type TaskQueueFollowUpFingerprintIndex
} from '../review/review-follow-up-queue';
export { buildTaskQueueFollowUpFingerprintIndex, followUpArtifactMatchesCurrentTaskQueue, publishedFollowUpArtifactMatchesCurrentTaskQueue } from '../review/review-follow-up-queue';
export type { TaskQueueFollowUpFingerprintIndex } from '../review/review-follow-up-queue';

const REVIEW_FINDING_SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;

export interface ReviewArtifactState {
    reviewType: string;
    contextPath: string;
    artifactPath: string;
    receiptPath: string;
    contextExists: boolean;
    contextCurrent: boolean;
    artifactExists: boolean;
    receiptExists: boolean;
    /**
     * The report, receipt or findings validation is present, but its bytes are not the ones the recorded result
     * pins (an unreadable receipt, or a report or validation file that changed after recording). Such a file is
     * never trusted: recovery treats the recorded result as lost, exactly like a missing file.
     */
    recordedResultUnauthenticated?: boolean;
    receiptContractCurrent?: boolean;
    passToken: string;
    failToken: string;
    verdictToken: string | null;
    failed: boolean;
    failureKind:
        | 'launch-package'
        | 'missing-focused-validation-evidence'
        | 'missing-validation-evidence'
        | 'stale-validation-evidence'
        | 'review-validation-rejected'
        | 'review-correction-transport-selection-required'
        | 'review-correction-wait-original-reviewer'
        | 'review-correction-full-review-required'
        | null;
    failureReason: string | null;
    reviewFindingsValidationAccepted: boolean | null;
    frozenReviewFindingsValidationAccepted?: boolean | null;
    reviewFindingsValidationRejected: boolean;
    reviewFindingsValidationArtifactPath: string | null;
    reviewOutputCorrectionArtifactPath?: string | null;
    reviewOutputCorrectionState?: string | null;
    reviewOutputCorrectionPackageRecorded?: boolean;
    reviewOutputCorrectionLaunchState?: string | null;
    reviewOutputCorrectionProducerIdentity?: string | null;
    reviewOutputCorrectionProviderInvocationId?: string | null;
    reviewOutputCorrectionAttestationSource?: string | null;
    reviewOutputCorrectionSessionAvailability?: string | null;
    reviewOutputCorrectionOriginalProviderInvocationId?: string | null;
    reviewOutputCorrectionReviewerIdentity?: string | null;
    reviewOutputCorrectionHandoff?: ReviewOutputCorrectionHandoffEvidence | null;
    reviewFindingsDisposition: ReviewFindingsDispositionEvaluation | null;
    frozenReviewFindingsDisposition?: ReviewFindingsDispositionEvaluation | null;
    reviewFindingsDispositionArtifactPath: string | null;
    reviewFindingsDispositionArtifactSha256: string | null;
    reviewFindingsFollowUpArtifactPath: string | null;
    reviewFindingsFollowUpSatisfied: boolean;
    previouslyBoundGroupedLane?: boolean;
    reviewFollowUpMaterializationMode?: ReviewFollowUpMaterializationMode;
    domainScopeCurrent: boolean;
    ready: boolean;
    violations: string[];
    reviewerIdentity: string | null;
    contextReviewerIdentity: string | null;
    reusedExistingReview: boolean;
    reusedFromReceiptPath: string | null;
    reusedFromReceiptSha256: string | null;
    reusedFromReviewContextSha256: string | null;
    reusedFromReviewContextReuseSha256: string | null;
    reusedFromReviewTreeStateSha256: string | null;
    reusedFromReviewScopeSha256: string | null;
    reusedFromCodeScopeSha256: string | null;
    receiptReviewContextSha256: string | null;
    receiptReviewContextReuseSha256: string | null;
    receiptReviewScopeSha256: string | null;
    receiptCodeScopeSha256: string | null;
    contextReviewTreeStateSha256: string | null;
    receiptReviewTreeStateSha256: string | null;
    reviewerProvenance: {
        attestation_type: string;
        controller_event_type: string;
        task_sequence: number | null;
        prev_event_sha256: string | null;
        event_sha256: string | null;
        task_id?: string;
        review_type?: string;
        reviewer_execution_mode?: string;
        reviewer_identity?: string;
        review_context_sha256?: string;
        review_tree_state_sha256?: string | null;
        routing_event_sha256?: string;
        reviewer_launch_artifact_sha256?: string | null;
        launch_prepared_at_utc?: string | null;
        launched_at_utc?: string | null;
        launch_completed_at_utc?: string | null;
        invocation_attested_at_utc?: string | null;
    } | null;
    reviewResultRecordedAtUtc: string | null;
    recordedAtUtc: string | null;
    reviewOutputSourceMtimeUtc: string | null;
}

export interface ReviewOutputCorrectionHandoffEvidence {
    providerAction: string | null;
    providerResponseOutputPath?: string | null;
    launchState: string | null;
    targetReviewerIdentity: string | null;
    launchInputSha256: string | null;
    reviewerInvocationEventSha256: string | null;
    correctionProducerInvocationEventSha256: string | null;
    correctionProducerIdentity: string | null;
    correctionProviderInvocationId: string | null;
    originalProviderInvocationId: string | null;
    correctionAttestationSource: string | null;
    correctionArtifactPath?: string | null;
    originalReviewOutputPath?: string | null;
    /** The review context the original launch was bound to; its self-check must open the same context. */
    originalReviewContextPath?: string | null;
    legacyTransport?: string | null;
}

function fileExists(filePath: string): boolean {
    return fs.existsSync(filePath) && fs.statSync(filePath).isFile();
}

function getPreflightScopeSha256(preflightPayload: Record<string, unknown> | null): string | null {
    const metrics = preflightPayload?.metrics && typeof preflightPayload.metrics === 'object' && !Array.isArray(preflightPayload.metrics)
        ? preflightPayload.metrics as Record<string, unknown>
        : null;
    const candidate = String(metrics?.scope_sha256 || metrics?.changed_files_sha256 || '').trim().toLowerCase();
    return /^[0-9a-f]{64}$/u.test(candidate) ? candidate : null;
}

function getReceiptOutputContractString(receipt: Record<string, unknown>, key: string): string | null {
    const contract = receipt.review_output_contract;
    const value = contract && typeof contract === 'object' && !Array.isArray(contract)
        ? (contract as Record<string, unknown>)[key]
        : null;
    return typeof value === 'string' && value.trim() ? value.trim().toLowerCase() : null;
}

function resolveReviewFollowUpMaterializationMode(
    preflightPayload: Record<string, unknown> | null
): ReviewFollowUpMaterializationMode {
    const snapshot = isPlainRecord(preflightPayload?.profile_policy_snapshot)
        ? preflightPayload.profile_policy_snapshot
        : null;
    const policy = isPlainRecord(snapshot?.review_follow_up_policy)
        ? snapshot.review_follow_up_policy
        : null;
    return policy?.schema_version === 1 && policy.materialization_mode === 'grouped_by_parent'
        ? 'grouped_by_parent'
        : 'per_finding';
}

export interface CurrentReviewFollowUpMaterializationBinding {
    mode: ReviewFollowUpMaterializationMode;
    snapshotHash: string;
    cycleId: string;
    groupFingerprint: string | null;
    preflightPath: string;
    preflightSha256: string;
    compileTimestamp: string;
}

export function resolveCurrentReviewFollowUpMaterializationBinding(
    repoRoot: string,
    reviewsRoot: string,
    parentTaskId: string
): (CurrentReviewFollowUpMaterializationBinding & { authenticatedPreflight: Record<string, unknown> }) | null {
    const preflightPath = path.join(reviewsRoot, `${parentTaskId}-preflight.json`);
    const compileGatePath = path.join(reviewsRoot, `${parentTaskId}-compile-gate.json`);
    const preflight = readReviewArtifactJsonRecord(preflightPath);
    const compileGate = readReviewArtifactJsonRecord(compileGatePath);
    const snapshot = isPlainRecord(preflight?.profile_policy_snapshot)
        ? preflight.profile_policy_snapshot
        : null;
    const policy = isPlainRecord(snapshot?.review_follow_up_policy)
        ? snapshot.review_follow_up_policy
        : null;
    const mode = policy?.schema_version === 1
        && (policy.materialization_mode === 'per_finding' || policy.materialization_mode === 'grouped_by_parent')
        ? policy.materialization_mode
        : null;
    const snapshotHash = normalizeSha256(snapshot?.snapshot_hash);
    const compilePreflightSha256 = normalizeSha256(compileGate?.preflight_hash_sha256);
    const currentPreflightSha256 = fileExists(preflightPath)
        ? readReviewArtifactFileSha256(preflightPath)
        : null;
    const eventsRoot = joinOrchestratorPath(repoRoot, path.join('runtime', 'task-events'));
    const timelineWindow = readImmutableTaskTimelineEventWindow(eventsRoot, parentTaskId);
    // A bounded tail can still prove the latest compile when that event is retained.
    // Missing compile evidence remains fail-closed below.
    const latestCompileEvent = timelineWindow.invalidJson
        ? null
        : countNextStepArrayCopy('visit:next-step-review-artifact-readers:copy:362', countNextStepArrayCopy('visit:next-step-review-artifact-readers:copy:362', [...timelineWindow.events]).reverse()).find((event) => (countNextStepWork('visit:next-step-review-artifact-readers:event:362'), (
            String(event.event_type || '').trim().toUpperCase() === 'COMPILE_GATE_PASSED'
            && String((event as unknown as Record<string, unknown>).outcome || '').trim().toUpperCase() === 'PASS'
        ))) || null;
    const compileTimestamp = compileGate?.status === 'PASSED' && compileGate?.task_id === parentTaskId
        ? String(
            (latestCompileEvent as unknown as Record<string, unknown> | null)?.timestamp_utc || ''
        ).trim()
        : '';
    if (
        !preflight
        || !mode
        || !snapshotHash
        || !compileTimestamp
        || !compilePreflightSha256
        || compilePreflightSha256 !== currentPreflightSha256
    ) {
        return null;
    }
    const cycleId = sha256JsonPayload({
        schema_version: 1,
        preflight_sha256: compilePreflightSha256,
        compile_gate_timestamp: compileTimestamp
    });
    return {
        authenticatedPreflight: preflight,
        mode,
        snapshotHash,
        cycleId,
        preflightPath,
        preflightSha256: compilePreflightSha256,
        compileTimestamp,
        groupFingerprint: mode === 'grouped_by_parent'
            ? sha256JsonPayload({
                schema_version: 1,
                parent_task_id: parentTaskId,
                snapshot_hash: snapshotHash,
                cycle_id: cycleId,
                materialization_mode: mode
            })
            : null
    };
}

export interface AuthenticatedReviewFollowUpScope {
    status: 'not_applicable' | 'valid' | 'invalid';
    files: string[];
    diagnostics: string[];
}

export function resolveFollowUpArtifactPath(repoRoot: string, rawPath: unknown): string | null {
    const candidate = String(rawPath || '').trim();
    if (!candidate) {
        return null;
    }
    try {
        const resolved = resolvePathInsideRepo(candidate, repoRoot, {
            allowMissing: false,
            enforceInside: true
        });
        return resolved && isPathRealpathInsideRoot(resolved, repoRoot) && fileExists(resolved)
            ? resolved
            : null;
    } catch {
        return null;
    }
}

function readReviewArtifactJsonRecord(filePath: string): Record<string, unknown> | null {
    try {
        const value = readReviewArtifactJsonFile(filePath);
        return isPlainRecord(value) ? value : null;
    } catch {
        return null;
    }
}

interface AuthenticatedReviewReceiptSnapshot {
    receipt: Record<string, unknown>;
    receiptSnapshotPath: string;
    canonicalReceiptPath: string;
    receiptSha256: string;
    reviewArtifactPath: string;
    reviewArtifactSha256: string;
    reviewContextPath: string;
    reviewContext: Record<string, unknown>;
}

function recordString(record: Record<string, unknown> | null, key: string): string | null {
    const value = record?.[key];
    return typeof value === 'string' && value.trim() ? value.trim() : null;
}

interface SuccessfulCompileBoundary {
    timestamp: string;
    taskSequence: number;
    eventSequence: number | null;
}

function latestSuccessfulCompileBefore(
    events: readonly ReviewReuseTelemetryEventLike[],
    beforeTaskSequence: number
): SuccessfulCompileBoundary | null {
    const event = countNextStepArrayCopy('visit:next-step-review-artifact-readers:copy:479', countNextStepArrayCopy('visit:next-step-review-artifact-readers:copy:479', [...events]).reverse()).find((candidate) => {
        countNextStepWork('visit:next-step-review-artifact-readers:event:479');
        const candidateSequence = Number(
            isPlainRecord(candidate.integrity) ? candidate.integrity.task_sequence : null
        );
        return (
            Number.isInteger(beforeTaskSequence)
            && Number.isInteger(candidateSequence)
            && candidateSequence < beforeTaskSequence
            && String(candidate.event_type || '').trim().toUpperCase() === 'COMPILE_GATE_PASSED'
            && String(
                (candidate as unknown as Record<string, unknown>).outcome || ''
            ).trim().toUpperCase() === 'PASS'
        );
    });
    const eventRecord = event as unknown as Record<string, unknown> | undefined;
    const integrity = isPlainRecord(event?.integrity) ? event.integrity : null;
    const timestamp = String(eventRecord?.timestamp_utc || '').trim();
    const taskSequence = Number(integrity?.task_sequence);
    const eventSequence = Number(event?.sequence);
    return event && timestamp && Number.isInteger(taskSequence)
        ? {
            timestamp,
            taskSequence,
            eventSequence: Number.isInteger(eventSequence) ? eventSequence : null
        }
        : null;
}

function reviewInvocationMatchesReceiptProvenance(options: {
    events: readonly ReviewReuseTelemetryEventLike[];
    taskId: string;
    reviewType: string;
    reviewRecordedTaskSequence: number | null;
    fields: ReturnType<typeof normalizeReviewReceiptEvidenceFields>;
}): boolean {
    const provenance = options.fields.reviewerProvenance;
    if (!provenance || provenance.attestation_type !== 'reviewer_invocation_attestation') {
        return false;
    }
    const invocationTreeStateSha256 = options.fields.reusedExistingReview
        ? options.fields.reusedFromReviewTreeStateSha256 : options.fields.reviewTreeStateSha256;
    if (options.fields.reusedExistingReview && !invocationTreeStateSha256) {
        return false;
    }
    return options.events.some((event) => {
        countNextStepWork('visit:next-step-review-artifact-readers:event:523');
        if (String(event.event_type || '').trim().toUpperCase() !== 'REVIEWER_INVOCATION_ATTESTED') {
            return false;
        }
        const integrity = isPlainRecord(event.integrity) ? event.integrity : null;
        const details = isPlainRecord(event.details) ? event.details : null;
        const taskSequence = Number(integrity?.task_sequence);
        const reviewTreeStateSha256 = normalizeSha256(
            details?.review_tree_state_sha256 ?? details?.reviewTreeStateSha256
        );
        return (
            Number.isInteger(taskSequence)
            && taskSequence === provenance.task_sequence
            && (options.reviewRecordedTaskSequence == null || taskSequence < options.reviewRecordedTaskSequence)
            && normalizeSha256(integrity?.event_sha256) === provenance.event_sha256
            && (integrity?.prev_event_sha256 == null
                ? null
                : normalizeSha256(integrity.prev_event_sha256)) === provenance.prev_event_sha256
            && String(details?.task_id ?? details?.taskId ?? '').trim() === options.taskId
            && String(details?.review_type ?? details?.reviewType ?? '').trim().toLowerCase() === options.reviewType
            && String(details?.reviewer_execution_mode ?? details?.reviewerExecutionMode ?? '').trim()
                === options.fields.reviewerExecutionMode
            && String(
                details?.reviewer_identity
                    ?? details?.reviewerIdentity
                    ?? details?.reviewer_session_id
                    ?? details?.reviewerSessionId
                    ?? ''
            ).trim() === options.fields.reviewerIdentity
            && normalizeSha256(details?.review_context_sha256 ?? details?.reviewContextSha256)
                === provenance.review_context_sha256
            && (!invocationTreeStateSha256 || reviewTreeStateSha256 === invocationTreeStateSha256)
            && normalizeSha256(details?.routing_event_sha256 ?? details?.routingEventSha256)
                === provenance.routing_event_sha256
        );
    });
}

function validateGroupedReceiptReuse(options: {
    repoRoot: string; taskId: string; reviewType: string; events: readonly ReviewReuseTelemetryEventLike[];
    receiptPath: string; receiptSha256: string; reviewArtifactSha256: string;
    fields: ReturnType<typeof normalizeReviewReceiptEvidenceFields>; boundary: SuccessfulCompileBoundary | null;
}) {
    return validateStrictReusedReviewEvidence({
        repoRoot: options.repoRoot,
        taskId: options.taskId,
        reviewType: options.reviewType,
        events: options.events,
        receiptPath: options.receiptPath,
        receiptSha256: options.receiptSha256,
        reviewContextSha256: options.fields.reviewContextSha256,
        reviewContextReuseSha256: options.fields.reviewContextReuseSha256,
        reviewTreeStateSha256: options.fields.reviewTreeStateSha256,
        reviewScopeSha256: options.fields.reviewScopeSha256,
        codeScopeSha256: options.fields.codeScopeSha256,
        reviewArtifactSha256: options.reviewArtifactSha256,
        reusedFromReceiptPath: options.fields.reusedFromReceiptPath,
        reusedFromReceiptSha256: options.fields.reusedFromReceiptSha256,
        reusedFromReviewContextSha256: options.fields.reusedFromReviewContextSha256,
        reusedFromReviewContextReuseSha256:
            options.fields.reusedFromReviewContextReuseSha256,
        reusedFromReviewTreeStateSha256: options.fields.reusedFromReviewTreeStateSha256,
        reusedFromReviewScopeSha256: options.fields.reusedFromReviewScopeSha256,
        reusedFromCodeScopeSha256: options.fields.reusedFromCodeScopeSha256,
        reviewerExecutionMode: options.fields.reviewerExecutionMode,
        reviewerIdentity: options.fields.reviewerIdentity,
        reviewerProvenance: options.fields.reviewerProvenance as unknown as Record<string, unknown> | null,
        latestCompileTaskSequence: options.boundary?.taskSequence ?? null,
        latestCompileEventSequence: options.boundary?.eventSequence ?? null
    });
}

export function resolveAuthenticatedReviewReceiptSnapshot(options: {
    repoRoot: string;
    taskId: string;
    reviewType: string;
    followUpArtifact: Record<string, unknown>;
    currentMaterializationBinding: CurrentReviewFollowUpMaterializationBinding;
}): { evidence: AuthenticatedReviewReceiptSnapshot | null; diagnostics: string[] } {
    const sourceReceipt = isPlainRecord(options.followUpArtifact.source_receipt)
        ? options.followUpArtifact.source_receipt
        : null;
    const canonicalReceiptPath = resolveFollowUpArtifactPath(options.repoRoot, sourceReceipt?.receipt_path);
    const receiptSha256 = normalizeSha256(sourceReceipt?.receipt_sha256);
    if (!canonicalReceiptPath || !receiptSha256) {
        return {
            evidence: null,
            diagnostics: [`Grouped ${options.reviewType} follow-up source receipt binding is missing or unsafe.`]
        };
    }
    const eventsRoot = joinOrchestratorPath(options.repoRoot, path.join('runtime', 'task-events'));
    return withNextStepReviewEvidenceSnapshot(eventsRoot, options.taskId, () => {
        const timelinePath = path.join(eventsRoot, `${options.taskId}.jsonl`);
        const integrity = inspectTaskEventFile(timelinePath, options.taskId);
        if (integrity.violations.length > 0 || !['PASS', 'PASS_WITH_LEGACY_PREFIX'].includes(integrity.status)) {
            return {
                evidence: null,
                diagnostics: [
                    `Grouped ${options.reviewType} follow-up parent timeline integrity is invalid: ` +
                    `${integrity.violations.join(' ') || integrity.status}.`
                ]
            };
        }
        const window = readImmutableTaskTimelineEventWindow(eventsRoot, options.taskId);
        // Historical events may be outside the bounded tail. The receipt and
        // its compile boundary must both be present below to accept the scope.
        if (window.invalidJson) {
            return {
                evidence: null,
                diagnostics: [
                    `Grouped ${options.reviewType} follow-up parent review timeline is incomplete or malformed.`
                ]
            };
        }
        const candidates = countNextStepArrayCopy('visit:next-step-review-artifact-readers:copy:603', countNextStepArrayCopy('visit:next-step-review-artifact-readers:copy:603', [...window.events]).reverse()).filter((event) => {
            countNextStepWork('visit:next-step-review-artifact-readers:event:603');
            if (String(event.event_type || '').trim().toUpperCase() !== 'REVIEW_RECORDED') {
                return false;
            }
            const details = isPlainRecord(event.details) ? event.details : null;
            const eventReceiptPath = resolveFollowUpArtifactPath(
                options.repoRoot,
                details?.receipt_path ?? details?.receiptPath
            );
            return (
                String((event as unknown as Record<string, unknown>).outcome || '').trim().toUpperCase() === 'PASS'
                && String(details?.task_id ?? details?.taskId ?? '').trim() === options.taskId
                && String(details?.review_type ?? details?.reviewType ?? '').trim().toLowerCase()
                    === options.reviewType
                && Boolean(eventReceiptPath)
                && path.resolve(eventReceiptPath as string) === path.resolve(canonicalReceiptPath)
                && normalizeSha256(details?.receipt_sha256 ?? details?.receiptSha256) === receiptSha256
            );
        });
        const diagnostics: string[] = [];
        for (const event of candidates) {
            const details = isPlainRecord(event.details) ? event.details : null;
            if (!details) {
                continue;
            }
            const reviewRecordedSequence = Number(
                isPlainRecord(event.integrity) ? event.integrity.task_sequence : null
            );
            const currentCompileBoundary = latestSuccessfulCompileBefore(window.events, reviewRecordedSequence);
            const latestCompileBoundary = latestSuccessfulCompileBefore(window.events, Number.MAX_SAFE_INTEGER);
            if (currentCompileBoundary?.timestamp !== options.currentMaterializationBinding.compileTimestamp
                || currentCompileBoundary?.taskSequence !== latestCompileBoundary?.taskSequence) {
                diagnostics.push(
                    `Grouped ${options.reviewType} follow-up REVIEW_RECORDED evidence is not bound to the current compile cycle.`
                );
                continue;
            }
            const receiptSnapshotPath = resolveFollowUpArtifactPath(
                options.repoRoot,
                details.receipt_snapshot_path ?? details.receiptSnapshotPath
            );
            const receiptSnapshotSha256 = normalizeSha256(
                details.receipt_snapshot_sha256 ?? details.receiptSnapshotSha256
            );
            const reviewArtifactSnapshotPath = resolveFollowUpArtifactPath(
                options.repoRoot,
                details.review_artifact_snapshot_path ?? details.reviewArtifactSnapshotPath
            );
            const reviewArtifactSnapshotSha256 = normalizeSha256(
                details.review_artifact_snapshot_sha256 ?? details.reviewArtifactSnapshotSha256
            );
            const reviewArtifactPath = resolveFollowUpArtifactPath(
                options.repoRoot,
                details.review_artifact_path ?? details.reviewArtifactPath
            );
            const reviewContextPath = resolveFollowUpArtifactPath(
                options.repoRoot,
                details.review_context_path ?? details.reviewContextPath
            );
            if (
                !receiptSnapshotPath
                || !receiptSnapshotSha256
                || readReviewArtifactFileSha256(receiptSnapshotPath) !== receiptSnapshotSha256
                || !reviewArtifactSnapshotPath
                || !reviewArtifactSnapshotSha256
                || readReviewArtifactFileSha256(reviewArtifactSnapshotPath) !== reviewArtifactSnapshotSha256
                || !reviewArtifactPath
                || readReviewArtifactFileSha256(reviewArtifactPath) !== reviewArtifactSnapshotSha256
                || !reviewContextPath
            ) {
                diagnostics.push(
                    `Grouped ${options.reviewType} follow-up REVIEW_RECORDED snapshot paths or hashes are missing, unsafe, or inconsistent.`
                );
                continue;
            }
            if (receiptSnapshotSha256 !== receiptSha256) {
                diagnostics.push(`Grouped ${options.reviewType} follow-up receipt snapshot hash does not match its source binding.`);
                continue;
            }
            const receipt = readReviewArtifactJsonRecord(receiptSnapshotPath);
            if (!receipt) {
                diagnostics.push(`Grouped ${options.reviewType} follow-up receipt snapshot is unreadable.`);
                continue;
            }
            const fields = normalizeReviewReceiptEvidenceFields(receipt);
            if (normalizeSha256(receipt.preflight_sha256)
                !== options.currentMaterializationBinding.preflightSha256) {
                diagnostics.push(
                    `Grouped ${options.reviewType} follow-up receipt preflight binding is stale.`
                );
                continue;
            }
            const eventMatch = validateHistoricalReviewRecordedTelemetryEventMatch({
                event,
                repoRoot: options.repoRoot,
                taskId: options.taskId,
                reviewType: options.reviewType,
                receiptPath: canonicalReceiptPath,
                receiptSha256,
                reviewContextSha256: fields.reviewContextSha256,
                reviewArtifactSha256: fields.reviewArtifactSha256,
                reviewerExecutionMode: fields.reviewerExecutionMode,
                reviewerIdentity: fields.reviewerIdentity,
                reviewerProvenance: fields.reviewerProvenance as unknown as Record<string, unknown> | null,
                verifyReceiptSnapshot: false
            });
            if (!eventMatch.matched) {
                diagnostics.push(
                    `Grouped ${options.reviewType} follow-up REVIEW_RECORDED evidence is invalid: ` +
                    `${eventMatch.reason || 'unknown mismatch'}.`
                );
                continue;
            }
            const reviewContext = readReviewArtifactJsonRecord(reviewContextPath);
            const reviewContextSha256 = reviewContext
                ? readReviewArtifactFileSha256(reviewContextPath)
                : null;
            const treeState = isPlainRecord(reviewContext?.tree_state) ? reviewContext.tree_state : null;
            const reviewerRouting = isPlainRecord(reviewContext?.reviewer_routing)
                ? reviewContext.reviewer_routing
                : null;
            if (!reviewContext) {
                diagnostics.push(
                    `Grouped ${options.reviewType} follow-up receipt contract is invalid: ` +
                    'review context is unavailable.'
                );
                continue;
            }
            const contextPreflightPath = normalizePath(recordString(reviewContext, 'preflight_path') || '');
            const contextPreflightSha256 = normalizeSha256(reviewContext.preflight_sha256);
            const fullSuiteValidation = isPlainRecord(reviewContext.full_suite_validation)
                ? reviewContext.full_suite_validation
                : null;
            const cycleBinding = isPlainRecord(fullSuiteValidation?.cycle_binding)
                ? fullSuiteValidation.cycle_binding
                : null;
            const contextCompileTimestamp = recordString(fullSuiteValidation, 'compile_gate_timestamp_utc')
                || recordString(cycleBinding, 'compile_gate_timestamp');
            if (
                contextPreflightPath !== normalizePath(options.currentMaterializationBinding.preflightPath)
                || contextPreflightSha256 !== options.currentMaterializationBinding.preflightSha256
                || (contextCompileTimestamp !== null
                    && contextCompileTimestamp !== options.currentMaterializationBinding.compileTimestamp)
                || (cycleBinding !== null && (
                    normalizeSha256(cycleBinding.preflight_sha256)
                        !== options.currentMaterializationBinding.preflightSha256
                    || recordString(cycleBinding, 'compile_gate_timestamp')
                        !== options.currentMaterializationBinding.compileTimestamp
                ))
            ) {
                diagnostics.push(
                    `Grouped ${options.reviewType} follow-up review context does not match the current preflight and compile cycle.`
                );
                continue;
            }
            const receiptContract = validateReviewReceiptEvidenceContract({
                taskId: options.taskId,
                reviewType: options.reviewType,
                receipt,
                artifactSha256: reviewArtifactSnapshotSha256,
                contextSha256: reviewContextSha256,
                contextReviewTreeStateSha256: normalizeSha256(treeState?.tree_state_sha256),
                contextExecutionMode: recordString(reviewerRouting, 'actual_execution_mode'),
                contextReviewerIdentity: recordString(reviewerRouting, 'reviewer_session_id'),
                reviewContext
            });
            if (receiptContract.violations.length > 0) {
                diagnostics.push(
                    `Grouped ${options.reviewType} follow-up receipt contract is invalid: ` +
                    `${receiptContract.violations.join(' ')}.`
                );
                continue;
            }
            const reviewerProvenance = receiptContract.fields.reviewerProvenance;
            if (
                receiptContract.fields.reusedExistingReview !== true
                && (
                    !reviewerProvenance
                    || latestSuccessfulCompileBefore(
                        window.events,
                        reviewerProvenance.task_sequence
                    )?.taskSequence !== latestCompileBoundary?.taskSequence
                )
            ) {
                diagnostics.push(
                    `Grouped ${options.reviewType} follow-up reviewer invocation is not bound to the current compile cycle.`
                );
                continue;
            }
            if (receiptContract.fields.reusedExistingReview === true) {
                const strictReuseValidation = validateGroupedReceiptReuse({
                    ...options, events: window.events, receiptPath: canonicalReceiptPath, receiptSha256,
                    fields: receiptContract.fields, reviewArtifactSha256: reviewArtifactSnapshotSha256,
                    boundary: currentCompileBoundary
                });
                if (!strictReuseValidation.valid) {
                    diagnostics.push(
                        `Grouped ${options.reviewType} follow-up reused receipt evidence is invalid: `
                        + `${strictReuseValidation.reason}.`
                    );
                    continue;
                }
            }
            const eventIntegrity = isPlainRecord(event.integrity) ? event.integrity : null;
            if (!reviewInvocationMatchesReceiptProvenance({
                events: window.events,
                taskId: options.taskId,
                reviewType: options.reviewType,
                reviewRecordedTaskSequence: Number.isInteger(eventIntegrity?.task_sequence)
                    ? Number(eventIntegrity?.task_sequence)
                    : null,
                fields: receiptContract.fields
            })) {
                diagnostics.push(
                    `Grouped ${options.reviewType} follow-up receipt provenance does not match ` +
                    'REVIEWER_INVOCATION_ATTESTED telemetry.'
                );
                continue;
            }
            return {
                evidence: {
                    receipt,
                    receiptSnapshotPath,
                    canonicalReceiptPath,
                    receiptSha256,
                    reviewArtifactPath,
                    reviewArtifactSha256: reviewArtifactSnapshotSha256,
                    reviewContextPath,
                    reviewContext
                },
                diagnostics: []
            };
        }
        return {
            evidence: null,
            diagnostics: diagnostics.filter(Boolean).length > 0
                ? diagnostics.filter(Boolean)
                : [`Grouped ${options.reviewType} follow-up has no authenticated REVIEW_RECORDED receipt snapshot.`]
        };
    });
}

function evidenceLocationToScopeFile(repoRoot: string, location: unknown): string | null {
    const normalizedLocation = normalizePath(String(location || '').trim());
    const candidate = normalizedLocation.replace(/:\d+(?::\d+)?$/u, '');
    if (!candidate) {
        return null;
    }
    const resolvedRoot = path.resolve(repoRoot);
    const resolvedPath = path.isAbsolute(candidate)
        ? path.resolve(candidate)
        : path.resolve(resolvedRoot, candidate);
    const relativePath = normalizePath(path.relative(resolvedRoot, resolvedPath));
    if (
        !relativePath
        || relativePath === '.'
        || path.isAbsolute(relativePath)
        || relativePath.split('/').includes('..')
        || !isPathRealpathInsideRoot(resolvedPath, resolvedRoot, { allowMissing: true })
    ) {
        return null;
    }
    return relativePath;
}

function collectValidatedFollowUpEvidenceLocations(
    validationArtifact: ReviewFindingsValidationArtifact,
    followUpItems: readonly Record<string, unknown>[]
): { locations: string[]; missingItemKeys: string[] } {
    const inventory = validationArtifact.validation_result.normalized_inventory;
    const evidenceByItem = new Map<string, readonly string[]>();
    for (const severity of REVIEW_FINDING_SEVERITIES) {
        for (const finding of inventory.findings_by_severity[severity]) {
            evidenceByItem.set(`finding\u0000${finding.id}`, finding.evidence_locations);
        }
    }
    for (const residualRisk of inventory.residual_risks) {
        evidenceByItem.set(`residual_risk\u0000${residualRisk.id}`, residualRisk.evidence_locations);
    }
    const locations: string[] = [];
    const missingItemKeys: string[] = [];
    for (const item of followUpItems) {
        const kind = String(item.source_item_kind || '').trim();
        const id = String(item.source_item_id || '').trim();
        const key = `${kind}\u0000${id}`;
        const itemLocations = evidenceByItem.get(key);
        if (!itemLocations) {
            missingItemKeys.push(`${kind}:${id}`);
            continue;
        }
        locations.push(...itemLocations);
    }
    return {
        locations: [...new Set(locations)].sort(),
        missingItemKeys
    };
}

export function extractParentFollowUpArtifactPaths(notes: string, childTaskId: string): string[] {
    const artifactPaths = new Set<string>();
    const matcher = /Review follow-up tasks materialized:\s*([^;\r\n]+);\s*artifact\s+`([^`\r\n]+)`\./giu;
    for (const match of String(notes || '').matchAll(matcher)) {
        const childIds = [...match[1].matchAll(/`([^`\r\n]+)`/gu)].map((item) => item[1].trim());
        if (childIds.includes(childTaskId)) {
            artifactPaths.add(normalizePath(match[2]));
        }
    }
    return [...artifactPaths].sort();
}

// A missing fresh lane is a first publication only if the verified prior
// compile window could not have published it. A truncated window fails closed.
function priorLaneWasUnpublished(repoRoot: string, events: readonly ReviewReuseTelemetryEventLike[], timestamp: string, reviewType: string): boolean {
    const start = events.findIndex(event => event.event_type === 'COMPILE_GATE_PASSED' && event.outcome === 'PASS'
        && (event as Record<string, unknown>).timestamp_utc === timestamp);
    if (start < 0) return false;
    for (const event of events.slice(start + 1)) {
        if (event.event_type === 'COMPILE_GATE_PASSED' && event.outcome === 'PASS') return true;
        if (event.event_type !== 'REVIEW_RECORDED' || event.outcome !== 'PASS'
            || !isPlainRecord(event.details) || event.details.review_type !== reviewType) continue;
        const snapshot = resolveFollowUpArtifactPath(repoRoot, event.details.receipt_snapshot_path);
        if (!snapshot || !normalizeSha256(event.details.receipt_sha256)
            || event.details.receipt_snapshot_sha256 !== event.details.receipt_sha256
            || readReviewArtifactFileSha256(snapshot) !== event.details.receipt_sha256) return false;
        const disposition = readReviewArtifactJsonRecord(snapshot)?.review_findings_disposition_artifact;
        if (!isPlainRecord(disposition) || (disposition.follow_up_pending_count !== 0
            && !(Number(disposition.fix_now_count) > 0))) return false;
    }
    return false;
}
export function retainedItemMatches(item: Record<string, unknown>, obligation: ReturnType<typeof buildObligations>['obligations'][number]): boolean {
    const source = obligation.disposition_item;
    return item.fingerprint === obligation.fingerprint
        && item.source_item_id === source.id && item.source_item_kind === source.kind && item.action === source.action
        && item.severity === source.severity && item.source_rule === source.source_rule && item.source_policy === source.policy_source
        && item.blocking === source.blocking && item.title === obligation.title && item.description === obligation.description
        && item.remediation === obligation.remediation
        && JSON.stringify(item.evidence_locations) === JSON.stringify(obligation.evidence_locations);
}

export interface PriorGroupedPublication {
    cycleId: string;
    groupFingerprint: string;
    compileTimestamp: string;
    batchLanes: readonly string[];
    historicalLanes: Map<string, { reference: RetainedReviewReference; obligations: ReturnType<typeof buildObligations>['obligations'] }>;
}

export function discoverGroupedFollowUpArtifactPaths(options: {
    repoRoot: string;
    reviewsRoot: string;
    parentTaskId: string;
    childTaskId: string;
    snapshotHash: string;
    priorPublication?: PriorGroupedPublication;
    allowUnmaterializedReviewType?: string;
    allowUnmaterializedFreshLanes?: boolean;
    // Lanes an operator confirmed as never materialized. They are admitted only
    // while no entry with the lane's follow-up artifact name exists at all.
    allowConfirmedUnmaterializedReviewTypes?: readonly string[];
}): { paths: string[]; diagnostics: string[] } {
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(options.reviewsRoot, { withFileTypes: true });
    } catch (error) {
        return {
            paths: [],
            diagnostics: [`Grouped follow-up artifact discovery failed: ${error instanceof Error ? error.message : String(error)}`]
        };
    }
    const prefix = `${options.parentTaskId}-`;
    const nativeNames = new Set(entries.filter((entry) => (countNextStepWork('visit:next-step-review-artifact-readers:event:954'), (
        entry.name.startsWith(prefix) && entry.name.endsWith('-findings-follow-ups.json')
    ))).map((entry) => (countNextStepWork('visit:next-step-review-artifact-readers:event:954'), entry.name)));
    const candidateNames = new Set(nativeNames);
    const paths: string[] = [];
    const diagnostics: string[] = [];
    const currentBinding = resolveCurrentReviewFollowUpMaterializationBinding(
        options.repoRoot, options.reviewsRoot, options.parentTaskId
    );
    const queueIndex = readTaskQueueFollowUpFingerprintIndex(options.repoRoot, options.parentTaskId);
    if (!currentBinding || currentBinding.mode !== 'grouped_by_parent'
        || currentBinding.snapshotHash !== options.snapshotHash || !queueIndex) {
        return { paths: [], diagnostics: ['Grouped artifact discovery has no current authenticated materialization binding.'] };
    }
    const eventsRoot = joinOrchestratorPath(options.repoRoot, path.join('runtime', 'task-events'));
    const integrity = inspectTaskEventFile(path.join(eventsRoot, `${options.parentTaskId}.jsonl`), options.parentTaskId);
    const window = readImmutableTaskTimelineEventWindow(eventsRoot, options.parentTaskId);
    const compile = latestSuccessfulCompileBefore(window.events, Number.MAX_SAFE_INTEGER);
    if (integrity.violations.length > 0 || !['PASS', 'PASS_WITH_LEGACY_PREFIX'].includes(integrity.status)
        || window.invalidJson || !compile || compile.timestamp !== currentBinding.compileTimestamp) {
        return { paths: [], diagnostics: ['Grouped lane discovery requires an intact current compile and review timeline.'] };
    }
    // Integrity-bound current receipt events establish expected lanes even when
    // mutable artifact files and both TASK.md registries have been erased.
    for (const event of window.events) {
        countNextStepWork('visit:next-step-review-artifact-readers:event:978');
        const details = isPlainRecord(event.details) ? event.details : null;
        const sequence = Number(isPlainRecord(event.integrity) ? event.integrity.task_sequence : null);
        const reviewType = String(details?.review_type ?? details?.reviewType ?? '').trim().toLowerCase();
        if (String(event.event_type || '').trim().toUpperCase() === 'REVIEW_RECORDED'
            && String((event as unknown as Record<string, unknown>).outcome || '').trim().toUpperCase() === 'PASS'
            && sequence > compile.taskSequence
            && String(details?.task_id ?? details?.taskId ?? '').trim() === options.parentTaskId
            && /^[a-z][a-z0-9_-]*$/u.test(reviewType)) {
            candidateNames.add(`${prefix}${reviewType}-findings-follow-ups.json`);
        }
    }
    if (candidateNames.size > 128) {
        return { paths: [], diagnostics: ['Grouped follow-up artifact discovery exceeded the bounded 128-candidate limit.'] };
    }
    for (const candidateName of [...candidateNames].sort()) {
        const reviewType = candidateName.slice(prefix.length, -'-findings-follow-ups.json'.length);
        const candidatePath = path.join(options.reviewsRoot, candidateName);
        const artifactPath = resolveFollowUpArtifactPath(options.repoRoot, candidatePath);
        const artifact = artifactPath ? readReviewArtifactJsonRecord(artifactPath) : null;
        const receiptPath = resolveFollowUpArtifactPath(
            options.repoRoot, path.join(options.reviewsRoot, `${options.parentTaskId}-${reviewType}-receipt.json`)
        );
        const receiptSha256 = receiptPath ? readReviewArtifactFileSha256(receiptPath) : null;
        const receiptResolution = receiptPath && receiptSha256 ? resolveAuthenticatedReviewReceiptSnapshot({
            repoRoot: options.repoRoot, taskId: options.parentTaskId, reviewType,
            followUpArtifact: { source_receipt: { receipt_path: receiptPath, receipt_sha256: receiptSha256 } },
            currentMaterializationBinding: currentBinding
        }) : null;
        const receiptEvidence = receiptResolution?.evidence;
        if (!/^[a-z][a-z0-9_-]*$/u.test(reviewType) || !receiptEvidence || !receiptPath) {
            diagnostics.push(`Native grouped ${reviewType} lane has no authenticated current or reused receipt source.`);
            diagnostics.push(...(receiptResolution?.diagnostics || []));
            continue;
        }
        // Reconstruct missing-file obligations from authenticated receipt sources,
        // never from mutable artifact summaries or an empty directory listing.
        const prior = options.priorPublication;
        const priorLane = prior && prior.batchLanes.includes(reviewType)
            && !normalizeReviewReceiptEvidenceFields(receiptEvidence.receipt).reusedExistingReview;
        let sources = resolveAuthenticatedReviewFollowUpSources({
            repoRoot: options.repoRoot, parentTaskId: options.parentTaskId, reviewType,
            followUpArtifact: (!priorLane && artifact) || {
                source_validation: {
                    ...(isPlainRecord(receiptEvidence.receipt.review_findings_validation)
                        ? receiptEvidence.receipt.review_findings_validation : {}),
                    status: 'accepted', accepted: true
                },
                source_disposition: receiptEvidence.receipt.review_findings_disposition_artifact
            },
            followUpArtifactPath: artifactPath || candidatePath, receiptEvidence,
            currentMaterializationBinding: currentBinding
        });
        if (!sources.dispositionArtifact || !sources.dispositionArtifactSha256) {
            diagnostics.push(`Native grouped ${reviewType} lane obligations cannot be reconstructed from its authenticated sources.`);
            diagnostics.push(...sources.diagnostics);
            continue;
        }
        let deferredCount = sources.dispositionArtifact.summary.follow_up_pending_count;
        if (!artifactPath || !artifact) {
            const freshPendingLane = (options.allowUnmaterializedReviewType === reviewType
                || options.allowUnmaterializedFreshLanes === true)
                && !normalizeReviewReceiptEvidenceFields(receiptEvidence.receipt).reusedExistingReview;
            const confirmedUnmaterializedLane = deferredCount > 0
                && (options.allowConfirmedUnmaterializedReviewTypes || []).includes(reviewType);
            const firstPublication = prior && priorLaneWasUnpublished(options.repoRoot, window.events, prior.compileTimestamp, reviewType);
            if (!nativeNames.has(candidateName) && (prior ? firstPublication && (deferredCount === 0 || prior.batchLanes.includes(reviewType))
                : deferredCount === 0 || freshPendingLane || confirmedUnmaterializedLane)) continue;
            diagnostics.push(`Native grouped ${reviewType} follow-up artifact is missing, unsafe, or unreadable despite authenticated lane obligations.`);
            continue;
        }
        const materializationPolicy = isPlainRecord(artifact.materialization_policy) ? artifact.materialization_policy : null;
        const sourceReceipt = isPlainRecord(artifact.source_receipt) ? artifact.source_receipt : null;
        const sourceReceiptPath = resolveFollowUpArtifactPath(options.repoRoot, sourceReceipt?.receipt_path);
        const sourceReceiptSha256 = normalizeSha256(sourceReceipt?.receipt_sha256);
        if (priorLane) {
            const historical = sourceReceiptSha256 && readHistoricalGroupedObligations({
                repoRoot: options.repoRoot, taskId: options.parentTaskId, reviewType, reviewsRoot: options.reviewsRoot,
                reference: { cycle_id: prior.cycleId, receipt_sha256: sourceReceiptSha256 },
                beforeCompileTimestamp: currentBinding.compileTimestamp, snapshotHash: currentBinding.snapshotHash
            });
            const validation = isPlainRecord(artifact.source_validation) ? artifact.source_validation : null;
            const disposition = isPlainRecord(artifact.source_disposition) ? artifact.source_disposition : null;
            const earlierValidation = historical && historical.receipt.review_findings_validation;
            const earlierDisposition = historical && historical.receipt.review_findings_disposition_artifact;
            const itemsByFingerprint = new Map((Array.isArray(artifact.items) ? artifact.items : [])
                .filter(isPlainRecord).map(item => [item.fingerprint, item]));
            if (artifact.schema_version !== 1 || artifact.artifact_type !== 'review_findings_follow_up_tasks'
                || !['MATERIALIZED', 'ALREADY_MATERIALIZED'].includes(String(artifact.status))
                || !Array.isArray(artifact.violations) || artifact.violations.length
                || !historical || !historical.dispositionArtifact || !isPlainRecord(earlierValidation)
                || !isPlainRecord(earlierDisposition) || !validation || !disposition
                || materializationPolicy?.group_fingerprint !== prior.groupFingerprint
                || materializationPolicy.cycle_id !== prior.cycleId
                || materializationPolicy.compile_gate_timestamp !== prior.compileTimestamp
                || validation.status !== 'accepted' || validation.accepted !== true
                || ['artifact_path', 'artifact_sha256', 'validation_result_sha256'].some(key => validation[key] !== earlierValidation[key])
                || ['artifact_path', 'artifact_sha256', 'disposition_result_sha256'].some(key => disposition[key] !== earlierDisposition[key])
                || !historical.obligations.every(obligation => retainedItemMatches(itemsByFingerprint.get(obligation.fingerprint) || {}, obligation))) {
                diagnostics.push(`Historical grouped ${reviewType} obligations are not authenticated for this child and cycle.`);
                continue;
            }
            prior.historicalLanes.set(reviewType, {
                reference: { cycle_id: prior.cycleId, receipt_sha256: sourceReceiptSha256 as string },
                obligations: historical.obligations
            });
            sources = historical;
            deferredCount = historical.dispositionArtifact.summary.follow_up_pending_count;
        }
        if (prior && !priorLane) {
            // Strict reuse proves the current and previous receipts refer to the same disposition.
            // Also verify the human-readable obligations before retaining the previous child.
            const built = sources.validationArtifact && sources.dispositionArtifact && sources.dispositionArtifactSha256
                ? buildObligations({ taskId: options.parentTaskId, reviewType, validation: sources.validationArtifact,
                    disposition: sources.dispositionArtifact, dispositionArtifactSha256: sources.dispositionArtifactSha256 }) : null;
            const items = new Map((Array.isArray(artifact.items) ? artifact.items : []).filter(isPlainRecord)
                .map(item => [item.fingerprint, item]));
            if (materializationPolicy?.group_fingerprint !== prior.groupFingerprint
                || materializationPolicy.cycle_id !== prior.cycleId || !built || built.violations.length
                || !built.obligations.every(item => retainedItemMatches(items.get(item.fingerprint) || {}, item))) {
                diagnostics.push('Reused grouped lane does not preserve its authenticated publication.');
                continue;
            }
        }
        if (artifact.task_id !== options.parentTaskId || artifact.review_type !== reviewType
            || materializationPolicy?.mode !== 'grouped_by_parent'
            || normalizeSha256(materializationPolicy.snapshot_hash) !== options.snapshotHash
            || !sourceReceiptPath || path.resolve(sourceReceiptPath) !== path.resolve(receiptPath)
            || (!priorLane && sourceReceiptSha256 !== receiptEvidence.receiptSha256
                && sourceReceiptSha256 !== normalizeReviewReceiptEvidenceFields(receiptEvidence.receipt).reusedFromReceiptSha256
                && !hasAuthenticatedIntermediateGroupedReceiptSource({
                    repoRoot: options.repoRoot, taskId: options.parentTaskId, reviewType,
                    receipt: receiptEvidence.receipt, receiptPath: receiptEvidence.canonicalReceiptPath,
                    receiptSha256: receiptEvidence.receiptSha256, sourceReceiptPath, sourceReceiptSha256
                }))) {
            diagnostics.push(`Native grouped ${reviewType} follow-up artifact has inconsistent ownership metadata or receipt binding.`);
            continue;
        }
        const items = Array.isArray(artifact.items) ? artifact.items : [];
        const childIds = new Set(items.filter((item) => isPlainRecord(item) && item.action === 'create_follow_up')
            .map((item) => String((item as Record<string, unknown>).task_id || '').trim()));
        const [boundChildId] = [...childIds];
        const queueGroup = queueIndex.groupedFingerprintByTask.get(boundChildId);
        const artifactGroup = normalizeSha256(materializationPolicy.group_fingerprint);
        if ((priorLane && boundChildId !== options.childTaskId)
            || (queueGroup && queueGroup !== artifactGroup && queueGroup !== currentBinding.groupFingerprint)
            || !publishedFollowUpArtifactMatchesCurrentTaskQueue({
                artifact, dispositionArtifact: sources.dispositionArtifact as unknown as Record<string, unknown>,
                dispositionArtifactSha256: sources.dispositionArtifactSha256 as string,
                repoRoot: options.repoRoot, taskId: options.parentTaskId, reviewType,
                expectedFollowUpCount: deferredCount, materializationMode: 'grouped_by_parent',
                followUpArtifactPath: artifactPath, taskQueueFollowUpFingerprintIndex: queueIndex,
                queueGroupFingerprint: queueGroup
            })) {
            diagnostics.push(`Native grouped ${reviewType} follow-up obligations do not match their authenticated sources and child ownership.`);
            continue;
        }
        if (childIds.has(options.childTaskId)) paths.push(path.resolve(artifactPath));
    }
    return { paths: [...new Set(paths)].sort(), diagnostics };
}

export function resolveAuthenticatedReviewFollowUpSources(options: {
    repoRoot: string;
    parentTaskId: string;
    reviewType: string;
    followUpArtifact: Record<string, unknown>;
    followUpArtifactPath: string;
    receiptEvidence: AuthenticatedReviewReceiptSnapshot;
    currentMaterializationBinding: CurrentReviewFollowUpMaterializationBinding;
}): {
    validationArtifact: ReviewFindingsValidationArtifact | null;
    dispositionArtifact: ReviewFindingsDispositionArtifact | null;
    dispositionArtifactSha256: string | null;
    diagnostics: string[];
} {
    const receiptEvidence = options.receiptEvidence;
    const fields = normalizeReviewReceiptEvidenceFields(receiptEvidence.receipt);
    const validation = validateReviewFindingsValidationArtifactForReceipt({
        receipt: receiptEvidence.receipt,
        reviewArtifactPath: receiptEvidence.reviewArtifactPath,
        expectedTaskId: options.parentTaskId,
        expectedReviewType: options.reviewType,
        expectedReviewOutputSha256: recordString(receiptEvidence.receipt, 'review_output_sha256'),
        expectedReviewArtifactSha256: receiptEvidence.reviewArtifactSha256,
        expectedReviewContextPath: fields.reusedExistingReview ? null : receiptEvidence.reviewContextPath,
        expectedReviewContextSha256: fields.reusedExistingReview
            ? fields.reusedFromReviewContextSha256 : readReviewArtifactFileSha256(receiptEvidence.reviewContextPath),
        expectedPreflightPath: fields.reusedExistingReview ? null : options.currentMaterializationBinding.preflightPath,
        expectedPreflightSha256: fields.reusedExistingReview ? null : options.currentMaterializationBinding.preflightSha256,
        expectedReviewTreeStateSha256: fields.reusedExistingReview
            ? fields.reusedFromReviewTreeStateSha256 : fields.reviewTreeStateSha256,
        expectedReviewContext: receiptEvidence.reviewContext,
        requireAccepted: true,
        preferSnapshot: true
    });
    return authenticateFollowUpDisposition(options, receiptEvidence, validation);
}

function authenticateFollowUpDisposition(
    options: { repoRoot: string; parentTaskId: string; reviewType: string; followUpArtifact: Record<string, unknown> },
    receiptEvidence: Pick<AuthenticatedReviewReceiptSnapshot, 'receipt' | 'reviewArtifactPath'>,
    validation: ReturnType<typeof validateReviewFindingsValidationArtifactForReceipt>
) {
    const rejected = (diagnostics: string[]) => ({
        validationArtifact: null, dispositionArtifact: null, dispositionArtifactSha256: null, diagnostics
    });
    if (!validation.valid || !validation.artifact || !validation.reference || !validation.artifact_sha256) {
        return rejected(validation.violations);
    }
    const sourceValidation = isPlainRecord(options.followUpArtifact.source_validation)
        ? options.followUpArtifact.source_validation : null;
    if (
        normalizePath(sourceValidation?.artifact_path) !== normalizePath(validation.reference.artifact_path)
        || normalizeSha256(sourceValidation?.artifact_sha256) !== validation.reference.artifact_sha256
        || normalizeSha256(sourceValidation?.validation_result_sha256) !== validation.reference.validation_result_sha256
        || sourceValidation?.status !== 'accepted' || sourceValidation?.accepted !== true
    ) {
        return rejected([`${options.reviewType} follow-up validation source binding is stale or inconsistent.`]);
    }
    const policyResolution = resolveLockedReviewFindingPolicyFromReceiptDispositionEvidence(receiptEvidence.receipt);
    if (policyResolution.source === 'fallback_strict') {
        return rejected([`${options.reviewType} follow-up disposition has no locked receipt policy.`]);
    }
    const disposition = buildReviewFindingsDispositionArtifact({
        taskId: options.parentTaskId, reviewType: options.reviewType,
        validationArtifact: validation.artifact,
        validationArtifactPath: validation.reference.artifact_path,
        validationArtifactSha256: validation.artifact_sha256,
        policyResolution
    });
    const dispositionSha256 = sha256RedactedJsonPayload(disposition);
    const sourceDisposition = isPlainRecord(options.followUpArtifact.source_disposition)
        ? options.followUpArtifact.source_disposition : null;
    const receiptDisposition = isPlainRecord(receiptEvidence.receipt.review_findings_disposition_artifact)
        ? receiptEvidence.receipt.review_findings_disposition_artifact : null;
    const expectedDispositionPath = getReviewFindingsDispositionArtifactPath(receiptEvidence.reviewArtifactPath);
    const expectedSnapshotPath = getReviewFindingsDispositionArtifactSnapshotPath(expectedDispositionPath, dispositionSha256);
    const snapshotPath = resolveFollowUpArtifactPath(options.repoRoot, receiptDisposition?.snapshot_path);
    const outputContract = isPlainRecord(receiptEvidence.receipt.review_output_contract)
        ? receiptEvidence.receipt.review_output_contract : null;
    if (normalizePath(receiptDisposition?.artifact_path) !== normalizePath(expectedDispositionPath)
        || normalizeSha256(receiptDisposition?.artifact_sha256) !== dispositionSha256
        || normalizePath(snapshotPath) !== normalizePath(expectedSnapshotPath)
        || normalizeSha256(receiptDisposition?.snapshot_sha256) !== dispositionSha256
        || !snapshotPath || readReviewArtifactFileSha256(snapshotPath) !== dispositionSha256
        || normalizeSha256(receiptDisposition?.disposition_result_sha256) !== disposition.disposition_result_sha256
        || normalizeSha256(outputContract?.disposition_artifact_sha256) !== dispositionSha256
        || normalizeSha256(outputContract?.disposition_result_sha256) !== disposition.disposition_result_sha256
        || sha256RedactedJsonPayload(receiptEvidence.receipt.review_findings_disposition) !== disposition.disposition_result_sha256
        || normalizePath(sourceDisposition?.artifact_path) !== normalizePath(expectedDispositionPath)
        || normalizeSha256(sourceDisposition?.artifact_sha256) !== dispositionSha256
        || normalizeSha256(sourceDisposition?.disposition_result_sha256) !== disposition.disposition_result_sha256
        || disposition.summary.fix_now_count > 0 || disposition.summary.blocking_count > 0) {
        return rejected([`${options.reviewType} follow-up disposition source binding is stale or inconsistent.`]);
    }
    return {
        validationArtifact: validation.artifact, dispositionArtifact: disposition,
        dispositionArtifactSha256: dispositionSha256, diagnostics: []
    };
}

export interface RetainedReviewReference {
    receipt_sha256: string;
    cycle_id: string;
}

// This proof recovers obligations only. Current review authority always comes
// from resolveAuthenticatedReviewReceiptSnapshot against the latest compile.
export function readHistoricalGroupedObligations(options: {
    repoRoot: string; taskId: string; reviewType: string; reviewsRoot: string;
    reference: RetainedReviewReference; beforeCompileTimestamp: string; snapshotHash: string;
}) {
    const { repoRoot, taskId, reviewType, reference } = options;
    const receiptPath = path.join(options.reviewsRoot, `${taskId}-${reviewType}-receipt.json`);
    const eventsRoot = joinOrchestratorPath(repoRoot, path.join('runtime', 'task-events'));
    return withNextStepReviewEvidenceSnapshot(eventsRoot, taskId, () => {
        const events: Readonly<Record<string, unknown>>[] = [];
        const inspection = inspectTaskEventFile(path.join(eventsRoot, `${taskId}.jsonl`), taskId, {
            onIntegrityEvent: event => events.push(event)
        });
        if (inspection.violations.length || !['PASS', 'PASS_WITH_LEGACY_PREFIX'].includes(inspection.status)) return null;
        const cutoff = events.findIndex(event => event.event_type === 'COMPILE_GATE_PASSED'
            && event.outcome === 'PASS' && event.timestamp_utc === options.beforeCompileTimestamp);
        const recorded = events.slice(0, Math.max(0, cutoff)).reverse().find(event => event.event_type === 'REVIEW_RECORDED'
            && event.actor === 'gate' && event.outcome === 'PASS' && isPlainRecord(event.details)
            && event.details.receipt_sha256 === reference.receipt_sha256 && event.details.review_type === reviewType);
        const details = isPlainRecord(recorded?.details) ? recorded.details : null;
        if (!details || !recorded || !isPlainRecord(recorded.integrity)) return null;
        // A different receipt recorded before the next compile superseded this one.
        for (const later of events.slice(events.indexOf(recorded) + 1, cutoff)) {
            if (later.event_type === 'COMPILE_GATE_PASSED' && later.outcome === 'PASS') break;
            if (later.event_type === 'REVIEW_RECORDED' && isPlainRecord(later.details)
                && later.details.review_type === reviewType && later.details.receipt_sha256 !== reference.receipt_sha256) return null;
        }
        const snapshot = resolveFollowUpArtifactPath(repoRoot, details.receipt_snapshot_path);
        const receipt = snapshot ? readReviewArtifactJsonRecord(snapshot) : null;
        const boundary = latestSuccessfulCompileBefore(events, Number(recorded.integrity.task_sequence));
        if (!receipt || receipt.task_id !== taskId || receipt.review_type !== reviewType || !boundary
            || !normalizeSha256(receipt.preflight_sha256)
            || sha256JsonPayload({ schema_version: 1, preflight_sha256: receipt.preflight_sha256,
                compile_gate_timestamp: boundary.timestamp }) !== reference.cycle_id) return null;
        const compile = events.find(event => isPlainRecord(event.integrity) && event.integrity.task_sequence === boundary.taskSequence);
        const detailsAtCompile = isPlainRecord(compile?.details) ? compile.details : null;
        const mode = isPlainRecord(detailsAtCompile?.task_mode) ? detailsAtCompile.task_mode : null;
        if (detailsAtCompile?.preflight_hash_sha256 !== receipt.preflight_sha256
            || mode?.profile_policy_snapshot_hash !== options.snapshotHash) return null;
        const fields = normalizeReviewReceiptEvidenceFields(receipt);
        const match = validateHistoricalReviewRecordedTelemetryEventMatch({
            event: recorded, repoRoot, taskId, reviewType, receiptPath, receiptSha256: reference.receipt_sha256,
            reviewArtifactSha256: fields.reviewArtifactSha256, reviewContextSha256: fields.reviewContextSha256,
            reviewerExecutionMode: fields.reviewerExecutionMode, reviewerIdentity: fields.reviewerIdentity,
            reviewerProvenance: fields.reviewerProvenance as unknown as Record<string, unknown> | null,
            verifyReceiptSnapshot: true
        });
        if (!fields.reviewerProvenance || !fields.reviewArtifactSha256 || !match.matched) return null;
        if (fields.reusedExistingReview) {
            if (!validateGroupedReceiptReuse({
                ...options, events: events.slice(0, events.indexOf(recorded) + 1),
                receiptPath, receiptSha256: reference.receipt_sha256, reviewArtifactSha256: fields.reviewArtifactSha256,
                fields, boundary
            }).valid) return null;
        } else if (latestSuccessfulCompileBefore(events, fields.reviewerProvenance.task_sequence)?.taskSequence !== boundary.taskSequence) {
            return null;
        }
        if (!reviewInvocationMatchesReceiptProvenance({
            events, taskId, reviewType, reviewRecordedTaskSequence: match.taskSequence, fields
        })) return null;
        const reviewArtifactPath = path.join(options.reviewsRoot, `${taskId}-${reviewType}.md`);
        const val = isPlainRecord(receipt.review_findings_validation) ? receipt.review_findings_validation : null;
        const validationHash = normalizeSha256(val?.artifact_sha256);
        const validationPath = getReviewFindingsValidationArtifactPath(reviewArtifactPath);
        const validationSnapshot = resolveFollowUpArtifactPath(repoRoot, val?.snapshot_path);
        if (!val || !validationHash || !validationSnapshot || val.snapshot_sha256 !== validationHash
            || normalizePath(validationSnapshot) !== normalizePath(getReviewFindingsValidationArtifactSnapshotPath(
                validationPath, validationHash
            ))) return null;
        const validation = validateReviewFindingsValidationArtifactForReceipt({
            receipt, reviewArtifactPath, expectedTaskId: taskId, expectedReviewType: reviewType,
            expectedReviewArtifactSha256: fields.reviewArtifactSha256,
            expectedReviewOutputSha256: recordString(receipt, 'review_output_sha256'),
            expectedReviewContextSha256: fields.reusedExistingReview ? fields.reusedFromReviewContextSha256 : fields.reviewContextSha256,
            expectedPreflightSha256: fields.reusedExistingReview ? null : String(receipt.preflight_sha256),
            expectedReviewTreeStateSha256: fields.reusedExistingReview ? fields.reusedFromReviewTreeStateSha256 : fields.reviewTreeStateSha256,
            preferSnapshot: true, requireAccepted: true
        });
        const sources = authenticateFollowUpDisposition({
            repoRoot, parentTaskId: taskId, reviewType, followUpArtifact: {
                source_validation: val, source_disposition: receipt.review_findings_disposition_artifact
            }
        }, { receipt, reviewArtifactPath }, validation);
        if (!sources.dispositionArtifact || !sources.dispositionArtifactSha256 || !sources.validationArtifact) return null;
        const built = buildObligations({
            taskId, reviewType, disposition: sources.dispositionArtifact,
            dispositionArtifactSha256: sources.dispositionArtifactSha256, validation: sources.validationArtifact
        });
        return built.violations.length ? null : { ...sources, obligations: built.obligations, receipt };
    });
}

export function resolveRetainedGroupedObligations(options: {
    repoRoot: string; taskId: string; reviewType: string; followUpArtifactPath: string; artifact: Record<string, unknown>;
}) {
    const refs = options.artifact.retained_reviews;
    const obligations = new Map<string, ReturnType<typeof buildObligations>['obligations'][number]>();
    const references: RetainedReviewReference[] = [];
    const policy = isPlainRecord(options.artifact.materialization_policy) ? options.artifact.materialization_policy : null;
    if (policy?.mode === 'grouped_by_parent') {
        const publications = readGroupedPublications(options.repoRoot, options.taskId);
        if (!publications) return null;
        const artifactPath = normalizePath(path.relative(options.repoRoot, options.followUpArtifactPath));
        const lane = latestPublishedLanes(publications).get(artifactPath);
        if (lane && lane.review_type !== options.reviewType) return null;
        if (JSON.stringify(refs ?? []) !== JSON.stringify(lane?.retained_reviews || [])) return null;
    }
    if (refs === undefined) return { references, obligations };
    if (!Array.isArray(refs) || !refs.length || policy?.mode !== 'grouped_by_parent'
        || typeof policy.compile_gate_timestamp !== 'string' || !normalizeSha256(policy.snapshot_hash)) return null;
    for (const ref of refs) {
        if (!isPlainRecord(ref) || !normalizeSha256(ref.cycle_id) || !normalizeSha256(ref.receipt_sha256)) return null;
        const reference = { cycle_id: String(ref.cycle_id), receipt_sha256: String(ref.receipt_sha256) };
        if (references.some(previous => previous.receipt_sha256 === reference.receipt_sha256)) return null;
        const historical = readHistoricalGroupedObligations({
            ...options, reviewsRoot: path.dirname(options.followUpArtifactPath),
            reference, beforeCompileTimestamp: policy.compile_gate_timestamp, snapshotHash: String(policy.snapshot_hash)
        });
        if (!historical) return null;
        references.push(reference);
        for (const item of historical.obligations) obligations.set(item.fingerprint, item);
    }
    return { references, obligations };
}

function resolveAuthenticatedReviewFollowUpArtifactScope(options: {
    repoRoot: string;
    taskQueueEntries: ReadonlyMap<string, TaskQueueEntry>;
    taskQueueIndex: TaskQueueFollowUpFingerprintIndex;
    parentTaskId: string;
    childTaskId: string;
    reviewType: string;
    followUpArtifactPath: string;
    expectedFollowUpCount: number;
    materializationMode: ReviewFollowUpMaterializationMode;
    currentMaterializationBinding: CurrentReviewFollowUpMaterializationBinding & { authenticatedPreflight: Record<string, unknown> };
}): { files: string[]; diagnostics: string[] } {
    const modeLabel = options.materializationMode === 'grouped_by_parent' ? 'Grouped' : 'Per-finding';
    const followUpArtifact = readReviewArtifactJsonRecord(options.followUpArtifactPath);
    if (!followUpArtifact) {
        return {
            files: [],
            diagnostics: [`${modeLabel} ${options.reviewType} follow-up provenance is incomplete or unreadable.`]
        };
    }
    const materializationPolicy = isPlainRecord(followUpArtifact.materialization_policy)
        ? followUpArtifact.materialization_policy
        : null;
    const artifactMode = materializationPolicy?.mode;
    const artifactSnapshotHash = normalizeSha256(materializationPolicy?.snapshot_hash);
    const artifactCycleId = normalizeSha256(materializationPolicy?.cycle_id);
    const artifactGroupFingerprint = normalizeSha256(materializationPolicy?.group_fingerprint);
    if (
        artifactMode !== options.materializationMode
        || artifactMode !== options.currentMaterializationBinding.mode
        || artifactSnapshotHash !== options.currentMaterializationBinding.snapshotHash
        || artifactCycleId !== options.currentMaterializationBinding.cycleId
        || artifactGroupFingerprint !== options.currentMaterializationBinding.groupFingerprint
    ) {
        return {
            files: [],
            diagnostics: [
                `${modeLabel} ${options.reviewType} follow-up materialization policy does not match the current parent snapshot and cycle.`
            ]
        };
    }
    const receiptResolution = resolveAuthenticatedReviewReceiptSnapshot({
        repoRoot: options.repoRoot,
        taskId: options.parentTaskId,
        reviewType: options.reviewType,
        followUpArtifact,
        currentMaterializationBinding: options.currentMaterializationBinding
    });
    if (!receiptResolution.evidence) {
        return { files: [], diagnostics: receiptResolution.diagnostics };
    }
    const sources = resolveAuthenticatedReviewFollowUpSources({
        repoRoot: options.repoRoot, parentTaskId: options.parentTaskId, reviewType: options.reviewType,
        followUpArtifact, followUpArtifactPath: options.followUpArtifactPath,
        receiptEvidence: receiptResolution.evidence,
        currentMaterializationBinding: options.currentMaterializationBinding
    });
    if (!sources.validationArtifact || !sources.dispositionArtifact || !sources.dispositionArtifactSha256) {
        return { files: [], diagnostics: sources.diagnostics };
    }
    const sourceValidation = followUpArtifact.source_validation as Record<string, unknown>;
    const dispositionEvidence = validateReviewFindingsDispositionEvidence({
        repoRoot: options.repoRoot, receipt: receiptResolution.evidence.receipt,
        receiptPath: receiptResolution.evidence.canonicalReceiptPath,
        reviewArtifactPath: receiptResolution.evidence.reviewArtifactPath,
        expectedTaskId: options.parentTaskId, expectedReviewType: options.reviewType,
        validationArtifact: sources.validationArtifact,
        validationArtifactPath: String(sourceValidation.artifact_path),
        validationArtifactSha256: String(sourceValidation.artifact_sha256),
        policyResolution: resolveLockedReviewFindingPolicyFromReceiptDispositionEvidence(receiptResolution.evidence.receipt),
        expectedReceiptPath: receiptResolution.evidence.canonicalReceiptPath,
        expectedReceiptSha256: receiptResolution.evidence.receiptSha256,
        preferSnapshot: true,
        authenticatedPreflight: options.currentMaterializationBinding.authenticatedPreflight,
        taskQueueRows: countNextStepArrayCopy('visit:next-step-review-artifact-readers:copy:1249', [...options.taskQueueEntries.values()]).map((row) => (countNextStepWork('visit:next-step-review-artifact-readers:event:1249'), ({ taskId: row.taskId, notes: row.notes })))
    });
    if (!dispositionEvidence.valid || !dispositionEvidence.follow_up_artifact_path
        || path.resolve(dispositionEvidence.follow_up_artifact_path) !== path.resolve(options.followUpArtifactPath)) {
        return { files: [], diagnostics: dispositionEvidence.violations };
    }
    if (!publishedFollowUpArtifactMatchesCurrentTaskQueue({
        artifact: followUpArtifact,
        dispositionArtifact: sources.dispositionArtifact as unknown as Record<string, unknown>,
        dispositionArtifactSha256: sources.dispositionArtifactSha256,
        repoRoot: options.repoRoot,
        taskId: options.parentTaskId,
        reviewType: options.reviewType,
        expectedFollowUpCount: options.expectedFollowUpCount,
        materializationMode: options.materializationMode,
        followUpArtifactPath: options.followUpArtifactPath,
        expectedGroupedChildTaskId: options.materializationMode === 'grouped_by_parent' ? options.childTaskId : undefined,
        taskQueueFollowUpFingerprintIndex: options.taskQueueIndex
    })) {
        return {
            files: [],
            diagnostics: [`${modeLabel} ${options.reviewType} follow-up artifact does not match its current TASK.md binding.`]
        };
    }
    const followUpItems = Array.isArray(followUpArtifact.items)
        ? followUpArtifact.items.filter((item): item is Record<string, unknown> => (
            isPlainRecord(item)
            && item.action === 'create_follow_up'
            && item.task_id === options.childTaskId
        ))
        : [];
    if (followUpItems.length === 0) {
        return {
            files: [],
            diagnostics: [`${modeLabel} ${options.reviewType} follow-up artifact does not bind the current child task.`]
        };
    }
    const retained = resolveRetainedGroupedObligations({
        ...options, taskId: options.parentTaskId, artifact: followUpArtifact
    });
    if (!retained) return { files: [], diagnostics: ['Retained grouped review evidence is invalid.'] };
    const currentItems = followUpItems.filter(item => !retained.obligations.has(String(item.fingerprint)));
    const evidence = collectValidatedFollowUpEvidenceLocations(sources.validationArtifact, currentItems);
    for (const item of retained.obligations.values()) evidence.locations.push(...item.evidence_locations);
    if (evidence.missingItemKeys.length > 0) {
        return {
            files: [],
            diagnostics: [
                `${modeLabel} ${options.reviewType} follow-up items are absent from authenticated validation inventory: ` +
                evidence.missingItemKeys.join(', ')
            ]
        };
    }
    const diagnostics: string[] = [];
    const files: string[] = [];
    for (const location of evidence.locations) {
        const scopeFile = evidenceLocationToScopeFile(options.repoRoot, location);
        if (!scopeFile) {
            diagnostics.push(`${modeLabel} ${options.reviewType} follow-up evidence location is unsafe: ${location}`);
        } else {
            files.push(scopeFile);
        }
    }
    return { files: [...new Set(files)].sort(), diagnostics };
}

function hasNoNativeFollowUpPublicationArtifacts(repoRoot: string, parentTaskId: string): boolean {
    const reviewsRoot = joinOrchestratorPath(repoRoot, path.join('runtime', 'reviews'));
    const prefix = `${parentTaskId}-`;
    try {
        return !fs.readdirSync(reviewsRoot).some(name => name.startsWith(prefix) && (
            /^[a-z][a-z0-9_-]*-findings-follow-ups\.json$/u.test(name.slice(prefix.length))
            || name === `${prefix}grouped-publication-journal.json`
            || name === `${prefix}grouped-publication.lock`
        ));
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'ENOENT';
    }
}

function resolveAuthenticatedGroupedReviewFollowUpScopeUnlocked(
    repoRoot: string,
    taskEntry: TaskQueueEntry | null
): AuthenticatedReviewFollowUpScope {
    const taskId = String(taskEntry?.taskId || '').trim();
    const parentTaskId = taskId.replace(/-F[1-9][0-9]*$/u, '');
    if (!taskId || parentTaskId === taskId) {
        return { status: 'not_applicable', files: [], diagnostics: [] };
    }
    const taskQueueEntries = readTaskQueueEntries(repoRoot);
    const taskQueueIndex = buildTaskQueueFollowUpFingerprintIndex(taskQueueEntries, parentTaskId);
    if (!taskQueueIndex) {
        return { status: 'invalid', files: [], diagnostics: ['TASK.md follow-up index is unavailable.'] };
    }
    const laneBindings = taskQueueIndex.groupedByTask.get(taskId);
    const groupedFingerprint = taskQueueIndex.groupedFingerprintByTask.get(taskId);
    const perFindingFingerprint = taskQueueIndex.perFindingByTask.get(taskId);
    const parentLinkedArtifactPaths = extractParentFollowUpArtifactPaths(
        taskQueueEntries.get(parentTaskId)?.notes || '',
        taskId
    );
    const childClaimsReviewFollowUp = [taskEntry?.notes, taskQueueEntries.get(taskId)?.notes]
        .some(notes => /(?:^|\s)review_follow_up_/iu.test(notes || ''));
    if (
        !perFindingFingerprint
        && !groupedFingerprint
        && (!laneBindings || laneBindings.size === 0)
        && !childClaimsReviewFollowUp
        && parentLinkedArtifactPaths.length === 0
    ) {
        if (!checkGroupedPublicationRegistry(repoRoot, parentTaskId, [...taskQueueEntries.values()])) {
            const parentTimeline = joinOrchestratorPath(repoRoot, path.join('runtime', 'task-events', `${parentTaskId}.jsonl`));
            if (inspectTaskEventFile(parentTimeline, parentTaskId).status !== 'MISSING'
                || !hasNoNativeFollowUpPublicationArtifacts(repoRoot, parentTaskId)) {
                return { status: 'invalid', files: [], diagnostics: ['Grouped child registry is missing or inconsistent with its publication lineage.'] };
            }
        }
        return { status: 'not_applicable', files: [], diagnostics: [] };
    }
    if (perFindingFingerprint && (groupedFingerprint || (laneBindings && laneBindings.size > 0))) {
        return {
            status: 'invalid',
            files: [],
            diagnostics: [`Review follow-up task '${taskId}' has ambiguous grouped and per-finding provenance.`]
        };
    }

    if (perFindingFingerprint) {
        if (!checkGroupedPublicationRegistry(repoRoot, parentTaskId, [...taskQueueEntries.values()])) {
            return { status: 'invalid', files: [], diagnostics: ['Invalid grouped follow-up publication lineage.'] };
        }
        const artifactPaths = parentLinkedArtifactPaths;
        if (artifactPaths.length !== 1) {
            return {
                status: 'invalid',
                files: [],
                diagnostics: [
                    `Per-finding review follow-up task '${taskId}' must resolve exactly one parent-bound materialization artifact; ` +
                    `found ${artifactPaths.length}.`
                ]
            };
        }
        const followUpArtifactPath = resolveFollowUpArtifactPath(repoRoot, artifactPaths[0]);
        const followUpArtifact = followUpArtifactPath ? readReviewArtifactJsonRecord(followUpArtifactPath) : null;
        const materializationPolicy = isPlainRecord(followUpArtifact?.materialization_policy)
            ? followUpArtifact.materialization_policy
            : null;
        const summary = isPlainRecord(followUpArtifact?.summary) ? followUpArtifact.summary : null;
        const reviewType = recordString(followUpArtifact, 'review_type');
        const expectedFollowUpCount = typeof summary?.follow_up_obligation_count === 'number'
            && Number.isSafeInteger(summary.follow_up_obligation_count)
            && summary.follow_up_obligation_count > 0
            ? summary.follow_up_obligation_count
            : null;
        if (
            !followUpArtifactPath
            || !followUpArtifact
            || materializationPolicy?.mode !== 'per_finding'
            || !reviewType
            || expectedFollowUpCount === null
        ) {
            return {
                status: 'invalid',
                files: [],
                diagnostics: [`Per-finding review follow-up task '${taskId}' has incomplete materialization provenance.`]
            };
        }
        const currentMaterializationBinding = resolveCurrentReviewFollowUpMaterializationBinding(
            repoRoot,
            path.dirname(followUpArtifactPath),
            parentTaskId
        );
        if (!currentMaterializationBinding || currentMaterializationBinding.mode !== 'per_finding') {
            return {
                status: 'invalid',
                files: [],
                diagnostics: [
                    `Per-finding review follow-up task '${taskId}' does not match the current parent materialization mode and cycle.`
                ]
            };
        }
        const resolved = resolveAuthenticatedReviewFollowUpArtifactScope({
            repoRoot,
            taskQueueEntries,
            taskQueueIndex,
            parentTaskId,
            childTaskId: taskId,
            reviewType,
            followUpArtifactPath,
            expectedFollowUpCount,
            materializationMode: 'per_finding',
            currentMaterializationBinding
        });
        if (resolved.diagnostics.length > 0 || resolved.files.length === 0) {
            return {
                status: 'invalid',
                files: [],
                diagnostics: resolved.diagnostics.length > 0
                    ? resolved.diagnostics
                    : ['Authenticated per-finding follow-up artifact contains no usable evidence scope.']
            };
        }
        return { status: 'valid', files: resolved.files, diagnostics: [] };
    }

    if (!laneBindings || laneBindings.size === 0) {
        return {
            status: 'invalid',
            files: [],
            diagnostics: [
                `Review follow-up task '${taskId}' is missing authenticated grouped lane bindings in TASK.md.`
            ]
        };
    }

    const groupedSnapshotHash = extractGroupedReviewFollowUpSnapshotHash(taskEntry?.notes || '');
    const groupedCycleId = extractGroupedReviewFollowUpCycleId(taskEntry?.notes || '');
    const recomputedGroupFingerprint = groupedSnapshotHash && groupedCycleId
        ? sha256JsonPayload({
            schema_version: 1,
            parent_task_id: parentTaskId,
            snapshot_hash: groupedSnapshotHash,
            cycle_id: groupedCycleId,
            materialization_mode: 'grouped_by_parent'
        })
        : null;
    if (
        !groupedFingerprint
        || !groupedSnapshotHash
        || !groupedCycleId
        || groupedFingerprint !== recomputedGroupFingerprint
    ) {
        return {
            status: 'invalid',
            files: [],
            diagnostics: [`Grouped review follow-up task '${taskId}' has an invalid snapshot, cycle, or group fingerprint binding.`]
        };
    }
    const parentArtifactPaths = parentLinkedArtifactPaths;
    const resolvedParentArtifactPaths = parentArtifactPaths
        .map((artifactPath) => resolveFollowUpArtifactPath(repoRoot, artifactPath))
        .filter((artifactPath): artifactPath is string => Boolean(artifactPath))
        .map((artifactPath) => path.resolve(artifactPath))
        .sort();
    const resolvedLaneArtifactPaths = [...laneBindings.values()]
        .map((binding) => resolveFollowUpArtifactPath(repoRoot, binding.artifactPath))
        .filter((artifactPath): artifactPath is string => Boolean(artifactPath))
        .map((artifactPath) => path.resolve(artifactPath))
        .sort();
    const firstLaneArtifactPath = resolvedLaneArtifactPaths[0] || null;
    const currentGroupedMaterializationBinding = firstLaneArtifactPath
        ? resolveCurrentReviewFollowUpMaterializationBinding(
            repoRoot,
            path.dirname(firstLaneArtifactPath),
            parentTaskId
        )
        : null;
    if (
        !currentGroupedMaterializationBinding
        || currentGroupedMaterializationBinding.mode !== 'grouped_by_parent'
        || currentGroupedMaterializationBinding.snapshotHash !== groupedSnapshotHash
        || currentGroupedMaterializationBinding.cycleId !== groupedCycleId
        || currentGroupedMaterializationBinding.groupFingerprint !== groupedFingerprint
    ) {
        return {
            status: 'invalid',
            files: [],
            diagnostics: [
                `Grouped review follow-up task '${taskId}' does not match the current parent materialization snapshot and cycle.`
            ]
        };
    }
    const discoveredArtifacts = discoverGroupedFollowUpArtifactPaths({
        repoRoot,
        reviewsRoot: path.dirname(firstLaneArtifactPath as string),
        parentTaskId,
        childTaskId: taskId,
        snapshotHash: currentGroupedMaterializationBinding.snapshotHash
    });
    const expectedArtifactPaths = [...new Set([
        ...resolvedParentArtifactPaths,
        ...discoveredArtifacts.paths
    ])].sort();
    if (
        resolvedParentArtifactPaths.length !== parentArtifactPaths.length
        || resolvedLaneArtifactPaths.length !== laneBindings.size
        || discoveredArtifacts.diagnostics.length > 0
        || JSON.stringify(expectedArtifactPaths) !== JSON.stringify(resolvedLaneArtifactPaths)
    ) {
        return {
            status: 'invalid',
            files: [],
            diagnostics: [
                `Grouped review follow-up task '${taskId}' lane set does not match the complete child materialization registry.`,
                ...discoveredArtifacts.diagnostics
            ]
        };
    }

    const diagnostics: string[] = [];
    const scopeFiles: string[] = [];
    for (const [reviewType, binding] of countNextStepArrayCopy('visit:next-step-review-artifact-readers:copy:1519', [...laneBindings.entries()]).sort(([left], [right]) => (countNextStepWork('visit:next-step-review-artifact-readers:event:1519'), left.localeCompare(right)))) {
        countNextStepWork('visit:next-step-review-artifact-readers:event:1519');
        const followUpArtifactPath = resolveFollowUpArtifactPath(repoRoot, binding.artifactPath);
        if (!followUpArtifactPath) {
            diagnostics.push(`Grouped ${reviewType} follow-up artifact path is missing, unsafe, or unreadable.`);
            continue;
        }
        const currentMaterializationBinding = resolveCurrentReviewFollowUpMaterializationBinding(
            repoRoot,
            path.dirname(followUpArtifactPath),
            parentTaskId
        );
        if (
            !currentMaterializationBinding
            || currentMaterializationBinding.mode !== 'grouped_by_parent'
            || currentMaterializationBinding.snapshotHash !== groupedSnapshotHash
            || currentMaterializationBinding.cycleId !== groupedCycleId
            || currentMaterializationBinding.groupFingerprint !== groupedFingerprint
        ) {
            diagnostics.push(
                `Grouped ${reviewType} follow-up does not match the current parent materialization snapshot and cycle.`
            );
            continue;
        }
        const resolved = resolveAuthenticatedReviewFollowUpArtifactScope({
            repoRoot,
            taskQueueEntries,
            taskQueueIndex,
            parentTaskId,
            childTaskId: taskId,
            reviewType,
            followUpArtifactPath,
            expectedFollowUpCount: binding.itemCount,
            materializationMode: 'grouped_by_parent',
            currentMaterializationBinding
        });
        diagnostics.push(...resolved.diagnostics);
        scopeFiles.push(...resolved.files);
    }
    if (diagnostics.length > 0) {
        return { status: 'invalid', files: [], diagnostics };
    }
    const files = [...new Set(scopeFiles)].sort();
    if (files.length === 0) {
        return {
            status: 'invalid',
            files: [],
            diagnostics: ['Authenticated grouped follow-up artifacts contain no usable evidence scope.']
        };
    }
    return { status: 'valid', files, diagnostics: [] };
}

export function resolveAuthenticatedGroupedReviewFollowUpScope(
    repoRoot: string,
    taskEntry: TaskQueueEntry | null
): AuthenticatedReviewFollowUpScope {
    const taskId = String(taskEntry?.taskId || '').trim();
    const parentTaskId = taskId.replace(/-F[1-9][0-9]*$/u, '');
    const resolveWithinArtifactSnapshot = () => withReviewArtifactReadSnapshot(
        path.resolve(repoRoot),
        () => resolveAuthenticatedGroupedReviewFollowUpScopeUnlocked(repoRoot, taskEntry)
    );
    if (!taskId || parentTaskId === taskId) {
        return resolveWithinArtifactSnapshot();
    }
    const eventsRoot = joinOrchestratorPath(repoRoot, path.join('runtime', 'task-events'));
    return withNextStepReviewEvidenceSnapshot(eventsRoot, parentTaskId, resolveWithinArtifactSnapshot);
}

export function readReviewArtifactState(
    reviewsRoot: string,
    taskId: string,
    reviewType: string,
    preflightPath: string,
    preflightSha256: string | null,
    preflightPayload: Record<string, unknown> | null,
    repoRoot?: string,
    taskQueueFollowUpFingerprintIndex?: TaskQueueFollowUpFingerprintIndex | null,
    inspection: ValidationEvidenceInspection = 'active'
): ReviewArtifactState {
    return measureNextStepPhase('review:' + taskId + ':' + reviewType, () => {
    const contextPath = path.join(reviewsRoot, `${taskId}-${reviewType}-review-context.json`);
    const artifactPath = path.join(reviewsRoot, `${taskId}-${reviewType}.md`);
    const receiptPath = path.join(reviewsRoot, `${taskId}-${reviewType}-receipt.json`);
    const { passToken, failToken, violations } = resolveNextStepReviewVerdictAuthority(preflightPayload, reviewType);
    let contextPreflightBindingViolationIndex: number | null = null;
    const contextExists = fileExists(contextPath);
    let contextCurrent = false;
    const artifactExists = fileExists(artifactPath);
    const receiptExists = fileExists(receiptPath);
    let context: Record<string, unknown> | null = null;
    let receipt: Record<string, unknown> | null = null;
    let receiptCurrent = false;
    let receiptContractCurrent = false;
    let reviewerIdentity: string | null = null;
    let contextReviewerIdentity: string | null = null;
    let contextReviewTreeStateSha256: string | null = null;
    let receiptReviewTreeStateSha256: string | null = null;
    let reusedExistingReview = false;
    let reusedFromReceiptPath: string | null = null;
    let reusedFromReceiptSha256: string | null = null;
    let reusedFromReviewContextSha256: string | null = null;
    let reusedFromReviewContextReuseSha256: string | null = null;
    let reusedFromReviewTreeStateSha256: string | null = null;
    let reusedFromReviewScopeSha256: string | null = null;
    let reusedFromCodeScopeSha256: string | null = null;
    let receiptReviewContextSha256: string | null = null;
    let receiptReviewContextReuseSha256: string | null = null;
    let receiptReviewScopeSha256: string | null = null;
    let receiptCodeScopeSha256: string | null = null;
    let reviewerProvenance: ReviewArtifactState['reviewerProvenance'] = null;
    let verdictToken: string | null = null;
    let failed = false;
    let failureKind: ReviewArtifactState['failureKind'] = null;
    let failureReason: string | null = null;
    let reviewFindingsValidationAccepted: boolean | null = null;
    let frozenReviewFindingsValidationAccepted: boolean | null = null;
    let reviewFindingsValidationRejected = false;
    let reviewFindingsValidationArtifactPath: string | null = null;
    let reviewOutputCorrectionArtifactPath: string | null = null;
    let reviewOutputCorrectionState: string | null = null;
    let reviewOutputCorrectionPackageRecorded = false;
    let reviewOutputCorrectionLaunchState: string | null = null;
    let reviewOutputCorrectionProducerIdentity: string | null = null;
    let reviewOutputCorrectionProviderInvocationId: string | null = null;
    let reviewOutputCorrectionAttestationSource: string | null = null;
    let reviewOutputCorrectionSessionAvailability: string | null = null;
    let reviewOutputCorrectionOriginalProviderInvocationId: string | null = null;
    let reviewOutputCorrectionReviewerIdentity: string | null = null;
    let reviewOutputCorrectionHandoff: ReviewOutputCorrectionHandoffEvidence | null = null;
    let reviewFindingsDisposition: ReviewFindingsDispositionEvaluation | null = null;
    let frozenReviewFindingsDisposition: ReviewFindingsDispositionEvaluation | null = null;
    let reviewFindingsDispositionArtifactPath: string | null = null;
    let reviewFindingsDispositionArtifactSha256: string | null = null;
    let reviewFindingsFollowUpArtifactPath: string | null = null;
    let reviewFindingsFollowUpSatisfied = false;
    let previouslyBoundGroupedLane = false;
    const reviewFollowUpMaterializationMode = resolveReviewFollowUpMaterializationMode(preflightPayload);
    let domainScopeCurrent = false;
    let reviewResultRecordedAtUtc: string | null = null;
    let recordedAtUtc: string | null = null;
    let reviewOutputSourceMtimeUtc: string | null = null;
    // A present report, receipt or findings validation whose bytes the recorded result does not authenticate.
    let recordedResultUnauthenticated = false;

    if (!contextExists) {
        violations.push('review context artifact is missing');
    } else {
        context = safeReadJson(contextPath);
        if (!context) {
            violations.push('review context artifact is invalid JSON');
        } else {
            const reviewerRouting = isPlainRecord(context.reviewer_routing)
                ? context.reviewer_routing
                : null;
            const contextTreeState = isPlainRecord(context.tree_state)
                ? context.tree_state
                : null;
            contextReviewTreeStateSha256 = typeof contextTreeState?.tree_state_sha256 === 'string'
                ? contextTreeState.tree_state_sha256.trim().toLowerCase() || null
                : null;
            if (!contextReviewTreeStateSha256) {
                violations.push('review context is missing tree_state.tree_state_sha256');
            }
            const contextReviewerSessionId = typeof reviewerRouting?.reviewer_session_id === 'string'
                ? reviewerRouting.reviewer_session_id.trim()
                : '';
            contextReviewerIdentity = contextReviewerSessionId || null;
            const contextPreflightPath = typeof context.preflight_path === 'string'
                ? normalizePath(context.preflight_path)
                : '';
            const contextPreflightHash = typeof context.preflight_sha256 === 'string'
                ? context.preflight_sha256.trim().toLowerCase()
                : '';
            const expectedPreflightPath = normalizePath(preflightPath);
            const expectedPreflightHash = String(preflightSha256 || '').trim().toLowerCase();
            if (
                contextPreflightPath
                && contextPreflightHash
                && contextPreflightPath.toLowerCase() === expectedPreflightPath.toLowerCase()
                && contextPreflightHash === expectedPreflightHash
            ) {
                const preflightDiffExpectations = buildReviewContextPreflightDiffExpectations(
                    preflightPayload,
                    reviewType
                );
                const reviewExecution = isPlainRecord(context.review_execution)
                    ? context.review_execution as unknown as ReviewRemediationReviewContract
                    : null;
                const reviewExecutionValidationAuthority = reviewExecution && repoRoot
                    ? resolvePersistedRemediationReviewExecutionAuthority({
                        reviewsRoot,
                        taskId,
                        reviewType,
                        preflightSha256: expectedPreflightHash,
                        preflightPath,
                        fullReviewScope: preflightDiffExpectations.expectedChangedFiles,
                        reviewExecution,
                        reviewContextPath: contextPath,
                        receiptPath
                    })
                    : null;
                const contractViolations = getReviewContextContractViolations({
                    contextPath,
                    inspection,
                    reviewContext: context,
                    expectedTaskId: taskId,
                    expectedReviewType: reviewType,
                    expectedPreflightPath: preflightPath,
                    expectedPreflightSha256: preflightSha256,
                    requireReviewType: true,
                    requireTaskId: true,
                    requirePreflightPath: true,
                    requirePreflightSha256: true,
                    expectedPreflightPayload: preflightPayload,
                    repoRoot: repoRoot || null,
                    expectedReviewExecutionValidationAuthority: reviewExecutionValidationAuthority ?? undefined,
                    ...preflightDiffExpectations
                });
                const fullSuiteBindingViolations = repoRoot
                    ? getReviewContextFullSuiteValidationViolations({
                        repoRoot,
                        taskId,
                        reviewType,
                        preflightPath,
                        preflightSha256,
                        reviewContext: context
                    })
                    : [];
                if (contractViolations.length === 0 && fullSuiteBindingViolations.length === 0) {
                    contextCurrent = true;
                } else {
                    violations.push(...contractViolations);
                    violations.push(...fullSuiteBindingViolations);
                }
            } else {
                contextPreflightBindingViolationIndex = violations.length;
                violations.push(
                    'review context preflight binding is stale or missing ' +
                    `(context preflight_path='${contextPreflightPath || 'missing'}', preflight_sha256=${contextPreflightHash || 'missing'}; ` +
                    `expected preflight_path='${expectedPreflightPath || 'missing'}', preflight_sha256=${expectedPreflightHash || 'missing'})`
                );
            }
        }
    }

    const requiresFindingsOnlyArtifact = reviewContextRequiresFindingsOnlyArtifact(context);
    if (!artifactExists) {
        violations.push('review artifact is missing');
    } else {
        const content = readReviewArtifactTextFile(artifactPath);
        const contextSha256 = contextExists ? readReviewArtifactFileSha256(contextPath) : null;
        const contentLooksLikeJson = String(content || '').trim().startsWith('{');
        const parsedVerdictToken = requiresFindingsOnlyArtifact || contentLooksLikeJson
            ? null
            : resolveReviewFindingsArtifactVerdictToken({
                content,
                passToken: passToken || null,
                failToken: failToken || null,
                reviewType,
                expectedTaskId: taskId,
                expectedReviewContextSha256: contextSha256 || undefined,
                expectedTreeStateSha256: contextReviewTreeStateSha256 || undefined,
                coverageContract: context?.coverage_contract as ReviewCoverageContract | null | undefined,
                repoRoot: repoRoot || undefined,
                evidenceSnapshotCommit: resolveReviewCoverageEvidenceSnapshotCommit(preflightPayload)
            });
        const acceptedTokens = buildReviewVerdictTokenSet(reviewType, passToken || null, failToken || null);
        if (requiresFindingsOnlyArtifact && !contentLooksLikeJson) {
            violations.push(
                `review artifact must be verdict-free findings JSON for current '${reviewType}' review context; ` +
                'legacy PASS/FAIL verdict-token artifacts are readable history only and cannot satisfy current review evidence'
            );
        } else if (requiresFindingsOnlyArtifact && contentLooksLikeJson) {
            // Verdict for current findings-only contexts is derived only from the persisted validation artifact below.
        } else if (failToken && parsedVerdictToken === failToken) {
            verdictToken = failToken;
            failed = true;
            failureReason = detectReviewLaunchPackageFailureReason(content);
            if (failureReason) {
                failureKind = 'launch-package';
                violations.push(
                    `review artifact contains fail token '${failToken}' for reviewer launch package failure (${failureReason}); preserve the failed artifact and restart the review cycle without implementation changes`
                );
            } else {
                failureReason = detectMissingFocusedValidationEvidenceFailureReason(content);
                if (failureReason) {
                    failureKind = 'missing-focused-validation-evidence';
                    violations.push(
                        `review artifact contains fail token '${failToken}' for missing focused validation evidence (${failureReason}); preserve the failed artifact and use current task-owned focused validation evidence without fake implementation changes`
                    );
                } else {
                    failureReason = detectMissingValidationEvidenceFailureReason(content);
                }
                if (failureReason && !failureKind) {
                    failureKind = 'missing-validation-evidence';
                    violations.push(
                        `review artifact contains fail token '${failToken}' for missing attached validation evidence (${failureReason}); preserve the failed artifact and refresh review evidence without fake implementation changes`
                    );
                } else if (!failureReason) {
                    failureReason = detectStaleValidationEvidenceFailureReason(content);
                    if (failureReason) {
                        failureKind = 'stale-validation-evidence';
                        violations.push(
                            `review artifact contains fail token '${failToken}' for stale validation evidence (${failureReason}); preserve the failed artifact and refresh compile/task test evidence without fake implementation changes`
                        );
                    }
                }
            }
            if (!failureKind) {
                violations.push(
                    `review artifact contains fail token '${failToken}'; fix implementation and rerun compile plus '${reviewType}' review before launching dependent reviews`
                );
            }
        } else if (passToken && parsedVerdictToken === passToken) {
            verdictToken = passToken;
        } else {
            violations.push(
                `review artifact does not contain an accepted pass token ` +
                `(${formatReviewVerdictTokenList(acceptedTokens.passTokens)})`
            );
        }
    }

    if (!receiptExists) {
        violations.push('review receipt is missing');
    } else {
        receipt = safeReadJson(receiptPath);
        if (!receipt) {
            violations.push('review receipt is invalid JSON');
            recordedResultUnauthenticated = true;
        }
    }

    if (context && receipt && artifactExists) {
        const artifactHash = readReviewArtifactFileSha256(artifactPath);
        const contextHash = readReviewArtifactFileSha256(contextPath);
        const reviewScopeFingerprint = computeReviewRelevantScopeFingerprint(preflightPayload || {}, repoRoot || '.');
        const codeScopeFingerprint = computeReviewReuseCodeScopeFingerprint(reviewType, preflightPayload || {}, repoRoot || '.');
        const reviewerRouting = isPlainRecord(context.reviewer_routing)
            ? context.reviewer_routing
            : null;
        const contextExecutionMode = typeof reviewerRouting?.actual_execution_mode === 'string'
            ? reviewerRouting.actual_execution_mode.trim()
            : '';
        const contextReviewerSessionId = typeof reviewerRouting?.reviewer_session_id === 'string'
            ? reviewerRouting.reviewer_session_id.trim()
            : '';
        const evidenceContract = validateReviewReceiptEvidenceContract({
            taskId,
            reviewType,
            receipt,
            artifactSha256: artifactHash || null,
            contextSha256: contextHash || null,
            contextReviewTreeStateSha256,
            contextExecutionMode: contextExecutionMode || null,
            contextReviewerIdentity: contextReviewerSessionId || null,
            reviewContext: context
        });
        const evidenceFields = evidenceContract.fields;
        violations.push(...evidenceContract.violations);
        // The receipt pins the recorded report bytes; a present report with other bytes is not that result.
        if (!artifactHash || evidenceFields.reviewArtifactSha256 !== artifactHash) {
            recordedResultUnauthenticated = true;
        }
        receiptContractCurrent = contextCurrent && evidenceContract.violations.length === 0;
        reviewerIdentity = evidenceFields.reviewerIdentity;
        reusedExistingReview = evidenceFields.reusedExistingReview;
        reusedFromReceiptPath = evidenceFields.reusedFromReceiptPath;
        reusedFromReceiptSha256 = evidenceFields.reusedFromReceiptSha256;
        reusedFromReviewContextSha256 = evidenceFields.reusedFromReviewContextSha256;
        reusedFromReviewContextReuseSha256 = evidenceFields.reusedFromReviewContextReuseSha256;
        reusedFromReviewTreeStateSha256 = evidenceFields.reusedFromReviewTreeStateSha256;
        reusedFromReviewScopeSha256 = evidenceFields.reusedFromReviewScopeSha256;
        reusedFromCodeScopeSha256 = evidenceFields.reusedFromCodeScopeSha256;
        receiptReviewContextSha256 = evidenceFields.reviewContextSha256;
        receiptReviewContextReuseSha256 = evidenceFields.reviewContextReuseSha256;
        receiptReviewScopeSha256 = evidenceFields.reviewScopeSha256;
        receiptCodeScopeSha256 = evidenceFields.codeScopeSha256;
        receiptReviewTreeStateSha256 = evidenceFields.reviewTreeStateSha256;
        domainScopeCurrent = reviewReceiptDomainScopeMatchesCurrentPreflight(receipt, context, preflightPayload);
        reviewResultRecordedAtUtc = evidenceFields.reviewResultRecordedAtUtc;
        recordedAtUtc = evidenceFields.recordedAtUtc;
        reviewOutputSourceMtimeUtc = evidenceFields.reviewOutputSourceMtimeUtc;
        if (requiresFindingsOnlyArtifact) {
            const dispositionArtifact = isPlainRecord(receipt.review_findings_disposition_artifact)
                ? receipt.review_findings_disposition_artifact
                : null;
            reviewFindingsDispositionArtifactPath = typeof dispositionArtifact?.artifact_path === 'string'
                ? dispositionArtifact.artifact_path.trim() || null
                : null;
            reviewFindingsDispositionArtifactSha256 = typeof dispositionArtifact?.artifact_sha256 === 'string'
                ? dispositionArtifact.artifact_sha256.trim().toLowerCase() || null
                : null;
            if (reviewFindingsDispositionArtifactPath) {
                reviewFindingsFollowUpArtifactPath = reviewFindingsDispositionArtifactPath.replace(
                    /-findings-disposition\.json$/u,
                    '-findings-follow-ups.json'
                );
            }
            const coverageContract = isPlainRecord(context.coverage_contract)
                ? context.coverage_contract as unknown as ReviewCoverageContract
                : null;
            const currentScopeSha256 = getPreflightScopeSha256(preflightPayload);
            const currentReviewScopeSha256 = preflightPayload
                ? String(reviewScopeFingerprint.review_scope_sha256 || '').trim().toLowerCase() || null
                : null;
            const currentCodeScopeSha256 = preflightPayload && isNonTestReviewScope(reviewType)
                ? String(codeScopeFingerprint.code_scope_sha256 || '').trim().toLowerCase() || null
                : null;
            const validationArtifact = validateReviewFindingsValidationArtifactForReceipt({
                receipt,
                reviewArtifactPath: artifactPath,
                expectedTaskId: taskId,
                expectedReviewType: reviewType,
                expectedReviewOutputSha256: typeof receipt.review_output_sha256 === 'string'
                    ? receipt.review_output_sha256
                    : null,
                expectedReviewArtifactSha256: artifactHash || null,
                expectedReviewContextPath: reusedExistingReview ? null : contextPath,
                expectedReviewContextSha256: reusedExistingReview
                    ? reusedFromReviewContextSha256
                    : contextHash || null,
                expectedPreflightPath: reusedExistingReview ? null : preflightPath,
                expectedPreflightSha256: reusedExistingReview ? null : preflightSha256,
                expectedScopeSha256: reusedExistingReview
                    ? null
                    : currentScopeSha256 || normalizeReviewEvidenceSha256(receipt.scope_sha256),
                expectedReviewScopeSha256: reusedExistingReview
                    ? reusedFromReviewScopeSha256
                    : currentReviewScopeSha256 || receiptReviewScopeSha256,
                expectedCodeScopeSha256: reusedExistingReview
                    ? reusedFromCodeScopeSha256
                    : currentCodeScopeSha256 || receiptCodeScopeSha256,
                expectedReviewTreeStateSha256: reusedExistingReview
                    ? reusedFromReviewTreeStateSha256
                    : contextReviewTreeStateSha256,
                expectedCoverageContractSha256: reusedExistingReview
                    ? getReceiptOutputContractString(receipt, 'coverage_contract_sha256')
                    : String(coverageContract?.contract_sha256 || '').trim().toLowerCase() || null,
                expectedReviewContext: context,
                requireAccepted: true
            });
            reviewFindingsValidationArtifactPath = validationArtifact.reference?.artifact_path || null;
            // The receipt pins the findings validation it accepted; a missing or changed file is not that validation.
            if (validationArtifact.reference
                && validationArtifact.artifact_sha256 !== validationArtifact.reference.artifact_sha256) {
                recordedResultUnauthenticated = true;
            }
            reviewFindingsValidationAccepted = validationArtifact.accepted;
            violations.push(...validationArtifact.violations);
            receiptCurrent = receiptContractCurrent
                && validationArtifact.valid
                && validationArtifact.accepted;
            if (!validationArtifact.valid) {
                const frozenValidationArtifact = validateReviewFindingsValidationArtifactForReceipt({
                    receipt,
                    reviewArtifactPath: artifactPath,
                    expectedTaskId: taskId,
                    expectedReviewType: reviewType,
                    expectedReviewOutputSha256: typeof receipt.review_output_sha256 === 'string'
                        ? receipt.review_output_sha256
                        : null,
                    expectedReviewArtifactSha256: artifactHash || null,
                    expectedReviewContextPath: reusedExistingReview ? null : contextPath,
                    expectedReviewContextSha256: reusedExistingReview
                        ? reusedFromReviewContextSha256
                        : contextHash || null,
                    expectedPreflightPath: reusedExistingReview ? null : preflightPath,
                    expectedPreflightSha256: reusedExistingReview ? null : preflightSha256,
                    expectedScopeSha256: reusedExistingReview
                        ? null
                        : normalizeReviewEvidenceSha256(receipt.scope_sha256),
                    expectedReviewScopeSha256: reusedExistingReview
                        ? reusedFromReviewScopeSha256
                        : receiptReviewScopeSha256,
                    expectedCodeScopeSha256: reusedExistingReview
                        ? reusedFromCodeScopeSha256
                        : receiptCodeScopeSha256,
                    expectedReviewTreeStateSha256: reusedExistingReview
                        ? reusedFromReviewTreeStateSha256
                        : contextReviewTreeStateSha256,
                    expectedCoverageContractSha256: reusedExistingReview
                        ? getReceiptOutputContractString(receipt, 'coverage_contract_sha256')
                        : String(coverageContract?.contract_sha256 || '').trim().toLowerCase() || null,
                    expectedReviewContext: context,
                    requireAccepted: true
                });
                frozenReviewFindingsValidationAccepted = frozenValidationArtifact.accepted;
                if (frozenValidationArtifact.valid && frozenValidationArtifact.accepted) {
                    frozenReviewFindingsDisposition = evaluateReviewFindingsValidationArtifactDispositions(
                        frozenValidationArtifact.artifact,
                        reusedExistingReview
                            ? resolveLockedReviewFindingPolicyFromReceiptDisposition(receipt)
                            : resolveLockedReviewFindingPolicyFromPreflight(preflightPayload)
                    );
                }
            }
            if (validationArtifact.valid) {
                if (reviewFindingsValidationArtifactHasBlockingFindings(
                    validationArtifact.artifact,
                    reusedExistingReview
                        ? resolveLockedReviewFindingPolicyFromReceiptDisposition(receipt)
                        : resolveLockedReviewFindingPolicyFromPreflight(preflightPayload)
                )) {
                    const policyResolution = reusedExistingReview
                        ? resolveLockedReviewFindingPolicyFromReceiptDisposition(receipt)
                        : resolveLockedReviewFindingPolicyFromPreflight(preflightPayload);
                    reviewFindingsDisposition = evaluateReviewFindingsValidationArtifactDispositions(
                        validationArtifact.artifact,
                        policyResolution
                    );
                    verdictToken = failToken || null;
                    failed = true;
                    violations.push(
                        `review findings validation artifact contains fix_now findings or residual risks; fix implementation and rerun compile plus '${reviewType}' review before launching dependent reviews`
                    );
                } else {
                    const policyResolution = reusedExistingReview
                        ? resolveLockedReviewFindingPolicyFromReceiptDisposition(receipt)
                        : resolveLockedReviewFindingPolicyFromPreflight(preflightPayload);
                    reviewFindingsDisposition = evaluateReviewFindingsValidationArtifactDispositions(
                        validationArtifact.artifact,
                        policyResolution
                    );
                    if (repoRoot && reviewFollowUpMaterializationMode === 'grouped_by_parent'
                        && reviewFindingsDisposition.counts_by_action.create_follow_up === 0) {
                        const index = taskQueueFollowUpFingerprintIndex ?? readTaskQueueFollowUpFingerprintIndex(repoRoot, taskId);
                        previouslyBoundGroupedLane = !!index && [...index.groupedByTask.values()].some(lanes => lanes.has(reviewType));
                    }
                    if (
                        (reviewFindingsDisposition.counts_by_action.create_follow_up > 0 || previouslyBoundGroupedLane)
                        && reviewFindingsFollowUpArtifactPath
                        && reviewFindingsDispositionArtifactSha256
                        && fileExists(reviewFindingsFollowUpArtifactPath)
                    ) {
                        const followUpArtifact = safeReadJson(reviewFindingsFollowUpArtifactPath);
                        const sourceDisposition = isPlainRecord(followUpArtifact?.source_disposition)
                            ? followUpArtifact.source_disposition
                            : null;
                        const status = typeof followUpArtifact?.status === 'string'
                            ? followUpArtifact.status
                            : '';
                        const sourceDispositionSha256 = typeof sourceDisposition?.artifact_sha256 === 'string'
                            ? sourceDisposition.artifact_sha256.trim().toLowerCase()
                            : '';
                        const dispositionArtifactPayload = reviewFindingsDispositionArtifactPath
                            && reviewFindingsDispositionArtifactSha256
                            && fileExists(reviewFindingsDispositionArtifactPath)
                            && readReviewArtifactFileSha256(reviewFindingsDispositionArtifactPath) === reviewFindingsDispositionArtifactSha256
                            ? safeReadJson(reviewFindingsDispositionArtifactPath)
                            : null;
                        const groupedBinding = reviewFollowUpMaterializationMode === 'grouped_by_parent' && repoRoot
                            ? resolveCurrentReviewFollowUpMaterializationBinding(repoRoot, reviewsRoot, taskId)
                            : null;
                        const materializationPolicy = isPlainRecord(followUpArtifact?.materialization_policy)
                            ? followUpArtifact.materialization_policy : null;
                        const sourceReceipt = isPlainRecord(followUpArtifact?.source_receipt)
                            ? followUpArtifact.source_receipt : null;
                        const groupedCycleCurrent = reviewFollowUpMaterializationMode !== 'grouped_by_parent'
                            || Boolean(groupedBinding
                                && normalizeSha256(materializationPolicy?.group_fingerprint) === groupedBinding.groupFingerprint
                                && normalizeSha256(materializationPolicy?.snapshot_hash) === groupedBinding.snapshotHash
                                && normalizeSha256(materializationPolicy?.cycle_id) === groupedBinding.cycleId
                                && normalizeSha256(sourceReceipt?.receipt_sha256) === readReviewArtifactFileSha256(receiptPath));
                        reviewFindingsFollowUpSatisfied = (
                            ['MATERIALIZED', 'ALREADY_MATERIALIZED', 'NOT_REQUIRED'].includes(status)
                            && groupedCycleCurrent
                            && sourceDispositionSha256 === reviewFindingsDispositionArtifactSha256
                            && isPlainRecord(followUpArtifact)
                            && isPlainRecord(dispositionArtifactPayload)
                            && publishedFollowUpArtifactMatchesCurrentTaskQueue({
                                artifact: followUpArtifact,
                                dispositionArtifact: dispositionArtifactPayload,
                                dispositionArtifactSha256: reviewFindingsDispositionArtifactSha256,
                                repoRoot,
                                taskId,
                                reviewType,
                                expectedFollowUpCount: reviewFindingsDisposition.counts_by_action.create_follow_up,
                                materializationMode: reviewFollowUpMaterializationMode,
                                followUpArtifactPath: reviewFindingsFollowUpArtifactPath,
                                taskQueueFollowUpFingerprintIndex
                            })
                        );
                    }
                    verdictToken = passToken || null;
                }
            }
        } else {
            receiptCurrent = receiptContractCurrent;
        }
        reviewerProvenance = evidenceFields.reviewerProvenance
            ? {
                attestation_type: evidenceFields.reviewerProvenance.attestation_type,
                controller_event_type: evidenceFields.reviewerProvenance.controller_event_type,
                task_sequence: evidenceFields.reviewerProvenance.task_sequence,
                prev_event_sha256: evidenceFields.reviewerProvenance.prev_event_sha256 == null
                    ? null
                    : String(evidenceFields.reviewerProvenance.prev_event_sha256 || '').trim().toLowerCase() || null,
                event_sha256: normalizeReviewEvidenceSha256(evidenceFields.reviewerProvenance.event_sha256),
                task_id: 'task_id' in evidenceFields.reviewerProvenance ? evidenceFields.reviewerProvenance.task_id : undefined,
                review_type: 'review_type' in evidenceFields.reviewerProvenance ? evidenceFields.reviewerProvenance.review_type : undefined,
                reviewer_execution_mode: 'reviewer_execution_mode' in evidenceFields.reviewerProvenance ? evidenceFields.reviewerProvenance.reviewer_execution_mode : undefined,
                reviewer_identity: 'reviewer_identity' in evidenceFields.reviewerProvenance ? evidenceFields.reviewerProvenance.reviewer_identity : undefined,
                review_context_sha256: 'review_context_sha256' in evidenceFields.reviewerProvenance ? evidenceFields.reviewerProvenance.review_context_sha256 : undefined,
                review_tree_state_sha256: 'review_tree_state_sha256' in evidenceFields.reviewerProvenance ? evidenceFields.reviewerProvenance.review_tree_state_sha256 : undefined,
                routing_event_sha256: 'routing_event_sha256' in evidenceFields.reviewerProvenance ? evidenceFields.reviewerProvenance.routing_event_sha256 : undefined,
                reviewer_launch_artifact_sha256: 'reviewer_launch_artifact_sha256' in evidenceFields.reviewerProvenance ? evidenceFields.reviewerProvenance.reviewer_launch_artifact_sha256 : undefined,
                launch_prepared_at_utc: 'launch_prepared_at_utc' in evidenceFields.reviewerProvenance ? evidenceFields.reviewerProvenance.launch_prepared_at_utc : undefined,
                launched_at_utc: 'launched_at_utc' in evidenceFields.reviewerProvenance ? evidenceFields.reviewerProvenance.launched_at_utc : undefined,
                launch_completed_at_utc: 'launch_completed_at_utc' in evidenceFields.reviewerProvenance ? evidenceFields.reviewerProvenance.launch_completed_at_utc : undefined,
                invocation_attested_at_utc: 'invocation_attested_at_utc' in evidenceFields.reviewerProvenance ? evidenceFields.reviewerProvenance.invocation_attested_at_utc : undefined
            }
            : null;
    }
    if (requiresFindingsOnlyArtifact && !receiptCurrent && fileExists(getReviewFindingsValidationArtifactPath(artifactPath))) {
        const contextHash = contextExists ? readReviewArtifactFileSha256(contextPath) : null;
        const rejectedValidationArtifact = validateReviewFindingsValidationArtifact({
            artifactPath: getReviewFindingsValidationArtifactPath(artifactPath),
            expectedTaskId: taskId,
            expectedReviewType: reviewType,
            expectedReviewArtifactPath: artifactPath,
            expectedReviewContextPath: contextPath,
            expectedReviewContextSha256: contextHash || null,
            expectedPreflightPath: preflightPath,
            expectedPreflightSha256: preflightSha256,
            expectedScopeSha256: getPreflightScopeSha256(preflightPayload),
            expectedReviewTreeStateSha256: contextReviewTreeStateSha256,
            expectedCoverageContractSha256: isPlainRecord(context?.coverage_contract)
                ? String((context.coverage_contract as Record<string, unknown>).contract_sha256 || '').trim().toLowerCase() || null
                : null,
            expectedReviewContext: context,
            requireAccepted: false
        });
        if (!rejectedValidationArtifact.valid) {
            violations.push(...rejectedValidationArtifact.violations);
        } else if (!rejectedValidationArtifact.accepted && !reviewCorrectionWasSuperseded(
            path.join(path.dirname(reviewsRoot), 'task-events'),
            taskId,
            reviewType,
            getReviewOutputCorrectionArtifactPath(artifactPath)
        )) {
            reviewFindingsValidationArtifactPath = getReviewFindingsValidationArtifactPath(artifactPath);
            reviewFindingsValidationAccepted = false;
            reviewFindingsValidationRejected = true;
            verdictToken = failToken || null;
            failed = true;
            failureKind = 'review-validation-rejected';
            failureReason = rejectedValidationArtifact.artifact?.validation_result.violations.join(' ') || 'review findings validation rejected';
            const correctionPath = getReviewOutputCorrectionArtifactPath(artifactPath);
            if (fileExists(correctionPath)) {
                reviewOutputCorrectionArtifactPath = correctionPath;
                const correction = readReviewOutputCorrectionArtifact(correctionPath);
                reviewOutputCorrectionState = correction.violations.length === 0 ? correction.artifact?.state || null : null;
                reviewOutputCorrectionPackageRecorded = reviewCorrectionPackageWasRecorded(
                    path.join(path.dirname(reviewsRoot), 'task-events'),
                    taskId,
                    reviewType,
                    correctionPath
                );
                if (correction.violations.length > 0 || !correction.artifact) {
                    failureKind = 'review-correction-full-review-required';
                    failureReason = correction.violations.join(' ')
                        || 'review output correction evidence is unavailable';
                } else if (correction.artifact.state === 'FULL_REVIEW_REQUIRED') {
                    failureKind = 'review-correction-full-review-required';
                    failureReason = correction.artifact.recovery.reason;
                } else if (correction.artifact.state === 'REVIEW_OUTPUT_CORRECTION_REQUIRED'
                    && ['wait_for_original_reviewer', 'correction_only_invocation'].includes(correction.artifact.recovery.selected_transport)
                    && !hasPendingLegacyOriginalReviewerCorrection(correction.artifact)) {
                    failureKind = 'review-correction-full-review-required';
                    failureReason = 'The original reviewer continuation cannot be bound; repeat this review in FULL.';
                } else if (correction.artifact.state === 'REVIEW_OUTPUT_CORRECTION_REQUIRED'
                    && !correction.artifact.binding.findings_semantic_fingerprint
                    && !['live_reviewer_continuation', 'api_conversation_continuation']
                        .includes(correction.artifact.recovery.selected_transport)
                    && !hasPendingLegacyOriginalReviewerCorrection(correction.artifact)) {
                    failureKind = 'review-correction-full-review-required';
                    failureReason = 'The original findings are not pinned; a fresh reviewer is required.';
                } else if (correction.artifact.state === 'REVIEW_OUTPUT_CORRECTION_REQUIRED') {
                    const handoff = correction.artifact.recovery.handoff;
                    const transportBinding = correction.artifact.transport_binding;
                    const legacyOriginalContinuation = hasPendingLegacyOriginalReviewerCorrection(correction.artifact);
                    const originalProviderInvocationId = String(
                        transportBinding?.provider_invocation_id || ''
                    ).trim() || null;
                    reviewOutputCorrectionSessionAvailability =
                        transportBinding?.session_availability || null;
                    reviewOutputCorrectionOriginalProviderInvocationId =
                        originalProviderInvocationId;
                    reviewOutputCorrectionReviewerIdentity =
                        correction.artifact.binding.reviewer_identity || null;
                    if (
                        (
                            correction.artifact.recovery.selected_transport === 'api_conversation_continuation'
                            || correction.artifact.recovery.selected_transport === 'correction_only_invocation'
                        )
                        && transportBinding?.session_availability === 'pending'
                        && !legacyOriginalContinuation
                    ) {
                        failureKind = originalProviderInvocationId
                            ? 'review-correction-transport-selection-required'
                            : 'review-correction-full-review-required';
                        if (!originalProviderInvocationId) {
                            failureReason = [
                                failureReason,
                                'Review output correction transport is not bound to an authenticated original provider invocation; ' +
                                'a controller-only invocation cannot attest provider session availability.'
                            ].filter(Boolean).join(' ');
                        }
                    }
                    const correctionInputSha256 = readReviewArtifactFileSha256(correctionPath);
                    const correctionLaunchPath = getReviewOutputCorrectionLaunchArtifactPath(artifactPath);
                    const correctionLaunch = fileExists(correctionLaunchPath)
                        ? safeReadJson(correctionLaunchPath)
                        : null;
                    if (isPlainRecord(correctionLaunch)) {
                        reviewOutputCorrectionLaunchState = String(correctionLaunch.state || '').trim() || null;
                        reviewOutputCorrectionProducerIdentity = String(
                            correctionLaunch.correction_producer_identity || ''
                        ).trim() || null;
                        reviewOutputCorrectionProviderInvocationId = String(
                            correctionLaunch.provider_invocation_id || ''
                        ).trim() || null;
                        reviewOutputCorrectionAttestationSource = String(
                            correctionLaunch.attestation_source || ''
                        ).trim() || null;
                    }
                    const reviewerInvocationEventSha256 = String(
                        correction.artifact.binding.reviewer_invocation_event_sha256 || ''
                    ).trim().toLowerCase();
                    const timelineEvents = readImmutableTaskTimelineEventLikes(
                        path.join(path.dirname(reviewsRoot), 'task-events'),
                        taskId
                    );
                    const originalInvocation = timelineEvents.find((event) => {
                        countNextStepWork('visit:next-step-review-artifact-readers:event:2552');
                        const integrity = isPlainRecord(event.integrity) ? event.integrity : null;
                        return event.event_type === 'REVIEWER_INVOCATION_ATTESTED'
                            && String(integrity?.event_sha256 || '').trim().toLowerCase()
                                === reviewerInvocationEventSha256;
                    });
                    const originalInvocationDetails = originalInvocation
                        && isPlainRecord(originalInvocation.details)
                        ? originalInvocation.details
                        : null;
                    const originalLaunchPath = String(originalInvocationDetails?.reviewer_launch_artifact_path || '').trim();
                    let resolvedOriginalLaunchPath: string | null = null;
                    try {
                        resolvedOriginalLaunchPath = originalLaunchPath && repoRoot
                            ? resolvePathInsideRepo(originalLaunchPath, repoRoot, { allowMissing: true }) : null;
                    } catch { /* A foreign launch path cannot authenticate a correction. */ }
                    if (resolvedOriginalLaunchPath && repoRoot && !isPathRealpathInsideRoot(resolvedOriginalLaunchPath, repoRoot)) {
                        resolvedOriginalLaunchPath = null;
                    }
                    const originalLaunch = resolvedOriginalLaunchPath ? safeReadJson(resolvedOriginalLaunchPath) : null;
                    const originalLaunchHash = resolvedOriginalLaunchPath ? readReviewArtifactFileSha256(resolvedOriginalLaunchPath) : null;
                    const originalOutputPath = isPlainRecord(originalLaunch)
                        ? String(originalLaunch.review_output_path || '').trim() : '';
                    const originalLaunchIntact = Boolean(originalOutputPath && originalLaunchHash
                        && originalLaunchHash === String(originalInvocationDetails?.reviewer_launch_artifact_sha256 || '').trim().toLowerCase());
                    const originalInvocationProviderInvocationId = String(
                        originalInvocationDetails?.provider_invocation_id || ''
                    ).trim();
                    const originalInvocationReviewerIdentity = String(
                        originalInvocationDetails?.reviewer_identity
                        || originalInvocationDetails?.reviewer_session_id
                        || ''
                    ).trim();
                    const originalInvocationBindingValid = Boolean(
                        originalProviderInvocationId
                        && originalInvocationProviderInvocationId === originalProviderInvocationId
                        && originalInvocationReviewerIdentity === correction.artifact.binding.reviewer_identity
                    );
                    const authenticatedOriginalProviderInvocationId = originalInvocationBindingValid
                        ? originalProviderInvocationId
                        : null;
                    reviewOutputCorrectionOriginalProviderInvocationId =
                        authenticatedOriginalProviderInvocationId;
                    const correctionProducerInvocation = correction.artifact.recovery.selected_transport
                        === 'correction_only_invocation' && !legacyOriginalContinuation
                        ? countNextStepArrayCopy('visit:next-step-review-artifact-readers:copy:2582', countNextStepArrayCopy('visit:next-step-review-artifact-readers:copy:2582', [...timelineEvents]).reverse()).find((event) => {
                            countNextStepWork('visit:next-step-review-artifact-readers:event:2582');
                            const details = isPlainRecord(event.details) ? event.details : null;
                            return event.event_type === 'REVIEWER_INVOCATION_ATTESTED'
                                && String(details?.invocation_role || '').trim() === 'review_output_correction'
                                && String(details?.correction_artifact_sha256 || '').trim().toLowerCase()
                                    === correctionInputSha256;
                        })
                        : originalInvocation;
                    const correctionProducerDetails = correctionProducerInvocation
                        && isPlainRecord(correctionProducerInvocation.details)
                        ? correctionProducerInvocation.details
                        : null;
                    const correctionProducerIntegrity = correctionProducerInvocation
                        && isPlainRecord(correctionProducerInvocation.integrity)
                        ? correctionProducerInvocation.integrity
                        : null;
                    const correctionProducerInvocationEventSha256 = String(
                        correctionProducerIntegrity?.event_sha256 || ''
                    ).trim().toLowerCase();
                    const correctionProducerIdentity = String(
                        correctionProducerDetails?.reviewer_identity
                        || correctionProducerDetails?.reviewer_session_id
                        || ''
                    ).trim();
                    const correctionProviderInvocationId = String(
                        correctionProducerDetails?.provider_invocation_id || ''
                    ).trim();
                    const correctionAttestationSource = String(
                        correctionProducerDetails?.reviewer_launch_attestation_source
                        || correctionProducerDetails?.attestation_source
                        || ''
                    ).trim();
                    if (
                        !handoff
                        || !transportBinding
                        || !correctionInputSha256
                        || !/^[0-9a-f]{64}$/u.test(reviewerInvocationEventSha256)
                        || !originalInvocation
                        || !originalInvocationBindingValid
                        || !originalLaunchIntact
                        || !correctionAttestationSource
                    ) {
                        failureKind = 'review-correction-full-review-required';
                    }
                    reviewOutputCorrectionHandoff = {
                        providerAction: legacyOriginalContinuation ? 'continue_delegated_reviewer'
                            : String(handoff?.provider_action || '').trim() || null,
                        providerResponseOutputPath: String(
                            handoff?.provider_response_output_path || ''
                        ).trim() || null,
                        launchState: reviewOutputCorrectionLaunchState,
                        targetReviewerIdentity: legacyOriginalContinuation ? correction.artifact.binding.reviewer_identity
                            : String(handoff?.target_reviewer_identity || '').trim() || null,
                        launchInputSha256: correctionInputSha256 || null,
                        reviewerInvocationEventSha256: reviewerInvocationEventSha256 || null,
                        correctionProducerInvocationEventSha256:
                            correctionProducerInvocationEventSha256 || null,
                        correctionProducerIdentity: correctionProducerIdentity || null,
                        correctionProviderInvocationId: correctionProviderInvocationId || null,
                        originalProviderInvocationId: authenticatedOriginalProviderInvocationId,
                        correctionAttestationSource: correctionAttestationSource || null,
                        correctionArtifactPath: normalizePath(correctionPath),
                        originalReviewOutputPath: originalOutputPath || null,
                        originalReviewContextPath: originalLaunchIntact && isPlainRecord(originalLaunch)
                            ? String(originalLaunch.review_context_path || '').trim() || null : null,
                        legacyTransport: legacyOriginalContinuation ? correction.artifact.recovery.selected_transport : null
                    };
                    failureReason = [
                        failureReason,
                        `Correction package: ${normalizePath(correctionPath)}.`,
                        `Selected transport: ${correction.artifact.recovery.selected_transport}.`,
                        handoff
                            ? [
                                `ReviewerCorrectionHandoff: provider_action=${legacyOriginalContinuation ? 'continue_delegated_reviewer' : handoff.provider_action};`,
                                `ReviewerCorrectionInputArtifactPath=${handoff.launch_input_artifact_path || normalizePath(correctionPath)};`,
                                `ReviewerCorrectionInputArtifactSha256=${correctionInputSha256 || 'unavailable'};`,
                                `ReviewerInvocationEventSha256=${reviewerInvocationEventSha256 || 'unavailable'};`,
                                `CorrectionProducerInvocationEventSha256=${correctionProducerInvocationEventSha256 || 'unavailable'};`,
                                `CorrectionLaunchState=${reviewOutputCorrectionLaunchState || 'prepared'};`,
                                `CorrectionProducerIdentity=${correctionProducerIdentity || 'unavailable'};`,
                                `CorrectionProviderInvocationId=${correctionProviderInvocationId || 'unavailable'};`,
                                `CorrectionAttestationSource=${correctionAttestationSource || 'unavailable'};`,
                                `CorrectionSessionAvailability=${transportBinding?.session_availability || 'unavailable'};`,
                                `OriginalProviderInvocationId=${authenticatedOriginalProviderInvocationId || 'unavailable'};`,
                                `ProviderCapabilitiesSha256=${transportBinding?.provider_capabilities_sha256 || 'unavailable'};`,
                                `target_reviewer_identity=${legacyOriginalContinuation ? correction.artifact.binding.reviewer_identity : handoff.target_reviewer_identity || 'new_correction_only_reviewer'};`,
                                `fork_context=${!legacyOriginalContinuation && handoff.fork_context === false ? 'false' : 'preserve_current_conversation'}.`,
                                legacyOriginalContinuation
                                    ? 'Ask the original reviewer to correct its report and return the corrected JSON.'
                                    : handoff.instruction
                            ].join(' ')
                            : 'ReviewerCorrectionHandoff is missing; correction recovery cannot be executed safely.'
                    ].filter(Boolean).join(' ');
                }
            } else {
                failureKind = 'review-correction-full-review-required';
                failureReason = [
                    failureReason,
                    `Review output correction package is missing: ${normalizePath(correctionPath)}.`
                ].filter(Boolean).join(' ');
            }
            violations.push(
                `review findings validation artifact is rejected: ` +
                failureReason
            );
        }
    }

    const effectiveViolations = domainScopeCurrent
        ? violations.filter((_, index) => index !== contextPreflightBindingViolationIndex)
        : violations;

    return {
        reviewType,
        contextPath,
        artifactPath,
        receiptPath,
        contextExists,
        contextCurrent,
        artifactExists,
        receiptExists,
        recordedResultUnauthenticated,
        receiptContractCurrent,
        passToken,
        failToken,
        verdictToken,
        failed,
        failureKind,
        failureReason,
        reviewFindingsValidationAccepted,
        frozenReviewFindingsValidationAccepted,
        reviewFindingsValidationRejected,
        reviewFindingsValidationArtifactPath,
        reviewOutputCorrectionArtifactPath,
        reviewOutputCorrectionState,
        reviewOutputCorrectionPackageRecorded,
        reviewOutputCorrectionLaunchState,
        reviewOutputCorrectionProducerIdentity,
        reviewOutputCorrectionProviderInvocationId,
        reviewOutputCorrectionAttestationSource,
        reviewOutputCorrectionSessionAvailability,
        reviewOutputCorrectionOriginalProviderInvocationId,
        reviewOutputCorrectionReviewerIdentity,
        reviewOutputCorrectionHandoff,
        reviewFindingsDisposition,
        frozenReviewFindingsDisposition,
        reviewFindingsDispositionArtifactPath,
        reviewFindingsDispositionArtifactSha256,
        reviewFindingsFollowUpArtifactPath,
        reviewFindingsFollowUpSatisfied,
        previouslyBoundGroupedLane,
        reviewFollowUpMaterializationMode,
        domainScopeCurrent,
        ready: effectiveViolations.length === 0,
        violations: effectiveViolations,
        reviewerIdentity,
        contextReviewerIdentity,
        reusedExistingReview,
        reusedFromReceiptPath,
        reusedFromReceiptSha256,
        reusedFromReviewContextSha256,
        reusedFromReviewContextReuseSha256,
        reusedFromReviewTreeStateSha256,
        reusedFromReviewScopeSha256,
        reusedFromCodeScopeSha256,
        receiptReviewContextSha256,
        receiptReviewContextReuseSha256,
        receiptReviewScopeSha256,
        receiptCodeScopeSha256,
        contextReviewTreeStateSha256,
        receiptReviewTreeStateSha256,
        reviewerProvenance,
        reviewResultRecordedAtUtc,
        recordedAtUtc,
        reviewOutputSourceMtimeUtc
    };

    });
}

export function reviewReceiptDomainScopeMatchesCurrentPreflight(
    receipt: Record<string, unknown>,
    reviewContext: Record<string, unknown> | null,
    currentPreflight: Record<string, unknown> | null
): boolean {
    if (!reviewContext || !currentPreflight) {
        return false;
    }
    const reviewType = String(receipt.review_type || '').trim().toLowerCase();
    if (reviewType !== String(reviewContext.review_type || '').trim().toLowerCase()) {
        return false;
    }
    return reviewContextLaneScopeMatchesCurrentPreflight(reviewType, reviewContext, currentPreflight);
}

export function scopedDiffExpectedForReview(options: {
    preflight: Record<string, unknown> | null;
    reviewType: string;
}): boolean {
    return buildReviewContextPreflightDiffExpectations(options.preflight, options.reviewType).expectedScopedDiff;
}

export function getScopedDiffMetadataReadiness(options: {
    metadataPath: string;
    preflight: Record<string, unknown> | null;
    preflightPath: string;
    preflightSha256: string | null;
    reviewType: string;
}): { ready: boolean; reason: string } {
    const metadataPath = options.metadataPath;
    if (!fileExists(metadataPath)) {
        return {
            ready: false,
            reason: `Scoped diff metadata is missing: ${normalizePath(metadataPath)}.`
        };
    }
    const metadata = safeReadJson(metadataPath);
    if (!isPlainRecord(metadata)) {
        return {
            ready: false,
            reason: `Scoped diff metadata is invalid JSON: ${normalizePath(metadataPath)}.`
        };
    }
    if (typeof metadata.parse_error === 'string' && metadata.parse_error.trim()) {
        return {
            ready: false,
            reason: `Scoped diff metadata contains parse_error: ${metadata.parse_error.trim()}.`
        };
    }
    const outputDiffLineCount = typeof metadata.output_diff_line_count === 'number'
        ? metadata.output_diff_line_count
        : Number(metadata.output_diff_line_count);
    if (!Number.isFinite(outputDiffLineCount) || outputDiffLineCount <= 0) {
        return {
            ready: false,
            reason: `Scoped diff metadata has no output diff lines: ${normalizePath(metadataPath)}.`
        };
    }

    // Only the scoped-diff part of the contract applies to bare metadata. A full contract derivation here counted as
    // one more review context on every scoped-diff lane step (T-503: security/refactor work budget overruns).
    const contractViolations = getScopedDiffMetadataContractViolations({
        contextPath: metadataPath,
        reviewContext: {
            scoped_diff: {
                expected: true,
                metadata_path: normalizePath(metadataPath),
                metadata
            }
        },
        expectedReviewType: options.reviewType,
        expectedPreflightPath: options.preflightPath,
        expectedPreflightSha256: options.preflightSha256,
        ...buildReviewContextPreflightDiffExpectations(options.preflight, options.reviewType),
        expectedScopedDiff: true
    });
    if (contractViolations.length > 0) {
        return {
            ready: false,
            reason: `Scoped diff metadata is stale or mismatched: ${contractViolations.join(' ')}`
        };
    }
    return { ready: true, reason: 'Scoped diff metadata is ready.' };
}

export function readReviewTrust(
    reviewsRoot: string,
    taskId: string,
    requiredReviewTypes: string[],
    scopeCategory: string | null
): ReviewTrustSummary | null {
    const entries = requiredReviewTypes.flatMap((reviewType) => {
        const receipt = safeReadJson(path.join(reviewsRoot, `${taskId}-${reviewType}-receipt.json`));
        if (!receipt) {
            return [];
        }
        return [{
            review_type: reviewType,
            trust_level: typeof receipt.trust_level === 'string' ? receipt.trust_level : null,
            reviewer_execution_mode: typeof receipt.reviewer_execution_mode === 'string'
                ? receipt.reviewer_execution_mode
                : null,
            reviewer_identity: typeof receipt.reviewer_identity === 'string'
                ? receipt.reviewer_identity
                : null,
            reviewer_fallback_reason: typeof receipt.reviewer_fallback_reason === 'string'
                ? receipt.reviewer_fallback_reason
                : null,
            reviewer_provenance: receipt.reviewer_provenance ?? null,
            reused_existing_review: receipt.reused_existing_review === true
        }];
    });
    return buildReviewTrustSummary(entries, scopeCategory, requiredReviewTypes.length);
}
