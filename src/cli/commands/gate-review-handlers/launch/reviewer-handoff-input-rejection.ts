import {
    emitReviewerHandoffInputsRejectedEventAsync,
    gateHelpers,
    normalizePath
} from './review-launch-entrypoints';

/**
 * Bind the reviewer prompt and handoff artifacts of a review context before a launch attempt exists. A refusal is
 * unchanged, and it is also recorded as authenticated REVIEWER_HANDOFF_INPUTS_REJECTED telemetry, so next-step
 * routes this lane to a context rebuild instead of naming the refused gate again. Nothing else is written.
 */
export async function bindReviewerHandoffInputsOrRecordRejection<T>(options: {
    repoRoot: string;
    taskId: string;
    reviewType: string;
    contextPath: string;
    contextSha256: string;
    gateName: 'prepare-reviewer-launch';
}, bind: () => T): Promise<T> {
    try {
        return bind();
    } catch (error: unknown) {
        await emitReviewerHandoffInputsRejectedEventAsync(
            gateHelpers.joinOrchestratorPath(options.repoRoot, ''),
            options.taskId,
            options.reviewType,
            {
                gate: options.gateName,
                reviewContextPath: normalizePath(options.contextPath),
                reviewContextSha256: options.contextSha256,
                reason: error instanceof Error ? error.message : String(error)
            }
        );
        throw error;
    }
}
