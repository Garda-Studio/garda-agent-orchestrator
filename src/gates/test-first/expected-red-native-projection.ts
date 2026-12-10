import * as path from 'node:path';
import { countNextStepWork } from '../../core/next-step-measurement';
import { isPlainRecord } from '../../core/records';
import { createTaskTestScopeMatcher } from '../../core/file-role-bindings';
import { resolveReviewReuseClassificationConfig } from '../review-reuse/review-reuse';
import { contentValidationIdentity, readValidationFile, validationDigest } from '../../core/project-validation-identity';
import type { ValidationFileIdentity } from '../../core/project-validation-contract';
import { intermediateSourcePathKey, isIntermediateSelection, type SelectedCaseClaim } from '../../core/intermediate-selected-cases';
import { readValidationEventSnapshot, type ValidationEvidenceInspection } from '../project-validation/attempt-evidence';
import type { QualityValidationObligation } from '../quality-checklist/quality-checklist-validation-phases';
import type { NativeCaseExecution } from '../review/native-case-semantics';
import { MAX_RETAINED_VALIDATION_OUTPUT_BYTES } from '../../core/validation-report-evidence';

export interface ExpectedRedEvidenceOptions {
    repoRoot: string; taskId: string; preflightPath: string; preflightSha256: string | null;
    inspection?: ValidationEvidenceInspection;
}

/** One gate-recorded run of the task command: a RED (`--expect-failure`) or the GREEN that answers it. */
export interface ExpectedRedRun {
    sequence: number;
    command: string;
    commandSource: string;
    preflightSha256: string;
    cases: SelectedCaseClaim[];
    /** The RED test sources, with the bytes observed before the RED ran. */
    files: ValidationFileIdentity[];
    execution: NativeCaseExecution;
}

/**
 * The whole expected-red contract. RED: a gate-recorded `--expect-failure` run whose tests failed. GREEN: a later passing
 * run of the byte-identical command (same --command and --command-source) while the RED test sources keep their bytes.
 * A later RED that binds every test source of an earlier one replaces it. Preflight refreshes, review-cycle restarts and
 * task re-entry keep a RED; only a change of its test bytes asks for a fresh RED.
 */
export type ExpectedRedVerdict =
    | { state: 'missing' }
    | { state: 'stale'; red: ExpectedRedRun; changed: string[] }
    /** `reds` wait for GREEN; `obligations` holds the RED (and any GREEN already recorded) bindings. */
    | { state: 'needs-green'; reds: ExpectedRedRun[]; obligations: QualityValidationObligation[] }
    | { state: 'complete'; reds: ExpectedRedRun[]; obligations: QualityValidationObligation[] };

type TimelineEvent = ReturnType<typeof readValidationEventSnapshot>['events'][number] & { actor?: unknown; outcome?: unknown };
type RecordedRun = Omit<ExpectedRedRun, 'files'> & { observed: ValidationFileIdentity[] };

const text = (value: unknown): string => typeof value === 'string' ? value : '';

function readRun(event: TimelineEvent, red: boolean): RecordedRun | null {
    const details = event.details ?? {};
    const sequence = Number(event.integrity?.task_sequence);
    const binding = details.selected_case_binding;
    const selection = isPlainRecord(binding) && isIntermediateSelection(binding.before) ? binding.before : undefined;
    if (event.actor !== 'gate' || !Number.isSafeInteger(sequence) || !text(details.command).trim() || !text(details.command_source).trim()
        || (red ? !selection || details.recorded_status !== 'PENDING_REVIEW' || details.expected_failure !== true
            : event.outcome !== 'PASSED')) return null;
    const reportEvidence = details.report_evidence as NativeCaseExecution['report_evidence'];
    return { sequence, command: text(details.command), commandSource: text(details.command_source),
        preflightSha256: text(details.preflight_sha256), cases: selection?.cases ?? [], observed: selection?.sources ?? [],
        execution: { record_path: text(details.artifact_path), record_sha256: text(details.artifact_sha256),
            output_path: text(details.output_artifact_path), output_sha256: text(details.output_artifact_sha256),
            output_size_bytes: Number(details.output_artifact_size_bytes),
            output_encoding: details.output_encoding === 'base64-streams' ? 'base64-streams' : 'utf8',
            event_task_sequence: sequence,
            scope_content_sha256: text(red ? details.test_scope_sha256 : details.scope_content_sha256_before),
            ...(red ? { expected_failure: true as const, exit_code: Number(details.exit_code) } : {}),
            ...(reportEvidence ? { report_evidence: reportEvidence } : {}) } };
}

/** The retained record and output still hold the bytes the verified timeline names; a tampered run proves nothing. */
function isAuthentic(repoRoot: string, execution: NativeCaseExecution): boolean {
    const read = (file: string) => readValidationFile(repoRoot,
        path.relative(path.resolve(repoRoot), path.resolve(repoRoot, file)).replace(/\\/gu, '/'), MAX_RETAINED_VALIDATION_OUTPUT_BYTES);
    try {
        const output = read(execution.output_path);
        return read(execution.record_path).identity.sha256 === execution.record_sha256
            && output.identity.sha256 === execution.output_sha256 && output.bytes.length === execution.output_size_bytes;
    } catch { return false; }
}

function obligation(taskId: string, run: RecordedRun, live: ValidationFileIdentity, claim: SelectedCaseClaim): QualityValidationObligation {
    // Path and bytes, never inode or birthtime: a stash/pop or checkout that restores the same bytes keeps passed reviews.
    const source = contentValidationIdentity(live);
    const binding = { task_id: taskId, preflight_sha256: run.preflightSha256, source_identity: source,
        case_id: claim.case_id, case_execution: run.execution };
    return { id: validationDigest(binding), recipe_id: 'native-task-command', target_id: claim.case_id, selector: claim.selector,
        source_identity: source, snapshot_sha256: run.preflightSha256, execution: 'OBSERVED', attempt_id: run.execution.record_sha256,
        result_status: 'UNRESOLVED', result_sha256: null, case_execution: { ...run.execution } };
}

/** Navigator, review context, restart, reviewer self-check and completion decide TDD through this one function. */
export function readExpectedRedVerdict(options: ExpectedRedEvidenceOptions): ExpectedRedVerdict {
    const snapshot = readValidationEventSnapshot(options.repoRoot, options.taskId, options.inspection);
    const events = snapshot.events as TimelineEvent[];
    const preflightRelative = path.relative(path.resolve(options.repoRoot), path.resolve(snapshot.preflight_path)).replace(/\\/gu, '/');
    const parsed: unknown = JSON.parse(readValidationFile(options.repoRoot, preflightRelative).bytes.toString('utf8'));
    const preflight = isPlainRecord(parsed) ? parsed : {};
    const classification = resolveReviewReuseClassificationConfig(preflight, options.repoRoot);
    const isTaskTest = createTaskTestScopeMatcher(classification.test_trigger_regexes, classification.file_roles,
        Array.isArray(preflight.declared_test_paths) ? preflight.declared_test_paths.filter((file): file is string => typeof file === 'string') : []);
    const current = new Map<string, ValidationFileIdentity | null>();
    const live = (file: string): ValidationFileIdentity | null => {
        if (!current.has(file)) {
            try { current.set(file, readValidationFile(options.repoRoot, file).identity); }
            catch { current.set(file, null); }
        }
        return current.get(file)!;
    };
    const reds: ExpectedRedRun[] = [];
    const covered = new Set<string>();
    for (let index = events.length - 1; index >= 0; index--) {
        countNextStepWork('visit:expected_red_event');
        const run = events[index].event_type === 'TEST_FIRST_EXPECTED_FAILURE_RECORDED' ? readRun(events[index], true) : null;
        if (!run || !isAuthentic(options.repoRoot, run.execution)) continue;
        const caseSources = new Set(run.cases.map(claim => intermediateSourcePathKey(claim.source)));
        // Once a later RED exists, a test file of this one that no longer exists was moved or removed (a review may ask to
        // rename a RED test): the later RED supersedes it.
        const gone = (file: string) => covered.size > 0 && !covered.has(intermediateSourcePathKey(file)) && !live(file);
        const files = run.observed.filter(source => (countNextStepWork('visit:expected_red_source'),
            caseSources.has(intermediateSourcePathKey(source.path)) || isTaskTest(source.path)) && !gone(source.path));
        // A later RED that bound every test source of this one replaces it.
        if (!files.length || files.every(source => covered.has(intermediateSourcePathKey(source.path)))) continue;
        for (const source of files) covered.add(intermediateSourcePathKey(source.path));
        reds.push({ ...run, cases: run.cases.filter(claim => !gone(claim.source)), files });
    }
    if (!reds.length) return { state: 'missing' };
    for (const red of reds) {
        // Content bytes only: a checkout or stash that restores the same bytes keeps the RED.
        const changed = red.files.filter(source => live(source.path)?.sha256 !== source.sha256).map(source => source.path);
        if (changed.length) return { state: 'stale', red, changed };
    }
    const pending: ExpectedRedRun[] = [];
    const obligations: QualityValidationObligation[] = [];
    for (const red of reds) {
        // The first GREEN answers the RED, so a passing rerun never changes the evidence the review already read; a later
        // failing run of the same command takes the GREEN back until the command passes again.
        const runs = events.map(event => (countNextStepWork('visit:expected_red_event'), event))
            .filter(event => event.event_type === 'INTERMEDIATE_COMMAND_RUN' && event.actor === 'gate'
                && Number(event.integrity?.task_sequence) > red.sequence
                && event.details?.command === red.command && event.details?.command_source === red.commandSource);
        const lastFailure = runs.reduce((last, event, index) => event.outcome === 'PASSED' ? last : index, -1);
        const green = runs.slice(lastFailure + 1).map(event => readRun(event, false))
            // A GREEN ran the RED tests: it observed every RED test source with the RED bytes. A passing run that observed
            // none of them (no --preflight-path, or a stale preflight) proves nothing about the RED.
            .find(run => run && isAuthentic(options.repoRoot, run.execution) && red.files.every(source => run.observed.some(item =>
                intermediateSourcePathKey(item.path) === intermediateSourcePathKey(source.path) && item.sha256 === source.sha256)));
        if (!green) pending.push(red);
        const claims = red.cases.length ? red.cases
            : red.files.map(source => ({ source: source.path, case_id: source.path, selector: source.path }));
        for (const claim of claims) {
            countNextStepWork('visit:expected_red_case');
            const source = live(claim.source);
            if (!source) return { state: 'stale', red, changed: [claim.source] };
            obligations.push(obligation(options.taskId, { ...red, observed: red.files }, source, claim));
            if (green) obligations.push(obligation(options.taskId, green, source, claim));
        }
    }
    if (readValidationEventSnapshot(options.repoRoot, options.taskId, options.inspection).timeline_sha256 !== snapshot.timeline_sha256)
        throw new Error('Expected-red timeline changed during evidence projection.');
    if (pending.length) return { state: 'needs-green', reds: pending, obligations };
    return { state: 'complete', reds, obligations };
}
