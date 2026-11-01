/** Missing launch-control authority cannot be reconstructed from an unauthenticated artifact. */
export const LOST_LAUNCH_CONTROL_RECOVERY = 'Ask the operator to reset this task with task-reset and enter it again. '
    + 'Do not reconstruct missing or corrupt launch-control or lane-reservation evidence.';

/** A started launch can be failed using its authenticated control evidence even if its prompt was lost. */
export function reviewerPromptRecovery(gateName: string): string {
    if (gateName === 'complete-reviewer-launch') {
        return 'Run record-reviewer-launch-failed for this authenticated started attempt, then run next-step for a fresh attempt. '
            + 'If its launch-control evidence is also lost, ' + LOST_LAUNCH_CONTROL_RECOVERY;
    }
    if (gateName === 'prepare-reviewer-launch' || gateName === 'record-reviewer-delegation-started') {
        return 'Run build-review-context to rebuild current review inputs, then run next-step to prepare a fresh reviewer attempt.';
    }
    return 'Run restart-coherent-cycle to rebuild ordered evidence and run fresh reviews. Do not restore review bindings from unauthenticated content.';
}

export function reviewArtifactReadRecovery(label: string): string {
    if (/^Reviewer launch (?:artifact|input artifact|lane reservation)$/u.test(label)) return LOST_LAUNCH_CONTROL_RECOVERY;
    if (label === 'Review context artifact') {
        return 'Run next-step to recover through fresh ordered reviews. Do not reconstruct authenticated review context by hand.';
    }
    return '';
}

/** These missing receipt-bound objects require fresh ordered reviews, not an unrelated upstream rebind. */
export function findLostReviewGateEvidence(violations: readonly string[]): string | null {
    return violations.find(violation => /^Review findings disposition (?:snapshot|artifact) '[^']+' is missing\.$/u.test(violation)
        || /^required-reviews-check requires a readable reviewer prompt artifact for /u.test(violation)) ?? null;
}
