import * as path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createInvocationReadMemoKey, memoizeInvocationRead } from '../../core/invocation-read-observation';
import { joinOrchestratorPath } from '../../core/orchestrator-paths';
import { isPlainRecord } from '../../core/records';
import { inspectTaskEventFile, readTaskTimelineJsonlEntries, withTaskTimelineReadSnapshot } from '../../gate-runtime/task-events';
import { stringSha256 } from '../../gate-runtime/hash';

/** Diagnostic references are not proof that individual tests failed.
 * Current producers emit repository-relative paths; retain all legacy raw values
 * in authenticated evidence, but never relabel opaque tokens as failed tests.
 */
export function displayableFailureReferences(refs: readonly string[]): readonly string[] | null {
    return refs.length && refs.every(ref => ref.includes('/') && !ref.includes('\\')
        && !/^[\s/]|[\s/]$/u.test(ref) && !/[\u0000-\u001f\u007f|:]/u.test(ref)
        && ref.split('/').every(part => part !== '' && part !== '.' && part !== '..')) ? refs : null;
}

export function recordedFailureAttributionText(refs: readonly string[]): string {
    const paths = displayableFailureReferences(refs);
    return paths ? `Reported failure references (informational): ${paths.join(', ')}`
        : 'Tests: not attributed' + (refs.length
            ? '; Original diagnostic references are retained in the authenticated failure artifact' : '');
}

export function recordedFailureTestNames(artifact: Record<string, unknown>, refs: readonly string[]): string[] {
    if (!Array.isArray(artifact.out_of_scope_failed_tests)) return [];
    return [...new Set(artifact.out_of_scope_failed_tests.flatMap(test =>
        isPlainRecord(test) && typeof test.file === 'string' && displayableFailureReferences([test.file])
        && refs.includes(test.file) && typeof test.name === 'string' && test.name.length > 0 && test.name.length <= 512
        && !/[\u0000-\u001f\u007f]/u.test(test.name)
            ? [`${test.file}#${test.name}`] : []))];
}

/**
 * A failed task test result observed a test process. A run that never spawned (a pre-run refusal, or a runner that
 * could not be resolved or started) carries an explicit authenticated `command_executed: false`. Refusals recorded by
 * older builds keep their authenticated pre-spawn shape: no exit code, no timeout and no retained output. Every other
 * failure, including an ambiguous historical one, counts as executed.
 */
export function fullSuiteFailureExecuted(details: unknown): boolean {
    if (!isPlainRecord(details) || details.command_executed === false) return false;
    return details.command_executed !== undefined || details.exit_code !== null || details.timed_out === true
        || (details.output_artifact_path !== undefined && details.output_artifact_path !== null);
}

export interface RecordedOutOfScopeFailure {
    task_id: string;
    task_mode_entry_sha256: string;
    failure_event_sha256: string;
    command: string;
    failing_tests: string[];
    attribution?: 'attributed' | 'not attributed';
    artifact_path: string;
    artifact_sha256: string;
    // Retain the original artifact even after narrow validation replaces its mutable path.
    artifact: Record<string, unknown>;
}

const RECORDED = createInvocationReadMemoKey<RecordedOutOfScopeFailure[]>('recorded-out-of-scope-failures');

export function readRecordedOutOfScopeFailures(repoRoot: string, taskId: string): RecordedOutOfScopeFailure[] {
    if (!taskId) return [];
    return memoizeInvocationRead(RECORDED, JSON.stringify([path.resolve(repoRoot), taskId]), () => {
        const eventsRoot = joinOrchestratorPath(repoRoot, 'runtime/task-events');
        const timeline = path.join(eventsRoot, `${taskId}.jsonl`);
        return withTaskTimelineReadSnapshot(eventsRoot, taskId, () => {
            const entries = readTaskTimelineJsonlEntries(timeline);
            const recorded = new Map<string, RecordedOutOfScopeFailure>();
            for (const entry of entries) {
                if (entry.record?.event_type !== 'TASK_TEST_SELECTION_RECORDED' || entry.record.outcome !== 'PASS'
                    || entry.record.actor !== 'task-selection-command') continue;
                const details = entry.record.details;
                const authority = isPlainRecord(details) ? details.task_test_selection_authority : null;
                if (!isPlainRecord(authority) || authority.task_id !== taskId
                    || authority.workspace_root !== path.resolve(repoRoot)) continue;
                const failures = authority.recorded_out_of_scope_failures;
                if (!Array.isArray(failures)) continue;
                if (inspectTaskEventFile(timeline, taskId).status !== 'PASS') throw new Error('Recorded out-of-scope failures have invalid task timeline integrity.');
                for (const value of failures) {
                    if (!isPlainRecord(value) || value.task_id !== taskId || !isPlainRecord(value.artifact)
                        || typeof value.failure_event_sha256 !== 'string' || typeof value.command !== 'string'
                        || !Array.isArray(value.failing_tests)
                        || (!value.failing_tests.length && value.attribution !== 'not attributed')
                        || (value.attribution !== undefined && value.attribution !== (value.failing_tests.length ? 'attributed' : 'not attributed'))
                        || !value.failing_tests.every(ref => typeof ref === 'string')) throw new Error('Invalid recorded out-of-scope failure.');
                    const failure = entries.find(item => stringSha256(item.rawLine.trim()) === value.failure_event_sha256);
                    const source = failure?.record?.details;
                    const optionalRefs = isPlainRecord(source) ? source.out_of_scope_failure_refs ?? value.artifact.out_of_scope_failure_refs : null;
                    const cycle = [...entries.slice(0, failure ? entries.indexOf(failure) : 0)].reverse()
                        .find(item => item.record?.event_type === 'TASK_MODE_ENTERED');
                    if (!cycle || stringSha256(cycle.rawLine.trim()) !== value.task_mode_entry_sha256
                        || failure?.record?.event_type !== 'FULL_SUITE_VALIDATION_FAILED'
                        || failure.record.actor !== 'gate' || failure.record.outcome !== 'FAIL' || !isPlainRecord(source)
                        || value.artifact.status !== 'FAILED' || !isDeepStrictEqual(source.cycle_binding, value.artifact.cycle_binding)
                        || source.command !== value.command || value.artifact.command !== value.command
                        || source.artifact_sha256 !== value.artifact_sha256 || source.artifact_path !== value.artifact_path
                        || !isDeepStrictEqual(Array.isArray(optionalRefs)
                            ? optionalRefs.filter(ref => typeof ref === 'string') : [], value.failing_tests)
                        || stringSha256(JSON.stringify(value.artifact, null, 2) + '\n') !== value.artifact_sha256) {
                        throw new Error('Recorded out-of-scope failure is not bound to its authenticated task cycle and full-suite artifact.');
                    }
                    if (source.command_executed === false) continue;
                    recorded.set(value.failure_event_sha256, value as unknown as RecordedOutOfScopeFailure);
                }
            }
            return [...recorded.values()];
        });
    }).value;
}

export const RECORDED_FAILURE_RECHECK_PASSED = 'RECORDED_FAILURE_RECHECK_PASSED';
export const RECORDED_FAILURE_RECHECK_FAILED = 'RECORDED_FAILURE_RECHECK_FAILED';

/** The one executed recheck of a recorded failing command, read from its authenticated gate event. */
export interface RecordedFailureRecheckResult {
    outcome: 'PASSED' | 'FAILED';
    event_sha256: string;
    command: string;
    artifact_path: string;
    artifact_sha256: string;
    failing_tests: string[];
}

const RECHECKS = createInvocationReadMemoKey<Map<string, RecordedFailureRecheckResult>>('recorded-failure-rechecks');

/**
 * Executed recheck results keyed by recorded failure event. A recheck that was refused or could not start
 * (NOT_EXECUTED), or whose inputs changed during the run (REJECTED), is not a result: its failure stays pending.
 */
export function readRecordedFailureRecheckResults(repoRoot: string, taskId: string): Map<string, RecordedFailureRecheckResult> {
    if (!taskId) return new Map();
    return memoizeInvocationRead(RECHECKS, JSON.stringify([path.resolve(repoRoot), taskId]), () => {
        const eventsRoot = joinOrchestratorPath(repoRoot, 'runtime/task-events');
        const timeline = path.join(eventsRoot, `${taskId}.jsonl`);
        return withTaskTimelineReadSnapshot(eventsRoot, taskId, () => {
            const results = new Map<string, RecordedFailureRecheckResult>();
            const entries = readTaskTimelineJsonlEntries(timeline).filter(entry => entry.record?.actor === 'gate'
                && [RECORDED_FAILURE_RECHECK_PASSED, RECORDED_FAILURE_RECHECK_FAILED].includes(String(entry.record.event_type)));
            if (!entries.length) return results;
            if (inspectTaskEventFile(timeline, taskId).status !== 'PASS') throw new Error('Recorded failure rechecks have invalid task timeline integrity.');
            for (const entry of entries) {
                const details = entry.record!.details;
                if (!isPlainRecord(details) || !Array.isArray(details.recorded_failure_event_sha256s)
                    || typeof details.command !== 'string' || typeof details.artifact_path !== 'string'
                    || typeof details.artifact_sha256 !== 'string') continue;
                const outcome = details.recheck_outcome;
                const passed = entry.record!.event_type === RECORDED_FAILURE_RECHECK_PASSED && entry.record!.outcome === 'PASS';
                if (!(outcome === 'PASSED' && passed) && !(outcome === 'FAILED' && !passed && entry.record!.outcome === 'FAIL')) continue;
                const refs = Array.isArray(details.out_of_scope_failure_refs)
                    ? details.out_of_scope_failure_refs.filter((ref): ref is string => typeof ref === 'string') : [];
                const result: RecordedFailureRecheckResult = { outcome: outcome as RecordedFailureRecheckResult['outcome'], event_sha256: stringSha256(entry.rawLine.trim())!,
                    command: details.command, artifact_path: details.artifact_path, artifact_sha256: details.artifact_sha256,
                    failing_tests: refs };
                // One recheck per recorded failure: the first executed result is final.
                for (const sha of details.recorded_failure_event_sha256s) {
                    if (typeof sha === 'string' && !results.has(sha)) results.set(sha, result);
                }
            }
            return results;
        });
    }).value;
}

export function recordedOutOfScopeNotice(repoRoot: string, taskId: string): string {
    const records = readRecordedOutOfScopeFailures(repoRoot, taskId);
    const rechecks = readRecordedFailureRecheckResults(repoRoot, taskId);
    const recheckOf = (record: RecordedOutOfScopeFailure) => {
        const result = rechecks.get(record.failure_event_sha256);
        return result?.command === record.command ? result : undefined;
    };
    const open = records.filter(record => recheckOf(record)?.outcome !== 'PASSED');
    const passed = records.filter(record => recheckOf(record)?.outcome === 'PASSED');
    const notices = open.length ? [`Task completed with recorded out-of-scope failures: ${[...new Set(open.flatMap(record => {
        const failingTests = recheckOf(record)?.failing_tests ?? record.failing_tests;
        return displayableFailureReferences(failingTests) ?? [`not attributed (command: ${record.command}; artifact: ${record.artifact_path})`];
    }))].join(', ')}. See the recorded failure follow-up task and its authenticated full-suite evidence.`] : [];
    if (passed.length) notices.push(`Recorded test failures that failed, then passed on recheck: ${passed.map(record =>
        `'${record.command}' (failure event ${record.failure_event_sha256}; recheck event ${recheckOf(record)!.event_sha256})`).join(', ')}. No follow-up task is needed for them.`);
    return notices.join(' ');
}
