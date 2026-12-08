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
 * the check below on every resubmission; only a fresh launch attempt of that review type can be recorded.
 */
export function isCompletedLaunchOutputOlderThanPrepared(launchArtifact: Record<string, unknown> | null): boolean {
    if (!launchArtifact || String(launchArtifact.attestation_state ?? '').trim() !== 'launched'
        || typeof launchArtifact.review_output_source_mtime_ms !== 'number'
        || !Number.isFinite(launchArtifact.review_output_source_mtime_ms)) {
        return false;
    }
    const outputMtimeMs = parseUtcTimestampMs(launchArtifact.review_output_source_mtime_utc);
    const workStartedAtMs = parseUtcTimestampMs(getReviewWorkStartAnchorUtc(launchArtifact));
    return outputMtimeMs != null && workStartedAtMs != null && outputMtimeMs < workStartedAtMs;
}

export function assertReviewOutputNotOlderThanDelegation(options: {
    taskId: string;
    reviewType: string;
    preflightPath: string;
    repoRoot: string;
    reviewerExecutionMode: string;
    reviewerIdentity: string;
    reviewOutputSourcePath: string | null | undefined;
    reviewOutputSourceMtimeUtc: string | null | undefined;
    /** From getReviewWorkStartAnchorUtc. */
    workStartedAtUtc: string | null | undefined;
}): void {
    const reviewOutputSourceMtimeMs = parseUtcTimestampMs(options.reviewOutputSourceMtimeUtc);
    const workStartedAtMs = parseUtcTimestampMs(options.workStartedAtUtc);
    if (reviewOutputSourceMtimeMs == null) {
        return;
    }
    const stdinGateCommand = [
        `${buildGateCommandPrefix(options.repoRoot)} gate record-review-result`,
        '--task-id', quotePowerShellCliValue(options.taskId),
        '--review-type', quotePowerShellCliValue(options.reviewType),
        '--preflight-path', quotePowerShellCliValue(options.preflightPath),
        '--review-output-stdin',
        '--repo-root', quotePowerShellCliValue(options.repoRoot),
        '--reviewer-execution-mode', quotePowerShellCliValue(options.reviewerExecutionMode),
        '--reviewer-identity', quotePowerShellCliValue(options.reviewerIdentity)
    ].join(' ');
    const stdinCommand = options.reviewOutputSourcePath
        ? `Get-Content -Raw -LiteralPath ${quotePowerShellCliValue(options.reviewOutputSourcePath)} | ${stdinGateCommand}`
        : stdinGateCommand;
    if (workStartedAtMs == null) {
        throw new Error(
            `Review output path-mode timing is ambiguous for '${options.reviewType}': ` +
            'launch_prepared_at_utc (delegation_started_at_utc for older records) is missing or invalid, ' +
            'so path metadata cannot prove post-launch authorship. ' +
            'Receipt materialization remains blocked.\n\n' +
            'Safe recovery: rerun record-review-result by piping the same delegated reviewer output through stdin after ' +
            `delegation evidence exists. PowerShell-safe command:\n${stdinCommand}\n` +
            'Do not backdate delegation evidence or edit file mtimes to bypass this check.'
        );
    }
    if (reviewOutputSourceMtimeMs >= workStartedAtMs) {
        return;
    }
    throw new Error(
        `Review output path-mode timing is impossible for '${options.reviewType}': ` +
        `review_output_source_mtime_utc (${options.reviewOutputSourceMtimeUtc}) is earlier than ` +
        `this reviewer launch attempt's start (${options.workStartedAtUtc}). ` +
        'The output file existed before prepare-reviewer-launch prepared this attempt (for example an older report copied ' +
        'with its timestamp), so path metadata cannot prove it was written for this attempt. ' +
        'Receipt materialization remains blocked for this output.\n\n' +
        `Safe recovery: relaunch only the '${options.reviewType}' review. Run prepare-reviewer-launch again for this review type; ` +
        `next-step prints the exact command: ${buildGateCommandPrefix(options.repoRoot)} next-step ` +
        `${quotePowerShellCliValue(options.taskId)} --repo-root ${quotePowerShellCliValue(options.repoRoot)}\n` +
        'Do not backdate launch evidence or edit file mtimes to bypass this check.'
    );
}
