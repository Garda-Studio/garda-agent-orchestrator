import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isPathRealpathInsideRoot } from '../../core/orchestrator-paths';
import { computeTaskCriteriaBinding, hasTaskCriteriaChanged } from '../review-context/review-context-task-criteria-binding';
import type { ReviewRemediationBaselineArtifact } from './review-remediation-baseline';

/**
 * The after-failed-review side of the one "task criteria changed" rule (every review repeats in FULL): the
 * `task_criteria_binding` recorded in the review context the failed review ran against, compared through
 * `hasTaskCriteriaChanged` with the current criteria under the intent the new preflight is classified with.
 * The context is read only when its bytes still match the hash the authenticated baseline binds.
 *
 * Returns null when that context records no binding (it was written before the field) or is no longer
 * the bound context: the caller then keeps its older comparison, so older tasks keep their DELTA. A
 * recorded binding that is altered, of an older schema, or that cannot be compared with unreadable
 * current criteria (an ambiguous or unsafe card link) counts as a change.
 */
export function resolveFailedReviewTaskCriteriaChange(options: {
    repoRoot: string;
    taskId: string;
    baseline: ReviewRemediationBaselineArtifact;
    currentTaskIntent: string;
}): boolean | null {
    const binding = options.baseline.bindings?.context;
    const contextPathText = String(binding?.review_context_path || '').trim();
    const contextSha256 = String(binding?.review_context_sha256 || '').trim().toLowerCase();
    if (!contextPathText || !/^[0-9a-f]{64}$/u.test(contextSha256)) return null;
    const contextPath = path.resolve(options.repoRoot, contextPathText);
    if (!isPathRealpathInsideRoot(contextPath, options.repoRoot, { allowMissing: false })) return null;
    let reviewContext: unknown;
    try {
        // One read: the parsed bytes are the hashed bytes.
        const bytes = fs.readFileSync(contextPath);
        if (createHash('sha256').update(bytes).digest('hex') !== contextSha256) return null;
        reviewContext = JSON.parse(bytes.toString('utf8'));
    } catch {
        return null;
    }
    if (!reviewContext || typeof reviewContext !== 'object' || Array.isArray(reviewContext)) return null;
    const recorded = (reviewContext as Record<string, unknown>).task_criteria_binding;
    if (recorded === undefined) return null;
    try {
        const current = computeTaskCriteriaBinding({
            repoRoot: options.repoRoot, taskId: options.taskId, preflight: { task_intent: options.currentTaskIntent }
        });
        return hasTaskCriteriaChanged(recorded, current);
    } catch {
        return true;
    }
}
