import * as path from 'node:path';
import { readRetainedRecipeExpectedRedRejection } from '../test-first/expected-red-recipe-evidence';

import {
    fileSha256,
    normalizePath
} from '../shared/helpers';
import {
    hasTestFirstExpectedRedDeclaration,
    TEST_FIRST_EXPECTED_RED_MARKER
} from '../test-first/test-first-declaration';
import { inspectRecipeExpectedRedRoute } from '../project-validation/focused';
import { hasNonTestCoherentRecoveryChange, isExpectedRedTestScope } from '../test-first/expected-red-scope';
import { ProjectValidationAuthorityError } from '../../core/project-validation-errors';
import { currentProjectValidationAuthority, readProjectValidationAuthority } from '../project-validation/authority';
import { isPlainRecord } from '../../core/records';
import type { NextStepCloseoutTimelineSnapshot } from './next-step-doc-closeout-readiness';
import { findLatestTimelineEvent } from './next-step-timeline-readers';
import type { WorkspaceSnapshotRequest } from '../workspace/workspace-snapshot-cache';
import { buildCommand, buildGatePathCommandParts, quoteCommandValue } from './next-step-command-formatters';
import type { NextStepCommand } from './next-step';
import type { TaskQueueEntry } from './next-step-task-queue';
import { currentExpectedRedExecutionEvidence, readExpectedRedReviewObligations, ExpectedRedEvidenceError, readRetainedExpectedRedRejection, EXPECTED_RED_RECOVERY, taskRequiresExpectedRed } from '../test-first/expected-red-evidence';
import { projectExpectedRedExecutions } from '../test-first/expected-red-native-projection';
import { readValidationEventSnapshot } from '../project-validation/attempt-evidence';
import { intermediateSourcePathKey, isIntermediateSelection } from '../../core/intermediate-selected-cases';
import { buildRecordedTaskCommand, EXACT_RECORDED_COMMAND_GUIDANCE, type RecordedTaskInvocation } from './next-step-validation-routes';


export interface NextStepTestFirstExpectedFailureRoute {
    nextGate: 'test-first-expected-failure' | 'implementation';
    title: string;
    reason: string;
    commands: NextStepCommand[];
}

export interface TestFirstExpectedFailureRouteOptions {
    repoRoot: string;
    reviewsRoot: string;
    eventsRoot: string;
    taskId: string;
    taskEntry: TaskQueueEntry | null;
    preflight: Record<string, unknown> | null;
    preflightPath: string;
    preflightCommandPath: string;
    rulePackCommandPath?: string | null;
    cliPrefix: string;
    workspaceReady: boolean;
    currentChangedFiles?: readonly string[] | null;
}

/**
 * Route readmission from the signed preflight even if the live tree changed. Only the diagnosis uses the old
 * classification. Execution and RED still require a fresh preflight, authorized scope and the ordinary gate checks.
 */
export function readTestFirstAuthorityRefresh(options: {
    repoRoot: string; taskId: string; timeline: NextStepCloseoutTimelineSnapshot; timelineAuthenticated: boolean;
    preflight: Record<string, unknown>; preflightPath: string; preflightSha256: string | null;
    workspaceSnapshotRequest?: WorkspaceSnapshotRequest;
}): string | null {
    const { repoRoot, taskId, timeline, preflight, preflightPath } = options;
    const entry = findLatestTimelineEvent(timeline.events, 'TASK_MODE_ENTERED');
    const classification = findLatestTimelineEvent(timeline.events, 'PREFLIGHT_CLASSIFIED');
    const details = classification?.details;
    if (!options.timelineAuthenticated || timeline.errors.length || !entry?.integrity || !classification?.integrity
        || entry.actor !== 'gate' || entry.outcome !== 'PASS' || classification.actor !== 'gate'
        || classification.outcome !== 'INFO' || classification.sequence <= entry.sequence
        || !isPlainRecord(details) || typeof details.output_path !== 'string'
        || !options.preflightSha256 || details.output_sha256 !== options.preflightSha256
        || path.resolve(repoRoot, details.output_path) !== path.resolve(preflightPath)
        || preflight.task_id !== taskId) {
        // An unauthenticated preflight cannot authorize a refresh. Audit errors still block classification.
        readProjectValidationAuthority(repoRoot);
        return null;
    }

    try { currentProjectValidationAuthority(repoRoot, preflight); }
    catch (error) {
        if (!(error instanceof ProjectValidationAuthorityError) || error.issue !== 'readmitted') throw error;
        const implementationStarted = ['IMPLEMENTATION_STARTED', 'REVIEW_PHASE_STARTED', 'COMPILE_GATE_PASSED']
            .some(type => (findLatestTimelineEvent(timeline.events, type)?.sequence ?? -1) > entry.sequence);
        if (implementationStarted || hasNonTestCoherentRecoveryChange(preflight, repoRoot, options.workspaceSnapshotRequest))
            throw error;
        return error.message;
    }
    return null;
}

function normalizeFileList(values: readonly unknown[]): string[] {
    return [...new Set(
        values
            .map((entry) => normalizePath(String(entry || '').trim()).replace(/^\.\/?/u, ''))
            .filter(Boolean)
    )].sort();
}

function sameStringList(left: readonly string[], right: readonly string[]): boolean {
    return left.length === right.length && left.every((entry, index) => entry === right[index]);
}

type CaseRef = { source: string; case_id: string };

const recordedByGate = (event: object): boolean => (event as { actor?: unknown }).actor === 'gate';

function coversCases(invocation: RecordedTaskInvocation, cases: readonly CaseRef[]): boolean {
    return cases.every(required => invocation.cases.some(claim => claim.case_id === required.case_id
        && intermediateSourcePathKey(claim.source) === intermediateSourcePathKey(required.source)));
}

/**
 * GREEN of a retained RED is accepted only from the RED's own command identity with its selected cases. Read the exact
 * --command, --command-source and recorded --selected-case claims of every retained RED from the same authenticated
 * projection review uses. Null when that evidence cannot be read or authenticated: the caller keeps its placeholder.
 */
export function readRetainedRedInvocations(repoRoot: string, taskId: string, preflightPath: string): RecordedTaskInvocation[] | null {
    try {
        const projection = projectExpectedRedExecutions({ repoRoot, taskId, preflightPath,
            preflightSha256: fileSha256(preflightPath) }, false);
        if (!projection) return null;
        const snapshot = readValidationEventSnapshot(repoRoot, taskId);
        if (snapshot.timeline_sha256 !== projection.timelineSha256) return null;
        const invocations = new Map<number, RecordedTaskInvocation>();
        for (const obligation of projection.evidence.obligations) {
            const sequence = obligation.case_execution?.event_task_sequence;
            const event = snapshot.events.find(item => item.integrity?.task_sequence === sequence);
            const binding = event?.details?.selected_case_binding;
            const selection = isPlainRecord(binding) ? binding.before : undefined;
            const command = event?.details?.command, commandSource = event?.details?.command_source;
            if (sequence === undefined || event?.event_type !== 'TEST_FIRST_EXPECTED_FAILURE_RECORDED' || !recordedByGate(event)
                || typeof command !== 'string' || !command.trim() || typeof commandSource !== 'string' || !commandSource.trim()
                || !isIntermediateSelection(selection)) return null;
            invocations.set(sequence, { command, commandSource, cases: selection.cases });
        }
        return invocations.size ? [...invocations.values()] : null;
    } catch { return null; }
}

/**
 * The recorded invocation for selected checklist cases: the retained RED when the task is expected-red and one RED covers
 * them (its GREEN must repeat that command), otherwise the latest gate-recorded attempt of this task-mode cycle whose own
 * claims cover every case. Null when none does, or the timeline cannot be read: the placeholder route stays.
 */
export function readRecordedCaseInvocation(repoRoot: string, taskId: string, preflightPath: string,
    cases: readonly CaseRef[]): RecordedTaskInvocation | null {
    if (!cases.length) return null;
    try {
        if (taskRequiresExpectedRed(repoRoot, taskId)) {
            const red = readRetainedRedInvocations(repoRoot, taskId, preflightPath)?.find(item => coversCases(item, cases));
            if (red) return red;
        }
        const events = readValidationEventSnapshot(repoRoot, taskId).events;
        const entry = events.map(event => event.event_type).lastIndexOf('TASK_MODE_ENTERED');
        for (const event of events.slice(entry + 1).reverse()) {
            const details = event.details;
            const selection = details?.selected_case_selection;
            if (event.event_type !== 'INTERMEDIATE_COMMAND_STARTED' || !recordedByGate(event) || details?.command_source === 'typecheck'
                || typeof details?.command !== 'string' || typeof details.command_source !== 'string'
                || !isIntermediateSelection(selection)) continue;
            const invocation = { command: details.command, commandSource: details.command_source, cases: selection.cases };
            if (coversCases(invocation, cases)) return invocation;
        }
        return null;
    } catch { return null; }
}

/**
 * The ready-to-run GREEN of every retained RED: its exact command, source and selected cases, with no --expect-failure.
 * Null when the RED evidence cannot be read or authenticated, so the caller keeps its placeholder route.
 */
export function buildRetainedRedGreenCommands(repoRoot: string, taskId: string, preflightPath: string, cliPrefix: string,
    preflightCommandPath: string, label: string): NextStepCommand[] | null {
    const invocations = readRetainedRedInvocations(repoRoot, taskId, preflightPath);
    return invocations?.map(invocation => buildCommand(label,
        buildRecordedTaskCommand(cliPrefix, taskId, preflightCommandPath, invocation))) ?? null;
}

/** Reuse the same authenticated RED/GREEN projection as review; reporter text has no authority. */
function inspectNativeExpectedFailureProgress(options: TestFirstExpectedFailureRouteOptions): {
    progress: 'complete' | 'needs-green'; reason?: string;
} | null {
    try {
        const obligations = readExpectedRedReviewObligations({ ...options, preflightSha256: fileSha256(options.preflightPath) });
        return obligations.some(obligation => obligation.case_execution?.expected_failure) ? { progress: 'complete' } : null;
    } catch (error) {
        return error instanceof ExpectedRedEvidenceError && error.needsGreen
            ? { progress: 'needs-green', reason: error.message } : null;
    }
}

export function buildTestFirstExpectedFailureRoute(
    options: TestFirstExpectedFailureRouteOptions
): NextStepTestFirstExpectedFailureRoute | null {
    if (
        !options.preflight
        || !hasTestFirstExpectedRedDeclaration(options.taskEntry)
        || String(options.preflight.task_id || '').trim() !== options.taskId
        || !isExpectedRedTestScope(options.preflight, options.repoRoot, options.taskId)
        || !options.workspaceReady
    ) {
        return null;
    }
    const preflightChangedFiles = normalizeFileList(
        Array.isArray(options.preflight.changed_files) ? options.preflight.changed_files : []
    );
    const currentChangedFiles = normalizeFileList(options.currentChangedFiles || preflightChangedFiles);
    if (!sameStringList(preflightChangedFiles, currentChangedFiles)) {
        return null;
    }
    const recipeRoute = inspectRecipeExpectedRedRoute({ repoRoot: options.repoRoot, taskId: options.taskId,
        preflight: options.preflight, preflightSha256: fileSha256(options.preflightPath) });
    const genericCommands = [buildCommand('Record the declared task command expected RED',
        `${options.cliPrefix} gate run-intermediate-command --task-id ${quoteCommandValue(options.taskId)}`
        + ' --command-source targeted-test --command "<task-test-command>" --expect-failure'
        + ` --preflight-path ${quoteCommandValue(options.preflightCommandPath)} --repo-root "."`)];
    const expectedRed = currentExpectedRedExecutionEvidence(options.repoRoot, options.taskId);
    if (expectedRed) {
        return { nextGate: 'implementation',
            title: 'Implement the behavior after retaining the current failing test execution.',
            reason: 'Native evidence retains the exact source, selected cases and actual nonzero execution. Assertion semantics remain pending the ordinary independent review after implementation. Preserve these test sources, obtain complete current GREEN, and let the existing review verify both executions before task acceptance.',
            commands: [] };
    }
    const nativeProgress = inspectNativeExpectedFailureProgress(options);
    if (nativeProgress?.progress === 'complete') return null;
    if (nativeProgress?.progress === 'needs-green') {
        const green = buildRetainedRedGreenCommands(options.repoRoot, options.taskId, options.preflightPath,
            options.cliPrefix, options.preflightCommandPath, 'Record current GREEN');
        return {
            nextGate: 'test-first-expected-failure', title: 'Record current GREEN for the retained RED command.',
            reason: `${nativeProgress.reason} Retained RED is bound to unchanged task test sources. Run the same declared command and targets successfully; assertion semantics remain pending independent review.`
                + (green ? ` ${EXACT_RECORDED_COMMAND_GUIDANCE}` : ''),
            commands: green ?? genericCommands.map(command => ({ ...command, label: 'Record current GREEN',
                command: command.command.replace(' --expect-failure', '') }))
        };
    }
    if (recipeRoute && recipeRoute.recipeIds.length > 0 && !recipeRoute.violation) {
        if (!recipeRoute.expectedFailure && !recipeRoute.violation) {
            const rejection = readRetainedRecipeExpectedRedRejection(options);
            if (rejection) return { nextGate: 'test-first-expected-failure',
                title: 'Retained expected-RED recipe is stale; choose how to continue.',
                reason: `${rejection} ${EXPECTED_RED_RECOVERY}`, commands: genericCommands };
        }
        return {
            nextGate: recipeRoute.expectedFailure ? 'implementation' : 'test-first-expected-failure',
            title: recipeRoute.expectedFailure ? 'Implement the behavior after retaining the declared recipe failure.'
                : 'Record genuine expected-red evidence from the admitted recipe.',
            reason: recipeRoute.violation ?? (recipeRoute.expectedFailure
                ? 'Native evidence retains the declared targets and complete nonzero execution. The ordinary post-implementation review must verify assertion semantics alongside current GREEN.'
                : 'TASK.md declares expected red. Run the current admitted recipe; unexpected pass, interrupted execution and superseded evidence cannot advance implementation.'),
            commands: recipeRoute.expectedFailure ? [] : [buildCommand(
                'Record declared recipe expected-red failure', `${options.cliPrefix} gate run-intermediate-command`
                + ` --task-id ${quoteCommandValue(options.taskId)} --recipe-id ${quoteCommandValue(recipeRoute.nextRecipeId ?? recipeRoute.recipeIds[0])}`
                + ' --expect-failure --repo-root "."')]
        };
    }
    // Source names do not establish a runnable command or its result reporter.
    const testPaths = normalizeFileList(Array.isArray(options.preflight.changed_files) ? options.preflight.changed_files : []);
    if (testPaths.length === 0) {
        return {
            nextGate: 'test-first-expected-failure',
            title: 'A runnable changed test is required for expected-red evidence.',
            reason:
                `TASK.md declares ${TEST_FIRST_EXPECTED_RED_MARKER}, but the current test-only preflight has no concrete changed source. `
                + 'Materialize and classify the intended test; compile and task test remain fail-closed.',
            commands: [buildCommand('Classify the materialized task tests', `${options.cliPrefix} gate classify-change`
                + ` --task-id ${quoteCommandValue(options.taskId)} --changed-files "<task-test-source>"`
                + ` ${buildGatePathCommandParts({ output_path: options.preflightCommandPath,
                    rule_pack_path: options.rulePackCommandPath }).join(' ')} --repo-root "."`)]
        };
    }
    const rejection = readRetainedExpectedRedRejection({ ...options, preflightSha256: fileSha256(options.preflightPath) });
    if (rejection) return { nextGate: 'test-first-expected-failure',
        title: 'Retained expected-RED is stale; record current evidence.', reason: rejection, commands: genericCommands };
    return {
        nextGate: 'test-first-expected-failure',
        title: 'Declare the actual task test command and targets.',
        reason:
            (recipeRoute?.violation ? `Optional recipe cannot apply: ${recipeRoute.violation} ` : '')
            + `TASK.md declares ${TEST_FIRST_EXPECTED_RED_MARKER}. No command or reporter is inferred from source names or build manifests. `
            + 'Use gate run-intermediate-command with --command-source targeted-test, the actual project --command, '
            + '--expect-failure and the current --preflight-path. Bind opaque selectors with --selected-case; retained output and exact source identities reach the ordinary independent review after implementation. '
            + 'Alternatively, declare the actual project command, target association and supported result format through an admitted recipe. '
            + 'Process failure alone cannot establish assertion semantics or final acceptance; current source and retained output authentication remain required.',
        commands: genericCommands
    };
}
