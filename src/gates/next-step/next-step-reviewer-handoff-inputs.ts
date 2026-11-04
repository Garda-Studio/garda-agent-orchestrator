import * as path from 'node:path';
import { LIFECYCLE_EVENT_TYPES } from '../../gate-runtime/timeline/lifecycle-event-types';
import { inspectTaskEventFile, readTaskTimelineRouteQuery } from '../../gate-runtime/timeline/task-events-integrity';
import { readTaskTimelineJsonlEntries } from '../../gate-runtime/timeline/task-events-helpers';
import { routeLatestLaneEvent } from '../../gate-runtime/timeline/task-route-query';
import { findReviewerLaunchInputRefusal } from '../review/review-prompt-artifact';
import { fileSha256 } from '../shared/helpers';
import { safeReadJson } from '../task-audit/task-audit-summary-collectors';
import { withNextStepReviewEvidenceSnapshot } from './next-step-review-timeline-evidence';

/**
 * The gate that binds a review context's reviewer handoff inputs while no launch attempt exists for the lane,
 * so a rebuilt context loses nothing. Later launch gates recover through their own attempt (see their refusals).
 */
const REVIEWER_HANDOFF_INPUT_GATE = 'prepare-reviewer-launch';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function laneOf(event: Readonly<Record<string, unknown>>): string {
    const details = isPlainRecord(event.details) ? event.details : {};
    return String(details.review_type ?? details.reviewType ?? '').trim().toLowerCase();
}

function readLatestHandoffInputRejection(
    eventsRoot: string,
    taskId: string,
    reviewType: string
): Readonly<Record<string, unknown>> | null {
    return withNextStepReviewEvidenceSnapshot(eventsRoot, taskId, () => {
        const timelinePath = path.join(eventsRoot, `${taskId}.jsonl`);
        const status = inspectTaskEventFile(timelinePath, taskId).status;
        if (status !== 'PASS' && status !== 'PASS_WITH_LEGACY_PREFIX') {
            return null;
        }
        const type = LIFECYCLE_EVENT_TYPES.REVIEWER_HANDOFF_INPUTS_REJECTED;
        const query = readTaskTimelineRouteQuery(timelinePath, taskId);
        if (query) {
            return routeLatestLaneEvent(query, type, reviewType);
        }
        const lines = readTaskTimelineJsonlEntries(timelinePath);
        for (let index = lines.length - 1; index >= 0; index--) {
            const event = lines[index].record;
            if (event && String(event.event_type || '').trim() === type && laneOf(event) === reviewType) {
                return event;
            }
        }
        return null;
    });
}

/**
 * The refusal that a launch gate already recorded for the current review context and would repeat now, or null.
 * Only an authenticated REVIEWER_HANDOFF_INPUTS_REJECTED event bound to this exact review context starts the check,
 * so an ordinary launch costs next-step no extra file reads. The decision itself is the launch gates' own check.
 */
export function findRecordedReviewerHandoffInputRefusal(options: {
    repoRoot: string;
    eventsRoot: string;
    taskId: string;
    reviewType: string;
    contextPath: string;
    gateName: string;
}): string | null {
    if (options.gateName !== REVIEWER_HANDOFF_INPUT_GATE) {
        return null;
    }
    const rejection = readLatestHandoffInputRejection(options.eventsRoot, options.taskId, options.reviewType);
    if (!rejection) {
        return null;
    }
    const details = isPlainRecord(rejection.details) ? rejection.details : {};
    const rejectedContextSha256 = String(details.review_context_sha256 || '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/u.test(rejectedContextSha256) || fileSha256(options.contextPath) !== rejectedContextSha256) {
        return null;
    }
    const reviewContext = safeReadJson(options.contextPath);
    if (!reviewContext) {
        return null;
    }
    return findReviewerLaunchInputRefusal({
        repoRoot: options.repoRoot,
        contextPath: options.contextPath,
        reviewContext,
        gateName: options.gateName
    });
}
