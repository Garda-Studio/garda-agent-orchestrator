import { inspectTaskEventFile } from '../../gate-runtime/task-events';
import { countNextStepWork } from '../../core/next-step-measurement';
import type { ReviewDependencyTimelineEvent } from './review-dependencies';

const reviewTimelineSources = new WeakMap<object, string>();

/** Source association is only a lookup hint; replay authority always comes from the verified native timeline. */
export function rememberReviewTimelineSource(events: object, timelinePath: string): void {
    reviewTimelineSources.set(events, timelinePath);
}

interface CompileReplay {
    firstSequence: number;
    latestSequence: number;
    timestamps: readonly string[];
}

function compileReplayKey(event: Readonly<Record<string, unknown>>, nativeEnvelope = true): string | null {
    const details = event.details && typeof event.details === 'object' && !Array.isArray(event.details)
        ? event.details as Record<string, unknown> : null;
    if (event.event_type !== 'COMPILE_GATE_PASSED'
        || ((nativeEnvelope || event.actor != null) && event.actor !== 'gate') || event.outcome !== 'PASS'
        || details?.status !== 'PASSED' || details.exit_code !== 0
        || typeof details.preflight_path !== 'string' || !details.preflight_path.trim()
        || !Array.isArray(details.command_descriptors) || !details.command_descriptors.length
        || !Array.isArray(details.compile_commands) || !details.compile_commands.length) return null;
    const hashes = ['preflight_hash_sha256', 'scope_changed_files_sha256', 'scope_sha256', 'scope_content_sha256']
        .map(key => details[key]);
    if (hashes.some(value => typeof value !== 'string' || !/^[0-9a-f]{64}$/u.test(value))) return null;
    return JSON.stringify([details.preflight_path, ...hashes, details.command_descriptors,
        details.compile_commands, details.workflow_config_path, details.commands_path]);
}

/**
 * Rebuilding task evidence for exactly the same reviewed tree/policy/commands does not start a review cycle.
 * No incomplete proof, failed compile, task entry/reset or explicit review restart can cross this boundary.
 * Called only after a changed evidence binding or a missing current routing match, never on ordinary navigation.
 */
export function readAuthenticatedCompileReplay(timelinePath: string, taskId: string): CompileReplay | null {
    let key: string | null = null;
    let passes: Array<{ sequence: number; timestamp: string }> = [];
    const inspection = inspectTaskEventFile(timelinePath, taskId, { onIntegrityEvent: event => {
        countNextStepWork('visit:compile_replay_verified_event');
        const type = String(event.event_type || '');
        if (/^(?:TASK_(?:RESET|MODE_)|PREFLIGHT_|COHERENT_CYCLE_RESTARTED|REVIEW_CYCLE_RESTARTED|COMPILE_GATE_FAILED)/u.test(type)
            || event.outcome === 'FAIL') {
            key = null;
            passes = [];
        }
        if (type !== 'COMPILE_GATE_PASSED') return;
        const nextKey = compileReplayKey(event);
        const integrity = event.integrity as Record<string, unknown> | undefined;
        const sequence = Number(integrity?.task_sequence);
        const timestamp = String(event.timestamp_utc || '').trim();
        if (!nextKey || !Number.isInteger(sequence) || sequence < 1 || !timestamp) {
            key = null;
            passes = [];
            return;
        }
        if (key !== nextKey) passes = [];
        key = nextKey;
        passes.push({ sequence, timestamp });
    } });
    return inspection.status === 'PASS' && passes.length > 1 ? {
        firstSequence: passes[0].sequence,
        latestSequence: passes[passes.length - 1].sequence,
        timestamps: passes.map(pass => pass.timestamp)
    } : null;
}

/** CLI readers use ordinal sequences; map the verified replay boundary back to that same source array. */
export function resolveReviewCompileFloorSequence(
    events: readonly ReviewDependencyTimelineEvent[], latestSequence: number | null
): number | null {
    const source = reviewTimelineSources.get(events);
    if (!source || latestSequence == null) return latestSequence;
    const compiles = events.filter(event => (countNextStepWork('visit:compile_replay_candidate'), event.event_type === 'COMPILE_GATE_PASSED'));
    if (compiles.length < 2) return latestSequence;
    const latest = compiles[compiles.length - 1];
    const previous = compiles[compiles.length - 2];
    const key = compileReplayKey(latest as unknown as Record<string, unknown>, false);
    if (!key || key !== compileReplayKey(previous as unknown as Record<string, unknown>, false)) return latestSequence;
    const taskId = String(latest.task_id || latest.details?.task_id || '').trim();
    if (!taskId) return latestSequence;
    const replay = readAuthenticatedCompileReplay(source, taskId);
    return replay && replay.latestSequence === latest.integrity?.task_sequence
        ? compiles.find(event => event.integrity?.task_sequence === replay.firstSequence)?.sequence ?? latestSequence
        : latestSequence;
}

/** Missing launch-control authority cannot be reconstructed from an unauthenticated artifact. */
export const LOST_LAUNCH_CONTROL_RECOVERY = 'Ask the operator to reset this task with task-reset and enter it again. '
    + 'Do not reconstruct missing or corrupt launch-control or lane-reservation evidence.';

/**
 * A started launch can be failed using its authenticated control evidence even if its prompt was lost. The reviewer
 * already read its inputs, so this is lost evidence of this review only: next-step closes the attempt through the
 * failed-launch recovery and names its own operator handoff only if the launch-control evidence is lost as well.
 */
export function reviewerPromptRecovery(gateName: string): string {
    if (gateName === 'complete-reviewer-launch') {
        return 'Run next-step: it closes this authenticated started attempt through record-reviewer-launch-failed and '
            + 'repeats only this review with a fresh attempt. Do not restore or reconstruct the lost reviewer input.';
    }
    if (gateName === 'prepare-reviewer-launch' || gateName === 'record-reviewer-delegation-started') {
        return 'Run build-review-context to rebuild current review inputs, then run next-step to prepare a fresh reviewer attempt.';
    }
    if (gateName === 'record-review-result' || gateName === 'record-review-receipt'
        || gateName === 'record-review-invocation' || gateName === 'required-reviews-check') {
        return 'Run next-step to recover the affected review through authenticated review-evidence-only recovery. '
            + 'Do not reconstruct lost receipt-bound evidence by hand or restart unrelated passed reviews.';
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

/**
 * These lost receipt-bound objects require fresh ordered reviews, not an unrelated upstream rebind. A present file
 * whose bytes the receipt or review context does not authenticate is lost too: it is never trusted or repaired.
 */
export function findLostReviewGateEvidence(violations: readonly string[]): string | null {
    return violations.find(violation => /^Review findings disposition (?:snapshot|artifact) '[^']+' (?:is missing|is not valid JSON|sha256 mismatch: expected [0-9a-f]{64}, found [0-9a-f]{64})\.$/u.test(violation)
        || /^Review findings disposition snapshot '[^']+' does not match the receipt-bound artifact sha256\.$/u.test(violation)
        || /^required-reviews-check (?:requires a (?:readable|hashable) reviewer prompt artifact|cannot continue because reviewer prompt artifact is stale) for /u.test(violation)) ?? null;
}
