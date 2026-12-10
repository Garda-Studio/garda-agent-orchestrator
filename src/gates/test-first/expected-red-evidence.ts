import * as path from 'node:path';
import { readTaskQueueEntries } from '../../core/task-queue-read';
import { isPlainRecord } from '../../core/records';
import { readValidationFile } from '../../core/project-validation-identity';
import { ProjectValidationAuthorityError } from '../../core/project-validation-errors';
import { currentProjectValidationAuthority } from '../project-validation/authority';
import type { QualityValidationObligation } from '../quality-checklist/quality-checklist-validation-phases';
import { hasTestFirstExpectedRedDeclaration } from './test-first-declaration';
import { readRecipeExpectedRedObligations, readRetainedRecipeExpectedRedRejection } from './expected-red-recipe-evidence';
import { readExpectedRedVerdict, type ExpectedRedEvidenceOptions, type ExpectedRedVerdict } from './expected-red-native-projection';

export { readExpectedRedVerdict, type ExpectedRedVerdict, type ExpectedRedRun } from './expected-red-native-projection';

export function taskRequiresExpectedRed(repoRoot: string, taskId: string): boolean {
    return hasTestFirstExpectedRedDeclaration(readTaskQueueEntries(repoRoot).get(taskId));
}

export const EXPECTED_RED_RECOVERY = 'To record it, set the fix aside so the test fails, run the same command with --expect-failure, '
    + 'restore the fix and run it again without --expect-failure; or with operator approval remove the `Test-first: expected-red` '
    + 'marker from TASK.md and continue the ordinary cycle. Tests, compile, full suite and every required review remain mandatory. '
    + 'Do not use task-reset for this.';

export class ExpectedRedEvidenceError extends Error {
    constructor(message: string, readonly needsGreen = false) { super(message); }
}

/** The one wording of a verdict that is not yet complete; the navigator adds the exact commands. */
export function describeExpectedRedVerdict(verdict: Exclude<ExpectedRedVerdict, { state: 'complete' }>): string {
    if (verdict.state === 'missing') return 'Expected-RED is missing: no recorded run of the task tests failed before the fix. '
        + EXPECTED_RED_RECOVERY;
    if (verdict.state === 'stale') return `The RED test source changed after RED: ${verdict.changed.join(', ')}. `
        + `Record a fresh RED for the current test bytes with the same command and --expect-failure. ${EXPECTED_RED_RECOVERY}`;
    return 'GREEN is missing for the recorded RED: after the fix, run the same command (same --command and --command-source) '
        + 'without --expect-failure while the RED test sources keep their bytes.';
}

function rethrowCurrentAuthorityRejection(options: ExpectedRedEvidenceOptions, error: unknown): void {
    if (error instanceof ProjectValidationAuthorityError) throw error;
    let preflight: unknown;
    try {
        const relative = path.relative(options.repoRoot, path.resolve(options.repoRoot, options.preflightPath));
        const file = readValidationFile(options.repoRoot, relative.split(path.sep).join('/'));
        if (file.identity.sha256 !== options.preflightSha256) return;
        preflight = JSON.parse(file.bytes.toString('utf8'));
    }
    catch { return; } // An unreadable preflight keeps the original rejection below.
    if (!isPlainRecord(preflight) || preflight.task_id !== options.taskId) return;
    try { currentProjectValidationAuthority(options.repoRoot, preflight); }
    catch (authority) { if (authority instanceof ProjectValidationAuthorityError) throw authority; }
}

/** RED and GREEN obligations for the ordinary test review: the native verdict plus admitted recipe RED, if declared. */
export function readExpectedRedReviewObligations(options: ExpectedRedEvidenceOptions,
    currentObligations: readonly QualityValidationObligation[] = []): QualityValidationObligation[] {
    let recipe: QualityValidationObligation[];
    let verdict: ExpectedRedVerdict;
    try {
        recipe = readRecipeExpectedRedObligations(options, currentObligations);
        verdict = readExpectedRedVerdict(options);
    } catch (error) {
        // Garda's typed authority rejection keeps its type: callers route it as such, never as a missing or stale RED.
        rethrowCurrentAuthorityRejection(options, error);
        const rejection = readRetainedRecipeExpectedRedRejection(options);
        if (!rejection && /GREEN/u.test(String(error))) throw new ExpectedRedEvidenceError(String(error), true);
        throw new ExpectedRedEvidenceError(`${rejection ?? String(error)} ${EXPECTED_RED_RECOVERY}`);
    }
    if (verdict.state === 'complete') return [...verdict.obligations, ...recipe];
    if (verdict.state === 'missing' && recipe.length) return recipe;
    const error = new ExpectedRedEvidenceError(describeExpectedRedVerdict(verdict), verdict.state === 'needs-green');
    rethrowCurrentAuthorityRejection(options, error);
    throw error;
}
