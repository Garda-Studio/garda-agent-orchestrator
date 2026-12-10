import { normalizePath } from '../shared/helpers';
import {
    type FullSuiteValidationConfig,
    type FullSuiteValidationCycleBinding,
    type FullSuiteTimeoutRepairTaskProposal,
    type FullSuiteValidationResult
} from './full-suite-validation-types';
import { isPlainRecord } from '../../core/records';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveNodeFoundationFailureSource } from '../../core/validation/node-foundation-source-attribution';
import { MAX_BOUNDARY_SOURCE_REFERENCES } from '../../core/trust-boundary-source-evidence';
import { runGit } from '../../core/git-helpers';

function hasTrueFlag(record: Record<string, unknown>, key: string): boolean {
    return record[key] === true;
}

function hasRequiredReview(preflight: Record<string, unknown>): boolean {
    const requiredReviews = isPlainRecord(preflight.required_reviews) ? preflight.required_reviews : {};
    return Object.values(requiredReviews).some((value) => value === true);
}

export function isFullSuiteNotRequiredForDocsOnlyScope(preflight: Record<string, unknown>): boolean {
    const scopeCategory = String(preflight.scope_category || '').trim().toLowerCase();
    if (scopeCategory !== 'docs-only') {
        return false;
    }

    const changedFiles = Array.isArray(preflight.changed_files)
        ? preflight.changed_files.map((entry) => String(entry || '').trim()).filter(Boolean)
        : [];
    if (changedFiles.length === 0) {
        return false;
    }

    const triggers = isPlainRecord(preflight.triggers) ? preflight.triggers : {};
    const executionTriggers = [
        'runtime_code_changed',
        'test',
        'infra',
        'performance'
    ];
    if (executionTriggers.some((key) => hasTrueFlag(triggers, key))) {
        return false;
    }

    return true;
}

export function isFullSuiteNotRequiredForZeroDiffNoReviewableScope(preflight: Record<string, unknown>): boolean {
    const zeroDiffGuard = isPlainRecord(preflight.zero_diff_guard) ? preflight.zero_diff_guard : {};
    const profileGuardrails = isPlainRecord(preflight.profile_guardrails) ? preflight.profile_guardrails : {};
    const triggers = isPlainRecord(preflight.triggers) ? preflight.triggers : {};
    return triggers.recorded_failure_recheck !== true
        && zeroDiffGuard.zero_diff_detected === true
        && String(zeroDiffGuard.status || '').trim() === 'BASELINE_ONLY'
        && zeroDiffGuard.completion_requires_audited_no_op === true
        && profileGuardrails.zero_diff_no_reviewable_scope === true
        && !hasRequiredReview(preflight);
}

export function buildFullSuiteTimeoutRepairTaskProposal(taskId: string): FullSuiteTimeoutRepairTaskProposal {
    return {
        suggested_task_id: `${taskId}-F1`,
        title: 'Fix full-suite timeout blocker',
        area: 'workflow/full-suite-timeout',
        rationale:
            `Full-suite validation for ${taskId} timed out after exhausting the configured timeout retry policy. ` +
            'Materialize this audited follow-up before launching reviewers or continuing task closeout.'
    };
}

export function compactGreenSummary(outputLines: string[], maxLines: number): string[] {
    if (outputLines.length === 0) {
        return ['Full suite passed (no output).'];
    }

    const summaryLines: string[] = [];
    const nodeTestPass = extractMetricLine(outputLines, /^#\s*(pass|tests)\s+\d+/i);
    if (nodeTestPass) {
        summaryLines.push(nodeTestPass);
        const nodeTestFail = extractMetricLine(outputLines, /^#\s*fail\s+\d+/i);
        if (nodeTestFail) summaryLines.push(nodeTestFail);
        const nodeTestDuration = extractMetricLine(outputLines, /^#\s*duration_ms\s/i);
        if (nodeTestDuration) summaryLines.push(nodeTestDuration);
        appendNodeFoundationTelemetryLines(summaryLines, outputLines, maxLines);
        return summaryLines.slice(0, maxLines);
    }

    const totalTests = extractMetricLine(outputLines, /tests?\s+(\d+)\s+(passed|pass)/i)
        || extractMetricLine(outputLines, /(\d+)\s+passing/i)
        || extractTailSummary(outputLines);
    if (totalTests) {
        summaryLines.push(totalTests);
    }

    const durationLine = extractMetricLine(outputLines, /duration|time|elapsed|took/i);
    if (durationLine && durationLine !== totalTests) {
        summaryLines.push(durationLine);
    }
    appendNodeFoundationTelemetryLines(summaryLines, outputLines, maxLines);

    if (summaryLines.length === 0) {
        return outputLines.slice(-Math.min(maxLines, outputLines.length));
    }

    return summaryLines.slice(0, maxLines);
}

function appendNodeFoundationTelemetryLines(summaryLines: string[], outputLines: string[], maxLines: number): void {
    const primaryComparison = findPrimaryShardComparisonLine(outputLines);
    if (primaryComparison) {
        const runtimeLine = findPrimaryShardRuntimeLine(outputLines)
            || findNearestPreviousMatchingLine(
                outputLines,
                primaryComparison.index,
                /^NODE_FOUNDATION_TEST_SHARD_RUNTIME\s+/i
            );
        appendSummaryLine(summaryLines, runtimeLine, maxLines);
        appendSummaryLine(summaryLines, primaryComparison.line, maxLines);
    } else {
        appendLatestMatchingLine(summaryLines, outputLines, /^NODE_FOUNDATION_TEST_SHARD_RUNTIME\s+/i, maxLines);
    }
    appendSlowestKnownTestLines(summaryLines, outputLines, maxLines);
}

function findPrimaryShardComparisonLine(outputLines: string[]): { line: string; index: number; } | null {
    let best: { line: string; index: number; postRun: boolean; knownCount: number; totalCount: number; } | null = null;
    for (let index = 0; index < outputLines.length; index += 1) {
        const line = outputLines[index].trim();
        if (!/^NODE_FOUNDATION_TEST_SHARD_COMPARISON\s+/i.test(line)) {
            continue;
        }
        const telemetryKnown = line.match(/\btelemetry_known=(\d+)\/(\d+)\b/u);
        const knownCount = telemetryKnown && typeof telemetryKnown[1] === 'string'
            ? Number.parseInt(telemetryKnown[1], 10)
            : 0;
        const totalCount = telemetryKnown && typeof telemetryKnown[2] === 'string'
            ? Number.parseInt(telemetryKnown[2], 10)
            : 0;
        const postRun = /\bsource=post_run_telemetry\b/u.test(line);
        if (
            !best
            || (postRun && !best.postRun)
            || (postRun === best.postRun && knownCount > best.knownCount)
            || (postRun === best.postRun && knownCount === best.knownCount && totalCount > best.totalCount)
        ) {
            best = { line, index, postRun, knownCount, totalCount };
        }
    }
    return best ? { line: best.line, index: best.index } : null;
}

function findPrimaryShardRuntimeLine(outputLines: string[]): string | null {
    let best: { line: string; surfaceCount: number; concurrency: number; } | null = null;
    for (const rawLine of outputLines) {
        const line = rawLine.trim();
        if (!/^NODE_FOUNDATION_TEST_SHARD_RUNTIME\s+/i.test(line)) {
            continue;
        }
        const groupedShards = parseMarkerIntegerField(line, 'grouped_shards');
        const isolatedFiles = parseMarkerIntegerField(line, 'isolated_files');
        const serialFiles = parseMarkerIntegerField(line, 'serial_files');
        const concurrency = parseMarkerIntegerField(line, 'concurrency');
        const surfaceCount = groupedShards + isolatedFiles + serialFiles;
        if (
            !best
            || surfaceCount > best.surfaceCount
            || (surfaceCount === best.surfaceCount && concurrency > best.concurrency)
        ) {
            best = { line, surfaceCount, concurrency };
        }
    }
    return best?.line ?? null;
}

function parseMarkerIntegerField(line: string, fieldName: string): number {
    const match = line.match(new RegExp(`\\b${fieldName}=(\\d+)\\b`, 'u'));
    return match && typeof match[1] === 'string' ? Number.parseInt(match[1], 10) : 0;
}

function findNearestPreviousMatchingLine(outputLines: string[], startIndex: number, pattern: RegExp): string | null {
    for (let index = startIndex - 1; index >= 0; index -= 1) {
        const line = outputLines[index].trim();
        if (pattern.test(line)) {
            return line;
        }
    }
    return null;
}

function appendLatestMatchingLine(
    summaryLines: string[],
    outputLines: string[],
    pattern: RegExp,
    maxLines: number
): void {
    if (summaryLines.length >= maxLines) {
        return;
    }
    const matchedLine = extractMetricLine(outputLines, pattern);
    appendSummaryLine(summaryLines, matchedLine, maxLines);
}

function appendSummaryLine(summaryLines: string[], line: string | null, maxLines: number): void {
    if (line && summaryLines.length < maxLines && !summaryLines.includes(line)) {
        summaryLines.push(line);
    }
}

function appendSlowestKnownTestLines(summaryLines: string[], outputLines: string[], maxLines: number): void {
    const availableSlots = Math.max(0, maxLines - summaryLines.length);
    if (availableSlots === 0) {
        return;
    }
    const slowestLines = outputLines
        .map((line) => line.trim())
        .filter((line) => /^NODE_FOUNDATION_TEST_SLOWEST\s+/i.test(line))
        .slice(0, Math.min(availableSlots, 3));
    summaryLines.push(...slowestLines);
}

function extractMetricLine(lines: string[], pattern: RegExp): string | null {
    for (let index = lines.length - 1; index >= 0; index -= 1) {
        if (pattern.test(lines[index])) {
            return lines[index].trim();
        }
    }
    return null;
}

function extractTailSummary(lines: string[]): string | null {
    for (let index = lines.length - 1; index >= 0; index -= 1) {
        const stripped = lines[index].trim();
        if (stripped) {
            return stripped;
        }
    }
    return null;
}

export function compactRedFailureChunks(outputLines: string[], chunkLines: number): string[][] {
    if (outputLines.length === 0) {
        return [['Full suite failed (no output captured).']];
    }

    const failureIndices: number[] = [];
    for (let index = 0; index < outputLines.length; index += 1) {
        const line = outputLines[index];
        if (/\bfail(ed|ure|ing)?\b/i.test(line) || /\berror\b/i.test(line) || /\bnot ok\b/i.test(line)) {
            failureIndices.push(index);
        }
    }

    if (failureIndices.length === 0) {
        return [outputLines.slice(-chunkLines)];
    }

    const chunks: string[][] = [];
    const contextBefore = Math.max(2, Math.floor(chunkLines * 0.2));
    const contextAfter = chunkLines - contextBefore;
    const usedLines = new Set<number>();

    for (const failIndex of failureIndices) {
        const start = Math.max(0, failIndex - contextBefore);
        const end = Math.min(outputLines.length, failIndex + contextAfter);
        const chunk: string[] = [];

        for (let lineIndex = start; lineIndex < end; lineIndex += 1) {
            if (!usedLines.has(lineIndex)) {
                chunk.push(outputLines[lineIndex]);
                usedLines.add(lineIndex);
            }
        }

        if (chunk.length > 0) {
            chunks.push(chunk);
        }

        if (chunks.length >= 3) {
            break;
        }
    }

    if (chunks.length === 0) {
        chunks.push(outputLines.slice(-chunkLines));
    }

    return chunks;
}

export function buildSkippedResult(
    config: FullSuiteValidationConfig,
    cycleBinding?: FullSuiteValidationCycleBinding
): FullSuiteValidationResult {
    return {
        status: 'SKIPPED',
        enabled: false,
        command: config.command,
        placement: config.placement,
        required: false,
        skip_reason: 'CONFIG_DISABLED',
        exit_code: null,
        timed_out: false,
        output_artifact_path: null,
        compact_summary: ['Full-suite validation is disabled.'],
        failure_chunks: [],
        out_of_scope_failure_policy: config.out_of_scope_failure_policy,
        out_of_scope_failure_detected: false,
        out_of_scope_audit_verdict: 'NOT_APPLICABLE',
        violations: [],
        warnings: [],
        cycle_binding: cycleBinding
    };
}

export function buildDocsOnlyNotRequiredResult(
    config: FullSuiteValidationConfig,
    cycleBinding?: FullSuiteValidationCycleBinding
): FullSuiteValidationResult {
    return {
        status: 'SKIPPED',
        enabled: config.enabled,
        command: config.command,
        placement: config.placement,
        required: false,
        skip_reason: 'DOCS_ONLY_SCOPE_NOT_REQUIRED',
        exit_code: null,
        timed_out: false,
        output_artifact_path: null,
        compact_summary: ['Full-suite validation is not required for this docs-only scope.'],
        failure_chunks: [],
        out_of_scope_failure_policy: config.out_of_scope_failure_policy,
        out_of_scope_failure_detected: false,
        out_of_scope_audit_verdict: 'NOT_APPLICABLE',
        violations: [],
        warnings: [],
        cycle_binding: cycleBinding
    };
}

export function buildZeroDiffNoReviewableNotRequiredResult(
    config: FullSuiteValidationConfig,
    cycleBinding?: FullSuiteValidationCycleBinding
): FullSuiteValidationResult {
    return {
        status: 'SKIPPED',
        enabled: config.enabled,
        command: config.command,
        placement: config.placement,
        required: false,
        skip_reason: 'ZERO_DIFF_NO_REVIEWABLE_SCOPE_NOT_REQUIRED',
        exit_code: null,
        timed_out: false,
        output_artifact_path: null,
        compact_summary: ['Full-suite validation is not required for this zero-diff no-reviewable scope.'],
        failure_chunks: [],
        out_of_scope_failure_policy: config.out_of_scope_failure_policy,
        out_of_scope_failure_detected: false,
        out_of_scope_audit_verdict: 'NOT_APPLICABLE',
        violations: [],
        warnings: [],
        cycle_binding: cycleBinding
    };
}

export function buildValidationResult(
    config: FullSuiteValidationConfig,
    exitCode: number,
    timedOut: boolean,
    outputLines: string[],
    outputArtifactPath: string | null,
    taskChangedFiles: string[],
    cycleBinding?: FullSuiteValidationCycleBinding,
    repoRoot?: string
): FullSuiteValidationResult {
    const passed = exitCode === 0 && !timedOut;
    const violations: string[] = [];
    const warnings: string[] = [];

    if (passed) {
        return {
            status: 'PASSED',
            enabled: true,
            command: config.command,
            placement: config.placement,
            exit_code: exitCode,
            timed_out: false,
            output_artifact_path: outputArtifactPath ? normalizePath(outputArtifactPath) : null,
            compact_summary: compactGreenSummary(outputLines, config.green_summary_max_lines),
            failure_chunks: [],
            out_of_scope_failure_policy: config.out_of_scope_failure_policy,
            out_of_scope_failure_detected: false,
            out_of_scope_audit_verdict: 'NOT_APPLICABLE',
            violations: [],
            warnings: [],
            cycle_binding: cycleBinding
        };
    }

    const failureChunks = compactRedFailureChunks(outputLines, config.red_failure_chunk_lines);
    const failureScope = inspectFailureScope(outputLines, taskChangedFiles, repoRoot);
    const outOfScopeDetected = failureScope.outside;
    const harnessFailure = detectHarnessTimeoutFailure(outputLines, taskChangedFiles, timedOut, failureScope);
    let auditVerdict: 'BLOCKED' | 'WARNED' | 'NOT_APPLICABLE' = 'NOT_APPLICABLE';
    if (outOfScopeDetected) {
        auditVerdict = harnessFailure.detected || config.out_of_scope_failure_policy === 'AUDIT_AND_WARN'
            ? 'WARNED'
            : 'BLOCKED';
    }

    const effectiveStatus: 'FAILED' | 'WARNED' =
        timedOut && config.timeout_blocker === false
            ? 'WARNED'
            : harnessFailure.detected
            ? 'WARNED'
            : outOfScopeDetected
            && !failureScope.inside && !failureScope.unresolved
            && config.out_of_scope_failure_policy === 'AUDIT_AND_WARN'
            && !timedOut
                ? 'WARNED'
                : 'FAILED';

    if (effectiveStatus === 'FAILED') {
        if (timedOut) {
            violations.push(`Full suite validation timed out after ${config.timeout_ms}ms.`);
        } else {
            violations.push(`Full suite validation failed with exit code ${exitCode}.`);
        }
        if (outOfScopeDetected && auditVerdict === 'BLOCKED') {
            violations.push(
                'Out-of-scope test failures detected. Policy AUDIT_AND_BLOCK requires passing task validation before DONE. Narrow the task test selection and record outside failures in the grouped follow-up, or use the linked repair handoff or operator-approved scope widening. ' +
                'Review the full output artifact for details.'
            );
        }
    } else {
        if (timedOut && config.timeout_blocker === false) {
            warnings.push(
                'Full suite validation timed out, but workflow-config.full_suite_validation.timeout_blocker=false. ' +
                'Recorded as WARNED so task progress can continue with explicit timeout-warning evidence.'
            );
            warnings.push(`Full suite exited with code ${exitCode} after timeout ${config.timeout_ms}ms.`);
        } else if (harnessFailure.detected) {
            warnings.push(
                'Full suite timed out in an out-of-scope test harness or lock surface. ' +
                'Recorded as WARNED so unrelated reviewed tasks are not blocked indefinitely. ' +
                'Review the full output artifact and fix the harness separately.'
            );
            warnings.push(`Harness failure reason: ${harnessFailure.reason}`);
            warnings.push(`Full suite exited with code ${exitCode} after timeout ${config.timeout_ms}ms.`);
        } else {
            warnings.push(
                'Out-of-scope test failures detected. Policy AUDIT_AND_WARN records the finding but does not block completion. ' +
                'Review the full output artifact for details.'
            );
            warnings.push(`Full suite exited with code ${exitCode} (non-blocking under AUDIT_AND_WARN).`);
        }
    }

    return {
        status: effectiveStatus,
        enabled: true,
        command: config.command,
        placement: config.placement,
        exit_code: exitCode,
        timed_out: timedOut,
        output_artifact_path: outputArtifactPath ? normalizePath(outputArtifactPath) : null,
        compact_summary: failureChunks.length > 0 ? failureChunks[0].slice(0, config.green_summary_max_lines) : [],
        failure_chunks: failureChunks,
        out_of_scope_failure_policy: config.out_of_scope_failure_policy,
        out_of_scope_failure_detected: outOfScopeDetected,
        out_of_scope_failure_refs: failureScope.outsideRefs,
        ...(failureScope.outsideTests.length ? { out_of_scope_failed_tests: failureScope.outsideTests } : {}),
        out_of_scope_audit_verdict: auditVerdict,
        harness_failure_detected: harnessFailure.detected,
        harness_failure_audit_verdict: harnessFailure.detected ? 'WARNED' : 'NOT_APPLICABLE',
        harness_failure_reason: harnessFailure.reason,
        violations,
        warnings,
        cycle_binding: cycleBinding
    };
}

function failurePathKey(file: string): string {
    const normalized = normalizePath(file).replace(/^\.\//u, '');
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function inspectFailureScope(outputLines: string[], taskChangedFiles: string[], repoRoot?: string) {
    const result = { outside: false, inside: false, unresolved: false, outsideRefs: [] as string[],
        outsideTests: [] as Array<{ file: string; name: string }> };
    if (!taskChangedFiles.length) return result;
    const changed = new Set(taskChangedFiles.map(failurePathKey));
    const mavenTests = collectMavenFailedTests(outputLines);
    let references: string[];
    const testNames = new Map<string, Set<string>>();
    const tap = { unresolved: false, diagnosticRefs: new Set<string>() };
    const goPackageDirs = new Set<string>();
    if (mavenTests) {
        // Maven names failed tests by class. Only classes that each resolve to one repository test file are evidence;
        // otherwise nothing is attributed, so narrowing can never drop an unidentified (possibly in-scope) failure.
        const classes = [...mavenTests.keys()].sort();
        const resolved = resolveJavaTestClassFiles(classes, repoRoot);
        if (!classes.length || resolved === null) {
            result.unresolved = true;
            return result;
        }
        references = resolved;
        for (const [index, source] of resolved.entries()) testNames.set(source, mavenTests.get(classes[index])!);
    } else {
        references = collectFailureFileRefs(outputLines, testNames, tap);
        result.unresolved = tap.unresolved;
        // Go names a failed package by import path; in the root module it is the package directory.
        for (const [importPath, dir] of collectGoFailedPackageDirs(outputLines, repoRoot)) {
            references = [...references.filter(ref => ref !== importPath), dir];
            goPackageDirs.add(dir);
        }
    }
    const attributed = new Set(references);
    references = [...new Set([...references, ...tap.diagnosticRefs])];
    result.unresolved ||= references.length > MAX_BOUNDARY_SOURCE_REFERENCES;
    for (const ref of references.slice(0, MAX_BOUNDARY_SOURCE_REFERENCES)) {
        // A bare filename may identify a nested task test or several repository files.
        // Without a path, only an exact task-file match is known; never infer an outside failure.
        const goPackage = goPackageDirs.has(ref);
        if (!goPackage && !ref.includes('/') && !changed.has(failurePathKey(ref))) {
            if (attributed.has(ref)) result.unresolved = true;
            continue;
        }
        let source = ref;
        if (repoRoot) {
            source = normalizePath(path.relative(path.resolve(repoRoot), path.resolve(repoRoot, ref)));
            if (source.startsWith('.node-build/')) {
                const mapped = resolveNodeFoundationFailureSource(repoRoot, source);
                if (!mapped) { result.unresolved = true; continue; }
                source = mapped;
            }
        }
        const key = failurePathKey(source);
        // A changed file anywhere below a failed Go package directory (including `testdata/`) keeps it the task's own.
        if (changed.has(key) || goPackage && [...changed].some(file => file.startsWith(key + '/'))) result.inside = true;
        else if (attributed.has(ref)) {
            // Only an existing repository file or directory is outside evidence. A package or module path
            // (e.g. `FAIL\texample.org/orders/orders`) names no file, so the failure stays the task's own and the
            // scope is unresolved. Absolute and `../` paths (e.g. stdlib frames) lie outside the repository: skip them.
            if (repoRoot && !isRepositoryEntry(repoRoot, source)) {
                if (!isOutsideRepositoryPath(source)) result.unresolved = true;
                continue;
            }
            result.outside = true;
            if (!result.outsideRefs.includes(source)) result.outsideRefs.push(source);
            for (const name of testNames.get(ref) ?? []) {
                if (result.outsideTests.length >= MAX_BOUNDARY_SOURCE_REFERENCES) break;
                if (!result.outsideTests.some(test => test.file === source && test.name === name)) {
                    result.outsideTests.push({ file: source, name });
                }
            }
        }
    }
    return result;
}

const GO_FAILED_PACKAGE = /^FAIL\t(\S+)\t\d+(?:\.\d+)?s\s*$/u;

/**
 * Failed Go test packages of the repository root module, by import path, mapped to their package directories.
 * A build or setup failure (`FAIL\t<package> [build failed]`) and packages of other modules stay unresolved.
 */
function collectGoFailedPackageDirs(outputLines: string[], repoRoot?: string): Map<string, string> {
    const dirs = new Map<string, string>();
    const packages = outputLines.map(line => GO_FAILED_PACKAGE.exec(line)?.[1]).filter((name): name is string => !!name);
    if (!repoRoot || !packages.length) return dirs;
    let module: string | undefined;
    try {
        module = /^\s*module\s+"?([^\s"]+)"?\s*$/mu.exec(fs.readFileSync(path.join(path.resolve(repoRoot), 'go.mod'), 'utf8'))?.[1];
    } catch { return dirs; }
    for (const name of module ? packages : []) {
        if (name.startsWith(module + '/')) dirs.set(name, name.slice(module!.length + 1));
    }
    return dirs;
}

function isOutsideRepositoryPath(relativePath: string): boolean {
    return path.isAbsolute(relativePath) || relativePath === '..' || relativePath.startsWith('../');
}

function isRepositoryEntry(repoRoot: string, relativePath: string): boolean {
    if (!relativePath || isOutsideRepositoryPath(relativePath)) return false;
    return fs.existsSync(path.join(path.resolve(repoRoot), relativePath));
}

export function detectOutOfScopeFailures(outputLines: string[], taskChangedFiles: string[], repoRoot?: string): boolean {
    return inspectFailureScope(outputLines, taskChangedFiles, repoRoot).outside;
}

const MAVEN_OUTPUT = /^\[(?:INFO|ERROR|WARNING)\]\s+(?:Tests run:|T E S T S|BUILD (?:SUCCESS|FAILURE)|Building\s)/u;
const MAVEN_FAILED_METHOD = /^\[ERROR\]\s+([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)\.([\w$]+)\s+--\s+Time elapsed:.*<<<\s+(?:FAILURE|ERROR)!/u;
const MAVEN_FAILED_CLASS = /<<<\s+(?:FAILURE|ERROR)!\s+--\s+in\s+([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)\s*$/u;
const SOURCE_EXTENSION = /^[A-Za-z_][\w.-]*\.(?:[cm]?[jt]sx?|py|java|kt|kts|groovy|scala|go|rs|rb|cs|php|swift|c|cc|cpp|h|hpp|vue|svelte)$/iu;

/** Failed surefire/failsafe test classes, or null when the output is not Maven test output. */
export function collectMavenFailedTests(outputLines: string[]): Map<string, Set<string>> | null {
    if (!outputLines.some(line => MAVEN_OUTPUT.test(line))) return null;
    const classes = new Map<string, Set<string>>();
    for (const line of outputLines) {
        const match = MAVEN_FAILED_METHOD.exec(line) ?? MAVEN_FAILED_CLASS.exec(line);
        if (!match) continue;
        const className = match[1].replace(/\$.*$/u, '');
        const names = classes.get(className) ?? new Set<string>();
        if (match[2]) names.add(`${match[1]}#${match[2]}`);
        classes.set(className, names);
    }
    return classes;
}

/** The single repository file of each fully qualified test class, or null when any class is missing or ambiguous. */
function resolveJavaTestClassFiles(classes: readonly string[], repoRoot?: string): string[] | null {
    if (!repoRoot || classes.length > MAX_BOUNDARY_SOURCE_REFERENCES) return null;
    const suffixes = classes.map(name => '/' + name.replace(/\./gu, '/') + '.java');
    let listed: string[];
    try {
        listed = runGit(path.resolve(repoRoot), ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--',
            ...suffixes.map(suffix => ':(glob)**' + suffix)]).split('\0').filter(Boolean).map(normalizePath);
    } catch { return null; }
    const files: string[] = [];
    for (const suffix of suffixes) {
        const matches = [...new Set(listed.filter(file => ('/' + file).endsWith(suffix)))];
        if (matches.length !== 1) return null;
        files.push(matches[0]);
    }
    return files;
}

function isPathLikeFailureRef(value: string): boolean {
    return /[\\/]/u.test(value) || SOURCE_EXTENSION.test(value);
}

interface TapFailureScopeEvidence {
    unresolved: boolean;
    diagnosticRefs: Set<string>;
}

function recordTapDiagnosticRefs(line: string, tap?: TapFailureScopeEvidence): void {
    if (!tap || tap.diagnosticRefs.size > MAX_BOUNDARY_SOURCE_REFERENCES) return;
    const tokens = /(?:^|[\s()[\]'"{,])(?:(file:\/\/[^\s'"]+?)(?=:\d+(?::\d+)?(?:$|[\s()[\]'"{},]))|((?:[a-z]:[\\/])?[^\s:()[\]'"{},]+\.[^\s:()[\]'"{},]+)(?=$|[\s:()[\]'"{},]))/giu;
    for (const [, fileUrl, token] of line.matchAll(tokens)) {
        let file = token;
        if (fileUrl) {
            try { file = fileURLToPath(fileUrl); }
            catch { continue; }
        }
        if (!isPathLikeFailureRef(file)) continue;
        tap.diagnosticRefs.add(normalizePath(file));
        if (tap.diagnosticRefs.size > MAX_BOUNDARY_SOURCE_REFERENCES) {
            tap.unresolved = true;
            break;
        }
    }
}

function collectFailureFileRefs(outputLines: string[], testNames = new Map<string, Set<string>>(), tap?: TapFailureScopeEvidence): string[] {
    const failureFileRefs: string[] = [];
    let failedTapTest: { name: string | null; inlineFile: string | null; diagnosticFiles: string[];
        diagnostic: boolean; aggregate: boolean; hasFailedChildren: boolean } | null = null;
    const failedTapDepths = new Set<number>();
    const finishTapFailure = () => {
        if (failedTapTest && !(failedTapTest.aggregate && failedTapTest.hasFailedChildren)) {
            const { inlineFile, diagnosticFiles, name } = failedTapTest;
            for (const file of diagnosticFiles) record(file, name);
            if (inlineFile) record(inlineFile);
            if (tap && !diagnosticFiles.length && !inlineFile) tap.unresolved = true;
        }
        failedTapTest = null;
    };
    let specLocation: string | null = null;
    const record = (file: string, name?: string | null) => {
        const ref = normalizePath(file);
        failureFileRefs.push(ref);
        if (!name || name.length > 512 || /[\u0000-\u001f\u007f]/u.test(name)) return;
        const names = testNames.get(ref) ?? new Set<string>();
        if (names.size < MAX_BOUNDARY_SOURCE_REFERENCES) names.add(name);
        testNames.set(ref, names);
    };

    for (const line of outputLines) {
        if (specLocation) {
            const name = /^\s*[✖×]\s+(.+?)(?:\s+\([^)]+\))?\s*$/u.exec(line)?.[1];
            if (name) record(specLocation, name);
            specLocation = null;
        }
        const tapResult = /^([ \t]*)(not ok|ok)(?:[ \t]+\d+\b)?(?:[ \t]|$)/u.exec(line);
        if (tapResult) {
            finishTapFailure();
            const depth = tapResult[1].length;
            const childDepths = [...failedTapDepths].filter(childDepth => childDepth > depth);
            for (const childDepth of childDepths) failedTapDepths.delete(childDepth);
            if (tapResult[2] === 'not ok') {
                failedTapDepths.add(depth);
                const inlineLocation = /\b(?:at|in|file)\s+(.+?):\d+(?::\d+)?(?:\s|$)/u.exec(line)?.[1];
                failedTapTest = { name: /^\s*not ok(?:\s+\d+)?\s*-\s*(.+)$/u.exec(line)?.[1] ?? null,
                    inlineFile: inlineLocation && isPathLikeFailureRef(inlineLocation) ? inlineLocation : null,
                    diagnosticFiles: [], diagnostic: false, aggregate: false, hasFailedChildren: childDepths.length > 0 };
            }
            continue;
        }
        if (failedTapTest && /^\s*---\s*$/u.test(line)) failedTapTest.diagnostic = true;
        if (failedTapTest?.diagnostic && /^\s*failureType:\s*['"]?subtestsFailed['"]?\s*$/u.test(line)) failedTapTest.aggregate = true;
        const tapLocation = failedTapTest?.diagnostic ? /^\s*location:\s*['"](.+?):\d+(?::\d+)?['"]\s*$/u.exec(line) : null;
        if (failedTapTest && tapLocation) {
            const file = tapLocation[1];
            try {
                failedTapTest.diagnosticFiles.push(file.startsWith('file://') ? fileURLToPath(file) : file);
            } catch {
                if (tap) tap.unresolved = true;
            }
            continue;
        }
        if (/^\s*\.\.\.\s*$/u.test(line)) finishTapFailure();
        if (failedTapTest?.diagnostic) {
            // Diagnostic paths can prove the failure touches the task, but only a leaf location can attribute it.
            recordTapDiagnosticRefs(line, tap);
            continue;
        }
        // A launcher reports the failed invocation, not the source owning an assertion.
        if (/\bCommand failed:/iu.test(line)) continue;
        const testLocation = /^\s*test at (.+?):\d+(?::\d+)?\s*$/u.exec(line);
        if (testLocation) { specLocation = testLocation[1]; record(specLocation); continue; }
        if (!/\bfail(ed|ure|ing)?\b/i.test(line) && !/\berror\b/i.test(line) && !/\bnot ok\b/i.test(line)) {
            continue;
        }
        const fileRefMatch = line.match(/\b(?:at|in|file)\s+(.+?):\d+(?::\d+)?(?:\s|$)/u)
            ?? line.match(/(?:at\s+|in\s+|file\s+)?([^\s:()[\]"'{},]+\.[^\s:()[\]"'{},]+)[\s:(\]]/u);
        // A log timestamp, version or dotted identifier is no file: require a path separator or a source extension.
        if (fileRefMatch && isPathLikeFailureRef(fileRefMatch[1])) {
            failureFileRefs.push(normalizePath(fileRefMatch[1]));
        }
    }

    finishTapFailure();
    return [...new Set(failureFileRefs)];
}

function detectHarnessTimeoutFailure(
    outputLines: string[],
    taskChangedFiles: string[],
    timedOut: boolean,
    scope: ReturnType<typeof inspectFailureScope>
): { detected: boolean; reason: string | null; } {
    if (!timedOut || taskChangedFiles.length === 0) {
        return { detected: false, reason: null };
    }

    const joinedOutput = outputLines.join('\n');
    const hasHarnessSignal =
        /Process timed out after \d+ ms\./i.test(joinedOutput)
        && (
            /Timed out acquiring file lock:/i.test(joinedOutput)
            || /task-event append failed/i.test(joinedOutput)
            || /\.scripts-build\.lock|\.node-build\.lock|dist\.lock/i.test(joinedOutput)
            || /cli[\\/]+commands[\\/]+gates/i.test(joinedOutput)
        );
    if (!hasHarnessSignal) {
        return { detected: false, reason: null };
    }

    const failureFileRefs = collectFailureFileRefs(outputLines);
    if (failureFileRefs.length === 0) {
        return { detected: false, reason: null };
    }

    if (scope.inside || scope.unresolved || !scope.outside) {
        return { detected: false, reason: null };
    }

    return {
        detected: true,
        reason: 'timeout_with_out_of_scope_lock_or_cli_gates_harness_failures'
    };
}
