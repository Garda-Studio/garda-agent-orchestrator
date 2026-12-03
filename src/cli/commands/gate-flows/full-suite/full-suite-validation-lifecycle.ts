import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { bindContainedDestination, createContainedFile, writeContainedFile } from '../../../../core/contained-filesystem';
import { readValidationFile, validationDigest } from '../../../../core/project-validation-identity';
import { redactSensitiveData } from '../../../../core/redaction';
import { isPlainRecord } from '../../../../core/records';
import { LIFECYCLE_EVENT_TYPES } from '../../../../gate-runtime/lifecycle-events';
import { appendTaskEventAsync, assertValidTaskId, inspectTaskEventFile, readTaskTimelineJsonlEntries } from '../../../../gate-runtime/task-events';
import { withFilesystemLock } from '../../../../gate-runtime/timeline/task-events-locking';
import { fullSuiteArtifactSnapshotPath, inspectFullSuiteReports } from '../../../../gates/full-suite/full-suite-report-evidence';
import { taskTestProcessEvidenceViolations } from '../../../../gates/full-suite/task-test-execution-proof';
import { fullSuiteReportIdentity } from '../../../../gates/review-context/full-suite-report-identity';
import type { FullSuiteValidationCycleBinding, FullSuiteValidationResult } from '../../../../gates/full-suite/full-suite-validation-types';
import { loadTaskFullSuiteConfig } from '../../../../gates/full-suite/task-full-suite-config';
import { fullSuiteFailureExecuted } from '../../../../gates/full-suite/recorded-out-of-scope-failures';
import * as gateHelpers from '../../../../gates/shared/helpers';
import { withLifecycleRuntimeMutationGenerationForPath, withLifecycleRuntimeMutationGenerationForPathAsync } from '../../../../lifecycle/runtime-mutation-generation';

type FullSuiteLifecycleStatus = 'PASSED' | 'FAILED' | 'WARNED' | 'SKIPPED';

const FULL_SUITE_VALIDATION_EVENT_TYPES = new Set<string>([
    LIFECYCLE_EVENT_TYPES.FULL_SUITE_VALIDATION_PASSED,
    LIFECYCLE_EVENT_TYPES.FULL_SUITE_VALIDATION_FAILED,
    LIFECYCLE_EVENT_TYPES.FULL_SUITE_VALIDATION_WARNED,
    LIFECYCLE_EVENT_TYPES.FULL_SUITE_VALIDATION_SKIPPED
]);

const LATEST_FULL_SUITE_VALIDATION_POINTER_PATH = path.join(
    'runtime',
    'metrics',
    'full-suite-validation-latest.json'
);

/** Restore exact published bytes under the existing suite runner's ownership. */
export function restoreRetainedFullSuitePass(options: {
    repoRoot: string;
    taskId: string;
    cycleBinding: FullSuiteValidationCycleBinding;
}): FullSuiteValidationResult | null {
    const { repoRoot, cycleBinding } = options;
    const taskId = assertValidTaskId(options.taskId);
    if (cycleBinding.task_id !== taskId || !cycleBinding.compile_gate_timestamp) return null;
    const runtimeRoot = gateHelpers.joinOrchestratorPath(repoRoot, 'runtime');
    const reviewsRoot = path.join(runtimeRoot, 'reviews');
    const eventsRoot = path.join(runtimeRoot, 'task-events');
    const artifactPath = path.join(reviewsRoot, `${taskId}-full-suite-validation.json`);
    const timelinePath = path.join(eventsRoot, `${taskId}.jsonl`);
    if (fs.lstatSync(artifactPath, { throwIfNoEntry: false }) || bindContainedDestination(repoRoot, timelinePath).missingAt) return null;

    // Keep the authenticated timeline decision current until publication using the append lease.
    return withFilesystemLock(path.join(eventsRoot, `.${taskId}.lock`), {}, () => {
        let result: FullSuiteValidationResult;
        let bytes: Buffer;
        try {
            let pass: Readonly<Record<string, unknown>> | undefined;
            let compileTimestamp: unknown;
            const inspection = inspectTaskEventFile(timelinePath, taskId, { onIntegrityEvent: event => {
                if (event.event_type === LIFECYCLE_EVENT_TYPES.COMPILE_GATE_PASSED && event.actor === 'gate' && event.outcome === 'PASS') {
                    compileTimestamp = event.timestamp_utc;
                }
                if (FULL_SUITE_VALIDATION_EVENT_TYPES.has(String(event.event_type))) {
                    pass = event.event_type === LIFECYCLE_EVENT_TYPES.FULL_SUITE_VALIDATION_PASSED
                        && event.actor === 'gate' && event.outcome === 'PASS' && isPlainRecord(event.details) ? event.details : undefined;
                }
            } });
            const details = pass as Readonly<Record<string, unknown>> | undefined;
            const sha256 = details?.artifact_sha256;
            if (inspection.status !== 'PASS' || compileTimestamp !== cycleBinding.compile_gate_timestamp
                || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(sha256)
                || details?.review_reuse_eligible === false
                || gateHelpers.normalizePath(details?.artifact_path) !== gateHelpers.normalizePath(artifactPath)
                || !isDeepStrictEqual(details?.cycle_binding, cycleBinding)) return null;

            const snapshotPath = fullSuiteArtifactSnapshotPath(artifactPath, sha256);
            const snapshot = readValidationFile(repoRoot, gateHelpers.normalizePath(path.relative(repoRoot, snapshotPath)));
            if (snapshot.identity.sha256 !== sha256) return null;
            bytes = snapshot.bytes;
            result = JSON.parse(bytes.toString('utf8')) as FullSuiteValidationResult;
            if (!isDeepStrictEqual(result.cycle_binding, cycleBinding)
                || gateHelpers.fileSha256(cycleBinding.preflight_path) !== cycleBinding.preflight_sha256) return null;

            const { config, selection } = loadTaskFullSuiteConfig(repoRoot, taskId);
            if (selection.status !== 'current' || !config.enabled || details?.command !== config.command
                || result.status !== 'PASSED' || result.enabled !== true || result.command !== config.command
                || result.placement !== config.placement || result.exit_code !== 0 || result.timed_out !== false
                || taskTestProcessEvidenceViolations(selection.plan, result, selection.legacyPlan).length) return null;
            const reportFiles = config.report_files ?? [];
            inspectFullSuiteReports({ repoRoot, taskId, reviewsRoot,
                artifact: result as unknown as Record<string, unknown>, declarations: reportFiles });
            if ((reportFiles.length || result.report_attempts !== undefined || result.task_test_execution_proof !== undefined)
                && fullSuiteReportIdentity(repoRoot, { command: config.command, targets: selection.targets, reportFiles }, {
                    attempts: result.report_attempts, adapterCaptures: result.task_test_execution_proof, process: result.task_test_process_evidence
                }) === null) return null;
        } catch {
            return null;
        }

        return withLifecycleRuntimeMutationGenerationForPath(artifactPath, 'review-artifact-write', () => {
            try {
                createContainedFile(repoRoot, artifactPath, bytes);
                return result;
            } catch (error: unknown) {
                if ((error as NodeJS.ErrnoException).code === 'EEXIST') return null;
                throw error;
            }
        });
    }).result;
}

function resolveFullSuiteValidationEventType(status: FullSuiteLifecycleStatus): string {
    return {
        PASSED: LIFECYCLE_EVENT_TYPES.FULL_SUITE_VALIDATION_PASSED,
        FAILED: LIFECYCLE_EVENT_TYPES.FULL_SUITE_VALIDATION_FAILED,
        WARNED: LIFECYCLE_EVENT_TYPES.FULL_SUITE_VALIDATION_WARNED,
        SKIPPED: LIFECYCLE_EVENT_TYPES.FULL_SUITE_VALIDATION_SKIPPED
    }[status];
}

function resolveFullSuiteValidationOutcome(status: FullSuiteLifecycleStatus): string {
    return status === 'FAILED' ? 'FAIL' : status === 'WARNED' ? 'WARN' : status === 'SKIPPED' ? 'INFO' : 'PASS';
}

function readLatestFullSuiteValidationTransactionId(eventsRoot: string, taskId: string): string | null {
    const timelinePath = path.join(eventsRoot, `${taskId}.jsonl`);
    if (!fs.existsSync(timelinePath) || !fs.statSync(timelinePath).isFile()) {
        return null;
    }

    let transactionId: string | null = null;
    const lines = fs.readFileSync(timelinePath, 'utf8')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
    for (const line of lines) {
        try {
            const parsed = JSON.parse(line) as Record<string, unknown>;
            const eventType = String(parsed.event_type || '').trim();
            if (!FULL_SUITE_VALIDATION_EVENT_TYPES.has(eventType)) {
                continue;
            }
            const details = parsed.details && typeof parsed.details === 'object'
                ? parsed.details as Record<string, unknown>
                : null;
            const candidate = details ? String(details.artifact_transaction_id || '').trim() : '';
            transactionId = candidate || null;
        } catch {
            // Best-effort only; timeline integrity is validated elsewhere.
        }
    }

    return transactionId;
}

function cleanupPendingFullSuiteValidationArtifact(pendingArtifactPath: string, pendingMetaPath: string): void {
    fs.rmSync(pendingArtifactPath, { force: true });
    fs.rmSync(pendingMetaPath, { force: true });
}

function promotePendingFullSuiteValidationArtifact(
    pendingArtifactPath: string,
    pendingMetaPath: string,
    artifactPath: string
): void {
    fs.copyFileSync(pendingArtifactPath, artifactPath);
    cleanupPendingFullSuiteValidationArtifact(pendingArtifactPath, pendingMetaPath);
}

function writeLatestFullSuiteValidationPointer(
    repoRoot: string,
    taskId: string,
    artifactPath: string,
    status: FullSuiteLifecycleStatus,
    transactionId: string
): void {
    const pointerPath = gateHelpers.joinOrchestratorPath(repoRoot, LATEST_FULL_SUITE_VALIDATION_POINTER_PATH);
    fs.mkdirSync(path.dirname(pointerPath), { recursive: true });
    const pointer = {
        schema_version: 1,
        task_id: taskId,
        status,
        artifact_path: gateHelpers.normalizePath(artifactPath),
        artifact_sha256: gateHelpers.fileSha256(artifactPath) || null,
        artifact_transaction_id: transactionId,
        updated_at_utc: new Date().toISOString()
    };
    const pendingPointerPath = `${pointerPath}.pending`;
    fs.writeFileSync(pendingPointerPath, `${JSON.stringify(pointer, null, 2)}\n`, 'utf8');
    fs.renameSync(pendingPointerPath, pointerPath);
}

function recoverPendingFullSuiteValidationArtifact(
    eventsRoot: string,
    taskId: string,
    artifactPath: string,
    pendingArtifactPath: string,
    pendingMetaPath: string
): void {
    const pendingArtifactExists = fs.existsSync(pendingArtifactPath);
    const pendingMetaExists = fs.existsSync(pendingMetaPath);
    if (!pendingArtifactExists && !pendingMetaExists) {
        return;
    }

    if (!pendingArtifactExists || !pendingMetaExists) {
        cleanupPendingFullSuiteValidationArtifact(pendingArtifactPath, pendingMetaPath);
        return;
    }

    let pendingTransactionId: string | null = null;
    try {
        const pendingMeta = JSON.parse(fs.readFileSync(pendingMetaPath, 'utf8')) as Record<string, unknown>;
        const candidate = String(pendingMeta.transaction_id || '').trim();
        pendingTransactionId = candidate || null;
    } catch {
        cleanupPendingFullSuiteValidationArtifact(pendingArtifactPath, pendingMetaPath);
        return;
    }

    const latestTransactionId = readLatestFullSuiteValidationTransactionId(eventsRoot, taskId);
    if (pendingTransactionId && latestTransactionId === pendingTransactionId) {
        promotePendingFullSuiteValidationArtifact(pendingArtifactPath, pendingMetaPath, artifactPath);
        return;
    }

    cleanupPendingFullSuiteValidationArtifact(pendingArtifactPath, pendingMetaPath);
}

async function appendFullSuiteValidationLifecycleEvent(
    repoRoot: string,
    eventsRoot: string,
    taskId: string,
    status: FullSuiteLifecycleStatus,
    details: Record<string, unknown>
): Promise<void> {
    const result = await appendTaskEventAsync(
        repoRoot,
        taskId,
        resolveFullSuiteValidationEventType(status),
        resolveFullSuiteValidationOutcome(status),
        `Full-suite validation ${status.toLowerCase()}.`,
        details,
        {
            actor: 'gate',
            passThru: true,
            eventsRoot
        }
    );
    if (!result || !result.integrity) {
        const warningText = result?.warnings.join(' | ') || 'task timeline append failed without diagnostics.';
        throw new Error(`Mandatory lifecycle event '${resolveFullSuiteValidationEventType(status)}' append failed: ${warningText}`);
    }
}

function preserveFailureBeforeRefusal(repoRoot: string, eventsRoot: string, taskId: string, artifactPath: string): void {
    if (!fs.existsSync(artifactPath)) return;
    const latest = [...readTaskTimelineJsonlEntries(path.join(eventsRoot, `${taskId}.jsonl`))].reverse().find(entry =>
        entry.record?.actor === 'gate' && FULL_SUITE_VALIDATION_EVENT_TYPES.has(String(entry.record.event_type)))?.record;
    const details = latest?.details;
    if (latest?.event_type !== LIFECYCLE_EVENT_TYPES.FULL_SUITE_VALIDATION_FAILED || latest.outcome !== 'FAIL'
        || !isPlainRecord(details) || !fullSuiteFailureExecuted(details)
        || typeof details.artifact_path !== 'string' || path.resolve(repoRoot, details.artifact_path) !== artifactPath) return;
    const prior = readValidationFile(repoRoot, gateHelpers.normalizePath(path.relative(repoRoot, artifactPath)), 8 * 1024 * 1024);
    if (prior.identity.sha256 === details.artifact_sha256) {
        writeContainedFile(repoRoot, fullSuiteArtifactSnapshotPath(artifactPath, prior.identity.sha256), prior.bytes);
    }
}

export async function writeArtifactThenEmitMandatoryFullSuiteEvent(
    repoRoot: string,
    eventsRoot: string,
    taskId: string,
    artifactPath: string,
    status: FullSuiteLifecycleStatus,
    artifact: unknown,
    details: Record<string, unknown>
): Promise<void> {
    await withLifecycleRuntimeMutationGenerationForPathAsync(artifactPath, 'review-artifact-write', async () => {
        const pendingArtifactPath = `${artifactPath}.pending`;
        const pendingMetaPath = `${artifactPath}.pending.meta.json`;
        recoverPendingFullSuiteValidationArtifact(eventsRoot, taskId, artifactPath, pendingArtifactPath, pendingMetaPath);
        const refused = status === 'FAILED' && isPlainRecord(artifact) && artifact.command_executed === false;
        if (refused) preserveFailureBeforeRefusal(repoRoot, eventsRoot, taskId, artifactPath);
        const transactionId = randomUUID();
        const artifactBytes = `${JSON.stringify(redactSensitiveData(artifact), null, 2)}\n`;
        const artifactSha256 = validationDigest(artifactBytes);
        let snapshotWriteFailed = false;
        if (status === 'PASSED' && details.review_reuse_eligible !== false && isPlainRecord(artifact)
            && (Array.isArray(artifact.report_attempts) && artifact.report_attempts.length > 0
                || Array.isArray(artifact.task_test_execution_proof) && artifact.task_test_execution_proof.length > 0)) {
            try {
                writeContainedFile(repoRoot, fullSuiteArtifactSnapshotPath(artifactPath, artifactSha256), artifactBytes);
            } catch {
                snapshotWriteFailed = true;
                console.warn('Full-suite snapshot write failed. Review reuse is disabled for this run.');
            }
        }
        fs.writeFileSync(pendingArtifactPath, artifactBytes, 'utf8');
        fs.writeFileSync(
            pendingMetaPath,
            `${JSON.stringify({ transaction_id: transactionId }, null, 2)}\n`,
            'utf8'
        );
        try {
            await appendFullSuiteValidationLifecycleEvent(repoRoot, eventsRoot, taskId, status, {
                ...details,
                ...(refused ? { command_executed: false } : {}),
                ...(isPlainRecord(artifact) && artifact.report_attempts !== undefined ? { report_attempts: artifact.report_attempts } : {}),
                // Bind the published bytes to the authenticated event before promotion. This also lets
                // consumers distinguish a genuine rebuilt result from an edited mutable artifact.
                artifact_sha256: artifactSha256,
                ...(snapshotWriteFailed ? { review_reuse_eligible: false } : {}),
                artifact_transaction_id: transactionId
            });
        } catch (error: unknown) {
            try {
                cleanupPendingFullSuiteValidationArtifact(pendingArtifactPath, pendingMetaPath);
            } catch {
                // Best-effort cleanup only; keep the lifecycle emit failure as the primary error.
            }
            throw error;
        }
        try {
            promotePendingFullSuiteValidationArtifact(pendingArtifactPath, pendingMetaPath, artifactPath);
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            throw new Error(
                `Mandatory lifecycle event '${resolveFullSuiteValidationEventType(status)}' was recorded, ` +
                `but canonical artifact promotion failed: ${message}. ` +
                `Pending artifact retained at '${gateHelpers.normalizePath(pendingArtifactPath)}' for recovery on the next full-suite-validation run.`
            );
        }
        writeLatestFullSuiteValidationPointer(repoRoot, taskId, artifactPath, status, transactionId);
    });
}
