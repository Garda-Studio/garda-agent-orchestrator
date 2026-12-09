import { createHash } from 'node:crypto';

import {
    redactSecretText
} from '../../../../core/redaction';
import {
    assertReviewTreeStateFresh
} from '../../../../gates/review/review-tree-state';
import {
    buildGateCommandPrefix,
    quotePowerShellCliValue
} from '../../gate-flows/task-mode/task-mode-command-format';
import { isPlainRecord } from '../../../../core/records';
import { readInvocationFileBytes } from '../../../../core/invocation-file-observation';
import { readReviewArtifactJsonSnapshot } from '../../../../gate-runtime/review/review-artifacts';

export function sha256ReviewArtifactContent(content: string): string {
    return createHash('sha256')
        .update(redactSecretText(content))
        .digest('hex');
}

export function buildSafeReviewOutputRetryInstruction(taskId: string, reviewType: string): string {
    return [
        'Safe recovery:',
        `fix the reviewer output and rerun record-review-result for '${taskId}' '${reviewType}'.`,
        'The canonical raw review-output artifact is replaced only after validation and receipt recording succeed.'
    ].join(' ');
}

export function appendSafeReviewOutputRetryInstruction(error: unknown, taskId: string, reviewType: string): Error {
    const message = error instanceof Error ? error.message : String(error);
    const instruction = buildSafeReviewOutputRetryInstruction(taskId, reviewType);
    if (message.includes(instruction)) {
        return error instanceof Error ? error : new Error(message);
    }
    return new Error(`${message}\n\n${instruction}`);
}

function getReviewContextTreeStateSha256(reviewContext: Record<string, unknown>): string | null {
    const treeState = isPlainRecord(reviewContext.tree_state)
        ? reviewContext.tree_state
        : null;
    const sha256 = String(treeState?.tree_state_sha256 ?? treeState?.treeStateSha256 ?? '').trim().toLowerCase();
    return sha256 || null;
}

export function isFailedReviewVerdictToken(verdictToken: string, expectedFailVerdict: string): boolean {
    const normalizedVerdict = verdictToken.trim().toUpperCase();
    const normalizedExpectedFail = expectedFailVerdict.trim().toUpperCase();
    return normalizedVerdict === normalizedExpectedFail || normalizedVerdict.endsWith(' REVIEW FAILED');
}

export function assertReviewTreeStateFreshOrHistoricalFailure(options: {
    repoRoot: string;
    reviewContext: Record<string, unknown>;
    contextPath: string;
    gateName: string;
    allowHistoricalFailedReviewResult: boolean;
}): string | null {
    try {
        assertReviewTreeStateFresh({
            repoRoot: options.repoRoot,
            reviewContext: options.reviewContext,
            contextPath: options.contextPath,
            gateName: options.gateName
        });
        return null;
    } catch (error: unknown) {
        if (!options.allowHistoricalFailedReviewResult) {
            throw error;
        }
        if (!getReviewContextTreeStateSha256(options.reviewContext)) {
            throw error;
        }
        const reason = error instanceof Error ? error.message : String(error);
        return reason.trim() || 'review context tree-state became stale before failed review result materialization';
    }
}

function parseUtcTimestampMs(value: unknown): number | null {
    const text = String(value || '').trim();
    if (!text) {
        return null;
    }
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed : null;
}

function getTimestampField(value: unknown, snakeKey: string, camelKey: string): string | null {
    const record = isPlainRecord(value) ? value : null;
    const text = String(record?.[snakeKey] ?? record?.[camelKey] ?? '').trim();
    return text || null;
}

/**
 * Start of the reviewer's work for output timing: the same attempt's launch preparation, which runs right before the
 * launch, so a delegation start recorded after a blocking launch returned does not matter. Older records without a
 * prepared time keep delegation start; a launch-artifact-bound record without a prepared time has no anchor.
 */
export function getReviewWorkStartAnchorUtc(value: unknown): string | null {
    const prepared = getTimestampField(value, 'launch_prepared_at_utc', 'launchPreparedAtUtc');
    if (prepared) {
        return prepared;
    }
    const launchArtifactBound = Boolean(getTimestampField(value, 'reviewer_launch_artifact_sha256', 'reviewerLaunchArtifactSha256')
        || getTimestampField(value, 'reviewer_launch_attempt_id', 'reviewerLaunchAttemptId'));
    return launchArtifactBound ? null : getTimestampField(value, 'delegation_started_at_utc', 'delegationStartedAtUtc');
}

/**
 * A completed launch whose authenticated output mtime predates the attempt's own launch preparation is refused by
 * the check below on every resubmission; only a fresh launch attempt of that review type can be recorded. The control
 * artifact counts only while its bytes are the ones REVIEWER_LAUNCH_COMPLETED recorded for this attempt, and the
 * prepared time comes from that event, so an edited artifact cannot unlock a fresh reviewer.
 */
export function isCompletedLaunchOutputOlderThanPrepared(
    launchArtifactPath: string | null | undefined,
    timelineEvents: readonly { event_type: string; details?: Record<string, unknown> | null }[]
): boolean {
    let launchArtifact: unknown = null;
    let artifactSha256: string | null = null;
    try {
        // One read: the artifact and its hash come from the same bytes, shared with the caller's own launch read.
        const snapshot = launchArtifactPath ? readReviewArtifactJsonSnapshot(launchArtifactPath) : null;
        if (snapshot?.active) {
            launchArtifact = snapshot.value;
            artifactSha256 = snapshot.valid ? snapshot.sha256 : null;
        } else if (launchArtifactPath) {
            const bytes = readInvocationFileBytes(launchArtifactPath);
            launchArtifact = JSON.parse(bytes.toString('utf8'));
            artifactSha256 = createHash('sha256').update(bytes).digest('hex');
        }
    } catch {
        return false;
    }
    if (!isPlainRecord(launchArtifact) || !artifactSha256 || String(launchArtifact.attestation_state ?? '').trim() !== 'launched'
        || typeof launchArtifact.review_output_source_mtime_ms !== 'number'
        || !Number.isFinite(launchArtifact.review_output_source_mtime_ms)) {
        return false;
    }
    const attemptId = getTimestampField(launchArtifact, 'reviewer_launch_attempt_id', 'reviewerLaunchAttemptId')?.toLowerCase();
    const completed = timelineEvents.find(event => event.event_type === 'REVIEWER_LAUNCH_COMPLETED'
        && !!attemptId
        && getTimestampField(event.details, 'reviewer_launch_attempt_id', 'reviewerLaunchAttemptId')?.toLowerCase() === attemptId
        && getTimestampField(event.details, 'reviewer_launch_artifact_sha256', 'reviewerLaunchArtifactSha256')?.toLowerCase()
            === artifactSha256.toLowerCase());
    const outputMtimeMs = parseUtcTimestampMs(launchArtifact.review_output_source_mtime_utc);
    const preparedAtMs = parseUtcTimestampMs(getTimestampField(completed?.details, 'launch_prepared_at_utc', 'launchPreparedAtUtc'));
    return outputMtimeMs != null && preparedAtMs != null && outputMtimeMs < preparedAtMs;
}

export function assertReviewOutputNotOlderThanDelegation(options: {
    taskId: string;
    reviewType: string;
    repoRoot: string;
    reviewOutputSourceMtimeUtc: string | null | undefined;
    /** From getReviewWorkStartAnchorUtc. */
    workStartedAtUtc: string | null | undefined;
}): void {
    const reviewOutputSourceMtimeMs = parseUtcTimestampMs(options.reviewOutputSourceMtimeUtc);
    const workStartedAtMs = parseUtcTimestampMs(options.workStartedAtUtc);
    if (reviewOutputSourceMtimeMs == null || (workStartedAtMs != null && reviewOutputSourceMtimeMs >= workStartedAtMs)) {
        return;
    }
    const reason = workStartedAtMs == null
        ? `Review output path-mode timing is ambiguous for '${options.reviewType}': ` +
            'launch_prepared_at_utc (delegation_started_at_utc for older records) is missing or invalid, ' +
            'so path metadata cannot prove the output was written for this reviewer launch attempt.'
        : `Review output path-mode timing is impossible for '${options.reviewType}': ` +
            `review_output_source_mtime_utc (${options.reviewOutputSourceMtimeUtc}) is earlier than ` +
            `this reviewer launch attempt's start (${options.workStartedAtUtc}). ` +
            'The output file existed before prepare-reviewer-launch prepared this attempt (for example an older report copied ' +
            'with its timestamp), so path metadata cannot prove it was written for this attempt.';
    throw new Error(
        `${reason} Receipt materialization remains blocked for this output.\n\n` +
        `Safe recovery: relaunch only the '${options.reviewType}' review. Run prepare-reviewer-launch again for this review type; ` +
        `next-step prints the exact command: ${buildGateCommandPrefix(options.repoRoot)} next-step ` +
        `${quotePowerShellCliValue(options.taskId)} --repo-root ${quotePowerShellCliValue(options.repoRoot)}\n` +
        'Do not backdate launch evidence or edit file mtimes to bypass this check.'
    );
}
