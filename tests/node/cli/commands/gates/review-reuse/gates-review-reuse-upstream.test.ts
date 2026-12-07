import { fixtureTaskTestProcessEvidence, recordFixtureFullSuiteArtifact } from '../../../../task-test-selection-fixtures';
import type { TaskValidationProcessEvidence } from '../../../../../../src/core/task-validation-plan';
import { completeValidationReportCapture, prepareValidationReportCapture } from '../../../../../../src/core/validation-report-capture';
import { buildCurrentReviewCycleCaseResolutions } from '../review-cycle/gates-review-cycle-fixtures';
import { materializeReusedReviewEvidence } from '../../../../../../src/gates/review-reuse/review-reuse-materialization';
import { normalizeReviewReceiptReviewerProvenance, type ReviewReceipt } from '../../../../../../src/gate-runtime/review-context';
import { hasAuthenticatedIntermediateGroupedReceiptSource } from '../../../../../../src/gates/review/review-grouped-receipt-source';
import { authenticateCurrentReviewLaunch } from '../../gate-test-authenticated-review-helpers';
import {
    describe,
    it,
    assert,
    childProcess,
    fs,
    path,
    runBuildReviewContextCommand,
    runCompileGateCommand,
    runRequiredReviewsCheckCommand,
    runCliMainWithHandling,
    computeCodeReviewScopeFingerprint,
    computeReviewContextReuseHash,
    computeReviewReuseCodeScopeFingerprint,
    computeReviewRelevantScopeFingerprint,
    resolveReviewContextReuseContractBindings,
    appendTaskEvent,
    createTempRepo,
    findLastTimelineEventIndex,
    getOrchestratorRoot,
    getReviewsRoot,
    initializeGitRepo,
    loadPostPreflightRulePack,
    loadTaskEntryRulePack,
    readTaskTimelineEvents,
    runEnterTaskMode,
    runExplicitPreflight,
    runHandshakeForTask,
    runShellSmokeForTask,
    resolveReviewerExecutionFixture,
    seedInitAnswers,
    seedReusableReviewEvidence,
    seedTaskQueue,
    writeCompilePassEvidence,
    writePreflight,
    runGit,
    getReviewTreeStateSha256FromFixtureContext,
    updateLatestHistoricalReviewRecordedDetails
} from './gates-review-reuse-fixtures';
import { writeBudgetOutputFilters } from '../../gate-test-helpers';
import {
    buildReviewFindingsValidationArtifact,
    getReviewFindingsValidationArtifactPath,
    getReviewFindingsValidationArtifactSnapshotPath,
    validateReviewFindingsValidationArtifactForReceipt
} from '../../../../../../src/gates/review/review-findings-validation-artifact';
import {
    buildReviewFindingsDispositionArtifact,
    getReviewFindingsDispositionArtifactPath,
    getReviewFindingsDispositionArtifactSnapshotPath
} from '../../../../../../src/gates/review/review-findings-disposition-artifact';
import {
    resolveLockedReviewFindingPolicyFromPreflight,
    resolveLockedReviewFindingPolicyFromReceiptDispositionEvidence
} from '../../../../../../src/gates/review/review-finding-disposition';
import { validateReviewFindingsDispositionEvidence } from '../../../../../../src/gates/review/review-findings-disposition-evidence';
import {
    validateReviewFindingsContract
} from '../../../../../../src/gates/review/review-findings-artifact-verdict';
import { resolveReviewContextExecutionEvidenceBindings } from '../../../../../../src/gates/review/review-evidence-contract';
import type { ReviewRemediationReviewContract } from '../../../../../../src/gates/review-remediation/review-remediation-review-contract';
import {
    materializeReviewFindingsFollowUpTasks
} from '../../../../../../src/gates/review/review-findings-follow-up-tasks';
import {
    TRUST_BOUNDARY_ANALYSIS_RULE_ID
} from '../../../../../../src/core/trust-boundary-analysis';
import {
    QUALITY_CHECKLIST_ID,
    resolveDefaultQualityChecklistArtifactPath
} from '../../../../../../src/gates/quality-checklist';
import { buildScopeContentFingerprint, getWorkspaceSnapshot } from '../../../../../../src/gates/compile/compile-gate';
import { discoverGroupedFollowUpArtifactPaths, readReviewArtifactState } from '../../../../../../src/gates/next-step/next-step-review-artifact-readers';
import { resolveNextStep } from '../../../../../../src/gates/next-step/next-step';
import { reviewStateHasSatisfiedEvidence, getHiddenReviewTimingTrustRemediation } from '../../../../../../src/gates/next-step/next-step-review-evidence';
import { handleCompletionGate } from '../../../../../../src/cli/commands/gate-task-handlers';
import { buildTaskAuditSummary } from '../../../../../../src/gates/task-audit/task-audit-summary';
import { runCompletionGate } from '../../../../../../src/gates/completion';
import { buildDefaultWorkflowConfig } from '../../../../../../src/core/workflow-config';
import { pathListSha256 } from '../../../../../../src/gates/shared/canonical-path-list';
import { inspectQualityValidationPhases } from '../../../../../../src/gates/quality-checklist/quality-checklist-validation-phases';
import { runIntermediateCommandCommand } from '../../../../../../src/cli/commands/gate-flows/command-run/command-run-flow';
import type { ReviewCoverageContract } from '../../../../../../src/gates/review/review-coverage-ledger';
import { buildDeclaredReviewCoverageContract } from '../../../../../../src/gates/review-context/review-context-coverage';
import { getReviewContextFullSuiteValidationViolations } from '../../../../../../src/gates/review-context/review-context-validation-evidence';
import { writeArtifactThenEmitMandatoryFullSuiteEvent } from '../../../../../../src/cli/commands/gate-flows/full-suite/full-suite-validation-lifecycle';
import { completeFullSuiteReports, fullSuiteArtifactSnapshotPath, startFullSuiteReports } from '../../../../../../src/gates/full-suite/full-suite-report-evidence';
import { sha256RedactedJsonPayload } from '../../../../../../src/core/redaction';


function sha256File(filePath: string): string {
    const crypto = require('node:crypto');
    return crypto.createHash('sha256').update(fs.readFileSync(filePath, 'utf8')).digest('hex');
}

function sha256Text(text: string): string {
    const crypto = require('node:crypto');
    return crypto.createHash('sha256').update(text).digest('hex');
}

function sha256Json(value: unknown): string {
    return sha256Text(`${JSON.stringify(value, null, 2)}\n`);
}

function seedBalancedTaskQueue(repoRoot: string, taskId: string): void {
    seedTaskQueue(repoRoot, taskId);
    const taskPath = path.join(repoRoot, 'TASK.md');
    const taskText = fs.readFileSync(taskPath, 'utf8');
    fs.writeFileSync(taskPath, taskText.replace('| default | fixture |', '| balanced | fixture |'), 'utf8');
    const configDir = path.join(repoRoot, 'garda-agent-orchestrator', 'live', 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.copyFileSync(
        path.resolve('template/config/profiles.json'),
        path.join(configDir, 'profiles.json')
    );
}

async function seedTrustBoundaryChecklist(repoRoot: string, taskId: string, preflightPath: string): Promise<void> {
    const artifactPath = resolveDefaultQualityChecklistArtifactPath(repoRoot, taskId);
    const evidenceRelativePath = 'tests/node/gates/review-context/review-context-trust-boundary-analysis.test.ts';
    const evidencePath = path.join(repoRoot, evidenceRelativePath);
    fs.mkdirSync(path.dirname(evidencePath), { recursive: true });
    fs.writeFileSync(
        evidencePath,
        [
            "const test = require('node:test');",
            "const assert = require('node:assert/strict');",
            "const { createHash } = require('node:crypto');",
            "test('rejects replaced trust-boundary evidence', () => {",
            "    const digest = value => createHash('sha256').update(value).digest('hex');",
            "    assert.throws(() => assert.equal(digest('replacement'), digest('original')));",
            '});', ''
        ].join('\n'),
        'utf8'
    );
    const preflight = JSON.parse(fs.readFileSync(preflightPath, 'utf8')) as Record<string, unknown>;
    const files = preflight.changed_files as string[];
    const source = String(preflight.detection_source);
    const snapshot = getWorkspaceSnapshot(repoRoot, source, true, files);
    const metrics = { ...(preflight.metrics as Record<string, unknown>),
        changed_files_sha256: pathListSha256(files),
        scope_content_sha256: buildScopeContentFingerprint(repoRoot, source, files),
        scope_sha256: snapshot.scope_sha256 };
    preflight.metrics = metrics;
    fs.writeFileSync(preflightPath, `${JSON.stringify(preflight, null, 2)}\n`, 'utf8');
    appendTaskEvent(getOrchestratorRoot(repoRoot), taskId, 'PREFLIGHT_CLASSIFIED', 'INFO',
        'Current review-reuse fixture preflight.', { output_path: preflightPath.replace(/\\/gu, '/'), ...metrics });
    writeCompilePassEvidence(repoRoot, taskId, preflightPath);
    const testContext = process.env.NODE_TEST_CONTEXT;
    let execution: Awaited<ReturnType<typeof runIntermediateCommandCommand>>;
    try {
        delete process.env.NODE_TEST_CONTEXT;
        execution = await runIntermediateCommandCommand({ repoRoot, taskId, preflightPath,
            commandSource: 'targeted-test',
            command: `node --experimental-strip-types --test --test-reporter=tap ${evidenceRelativePath}` });
    } finally {
        if (testContext === undefined) delete process.env.NODE_TEST_CONTEXT;
        else process.env.NODE_TEST_CONTEXT = testContext;
    }
    assert.equal(execution.exitCode, 0, execution.outputLines.join('\n'));
    const preflightSha256 = sha256File(preflightPath);
    const artifact = {
        task_id: taskId,
        checklist_id: QUALITY_CHECKLIST_ID,
        preflight_sha256: preflightSha256,
        status: 'PASS',
        rules: [{
            id: TRUST_BOUNDARY_ANALYSIS_RULE_ID,
            scope_applicability: 'active'
        }],
        answers: [{
            rule_id: TRUST_BOUNDARY_ANALYSIS_RULE_ID,
            trust_boundary_matrix: [{
                boundary_id: 'TB-FIXTURE-001',
                boundary: 'Workflow configuration input to review-reuse validation',
                authority_source: 'Hash-chained QUALITY_CHECKLIST_RECORDED test event',
                mutable_inputs: ['workflow configuration', 'quality-checklist artifact'],
                integrity_evidence: ['recorded artifact sha256', 'preflight sha256'],
                canonical_reconstruction: 'Rebuild from the current workflow configuration and preflight.',
                toctou_replay: 'Reject a digest mismatch or stale preflight binding.',
                negative_paths: [{
                    kind: 'replaced',
                    scenario: 'rejects replaced trust-boundary evidence',
                    expected_behavior: 'Reject review-context construction.',
                    evidence_files: [
                        `${evidenceRelativePath}#rejects replaced trust-boundary evidence`
                    ]
                }]
            }]
        }]
    };
    const validation = inspectQualityValidationPhases({ repoRoot, taskId, preflight, preflightSha256,
        matrixRequired: true, matrix: artifact.answers[0].trust_boundary_matrix });
    assert.equal(validation?.phases.structural, 'BOUND');
    assert.equal(validation?.phases.execution, 'OBSERVED', JSON.stringify(validation?.phases.execution_diagnostics));
    const artifactText = `${JSON.stringify({ ...artifact, status: 'PENDING_VALIDATION',
        validation_phases: validation.phases }, null, 2)}\n`;
    fs.mkdirSync(path.dirname(artifactPath), { recursive: true });
    fs.writeFileSync(artifactPath, artifactText, 'utf8');
    appendTaskEvent(
        getOrchestratorRoot(repoRoot),
        taskId,
        'QUALITY_CHECKLIST_RECORDED',
        'PASS',
        'Quality checklist test fixture recorded.',
        {
            artifact_path: artifactPath.replace(/\\/gu, '/'),
            artifact_hash: sha256Text(artifactText),
            status: 'PASS',
            outcome: 'PASS',
            checklist_id: QUALITY_CHECKLIST_ID,
            preflight_path: path.resolve(preflightPath).replace(/\\/gu, '/'),
            preflight_sha256: preflightSha256
        },
        { actor: 'gate' }
    );
}

function addBalancedLowFindingToReusableCodeReview(
    repoRoot: string,
    taskId: string,
    preflightPath: string
): void {
    const reviewsRoot = getReviewsRoot(repoRoot);
    const artifactPath = path.join(reviewsRoot, `${taskId}-code.md`);
    const receiptPath = path.join(reviewsRoot, `${taskId}-code-receipt.json`);
    const reviewContextPath = path.join(reviewsRoot, `${taskId}-code-review-context.json`);
    const reviewContextText = fs.readFileSync(reviewContextPath, 'utf8');
    const reviewContext = JSON.parse(reviewContextText) as Record<string, unknown>;
    const reviewContextSha256 = sha256Text(reviewContextText);
    const reviewTreeStateSha256 = getReviewTreeStateSha256FromFixtureContext(reviewContext);
    const coverageContract = reviewContext.coverage_contract as Record<string, unknown>;
    const reviewExecution = reviewContext.review_execution as ReviewRemediationReviewContract;
    const reviewExecutionBindings = resolveReviewContextExecutionEvidenceBindings(reviewContext).bindings!;
    const report = JSON.parse(fs.readFileSync(artifactPath, 'utf8')) as Record<string, unknown>;
    const findings = report.findings as Record<string, unknown[]>;
    const coverageLedger = report.coverage_ledger as Record<string, unknown>;
    const entries = coverageLedger.entries as Array<Record<string, unknown>>;
    const obligationId = String(entries[0]?.obligation_id || 'FILE-001');
    findings.low = [{
        id: 'F-001',
        title: 'Accepted low follow-up finding',
        description: 'A low severity reviewer finding at src/gates/review-context/review-context-token-economy.ts:54 should be retained as non-blocking under balanced review finding policy.',
        evidence: [{
            location: 'src/app.ts:1',
            observation: 'The changed line remains covered by historical review evidence.'
        }],
        coverage_obligation_ids: [obligationId]
    }];
    entries[0].finding_ids = ['F-001'];
    const artifactText = `${JSON.stringify(report, null, 2)}\n`;
    fs.writeFileSync(artifactPath, artifactText, 'utf8');
    const artifactSha256 = sha256Text(artifactText);
    const artifactSnapshotPath = artifactPath.replace(/\.md$/u, `-artifact-${artifactSha256}.md`);
    fs.writeFileSync(artifactSnapshotPath, artifactText, 'utf8');

    const validation = validateReviewFindingsContract({
        content: artifactText,
        expectedTaskId: taskId,
        expectedReviewType: 'code',
        expectedReviewContextSha256: reviewContextSha256,
        expectedTreeStateSha256: reviewTreeStateSha256 || undefined,
        coverageContract: coverageContract as never,
        repoRoot,
        expectedReviewExecutionContract: reviewExecution
    });
    assert.equal(validation.valid, true, validation.violations.join('\n'));
    const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as Record<string, unknown>;
    const validationArtifactPath = getReviewFindingsValidationArtifactPath(artifactPath);
    const validationArtifact = buildReviewFindingsValidationArtifact({
        taskId,
        reviewType: 'code',
        validation,
        reviewOutputSha256: artifactSha256,
        reviewArtifactPath: artifactPath,
        reviewArtifactSha256: artifactSha256,
        reviewContextPath,
        reviewContextSha256,
        preflightPath,
        preflightSha256: String(receipt.preflight_sha256 || ''),
        scopeSha256: typeof receipt.scope_sha256 === 'string' ? receipt.scope_sha256 : null,
        reviewScopeSha256: typeof receipt.review_scope_sha256 === 'string' ? receipt.review_scope_sha256 : null,
        codeScopeSha256: typeof receipt.code_scope_sha256 === 'string' ? receipt.code_scope_sha256 : null,
        reviewTreeStateSha256,
        coverageContract: coverageContract as never
    });
    const validationArtifactSha256 = sha256Json(validationArtifact);
    const validationArtifactSnapshotPath = getReviewFindingsValidationArtifactSnapshotPath(
        validationArtifactPath,
        validationArtifactSha256
    );
    fs.writeFileSync(validationArtifactPath, `${JSON.stringify(validationArtifact, null, 2)}\n`, 'utf8');
    fs.writeFileSync(validationArtifactSnapshotPath, `${JSON.stringify(validationArtifact, null, 2)}\n`, 'utf8');

    const preflight = JSON.parse(fs.readFileSync(preflightPath, 'utf8')) as Record<string, unknown>;
    const policyResolution = resolveLockedReviewFindingPolicyFromPreflight(preflight);
    const dispositionArtifactPath = getReviewFindingsDispositionArtifactPath(artifactPath);
    const dispositionArtifact = buildReviewFindingsDispositionArtifact({
        taskId,
        reviewType: 'code',
        validationArtifact,
        validationArtifactPath,
        validationArtifactSha256,
        policyResolution
    });
    const dispositionArtifactSha256 = sha256Json(dispositionArtifact);
    const dispositionSnapshotPath = getReviewFindingsDispositionArtifactSnapshotPath(
        dispositionArtifactPath,
        dispositionArtifactSha256
    );
    fs.writeFileSync(dispositionArtifactPath, `${JSON.stringify(dispositionArtifact, null, 2)}\n`, 'utf8');
    fs.writeFileSync(dispositionSnapshotPath, `${JSON.stringify(dispositionArtifact, null, 2)}\n`, 'utf8');

    const reportSha256 = sha256Json(report);
    Object.assign(receipt, {
        review_artifact_sha256: artifactSha256,
        review_output_sha256: artifactSha256,
        review_output_format: 'findings_json',
        review_output_schema_version: Number(report.schema_version),
        review_findings_report_sha256: reportSha256,
        review_findings_report: report,
        review_findings_summary: {
            finding_counts: { critical: 0, high: 0, medium: 0, low: 1 },
            residual_risk_count: 0,
            coverage_entry_count: entries.length
        },
        review_findings_validation: {
            artifact_path: validationArtifactPath.replace(/\\/g, '/'),
            artifact_sha256: validationArtifactSha256,
            snapshot_path: validationArtifactSnapshotPath.replace(/\\/g, '/'),
            snapshot_sha256: validationArtifactSha256,
            status: validationArtifact.validation_result.status,
            accepted: validationArtifact.validation_result.accepted,
            validation_result_sha256: validationArtifact.validation_result_sha256,
            violation_count: validationArtifact.validation_result.violations.length
        },
        review_findings_disposition: dispositionArtifact.disposition_result,
        review_findings_disposition_artifact: {
            artifact_path: dispositionArtifactPath.replace(/\\/g, '/'),
            artifact_sha256: dispositionArtifactSha256,
            snapshot_path: dispositionSnapshotPath.replace(/\\/g, '/'),
            snapshot_sha256: dispositionArtifactSha256,
            disposition_result_sha256: dispositionArtifact.disposition_result_sha256,
            policy_id: dispositionArtifact.policy.policy_id,
            policy_source: dispositionArtifact.policy.policy_source,
            item_count: dispositionArtifact.summary.item_count,
            fix_now_count: dispositionArtifact.summary.fix_now_count,
            follow_up_pending_count: dispositionArtifact.summary.follow_up_pending_count,
            ignored_count: dispositionArtifact.summary.ignored_count,
            blocking_count: dispositionArtifact.summary.blocking_count
        },
        review_output_contract: {
            schema_version: 1,
            format: 'findings_json',
            report_sha256: reportSha256,
            validation_artifact_sha256: validationArtifactSha256,
            validation_result_sha256: validationArtifact.validation_result_sha256,
            disposition_artifact_sha256: dispositionArtifactSha256,
            disposition_result_sha256: dispositionArtifact.disposition_result_sha256,
            raw_output_sha256: artifactSha256,
            review_artifact_sha256: artifactSha256,
            review_context_sha256: reviewContextSha256,
            review_tree_state_sha256: reviewTreeStateSha256,
            coverage_contract_sha256: String(coverageContract.contract_sha256 || ''),
            ...reviewExecutionBindings,
            reviewer_identity: receipt.reviewer_identity,
            reviewer_provenance_event_sha256: (receipt.reviewer_provenance as Record<string, unknown> | undefined)?.event_sha256 ?? null
        }
    });
    const receiptText = `${JSON.stringify(receipt, null, 2)}\n`;
    const receiptSha256 = sha256Text(receiptText);
    const receiptSnapshotPath = artifactPath.replace(/\.md$/u, `-receipt-${receiptSha256}.json`);
    fs.writeFileSync(receiptPath, receiptText, 'utf8');
    fs.writeFileSync(receiptSnapshotPath, receiptText, 'utf8');
    updateLatestHistoricalReviewRecordedDetails(repoRoot, taskId, 'code', (details) => {
        Object.assign(details, receipt, {
            receipt_path: receiptPath.replace(/\\/g, '/'),
            receipt_sha256: receiptSha256,
            receipt_snapshot_path: receiptSnapshotPath.replace(/\\/g, '/'),
            receipt_snapshot_sha256: receiptSha256,
            review_artifact_path: artifactPath.replace(/\\/g, '/'),
            review_artifact_snapshot_path: artifactSnapshotPath.replace(/\\/g, '/'),
            review_artifact_snapshot_sha256: artifactSha256,
            review_context_path: reviewContextPath.replace(/\\/g, '/')
        });
    });
}

function enablePreReviewFullSuite(repoRoot: string, reportFiles?: { path: string; max_bytes: number }[]): void {
    const workflowConfigPath = path.join(repoRoot, 'garda-agent-orchestrator', 'live', 'config', 'workflow-config.json');
    const workflowConfig = JSON.parse(fs.readFileSync(workflowConfigPath, 'utf8')) as {
        full_suite_validation: {
            enabled: boolean;
            command: string;
            placement: string;
            report_files?: typeof reportFiles;
        };
    };
    workflowConfig.full_suite_validation.enabled = true;
    workflowConfig.full_suite_validation.command = 'npm test';
    workflowConfig.full_suite_validation.placement = 'after_compile_before_reviews';
    if (reportFiles) workflowConfig.full_suite_validation.report_files = reportFiles;
    fs.writeFileSync(workflowConfigPath, `${JSON.stringify(workflowConfig, null, 2)}\n`, 'utf8');
}

function junitReport(time: string, outcome = ''): string {
    return `<testsuite name="app" tests="2" time="${time}"><testcase classname="app" name="adds" time="${time}"/>`
        + `<testcase classname="app" name="subtracts" time="${time}">${outcome}</testcase></testsuite>\n`;
}

/**
 * Retained report evidence of a genuine run: the task's own process evidence recorded inside an adapter capture,
 * with the report writes inside its selected process window.
 */
function capturedSuiteRun(repoRoot: string, taskId: string, report: string, extraReports: Record<string, string | null> = {}): Record<string, unknown> {
    const reports = { 'reports/junit.xml': report, ...extraReports };
    fs.rmSync(path.join(repoRoot, 'reports'), { recursive: true, force: true });
    fs.mkdirSync(path.join(repoRoot, 'reports'), { recursive: true });
    // Keep filesystem timestamps inside the synthetic process window on Windows.
    const tick = () => { const until = Date.now() + 20; while (Date.now() < until) { /* advance the fixture clock */ } };
    const start = prepareValidationReportCapture(repoRoot, Object.keys(reports).map(path => ({ path, max_bytes: 65536 })),
        { evidenceDirectory: 'garda-agent-orchestrator/runtime/fixture-report-evidence' })!;
    tick();
    const process = fixtureTaskTestProcessEvidence(repoRoot, taskId, { exit_code: 0, timed_out: false, cycle_binding: {} }) as {
        task_test_process_evidence?: TaskValidationProcessEvidence;
    };
    const invocation = process.task_test_process_evidence?.invocations[0];
    assert.ok(invocation, 'the fixture task has a selected test plan');
    tick();
    for (const [file, content] of Object.entries(reports)) {
        if (content !== null) fs.writeFileSync(path.join(repoRoot, file), content);
    }
    tick();
    invocation.completed_at = new Date().toISOString();
    const capture = completeValidationReportCapture(repoRoot, start, [invocation.execution_id])!;
    assert.equal(capture.violations.length, Object.values(reports).filter(content => content === null).length, capture.violations.join('\n'));
    return { ...process, task_test_execution_proof: [capture] };
}

function writeFullSuitePassEvidence(
    repoRoot: string,
    taskId: string,
    preflightPath: string,
    revision: string,
    extra: Record<string, unknown> = {}
): string {
    const reviewsRoot = getReviewsRoot(repoRoot);
    const latestCompile = [...readTaskTimelineEvents(repoRoot, taskId)]
        .reverse()
        .find((event) => event.event_type === 'COMPILE_GATE_PASSED');
    assert.ok(latestCompile);
    const compileTimestamp = String((latestCompile as Record<string, unknown>).timestamp_utc || '').trim();
    assert.ok(compileTimestamp);
    const outputArtifactPath = path.join(reviewsRoot, `${taskId}-full-suite-${revision}.log`);
    fs.writeFileSync(outputArtifactPath, `full suite pass ${revision}\n`, 'utf8');
    const cycleBinding = {
        task_id: taskId,
        preflight_path: preflightPath.replace(/\\/g, '/'),
        preflight_sha256: sha256File(preflightPath),
        compile_gate_timestamp: compileTimestamp
    };
    const artifactPath = path.join(reviewsRoot, `${taskId}-full-suite-validation.json`);
    fs.writeFileSync(artifactPath, `${JSON.stringify({
        task_id: taskId,
        status: 'PASSED',
        enabled: true,
        command: 'npm test',
        placement: 'after_compile_before_reviews',
        exit_code: 0,
        timed_out: false,
        duration_ms: 1000,
        output_artifact_path: outputArtifactPath.replace(/\\/g, '/'),
        compact_summary: [`# full suite pass ${revision}`],
        failure_chunks: [],
        violations: [],
        warnings: [],
        cycle_binding: cycleBinding,
        ...extra
    }, null, 2)}\n`, 'utf8');
    recordFixtureFullSuiteArtifact(repoRoot, taskId);
    return artifactPath;
}

describe('cli/commands/gates - review reuse upstream reuse', () => {
    it('rejects schema-v3 reuse when the source findings validation artifact is tampered before materialization', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-976-validation-reject';
        seedTaskQueue(repoRoot, taskId);
        seedInitAnswers(repoRoot, 'Qwen');
        fs.writeFileSync(path.join(repoRoot, '.gitignore'), 'TASK.md\ngarda-agent-orchestrator/runtime/\n', 'utf8');
        initializeGitRepo(repoRoot);
        fs.writeFileSync(path.join(repoRoot, 'src', 'app.ts'), 'const value = 1;\n', 'utf8');
        runEnterTaskMode({
            repoRoot,
            taskId,
            taskSummary: 'Reject tampered findings validation reuse evidence'
        });

        const priorPreflightPath = writePreflight(repoRoot, taskId, {
            detection_source: 'explicit_changed_files',
            changed_files: ['src/app.ts'],
            metrics: { changed_lines_total: 1 },
            required_reviews: {
                code: true,
                db: false,
                security: false,
                refactor: false,
                api: false,
                test: false,
                performance: false,
                infra: false,
                dependency: false
            }
        }, `${taskId}-prior-preflight.json`);
        const reviewsRoot = getReviewsRoot(repoRoot);
        const reviewContextPath = path.join(reviewsRoot, `${taskId}-code-review-context.json`);
        seedReusableReviewEvidence(repoRoot, taskId, 'code', 'REVIEW PASSED', priorPreflightPath, reviewContextPath, 'agent:code-reviewer');
        const receiptPath = path.join(reviewsRoot, `${taskId}-code-receipt.json`);
        const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as Record<string, unknown>;
        const validationReference = receipt.review_findings_validation as Record<string, unknown>;
        const validationArtifactPath = String(validationReference.artifact_path || '').trim();
        const validationSnapshotPath = String(validationReference.snapshot_path || '').trim();
        assert.ok(validationArtifactPath);
        assert.ok(validationSnapshotPath);
        fs.writeFileSync(validationArtifactPath, `${JSON.stringify({ tampered: true }, null, 2)}\n`, 'utf8');
        fs.writeFileSync(validationSnapshotPath, `${JSON.stringify({ tampered: true }, null, 2)}\n`, 'utf8');

        const preflightPath = writePreflight(repoRoot, taskId, {
            detection_source: 'explicit_changed_files',
            changed_files: ['src/app.ts'],
            metrics: { changed_lines_total: 1 },
            required_reviews: {
                code: true,
                db: false,
                security: false,
                refactor: false,
                api: false,
                test: false,
                performance: false,
                infra: false,
                dependency: false
            }
        });
        writeCompilePassEvidence(repoRoot, taskId, preflightPath);

        const previousExitCode = process.exitCode;
        const previousCwd = process.cwd();
        process.exitCode = 0;
        let observedExitCode = 0;
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate',
                'build-review-context',
                '--review-type', 'code',
                '--depth', '2',
                '--preflight-path', preflightPath,
                '--output-path', reviewContextPath,
                '--repo-root', repoRoot
            ]);
            observedExitCode = process.exitCode ?? 0;
        } finally {
            process.chdir(previousCwd);
            process.exitCode = previousExitCode;
        }

        assert.equal(observedExitCode, 0);
        const latestReceipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as Record<string, unknown>;
        assert.notEqual(latestReceipt.reused_existing_review, true);
        const events = readTaskTimelineEvents(repoRoot, taskId);
        const latestCompileSequence = findLastTimelineEventIndex(events, (event) => event.event_type === 'COMPILE_GATE_PASSED');
        const currentCycleRecordedEvents = events.filter((event, index) => (
            index > latestCompileSequence
            && event.event_type === 'REVIEW_RECORDED'
            && String((event.details as Record<string, unknown> | undefined)?.review_type || '').toLowerCase() === 'code'
        ));
        assert.equal(currentCycleRecordedEvents.length, 0);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });


    for (const mismatchedBinding of ['preflight_sha256', 'scope_sha256'] as const) {
        it(`rejects chained materialization outside an authenticated grouped window with mismatched ${mismatchedBinding}`, async (t) => {
            const repoRoot = createTempRepo();
            t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
            const taskId = `T-904a-chained-${mismatchedBinding.replaceAll('_', '-')}`;
            seedTaskQueue(repoRoot, taskId);
            seedInitAnswers(repoRoot, 'Qwen');
            runEnterTaskMode({ repoRoot, taskId, taskSummary: 'Reject unbound chained review materialization' });
            const reviewsRoot = getReviewsRoot(repoRoot);
            const reviewContextPath = path.join(reviewsRoot, `${taskId}-code-review-context.json`);
            const receiptPath = path.join(reviewsRoot, `${taskId}-code-receipt.json`);
            const artifactPath = path.join(reviewsRoot, `${taskId}-code.md`);
            const preflightOverrides = {
                changed_files: ['src/app.ts'],
                metrics: { changed_lines_total: 3 },
                required_reviews: {
                    code: true, db: false, security: false, refactor: false, api: false,
                    test: false, performance: false, infra: false, dependency: false
                }
            };
            const priorPreflightPath = writePreflight(
                repoRoot, taskId, preflightOverrides, `${taskId}-prior-preflight.json`
            );
            seedReusableReviewEvidence(repoRoot, taskId, 'code', 'REVIEW PASSED', priorPreflightPath,
                reviewContextPath, 'agent:code-reviewer');
            const preflightPath = writePreflight(repoRoot, taskId, preflightOverrides);
            writeCompilePassEvidence(repoRoot, taskId, preflightPath);
            const firstReuse = await runBuildReviewContextCommand({
                repoRoot, reviewType: 'code', depth: 2, preflightPath, outputPath: reviewContextPath
            });
            assert.equal(firstReuse.reusedReviewEvidence, true, firstReuse.outputLines.join('\n'));
            const receiptRecord = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as Record<string, unknown>;
            assert.equal(receiptRecord.reused_existing_review, true);
            const receiptHash = (key: string): string | null => typeof receiptRecord[key] === 'string'
                ? String(receiptRecord[key]) : null;
            const provenance = normalizeReviewReceiptReviewerProvenance(receiptRecord.reviewer_provenance);
            assert.ok(provenance);
            const reference = receiptRecord.review_findings_validation as Record<string, unknown>;
            const validation = JSON.parse(fs.readFileSync(String(reference.snapshot_path), 'utf8'));
            const sourceBindings = validation.validation_result.bindings.scope;
            const mismatchedReceipt = {
                ...receiptRecord,
                preflight_sha256: sourceBindings.preflight_sha256,
                scope_sha256: sourceBindings.scope_sha256,
                [mismatchedBinding]: 'f'.repeat(64)
            } as unknown as ReviewReceipt;
            assert.notEqual(sourceBindings[mismatchedBinding], mismatchedReceipt[mismatchedBinding]);
            const preflightPayload = JSON.parse(fs.readFileSync(preflightPath, 'utf8'));
            const currentContext = JSON.parse(fs.readFileSync(reviewContextPath, 'utf8'));
            const timelinePath = path.join(getOrchestratorRoot(repoRoot), 'runtime', 'task-events', `${taskId}.jsonl`);
            const receiptBefore = fs.readFileSync(receiptPath);
            const timelineBefore = fs.readFileSync(timelinePath);
            const events = readTaskTimelineEvents(repoRoot, taskId);
            const latestCompile = findLastTimelineEventIndex(events, event => event.event_type === 'COMPILE_GATE_PASSED');
            const latestRecorded = findLastTimelineEventIndex(events, event => event.event_type === 'REVIEW_RECORDED');
            assert.ok(latestRecorded > latestCompile, 'R1 has no later compile establishing a historical grouped window');

            // Exercise the actual locked writer with real R1 evidence; no historical window was authenticated.
            const result = await materializeReusedReviewEvidence({
                repoRoot, taskId, reviewType: 'code', preflightPath, preflightPayload,
                reviewContextPath, artifactPath, receiptPath, nonTestReviewScope: true,
                codeScopeFingerprint: computeReviewReuseCodeScopeFingerprint('code', preflightPayload, repoRoot),
                reviewScopeFingerprint: computeReviewRelevantScopeFingerprint(preflightPayload, repoRoot),
                currentPreflightHash: sha256File(preflightPath),
                currentReviewContextSha256: sha256File(reviewContextPath),
                currentReviewTreeStateSha256: getReviewTreeStateSha256FromFixtureContext(currentContext),
                currentContextReuseSha256: computeReviewContextReuseHash(currentContext),
                candidate: {
                    telemetryReceiptPath: receiptPath, sourceReceiptPath: receiptPath,
                    sourceReceiptSha256: sha256File(receiptPath), sourceArtifactPath: artifactPath,
                    sourceKind: 'latest_receipt', sourceEvent: null, sourceDescription: 'real current-cycle R1 receipt'
                },
                reusedFromReceiptPath: receiptHash('reused_from_receipt_path'),
                reusedFromReceiptSha256: receiptHash('reused_from_receipt_sha256'),
                receipt: mismatchedReceipt,
                reviewerExecutionMode: String(receiptRecord.reviewer_execution_mode),
                reviewerIdentity: String(receiptRecord.reviewer_identity),
                historicalReviewerProvenance: provenance,
                expectedContextSha256: receiptHash('reused_from_review_context_sha256'),
                expectedContextReuseSha256: receiptHash('reused_from_review_context_reuse_sha256'),
                historicalSchema3ContextReuseHashMatches: Number(receiptRecord.reused_from_review_context_schema_version) === 3,
                expectedReviewTreeStateSha256: receiptHash('reused_from_review_tree_state_sha256'),
                expectedReviewScopeSha256: receiptHash('reused_from_review_scope_sha256'),
                expectedCodeScopeSha256: receiptHash('reused_from_code_scope_sha256'),
                contextContractBindingsRequired: true,
                currentReviewContextContractBindings: resolveReviewContextReuseContractBindings(currentContext),
                historicalReviewArtifactSha256: sha256File(artifactPath),
                artifactText: fs.readFileSync(artifactPath, 'utf8')
            });
            assert.equal(result.materialized, false, `${mismatchedBinding}: ${result.reason}`);
            assert.match(result.reason || '', new RegExp(`${mismatchedBinding}.*mismatch`, 'u'));
            assert.deepEqual(fs.readFileSync(receiptPath), receiptBefore, 'rejected materialization must not replace R1');
            assert.deepEqual(fs.readFileSync(timelinePath), timelineBefore, 'rejected materialization must not emit reuse evidence');
        });
    }

    for (const materializationMode of ['grouped_by_parent', 'per_finding'] as const) {
    it(materializationMode === 'grouped_by_parent'
        ? 'reuses current-cycle code review evidence and unblocks downstream test review when runtime code scope is unchanged'
        : 'rejects forged grouped follow-up authority for a per-finding profile after real review reuse', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-904a-reuse-code-review';
        seedBalancedTaskQueue(repoRoot, taskId);
        if (materializationMode === 'per_finding') {
            const profilesPath = path.join(repoRoot, 'garda-agent-orchestrator/live/config/profiles.json');
            const profiles = JSON.parse(fs.readFileSync(profilesPath, 'utf8'));
            profiles.built_in_profiles.balanced.review_follow_up_policy.materialization_mode = materializationMode;
            fs.writeFileSync(profilesPath, JSON.stringify(profiles));
        }
        seedInitAnswers(repoRoot, 'Codex');
        const workflow = JSON.parse(fs.readFileSync(path.join(repoRoot, 'garda-agent-orchestrator/live/config/workflow-config.json'), 'utf8')) as ReturnType<typeof buildDefaultWorkflowConfig>;
        workflow.full_suite_validation.enabled = false;
        workflow.project_memory_maintenance.enabled = false;
        fs.writeFileSync(path.join(repoRoot, 'garda-agent-orchestrator/live/config/workflow-config.json'), JSON.stringify(workflow));
        for (const source of ['template/skills/test-review', 'template/skill-packs/quality-architecture/skills/testing-strategy']) {
            fs.cpSync(path.resolve(source), path.join(repoRoot, 'garda-agent-orchestrator/live/skills', path.basename(source)), { recursive: true });
        }
        const reviewsRoot = getReviewsRoot(repoRoot);
        fs.writeFileSync(path.join(repoRoot, '.gitignore'), 'TASK.md\ngarda-agent-orchestrator/runtime/\n', 'utf8');
        initializeGitRepo(repoRoot);
        fs.writeFileSync(path.join(repoRoot, 'src', 'app.ts'), 'const a = 5;\nconst b = 7;\nconsole.log(a + b);\n', 'utf8');

        const priorPreflightPath = writePreflight(
            repoRoot,
            taskId,
            {
                detection_source: 'explicit_changed_files',
                // The later real classification describes the same task; keep the fixture's intent identical.
                task_intent: 'Reuse code review evidence when only test scope changes',
                mode: 'FULL_PATH',
                changed_files: ['src/app.ts'],
                metrics: { changed_lines_total: 3 },
                required_reviews: {
                    code: true,
                    db: false,
                    security: false,
                    refactor: false,
                    api: false,
                    test: false,
                    performance: false,
                    infra: false,
                    dependency: false
                }
            },
            materializationMode === 'per_finding' ? `${taskId}-preflight.json` : `${taskId}-prior-preflight.json`
        );
        const reviewContextPath = path.join(reviewsRoot, `${taskId}-code-review-context.json`);
        fs.mkdirSync(path.join(repoRoot, 'tests'), { recursive: true });
        fs.writeFileSync(path.join(repoRoot, 'tests', 'app.test.ts'), 'it("works", () => {});\n', 'utf8');
        const commandsPath = path.join(repoRoot, 'commands-reuse.md');
        const outputFiltersPath = writeBudgetOutputFilters(repoRoot);
        fs.writeFileSync(commandsPath, [
            '### Compile Gate (Mandatory)',
            '```bash',
            'node -e "console.log(\'build ok\')"',
            '```'
        ].join('\n'), 'utf8');
        const codeExecution = resolveReviewerExecutionFixture(taskId, 'Qwen', 'agent:code-reviewer');

        runEnterTaskMode({
            repoRoot,
            taskId,
            taskSummary: 'Reuse code review evidence when only test scope changes'
        });
        loadTaskEntryRulePack(repoRoot, taskId);
        runHandshakeForTask(repoRoot, taskId);
        runShellSmokeForTask(repoRoot, taskId);
        writeCompilePassEvidence(repoRoot, taskId, priorPreflightPath);
        seedReusableReviewEvidence(
            repoRoot,
            taskId,
            'code',
            'REVIEW PASSED',
            priorPreflightPath,
            reviewContextPath,
            codeExecution.reviewerIdentity
        );
        addBalancedLowFindingToReusableCodeReview(repoRoot, taskId, priorPreflightPath);
        if (materializationMode === 'per_finding') {
            const originalMaterialization = materializeReviewFindingsFollowUpTasks({ repoRoot, taskId, reviewType: 'code' });
            assert.equal(originalMaterialization.status, 'MATERIALIZED', originalMaterialization.violations.join('\n'));
        }
        const preflightPath = runExplicitPreflight(
            repoRoot,
            taskId,
            'Reuse code review evidence when only test scope changes',
            ['src/app.ts', 'tests/app.test.ts'],
            `${taskId}-preflight.json`,
            path.join(reviewsRoot, `${taskId}-task-mode.json`)
        );
        loadPostPreflightRulePack(repoRoot, taskId, preflightPath);
        const compileResult = await runCompileGateCommand({
            repoRoot,
            taskId,
            preflightPath,
            commandsPath,
            outputFiltersPath,
            emitMetrics: false
        });
        assert.equal(compileResult.exitCode, 0, compileResult.outputLines.join('\n'));

        // Grouped follow-ups (balanced profile) are materialized only at closeout, so reuse inside the
        // unfinished task does not wait for them; required-review closeout still demands them.
        const pendingFollowUpReuse = await runBuildReviewContextCommand({
            repoRoot,
            reviewType: 'code',
            depth: 2,
            preflightPath,
            outputPath: reviewContextPath
        });
        assert.equal(pendingFollowUpReuse.reusedReviewEvidence, true, pendingFollowUpReuse.outputLines.join('\n'));
        assert.ok(!pendingFollowUpReuse.outputLines.some((line) => (
            line.includes('prior findings disposition evidence is not satisfied')
        )), pendingFollowUpReuse.outputLines.join('\n'));



        const previousExitCode = process.exitCode;
        const previousCwd = process.cwd();
        process.exitCode = 0;
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate',
                'build-review-context',
                '--review-type', 'code',
                '--depth', '2',
                '--preflight-path', preflightPath,
                '--output-path', reviewContextPath,
                '--repo-root', repoRoot
            ]);
            await runCliMainWithHandling([
                'gate',
                'build-review-context',
                '--review-type', 'test',
                '--depth', '2',
                '--preflight-path', preflightPath,
                '--repo-root', repoRoot
            ]);
            seedReusableReviewEvidence(repoRoot, taskId, 'test', 'TEST REVIEW PASSED', preflightPath,
                path.join(reviewsRoot, `${taskId}-test-review-context.json`), 'agent:test-reviewer');
            authenticateCurrentReviewLaunch(repoRoot, taskId, 'test');
        } finally {
            process.chdir(previousCwd);
            process.exitCode = previousExitCode;
        }

        const refreshedReceipt = JSON.parse(
            fs.readFileSync(path.join(reviewsRoot, `${taskId}-code-receipt.json`), 'utf8')
        ) as Record<string, unknown>;
        assert.equal(refreshedReceipt.reviewer_execution_mode, 'delegated_subagent');
        assert.equal(refreshedReceipt.reviewer_identity, codeExecution.reviewerIdentity);
        assert.equal(refreshedReceipt.reused_existing_review, true);
        const reusedDisposition = refreshedReceipt.review_findings_disposition as Record<string, unknown>;
        assert.equal(reusedDisposition.verdict, 'pass_with_follow_up_or_ignored_findings');
        assert.equal(reusedDisposition.blocking_count, 0);
        assert.equal(((reusedDisposition.findings as Record<string, Record<string, unknown>>).low).action, 'create_follow_up');
        const refreshedReport = refreshedReceipt.review_findings_report as Record<string, unknown>;
        assert.equal(refreshedReceipt.review_findings_report_sha256, sha256Json(refreshedReport));
        const refreshedFindings = refreshedReport.findings as Record<string, Array<Record<string, unknown>>>;
        assert.match(String(refreshedFindings.low[0].description), /review-context-token-economy\.ts:54/);
        const refreshedValidationReference = refreshedReceipt.review_findings_validation as Record<string, unknown>;
        assert.equal(
            sha256Text(fs.readFileSync(String(refreshedValidationReference.artifact_path), 'utf8')),
            refreshedValidationReference.artifact_sha256
        );
        const reviewContext = JSON.parse(fs.readFileSync(reviewContextPath, 'utf8'));
        const reusedCoverage = refreshedReceipt.review_coverage as Record<string, unknown>;
        assert.equal(reusedCoverage.status, 'PASS');
        assert.equal(reusedCoverage.contract_sha256, reviewContext.coverage_contract.contract_sha256);
        assert.equal(
            reusedCoverage.completed_obligation_count,
            reviewContext.coverage_contract.obligation_count
        );
        assert.equal(
            refreshedReceipt.review_tree_state_sha256,
            getReviewTreeStateSha256FromFixtureContext(reviewContext)
        );
        assert.equal(reviewContext.reviewer_routing.actual_execution_mode, null);
        assert.equal(reviewContext.reviewer_routing.reviewer_session_id, null);
        assert.equal(fs.existsSync(path.join(reviewsRoot, `${taskId}-test-review-context.json`)), true);
        const testState = readReviewArtifactState(reviewsRoot, taskId, 'test', preflightPath, sha256File(preflightPath),
            JSON.parse(fs.readFileSync(preflightPath, 'utf8')), repoRoot);
        assert.ok(reviewStateHasSatisfiedEvidence(repoRoot, path.join(getOrchestratorRoot(repoRoot), 'runtime/task-events'), taskId, testState),
            JSON.stringify({ state: testState, timing: getHiddenReviewTimingTrustRemediation(path.join(getOrchestratorRoot(repoRoot), 'runtime/task-events'), taskId, testState) }));
        if (materializationMode === 'per_finding') {
            const currentPreflight = JSON.parse(fs.readFileSync(preflightPath, 'utf8'));
            assert.equal(currentPreflight.profile_policy_snapshot.review_follow_up_policy.materialization_mode, 'per_finding');
            const followUpPath = path.join(reviewsRoot, `${taskId}-code-findings-follow-ups.json`);
            const originalFollowUpBytes = fs.readFileSync(followUpPath);
            const taskPath = path.join(repoRoot, 'TASK.md');
            const originalTaskBytes = fs.readFileSync(taskPath);
            const checkReviews = () => runRequiredReviewsCheckCommand({ repoRoot, taskId, preflightPath,
                codeReviewVerdict: 'REVIEW PASSED', testReviewVerdict: 'TEST REVIEW PASSED',
                reviewAuthorshipAttestationJson: '{"code":true,"test":true}', outputFiltersPath, emitMetrics: false });
            fs.writeFileSync(path.join(reviewsRoot, `${taskId}-doc-impact.json`), JSON.stringify({
                task_id: taskId, status: 'PASSED', outcome: 'PASS', decision: 'NO_DOC_UPDATES',
                rationale: 'Review follow-up reuse changes no public documentation.'
            }));
            appendTaskEvent(getOrchestratorRoot(repoRoot), taskId, 'DOC_IMPACT_ASSESSED', 'PASS', 'No documentation impact.', { decision: 'NO_DOC_UPDATES' });
            const forged = JSON.parse(originalFollowUpBytes.toString('utf8'));
            assert.equal(forged.materialization_policy.mode, 'per_finding');
            assert.equal(forged.source_receipt.receipt_sha256, refreshedReceipt.reused_from_receipt_sha256);
            forged.materialization_policy.mode = 'grouped_by_parent';
            forged.materialization_policy.group_fingerprint = 'a'.repeat(64);
            forged.source_receipt.receipt_sha256 = sha256File(path.join(reviewsRoot, `${taskId}-code-receipt.json`));
            const fingerprints = forged.items.map((item: { fingerprint: string }) => item.fingerprint).sort();
            const laneBinding = `review_follow_up_lane_binding=code:${fingerprints.length}:${sha256Json(fingerprints)}:forged`;
            const groupedMarkers = `review_follow_up_group_fingerprint=${forged.materialization_policy.group_fingerprint} ${laneBinding}`;
            const forgedTaskText = originalTaskBytes.toString('utf8').split('\n').map(line => (
                line.startsWith(`| ${forged.items[0].task_id} |`)
                    ? line.replace(/ \|$/, ` ${groupedMarkers} |`) : line
            )).join('\n');
            assert.ok(forgedTaskText.includes(groupedMarkers));
            try {
                fs.writeFileSync(taskPath, forgedTaskText);
                fs.writeFileSync(followUpPath, `${JSON.stringify(forged, null, 2)}\n`);
                const rejected = checkReviews();
                assert.notEqual(rejected.exitCode, 0, 'a grouped label must not relax per-finding source receipt authority');
                assert.match(rejected.outputLines.join('\n'), /follow-up materialization mode/u);
                const rejectedCompletion = runCompletionGate({ repoRoot, taskId, preflightPath });
                assert.equal(rejectedCompletion.status, 'FAILED');
                assert.ok(rejectedCompletion.violations.some(violation => violation.includes('follow-up materialization mode')),
                    rejectedCompletion.violations.join('\n'));
                const rejectedAudit = buildTaskAuditSummary({ repoRoot, taskId });
                assert.ok(rejectedAudit.review_coverage_summary?.entries.find(entry => entry.review_type === 'code')?.violations
                    .some(violation => violation.includes('follow-up materialization mode')),
                JSON.stringify(rejectedAudit.review_coverage_summary));
                assert.ok(rejectedAudit.review_findings_audit?.lanes.find(lane => lane.review_type === 'code')?.disposition_violations
                    .some(violation => violation.includes('follow-up materialization mode')),
                JSON.stringify(rejectedAudit.review_findings_audit));
            } finally {
                fs.writeFileSync(followUpPath, originalFollowUpBytes);
                fs.writeFileSync(taskPath, originalTaskBytes);
            }
            const restoredReviews = checkReviews();
            assert.equal(restoredReviews.exitCode, 0, restoredReviews.outputLines.join('\n'));
            const restoredCompletion = runCompletionGate({ repoRoot, taskId, preflightPath });
            assert.equal(restoredCompletion.status, 'PASSED', restoredCompletion.violations.join('\n'));
            const restoredAudit = buildTaskAuditSummary({ repoRoot, taskId });
            assert.equal(restoredAudit.review_findings_audit?.lanes.find(lane => lane.review_type === 'code')?.disposition_status, 'SATISFIED');
            assert.deepEqual(restoredAudit.review_coverage_summary?.entries.find(entry => entry.review_type === 'code')?.violations, []);
            fs.rmSync(repoRoot, { recursive: true, force: true });
            return;
        }
        const reviewGateResult = runRequiredReviewsCheckCommand({
            repoRoot,
            taskId,
            preflightPath,
            codeReviewVerdict: 'REVIEW PASSED',
            testReviewVerdict: 'TEST REVIEW PASSED',
            reviewAuthorshipAttestationJson: '{"code":true,"test":true}',
            outputFiltersPath,
            emitMetrics: false
        });
        assert.equal(reviewGateResult.exitCode, 0, reviewGateResult.outputLines.join('\n'));
        fs.writeFileSync(path.join(reviewsRoot, `${taskId}-doc-impact.json`), JSON.stringify({
            task_id: taskId, status: 'PASSED', outcome: 'PASS', decision: 'NO_DOC_UPDATES',
            rationale: 'Review follow-up reuse changes no public documentation.'
        }));
        appendTaskEvent(getOrchestratorRoot(repoRoot), taskId, 'DOC_IMPACT_ASSESSED', 'PASS', 'No documentation impact.', { decision: 'NO_DOC_UPDATES' });
        const completion = runCompletionGate({ repoRoot, taskId, preflightPath });
        assert.equal(completion.status, 'PASSED', completion.violations.join('\n'));
        await handleCompletionGate(['--task-id', taskId, '--preflight-path', preflightPath, '--repo-root', repoRoot]);
        const followUpMaterialization = materializeReviewFindingsFollowUpTasks({ repoRoot, taskId, reviewType: 'code' });
        assert.equal(followUpMaterialization.status, 'MATERIALIZED', followUpMaterialization.violations.join('\n'));
        const followUpArtifactPath = path.join(reviewsRoot, `${taskId}-code-findings-follow-ups.json`);
        const firstPublishedArtifact = fs.readFileSync(followUpArtifactPath);
        const followUpArtifact = JSON.parse(firstPublishedArtifact.toString('utf8'));
        assert.equal(followUpArtifact.source_receipt.receipt_sha256, sha256File(path.join(reviewsRoot, `${taskId}-code-receipt.json`)));
        const sameCycleRetry = materializeReviewFindingsFollowUpTasks({ repoRoot, taskId, reviewType: 'code' });
        assert.equal(sameCycleRetry.status, 'ALREADY_MATERIALIZED', sameCycleRetry.violations.join('\n'));
        assert.deepEqual(sameCycleRetry.reused_task_ids, [followUpArtifact.items[0].task_id]);
        assert.deepEqual(fs.readFileSync(followUpArtifactPath), firstPublishedArtifact);
        const publishedAudit = buildTaskAuditSummary({ repoRoot, taskId });
        assert.equal(publishedAudit.status, 'PASS', JSON.stringify(publishedAudit.blockers));
        const firstReusedReceipt = JSON.parse(fs.readFileSync(path.join(reviewsRoot, `${taskId}-code-receipt.json`), 'utf8'));
        const firstReusedReceiptHash = sha256File(path.join(reviewsRoot, `${taskId}-code-receipt.json`));
        // Re-recording the same classification uses the original execution cycle's startup evidence.
        const nextPreflight = runExplicitPreflight(repoRoot, taskId, 'Reuse code review evidence when only test scope changes',
            ['src/app.ts', 'tests/app.test.ts'], `${taskId}-preflight.json`, path.join(reviewsRoot, `${taskId}-task-mode.json`));
        loadPostPreflightRulePack(repoRoot, taskId, nextPreflight);
        appendTaskEvent(getOrchestratorRoot(repoRoot), taskId, 'IMPLEMENTATION_STARTED', 'INFO', 'Retain current implementation.',
            { preflight_path: nextPreflight.replace(/\\/gu, '/') });
        const nextCompile = await runCompileGateCommand({ repoRoot, taskId, preflightPath: nextPreflight,
            commandsPath, outputFiltersPath, emitMetrics: false });
        assert.equal(nextCompile.exitCode, 0, nextCompile.outputLines.join('\n'));
        const secondReuse = await runBuildReviewContextCommand({ repoRoot, reviewType: 'code', depth: 2,
            preflightPath: nextPreflight, outputPath: reviewContextPath });
        assert.equal(secondReuse.reusedReviewEvidence, true, secondReuse.outputLines.join('\n'));
        const secondReceipt = JSON.parse(fs.readFileSync(path.join(reviewsRoot, `${taskId}-code-receipt.json`), 'utf8'));
        assert.notEqual(sha256File(path.join(reviewsRoot, `${taskId}-code-receipt.json`)), firstReusedReceiptHash);
        assert.equal(secondReceipt.reused_from_receipt_sha256, firstReusedReceipt.reused_from_receipt_sha256);
        seedReusableReviewEvidence(repoRoot, taskId, 'test', 'TEST REVIEW PASSED', nextPreflight,
            path.join(reviewsRoot, `${taskId}-test-review-context.json`), 'agent:test-reviewer');
        authenticateCurrentReviewLaunch(repoRoot, taskId, 'test');
        const intermediateSnapshotPath = path.join(reviewsRoot, `${taskId}-code-receipt-${firstReusedReceiptHash}.json`);
        const intermediateSnapshotBytes = fs.readFileSync(intermediateSnapshotPath);
        try {
            fs.appendFileSync(intermediateSnapshotPath, ' ');
            assert.equal(materializeReviewFindingsFollowUpTasks({ repoRoot, taskId, reviewType: 'code' }).status, 'BLOCKED',
                'a tampered intermediate receipt snapshot cannot recover grouped ownership');
        } finally {
            fs.writeFileSync(intermediateSnapshotPath, intermediateSnapshotBytes);
        }
        const discoveryOptions = {
            repoRoot, reviewsRoot, parentTaskId: taskId, childTaskId: String(followUpArtifact.items[0].task_id),
            snapshotHash: String(followUpArtifact.materialization_policy.snapshot_hash)
        };
        assert.deepEqual(discoverGroupedFollowUpArtifactPaths(discoveryOptions).paths, [followUpArtifactPath],
            'the real materialized R1 source must authenticate before testing missing snapshots');
        const proofOptions = {
            repoRoot, taskId, reviewType: 'code', receipt: secondReceipt,
            receiptPath: path.join(reviewsRoot, `${taskId}-code-receipt.json`),
            receiptSha256: sha256File(path.join(reviewsRoot, `${taskId}-code-receipt.json`)),
            sourceReceiptPath: path.join(reviewsRoot, `${taskId}-code-receipt.json`),
            sourceReceiptSha256: firstReusedReceiptHash
        };
        assert.equal(hasAuthenticatedIntermediateGroupedReceiptSource(proofOptions), true,
            'the real earlier R1 receipt must authenticate before testing event order');
        const timelinePath = path.join(getOrchestratorRoot(repoRoot), 'runtime/task-events', `${taskId}.jsonl`);
        const timelineBytes = fs.readFileSync(timelinePath);
        const sourceEvent = readTaskTimelineEvents(repoRoot, taskId).find(event =>
            event.event_type === 'REVIEW_RECORDED'
            && (event.details as Record<string, unknown> | undefined)?.receipt_sha256 === firstReusedReceiptHash);
        assert.ok(sourceEvent);
        try {
            appendTaskEvent(getOrchestratorRoot(repoRoot), taskId, 'REVIEW_RECORDED', 'PASS',
                'Replay the source receipt after the current receipt.', sourceEvent.details || {});
            assert.equal(hasAuthenticatedIntermediateGroupedReceiptSource(proofOptions), false,
                'a later source event cannot prove an earlier intermediate receipt');
            assert.deepEqual(discoverGroupedFollowUpArtifactPaths(discoveryOptions).paths, [],
                'discovery must reject reversed intermediate-receipt chronology');
        } finally {
            fs.writeFileSync(timelinePath, timelineBytes);
        }
        assert.deepEqual(discoverGroupedFollowUpArtifactPaths(discoveryOptions).paths, [followUpArtifactPath],
            'restored chronological receipt evidence must remain discoverable');
        const reviewArtifactPath = path.join(reviewsRoot, `${taskId}-code.md`);
        const validation = validateReviewFindingsValidationArtifactForReceipt({
            receipt: secondReceipt, reviewArtifactPath, expectedTaskId: taskId, expectedReviewType: 'code',
            requireAccepted: true, preferSnapshot: true
        });
        assert.ok(validation.valid && validation.artifact && validation.reference && validation.artifact_sha256,
            validation.violations.join('\n'));
        const dispositionOptions = {
            repoRoot, receipt: secondReceipt, receiptPath: proofOptions.receiptPath, reviewArtifactPath,
            expectedTaskId: taskId, expectedReviewType: 'code', validationArtifact: validation.artifact,
            validationArtifactPath: validation.reference.artifact_path, validationArtifactSha256: validation.artifact_sha256,
            policyResolution: resolveLockedReviewFindingPolicyFromReceiptDispositionEvidence(secondReceipt),
            expectedReceiptPath: secondReceipt.reused_from_receipt_path,
            expectedReceiptSha256: secondReceipt.reused_from_receipt_sha256,
            preferSnapshot: true, authenticatedPreflight: JSON.parse(fs.readFileSync(nextPreflight, 'utf8'))
        };
        const acceptedDisposition = validateReviewFindingsDispositionEvidence(dispositionOptions);
        assert.equal(acceptedDisposition.valid, true, acceptedDisposition.violations.join('\n'));
        const assertMissingReceiptSnapshotRejected = (
            snapshotPath: string, label: string, rejection = /follow-up source receipt sha256/u
        ): void => {
            const snapshotBytes = fs.readFileSync(snapshotPath);
            try {
                fs.unlinkSync(snapshotPath);
                const discovery = discoverGroupedFollowUpArtifactPaths(discoveryOptions);
                assert.deepEqual(discovery.paths, [], `${label}: missing proof cannot recover grouped ownership`);
                assert.ok(discovery.diagnostics.length > 0, label);
                assert.equal(hasAuthenticatedIntermediateGroupedReceiptSource(proofOptions), false, label);
                const navigation = resolveNextStep({ repoRoot, taskId });
                assert.equal(navigation.task_id, taskId, label);
                assert.ok(navigation.next_gate, `${label}: ${navigation.reason}`);
                const rejectedReviews = runRequiredReviewsCheckCommand({ repoRoot, taskId, preflightPath: nextPreflight,
                    codeReviewVerdict: 'REVIEW PASSED', testReviewVerdict: 'TEST REVIEW PASSED',
                    reviewAuthorshipAttestationJson: '{"code":true,"test":true}', outputFiltersPath, emitMetrics: false });
                const reviewOutput = rejectedReviews.outputLines.join('\n');
                assert.notEqual(rejectedReviews.exitCode, 0, `${label}: ${reviewOutput}`);
                assert.match(reviewOutput, rejection, label);
                assert.doesNotMatch(reviewOutput, /invalid JSON/u, 'the authenticated current receipt is still valid JSON');
                const rejectedCompletion = runCompletionGate({ repoRoot, taskId, preflightPath: nextPreflight });
                assert.equal(rejectedCompletion.status, 'FAILED', label);
                assert.ok(rejectedCompletion.violations.some(violation => rejection.test(violation)),
                    `${label}: ${rejectedCompletion.violations.join('\n')}`);
                // Before current completion the coverage report defers publication checks.
                const rejectedDisposition = validateReviewFindingsDispositionEvidence(dispositionOptions);
                assert.equal(rejectedDisposition.valid, false, label);
                assert.match(rejectedDisposition.violations.join('\n'), /Review findings follow-up source receipt sha256/u, label);
                assert.equal(materializeReviewFindingsFollowUpTasks({ repoRoot, taskId, reviewType: 'code' }).status, 'BLOCKED',
                    `${label}: a missing receipt snapshot cannot recover grouped ownership`);
            } finally {
                fs.writeFileSync(snapshotPath, snapshotBytes);
            }
        };
        // R1 also authenticates the materialized child note. Without R1 the note remains in
        // the criteria hash, so a gate can reject the changed criteria before checking R2 lineage.
        assertMissingReceiptSnapshotRejected(intermediateSnapshotPath, 'intermediate R1 snapshot',
            /follow-up source receipt sha256|Task criteria changed/u);
        const admittedSnapshotPath = path.join(reviewsRoot,
            `${taskId}-code-receipt-${sha256File(path.join(reviewsRoot, `${taskId}-code-receipt.json`))}.json`);
        assertMissingReceiptSnapshotRejected(admittedSnapshotPath, 'current admitted R2 snapshot',
            /follow-up source receipt sha256|receipt_snapshot_path_missing/u);
        assert.deepEqual(discoverGroupedFollowUpArtifactPaths(discoveryOptions).paths, [followUpArtifactPath],
            'restored authenticated snapshots must recover the original grouped follow-up');
        const repeatedReviews = runRequiredReviewsCheckCommand({ repoRoot, taskId, preflightPath: nextPreflight,
            codeReviewVerdict: 'REVIEW PASSED', testReviewVerdict: 'TEST REVIEW PASSED',
            reviewAuthorshipAttestationJson: '{"code":true,"test":true}', outputFiltersPath, emitMetrics: false });
        assert.equal(repeatedReviews.exitCode, 0, repeatedReviews.outputLines.join('\n'));
        appendTaskEvent(getOrchestratorRoot(repoRoot), taskId, 'DOC_IMPACT_ASSESSED', 'PASS', 'No documentation impact.', { decision: 'NO_DOC_UPDATES' });
        const repeatedCompletion = runCompletionGate({ repoRoot, taskId, preflightPath: nextPreflight });
        assert.equal(repeatedCompletion.status, 'PASSED', repeatedCompletion.violations.join('\n'));
        await handleCompletionGate(['--task-id', taskId, '--preflight-path', nextPreflight, '--repo-root', repoRoot]);
        // The new completion can validate reused receipts. The earlier native publication still owns F1.
        const queuePath = path.join(repoRoot, 'TASK.md');
        const queueBeforeRetry = fs.readFileSync(queuePath);
        const repeatedMaterialization = materializeReviewFindingsFollowUpTasks({ repoRoot, taskId, reviewType: 'code' });
        assert.equal(repeatedMaterialization.status, 'BLOCKED', repeatedMaterialization.violations.join('\n'));
        assert.match(repeatedMaterialization.violations.join('\n'), /Existing follow-up child does not match the current grouped publication cycle/u);
        // The refusal names F1 as the task Garda published earlier and never asks to remove it.
        assert.match(repeatedMaterialization.violations.join('\n'),
            new RegExp(`row ${taskId}-F1 is the follow-up task Garda published for this parent in an earlier review cycle`, 'u'));
        assert.doesNotMatch(repeatedMaterialization.violations.join('\n'), /remove or rename/u);
        assert.equal(repeatedMaterialization.admission_refusal_code, 'reuse_bindings');
        assert.deepEqual(fs.readFileSync(queuePath), queueBeforeRetry);
        assert.deepEqual(fs.readFileSync(followUpArtifactPath), firstPublishedArtifact,
            'repeated reuse must preserve the earlier grouped child and all its publication bytes');
        const repeatedAudit = buildTaskAuditSummary({ repoRoot, taskId });
        assert.equal(repeatedAudit.final_report_contract.status, 'NOT_READY');
        assert.deepEqual(repeatedAudit.review_coverage_summary?.pending_grouped_follow_up_lanes, ['code']);
        // A DONE task audits the grouped lane with the completed-task validation inspection next-step uses.
        const activeQueue = fs.readFileSync(queuePath, 'utf8');
        const doneQueue = activeQueue.split('\n').map(line => line.startsWith(`| ${taskId} |`)
            ? line.replace(/^(\| [^|]* \| )[^|]* \|/u, '$1🟩 DONE |') : line).join('\n');
        assert.notEqual(doneQueue, activeQueue);
        fs.writeFileSync(queuePath, doneQueue);
        const doneAudit = buildTaskAuditSummary({ repoRoot, taskId });
        assert.equal(doneAudit.final_report_contract.status, 'NOT_READY');
        assert.deepEqual(doneAudit.review_coverage_summary?.pending_grouped_follow_up_lanes, ['code']);
        assert.equal(doneAudit.review_coverage_summary?.status, repeatedAudit.review_coverage_summary?.status);
        fs.writeFileSync(queuePath, activeQueue);
        const events = readTaskTimelineEvents(repoRoot, taskId);
        const publications = events.filter(event => event.event_type === 'REVIEW_FOLLOW_UP_CHILD_PUBLISHED');
        assert.equal(publications.length, 1);
        const publishedDetails = publications[0].details as Record<string, unknown> | undefined;
        assert.equal(publishedDetails?.child_task_id, followUpArtifact.items[0].task_id);
        const latestReviewRecorded = [...events].reverse().find((event) => (
            event.event_type === 'REVIEW_RECORDED'
            && String((event.details as Record<string, unknown> | undefined)?.review_type || '') === 'code'
            && (event.details as Record<string, unknown> | undefined)?.reused_existing_review === true
        ));
        const latestReviewRecordedDetails = latestReviewRecorded?.details as Record<string, unknown> | undefined;
        assert.equal(
            sha256Text(fs.readFileSync(path.join(reviewsRoot, `${taskId}-code-receipt.json`), 'utf8')),
            latestReviewRecordedDetails?.receipt_sha256
        );
        let latestCompileSequence = -1;
        for (let index = events.length - 1; index >= 0; index -= 1) {
            if (events[index].event_type === 'COMPILE_GATE_PASSED') {
                latestCompileSequence = index;
                break;
            }
        }
        const reviewPhaseSequences = events
            .map((event, index) => ({ event, index }))
            .filter(({ event }) => (
                event.event_type === 'REVIEW_PHASE_STARTED'
                && String((event.details as Record<string, unknown> | undefined)?.review_type || '').toLowerCase() === 'code'
            ))
            .map(({ index }) => index);
        const recordedEvents = events
            .map((event, index) => ({ event, index }))
            .filter(({ event }) => (
                event.event_type === 'REVIEW_RECORDED'
                && String((event.details as Record<string, unknown> | undefined)?.review_type || '').toLowerCase() === 'code'
            ));
        assert.ok(latestCompileSequence >= 0);
        assert.ok(reviewPhaseSequences.some((sequence) => sequence < latestCompileSequence));
        assert.ok(recordedEvents.some(({ index }) => index < latestCompileSequence));
        assert.equal(recordedEvents.some(({ index }) => index > latestCompileSequence), true);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    }

    it('reuses prior code-review evidence for a pure test-only rerun', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-904a-test-only-reuse';
        seedTaskQueue(repoRoot, taskId);
        seedInitAnswers(repoRoot, 'Qwen');
        const reviewsRoot = getReviewsRoot(repoRoot);
        fs.mkdirSync(path.join(repoRoot, 'tests'), { recursive: true });
        fs.writeFileSync(path.join(repoRoot, 'tests', 'app.test.ts'), 'it("works", () => {});\n', 'utf8');
        const testReviewSkillDir = path.join(
            repoRoot,
            'garda-agent-orchestrator',
            'live',
            'skills',
            'testing-strategy'
        );
        fs.mkdirSync(testReviewSkillDir, { recursive: true });
        fs.copyFileSync(
            path.resolve('template/skill-packs/quality-architecture/skills/testing-strategy/SKILL.md'),
            path.join(testReviewSkillDir, 'SKILL.md')
        );
        runEnterTaskMode({
            repoRoot,
            taskId,
            taskSummary: 'Seed reusable code review evidence before a pure test-only rerun'
        });

        const priorPreflightPath = writePreflight(repoRoot, taskId, {
            changed_files: ['src/app.ts'],
            metrics: { changed_lines_total: 3 },
            required_reviews: {
                code: true,
                db: false,
                security: false,
                refactor: false,
                api: false,
                test: false,
                performance: false,
                infra: false,
                dependency: false
            }
        }, `${taskId}-prior-preflight.json`);
        const reviewContextPath = path.join(reviewsRoot, `${taskId}-code-review-context.json`);
        seedReusableReviewEvidence(repoRoot, taskId, 'code', 'REVIEW PASSED', priorPreflightPath, reviewContextPath, 'agent:code-reviewer');
        const priorReceipt = JSON.parse(
            fs.readFileSync(path.join(reviewsRoot, `${taskId}-code-receipt.json`), 'utf8')
        ) as Record<string, unknown>;

        const preflightPath = writePreflight(repoRoot, taskId, {
            changed_files: ['src/app.ts', 'tests/app.test.ts'],
            metrics: { changed_lines_total: 3 },
            required_reviews: {
                code: true,
                db: false,
                security: false,
                refactor: false,
                api: false,
                test: true,
                performance: false,
                infra: false,
                dependency: false
            }
        });
        writeCompilePassEvidence(repoRoot, taskId, preflightPath);

        const previousExitCode = process.exitCode;
        const previousCwd = process.cwd();
        process.exitCode = 0;
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate',
                'build-review-context',
                '--review-type', 'code',
                '--depth', '2',
                '--preflight-path', preflightPath,
                '--output-path', reviewContextPath,
                '--repo-root', repoRoot
            ]);
        } finally {
            process.chdir(previousCwd);
            process.exitCode = previousExitCode;
        }

        const refreshedReceipt = JSON.parse(
            fs.readFileSync(path.join(reviewsRoot, `${taskId}-code-receipt.json`), 'utf8')
        ) as Record<string, unknown>;
        const refreshedReviewContext = JSON.parse(fs.readFileSync(reviewContextPath, 'utf8')) as Record<string, unknown>;
        const refreshedContractBindings = resolveReviewContextReuseContractBindings(refreshedReviewContext);
        assert.equal(
            refreshedReceipt.review_coverage_contract_sha256,
            refreshedContractBindings.coverageContractSha256
        );
        assert.equal(
            refreshedReceipt.review_rule_context_sha256,
            refreshedContractBindings.ruleContextSha256
        );
        assert.equal(
            refreshedReceipt.review_tree_state_sha256,
            getReviewTreeStateSha256FromFixtureContext(refreshedReviewContext)
        );
        assert.equal(
            refreshedReceipt.reused_from_review_tree_state_sha256,
            priorReceipt.review_tree_state_sha256
        );
        assert.equal(
            refreshedReceipt.reused_from_review_context_sha256,
            priorReceipt.review_context_sha256
        );
        assert.equal(
            refreshedReceipt.code_scope_sha256,
            computeReviewReuseCodeScopeFingerprint(
                'code',
                JSON.parse(fs.readFileSync(preflightPath, 'utf8')),
                repoRoot
            ).code_scope_sha256
        );
        const events = readTaskTimelineEvents(repoRoot, taskId);
        const recordedEvents = events.filter((event) => (
            event.event_type === 'REVIEW_RECORDED'
            && String((event.details as Record<string, unknown> | undefined)?.review_type || '').toLowerCase() === 'code'
        ));
        assert.ok(recordedEvents.length >= 1);
        assert.equal((recordedEvents.at(-1)?.details as Record<string, unknown>).reused_existing_review, true);

        const firstReuseProvenance = refreshedReceipt.reviewer_provenance as Record<string, unknown>;
        const secondPreflightPath = writePreflight(repoRoot, taskId, {
            changed_files: ['src/app.ts', 'tests/app.test.ts'],
            metrics: { changed_lines_total: 3 },
            required_reviews: {
                code: true,
                db: false,
                security: false,
                refactor: false,
                api: false,
                test: true,
                performance: false,
                infra: false,
                dependency: false
            }
        });
        writeCompilePassEvidence(repoRoot, taskId, secondPreflightPath);

        process.exitCode = 0;
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate',
                'build-review-context',
                '--review-type', 'code',
                '--depth', '2',
                '--preflight-path', secondPreflightPath,
                '--output-path', reviewContextPath,
                '--repo-root', repoRoot
            ]);
        } finally {
            process.chdir(previousCwd);
            process.exitCode = previousExitCode;
        }

        const secondRefreshedReceipt = JSON.parse(
            fs.readFileSync(path.join(reviewsRoot, `${taskId}-code-receipt.json`), 'utf8')
        ) as Record<string, unknown>;
        const secondRefreshedReviewContext = JSON.parse(
            fs.readFileSync(reviewContextPath, 'utf8')
        ) as Record<string, unknown>;
        const secondRefreshedContractBindings = resolveReviewContextReuseContractBindings(
            secondRefreshedReviewContext
        );
        assert.equal(secondRefreshedReceipt.reused_existing_review, true);
        assert.equal(
            secondRefreshedReceipt.review_coverage_contract_sha256,
            secondRefreshedContractBindings.coverageContractSha256
        );
        assert.equal(
            secondRefreshedReceipt.review_rule_context_sha256,
            secondRefreshedContractBindings.ruleContextSha256
        );
        assert.deepEqual(secondRefreshedReceipt.reviewer_provenance, firstReuseProvenance);
        assert.equal(
            secondRefreshedReceipt.reused_from_review_context_sha256,
            priorReceipt.review_context_sha256
        );
        assert.equal(
            secondRefreshedReceipt.reused_from_receipt_sha256,
            refreshedReceipt.reused_from_receipt_sha256
        );
        assert.equal(
            secondRefreshedReceipt.reused_from_review_tree_state_sha256,
            refreshedReceipt.reused_from_review_tree_state_sha256
        );
        assert.equal(
            secondRefreshedReceipt.reused_from_review_scope_sha256,
            refreshedReceipt.reused_from_review_scope_sha256
        );
        const secondEvents = readTaskTimelineEvents(repoRoot, taskId);
        const secondLatestCompileSequence = findLastTimelineEventIndex(secondEvents, (event) => event.event_type === 'COMPILE_GATE_PASSED');
        const secondCurrentCycleCodeEvents = secondEvents
            .map((event, index) => ({ event, index }))
            .filter(({ event, index }) => (
                index > secondLatestCompileSequence
                && (event.event_type === 'REVIEWER_DELEGATION_ROUTED' || event.event_type === 'REVIEWER_INVOCATION_ATTESTED' || event.event_type === 'REVIEW_RECORDED')
                && String((event.details as Record<string, unknown> | undefined)?.review_type || '').toLowerCase() === 'code'
            ));
        assert.equal(secondCurrentCycleCodeEvents.filter(({ event }) => event.event_type === 'REVIEWER_DELEGATION_ROUTED').length, 0);
        assert.equal(secondCurrentCycleCodeEvents.filter(({ event }) => event.event_type === 'REVIEWER_INVOCATION_ATTESTED').length, 0);
        assert.equal(secondCurrentCycleCodeEvents.filter(({ event }) => event.event_type === 'REVIEW_RECORDED').length, 1);

        process.exitCode = 0;
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate',
                'build-review-context',
                '--review-type', 'test',
                '--depth', '2',
                '--preflight-path', secondPreflightPath,
                '--repo-root', repoRoot
            ]);
            assert.equal(process.exitCode ?? 0, 0);
        } finally {
            process.chdir(previousCwd);
            process.exitCode = previousExitCode;
        }
        assert.equal(fs.existsSync(path.join(reviewsRoot, `${taskId}-test-review-context.json`)), true);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('skips rebuilding an unchanged current-cycle PASS review context', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-904a-current-pass-context-reuse';
        seedTaskQueue(repoRoot, taskId);
        seedInitAnswers(repoRoot, 'Qwen');
        const reviewsRoot = getReviewsRoot(repoRoot);
        runEnterTaskMode({
            repoRoot,
            taskId,
            taskSummary: 'Reuse current-cycle PASS review context when bindings are unchanged'
        });

        const preflightPath = writePreflight(repoRoot, taskId, {
            changed_files: ['src/app.ts'],
            metrics: { changed_lines_total: 3 },
            required_reviews: {
                code: true,
                db: false,
                security: false,
                refactor: false,
                api: false,
                test: false,
                performance: false,
                infra: false,
                dependency: false
            }
        });
        writeCompilePassEvidence(repoRoot, taskId, preflightPath);
        const reviewContextPath = path.join(reviewsRoot, `${taskId}-code-review-context.json`);
        seedReusableReviewEvidence(repoRoot, taskId, 'code', 'REVIEW PASSED', preflightPath, reviewContextPath, 'agent:code-reviewer');

        const originalContextText = fs.readFileSync(reviewContextPath, 'utf8');
        const originalReceiptText = fs.readFileSync(path.join(reviewsRoot, `${taskId}-code-receipt.json`), 'utf8');
        const eventsBefore = readTaskTimelineEvents(repoRoot, taskId);
        const latestCompileSequence = findLastTimelineEventIndex(
            eventsBefore,
            (event) => event.event_type === 'COMPILE_GATE_PASSED'
        );
        assert.ok(latestCompileSequence >= 0);
        const currentCycleCodeReviewPhaseCount = eventsBefore.filter((event, index) => {
            const details = event.details && typeof event.details === 'object' && !Array.isArray(event.details)
                ? event.details as Record<string, unknown>
                : {};
            return (
                index > latestCompileSequence
                && event.event_type === 'REVIEW_PHASE_STARTED'
                && String(details.review_type || '').trim().toLowerCase() === 'code'
            );
        }).length;
        assert.equal(currentCycleCodeReviewPhaseCount, 1);
        const reviewRecordedEvent = [...eventsBefore].reverse().find((event) => (
            event.event_type === 'REVIEW_RECORDED'
        ));
        const reviewRecordedIntegrity = reviewRecordedEvent?.integrity as Record<string, unknown> | undefined;
        assert.equal(typeof reviewRecordedIntegrity?.task_sequence, 'number');

        const result = await runBuildReviewContextCommand({
            reviewType: 'code',
            depth: '2',
            preflightPath,
            outputPath: reviewContextPath,
            repoRoot
        });

        assert.equal(result.reusedReviewEvidence, false);
        assert.ok(result.outputLines.includes('ReviewReuseDecision: accepted'));
        assert.ok(result.outputLines.includes('CurrentPassReviewEvidence: True'));
        assert.ok(result.outputLines.some((line) => line.includes('review context rebuild skipped')));
        assert.equal(fs.readFileSync(reviewContextPath, 'utf8'), originalContextText);
        assert.equal(fs.readFileSync(path.join(reviewsRoot, `${taskId}-code-receipt.json`), 'utf8'), originalReceiptText);
        const eventsAfter = readTaskTimelineEvents(repoRoot, taskId);
        assert.equal(eventsAfter.length, eventsBefore.length + 1);
        const reuseAcceptedEvent = eventsAfter.at(-1);
        assert.equal(reuseAcceptedEvent?.event_type, 'REVIEW_CONTEXT_REUSE_ACCEPTED');
        assert.equal(reuseAcceptedEvent?.outcome, 'PASS');
        const reuseAcceptedDetails = reuseAcceptedEvent?.details as Record<string, unknown>;
        assert.equal(reuseAcceptedDetails.review_type, 'code');
        assert.equal(reuseAcceptedDetails.current_pass_review_evidence, true);
        assert.equal(reuseAcceptedDetails.output_path, reviewContextPath.replace(/\\/g, '/'));
        assert.equal(
            reuseAcceptedDetails.review_recorded_sequence,
            reviewRecordedIntegrity?.task_sequence,
            'reuse telemetry must reference the authenticated task sequence, not the zero-based event index'
        );

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('checks rebuilt suite bytes for the current review and the original snapshot for historical reuse', async t => {
        const repoRoot = createTempRepo(t);
        const taskId = 'T-904a-rebuilt-suite';
        seedTaskQueue(repoRoot, taskId);
        seedInitAnswers(repoRoot, 'Qwen');
        enablePreReviewFullSuite(repoRoot);
        runEnterTaskMode({ repoRoot, taskId, taskSummary: 'Preserve review after restoring suite evidence' });
        const preflightPath = writePreflight(repoRoot, taskId, {
            changed_files: ['src/app.ts'], metrics: { changed_lines_total: 3 },
            required_reviews: { code: true, db: false, security: false, refactor: false, api: false,
                test: false, performance: false, infra: false, dependency: false }
        });
        writeCompilePassEvidence(repoRoot, taskId, preflightPath);
        const suitePath = writeFullSuitePassEvidence(repoRoot, taskId, preflightPath, 'original',
            capturedSuiteRun(repoRoot, taskId, junitReport('1')));
        const emitRebuilt = (payload: Record<string, unknown>) => writeArtifactThenEmitMandatoryFullSuiteEvent(repoRoot,
            path.join(getOrchestratorRoot(repoRoot), 'runtime', 'task-events'), taskId, suitePath, 'PASSED', payload, {
                command: payload.command, exit_code: payload.exit_code, timed_out: payload.timed_out,
                artifact_path: suitePath.replace(/\\/g, '/'), cycle_binding: payload.cycle_binding
            });
        const originalSuite = JSON.parse(fs.readFileSync(suitePath, 'utf8')) as Record<string, unknown>;
        await emitRebuilt(originalSuite);
        const contextPath = path.join(getReviewsRoot(repoRoot), `${taskId}-code-review-context.json`);
        seedReusableReviewEvidence(repoRoot, taskId, 'code', 'REVIEW PASSED', preflightPath, contextPath, 'agent:code-reviewer');
        const originalContext = fs.readFileSync(contextPath, 'utf8');
        fs.unlinkSync(suitePath);
        const cycle = originalSuite.cycle_binding as Record<string, unknown>;
        const rebuilt: Record<string, unknown> = { ...originalSuite, duration_ms: 1200,
            compact_summary: ['Rebuilt passing suite'], cycle_binding: Object.fromEntries(Object.entries(cycle).reverse()) };
        await emitRebuilt(rebuilt);
        const suiteOptions = { repoRoot, taskId, reviewType: 'code', preflightPath,
            preflightSha256: sha256File(preflightPath), reviewContext: JSON.parse(originalContext) as Record<string, unknown> };
        assert.deepEqual(getReviewContextFullSuiteValidationViolations(suiteOptions), []);

        // New report observations and different console metadata can accompany identical report bytes.
        const identical = capturedSuiteRun(repoRoot, taskId, junitReport('1'));
        await emitRebuilt({ ...rebuilt, ...identical, output_retention: { raw_output_retained: false, retention_reason: 'SUCCESS_LOG_OMITTED',
            raw_output_sha256: 'e'.repeat(64), raw_output_line_count: 1, raw_output_char_count: 9 } });
        assert.deepEqual(getReviewContextFullSuiteValidationViolations(suiteOptions), []);

        const elapsedTimeChanged = capturedSuiteRun(repoRoot, taskId, junitReport('9'));
        const swapped = capturedSuiteRun(repoRoot, taskId, junitReport('1', '<skipped/>'));
        const substitutedContext = structuredClone(suiteOptions.reviewContext);
        const substitutedEvidence = substitutedContext.full_suite_validation as Record<string, unknown>;
        substitutedEvidence.task_test_adapter_reports = swapped.task_test_execution_proof;
        substitutedEvidence.task_test_process_evidence = swapped.task_test_process_evidence;
        const substitutedOptions = { ...suiteOptions, reviewContext: substitutedContext };
        await emitRebuilt({ ...rebuilt, ...swapped });
        assert.match(getReviewContextFullSuiteValidationViolations(substitutedOptions).join(' '), /sha256 does not match/u,
            'substituted skipped-case evidence cannot qualify with the original suite artifact hash');
        await emitRebuilt(originalSuite);
        assert.match(getReviewContextFullSuiteValidationViolations(substitutedOptions).join(' '),
            /report or process evidence does not match the authenticated full-suite artifact/u);

        const missing = capturedSuiteRun(repoRoot, taskId, junitReport('1'), { 'reports/another.xml': null });
        const extra = capturedSuiteRun(repoRoot, taskId, junitReport('1'), { 'reports/another.xml': junitReport('1') });
        const laterRun = capturedSuiteRun(repoRoot, taskId, junitReport('1'));
        for (const [label, differentResult] of [
            ['only the elapsed time changed inside the report', elapsedTimeChanged],
            ['pass swapped with skip', swapped],
            ['a declared report was missing', missing],
            ['an extra report was captured', extra],
            ['identical report captured outside the run process window', { ...laterRun, task_test_execution_proof: identical.task_test_execution_proof }],
            ['no reports', { ...laterRun, task_test_execution_proof: undefined }]
        ] as const) {
            await emitRebuilt({ ...rebuilt, ...differentResult });
            assert.match(getReviewContextFullSuiteValidationViolations(suiteOptions).join(' '), /sha256 does not match/u, label);
        }
        await emitRebuilt(rebuilt);
        assert.deepEqual(getReviewContextFullSuiteValidationViolations(suiteOptions), []);

        // Even identical claimed facts are insufficient when the replacement bytes no longer match the event.
        const authenticated = fs.readFileSync(suitePath, 'utf8');
        fs.writeFileSync(suitePath, authenticated + ' ');
        assert.match(getReviewContextFullSuiteValidationViolations(suiteOptions).join(' '),
            /Task test artifact integrity: hash or authenticated execution binding is missing or differs/u);
        fs.writeFileSync(suitePath, authenticated);
        const build = await runBuildReviewContextCommand({ reviewType: 'code', depth: '2', preflightPath,
            outputPath: contextPath, repoRoot });
        assert.ok(build.outputLines.includes('CurrentPassReviewEvidence: True'), build.outputLines.join('\n'));
        assert.equal(fs.readFileSync(contextPath, 'utf8'), originalContext);

        // A newer genuine run of a different command cannot inherit the old review.
        const different: Record<string, unknown> = { ...rebuilt, command: 'npm test -- --different' };
        await writeArtifactThenEmitMandatoryFullSuiteEvent(repoRoot,
            path.join(getOrchestratorRoot(repoRoot), 'runtime', 'task-events'), taskId, suitePath, 'PASSED', different, {
                command: different.command, exit_code: different.exit_code, timed_out: different.timed_out,
                artifact_path: suitePath.replace(/\\/g, '/'), cycle_binding: different.cycle_binding
            });
        assert.match(getReviewContextFullSuiteValidationViolations(suiteOptions).join(' '), /command.*does not match/u);

        const failed: Record<string, unknown> = { ...rebuilt, status: 'FAILED', exit_code: 1 };
        await writeArtifactThenEmitMandatoryFullSuiteEvent(repoRoot,
            path.join(getOrchestratorRoot(repoRoot), 'runtime', 'task-events'), taskId, suitePath, 'FAILED', failed, {
                command: failed.command, exit_code: failed.exit_code, timed_out: failed.timed_out,
                artifact_path: suitePath.replace(/\\/g, '/'), cycle_binding: failed.cycle_binding
            });
        assert.match(getReviewContextFullSuiteValidationViolations(suiteOptions).join(' '), /current full-suite status is 'FAILED'/u);

        // A review-ready but different outcome still requires a fresh review context.
        const warned: Record<string, unknown> = { ...rebuilt, status: 'WARNED', warnings: ['Different outcome'] };
        await writeArtifactThenEmitMandatoryFullSuiteEvent(repoRoot,
            path.join(getOrchestratorRoot(repoRoot), 'runtime', 'task-events'), taskId, suitePath, 'WARNED', warned, {
                command: warned.command, exit_code: warned.exit_code, timed_out: warned.timed_out,
                artifact_path: suitePath.replace(/\\/g, '/'), cycle_binding: warned.cycle_binding
            });
        assert.match(getReviewContextFullSuiteValidationViolations(suiteOptions).join(' '), /sha256 does not match/u);
        const rebuiltContext = await runBuildReviewContextCommand({ reviewType: 'code', depth: '2', preflightPath,
            outputPath: contextPath, repoRoot });
        assert.equal(rebuiltContext.reusedReviewEvidence, false, rebuiltContext.outputLines.join('\n'));
        assert.notEqual(fs.readFileSync(contextPath, 'utf8'), originalContext);

        // The current-cycle check still rejects the old context after a different suite run.
        fs.writeFileSync(contextPath, originalContext, 'utf8');
        writeCompilePassEvidence(repoRoot, taskId, preflightPath);
        writeFullSuitePassEvidence(repoRoot, taskId, preflightPath, 'changed-report',
            capturedSuiteRun(repoRoot, taskId, junitReport('9')));
        await emitRebuilt(JSON.parse(fs.readFileSync(suitePath, 'utf8')) as Record<string, unknown>);
        assert.match(getReviewContextFullSuiteValidationViolations(suiteOptions).join(' '), /sha256 does not match/u);

        const originalEvidence = suiteOptions.reviewContext.full_suite_validation as { artifact_sha256: string };
        const snapshotPath = fullSuiteArtifactSnapshotPath(suitePath, originalEvidence.artifact_sha256);
        const snapshot = fs.readFileSync(snapshotPath);
        fs.appendFileSync(snapshotPath, ' ');
        const damaged = await runBuildReviewContextCommand({ reviewType: 'code', depth: '2', preflightPath,
            outputPath: contextPath, repoRoot });
        assert.equal(damaged.reusedReviewEvidence, false, damaged.outputLines.join('\n'));
        assert.match(damaged.outputLines.find(line => line.startsWith('ReviewReuseReason:')) ?? '',
            /original full-suite snapshot does not prove a valid PASS/u);

        fs.writeFileSync(snapshotPath, snapshot);
        fs.writeFileSync(contextPath, originalContext, 'utf8');
        const afterReplay = await runBuildReviewContextCommand({ reviewType: 'code', depth: '2', preflightPath,
            outputPath: contextPath, repoRoot });
        assert.equal(afterReplay.reusedReviewEvidence, true, afterReplay.outputLines.join('\n'));
    });

    for (const unavailable of ['deleted report', 'changed report', 'missing reviewed context'] as const) {
        it(`refuses historical suite reuse with ${unavailable}`, async t => {
            const repoRoot = createTempRepo(t);
            const taskId = 'T-904a-unavailable-suite-evidence';
            const reports = [{ path: 'reports/junit.xml', max_bytes: 65536 }];
            seedTaskQueue(repoRoot, taskId);
            seedInitAnswers(repoRoot, 'Qwen');
            enablePreReviewFullSuite(repoRoot, reports);
            runEnterTaskMode({ repoRoot, taskId, taskSummary: 'Require retained historical suite evidence' });
            const preflightPath = writePreflight(repoRoot, taskId, {
                changed_files: ['src/app.ts'], metrics: { changed_lines_total: 3 },
                required_reviews: { code: true, db: false, security: false, refactor: false, api: false,
                    test: false, performance: false, infra: false, dependency: false }
            });
            writeCompilePassEvidence(repoRoot, taskId, preflightPath);
            const reviewsRoot = getReviewsRoot(repoRoot);
            const eventsRoot = path.join(getOrchestratorRoot(repoRoot), 'runtime', 'task-events');
            const publishSuite = async (revision: string) => {
                const started = await startFullSuiteReports({ repoRoot, taskId, reviewsRoot, eventsRoot,
                    command: 'npm test', declarations: reports, attempt: 1, changedFiles: ['src/app.ts'] });
                const execution = capturedSuiteRun(repoRoot, taskId, junitReport('1'));
                const process = execution.task_test_process_evidence as TaskValidationProcessEvidence;
                const report = completeFullSuiteReports(started, process.invocations.map(invocation => invocation.execution_id));
                assert.ok(report);
                assert.deepEqual(report.violations, []);
                const suitePath = writeFullSuitePassEvidence(repoRoot, taskId, preflightPath, revision,
                    { ...execution, report_attempts: [report] });
                const suite = JSON.parse(fs.readFileSync(suitePath, 'utf8')) as Record<string, unknown>;
                await writeArtifactThenEmitMandatoryFullSuiteEvent(repoRoot, eventsRoot, taskId, suitePath, 'PASSED', suite, {
                    command: suite.command, exit_code: suite.exit_code, timed_out: suite.timed_out,
                    artifact_path: suitePath.replace(/\\/g, '/'), cycle_binding: suite.cycle_binding
                });
                return { suitePath, report };
            };
            const { suitePath, report } = await publishSuite('original');
            const contextPath = path.join(reviewsRoot, `${taskId}-code-review-context.json`);
            seedReusableReviewEvidence(repoRoot, taskId, 'code', 'REVIEW PASSED', preflightPath, contextPath, 'agent:code-reviewer');
            const context = JSON.parse(fs.readFileSync(contextPath, 'utf8'));
            assert.deepEqual(context.full_suite_validation.report_attempts, [report]);
            writeCompilePassEvidence(repoRoot, taskId, preflightPath);
            const retainedReportPath = path.join(repoRoot, report.output_path);
            if (unavailable === 'missing reviewed context') {
                fs.unlinkSync(suitePath);
                const contextSha256 = sha256File(contextPath);
                const cache = path.join(getOrchestratorRoot(repoRoot), 'runtime', 'tmp', '.review-context-cache');
                fs.rmSync(path.join(cache, taskId, contextSha256), { force: true });
                fs.rmSync(path.join(cache, contextSha256), { force: true });
                fs.appendFileSync(contextPath, ' '); // Keep the live context parseable but invalidate its authenticated digest.
            } else {
                await publishSuite('current');
                if (unavailable === 'deleted report') fs.unlinkSync(retainedReportPath);
                else fs.appendFileSync(retainedReportPath, ' ');
            }
            const result = await runBuildReviewContextCommand({ reviewType: 'code', depth: '2', preflightPath,
                outputPath: contextPath, repoRoot });
            assert.equal(result.reusedReviewEvidence, false, result.outputLines.join('\n'));
            assert.match(result.outputLines.find(line => line.startsWith('ReviewReuseReason:')) ?? '',
                /original full-suite snapshot does not prove a valid PASS/u);
        });
    }

    it('publishes a passing suite and falls back to a fresh review when its reuse snapshot cannot be written', async t => {
        const repoRoot = createTempRepo(t);
        const taskId = 'T-904a-blocked-suite-snapshot';
        seedTaskQueue(repoRoot, taskId);
        seedInitAnswers(repoRoot, 'Qwen');
        enablePreReviewFullSuite(repoRoot);
        runEnterTaskMode({ repoRoot, taskId, taskSummary: 'Publish suite PASS when the reuse snapshot fails' });
        const preflightPath = writePreflight(repoRoot, taskId, {
            changed_files: ['src/app.ts'], metrics: { changed_lines_total: 3 },
            required_reviews: { code: true, db: false, security: false, refactor: false, api: false,
                test: false, performance: false, infra: false, dependency: false }
        });
        writeCompilePassEvidence(repoRoot, taskId, preflightPath);
        const suitePath = writeFullSuitePassEvidence(repoRoot, taskId, preflightPath, 'original',
            capturedSuiteRun(repoRoot, taskId, junitReport('1')));
        const eventsRoot = path.join(getOrchestratorRoot(repoRoot), 'runtime', 'task-events');
        const original = JSON.parse(fs.readFileSync(suitePath, 'utf8')) as Record<string, unknown>;
        const details = { command: original.command, exit_code: original.exit_code, timed_out: original.timed_out,
            artifact_path: suitePath.replace(/\\/g, '/'), cycle_binding: original.cycle_binding };
        await writeArtifactThenEmitMandatoryFullSuiteEvent(repoRoot, eventsRoot, taskId, suitePath, 'PASSED', original, details);
        const contextPath = path.join(getReviewsRoot(repoRoot), `${taskId}-code-review-context.json`);
        seedReusableReviewEvidence(repoRoot, taskId, 'code', 'REVIEW PASSED', preflightPath, contextPath, 'agent:code-reviewer');
        const reviewContext = JSON.parse(fs.readFileSync(contextPath, 'utf8')) as Record<string, unknown>;

        const rebuilt = { ...original, duration_ms: 1200 };
        const rebuiltSha256 = sha256RedactedJsonPayload(rebuilt);
        fs.mkdirSync(fullSuiteArtifactSnapshotPath(suitePath, rebuiltSha256));
        const warn = t.mock.method(console, 'warn', () => {});
        await writeArtifactThenEmitMandatoryFullSuiteEvent(repoRoot, eventsRoot, taskId, suitePath, 'PASSED', rebuilt, details);

        assert.equal(warn.mock.callCount(), 1);
        assert.equal(sha256File(suitePath), rebuiltSha256);
        const pass = readTaskTimelineEvents(repoRoot, taskId).at(-1);
        assert.equal(pass?.event_type, 'FULL_SUITE_VALIDATION_PASSED');
        assert.equal(pass?.outcome, 'PASS');
        assert.equal((pass?.details as Record<string, unknown>).artifact_sha256, rebuiltSha256);
        assert.equal((pass?.details as Record<string, unknown>).review_reuse_eligible, false);
        const options = { repoRoot, taskId, reviewType: 'code', preflightPath, preflightSha256: sha256File(preflightPath) };
        assert.match(getReviewContextFullSuiteValidationViolations({ ...options, reviewContext }).join(' '), /sha256 does not match/u);
        const build = await runBuildReviewContextCommand({ ...options, depth: '2', outputPath: contextPath,
            persistedRemediationReuseRequired: true });
        assert.equal(build.acceptedReviewEvidenceKind, null, build.outputLines.join('\n'));
        assert.ok(build.outputLines.includes('ReviewReuseReason: full-suite snapshot write failed'));
        const freshContext = JSON.parse(fs.readFileSync(contextPath, 'utf8')) as Record<string, unknown>;
        assert.equal((freshContext.review_execution as Record<string, unknown>).mode, 'FULL');
        assert.deepEqual(getReviewContextFullSuiteValidationViolations({ ...options, reviewContext: freshContext }), []);
    });

    it('rebuilds stale full-suite current-pass context and rematerializes strict reuse without fresh reviewer routing', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-904a-full-suite-rebind-reused-current-pass';
        seedTaskQueue(repoRoot, taskId);
        seedInitAnswers(repoRoot, 'Qwen');
        enablePreReviewFullSuite(repoRoot);
        const reviewsRoot = getReviewsRoot(repoRoot);
        fs.mkdirSync(path.join(repoRoot, 'tests'), { recursive: true });
        fs.writeFileSync(path.join(repoRoot, 'tests', 'app.test.ts'), 'it("works", () => {});\n', 'utf8');
        runEnterTaskMode({
            repoRoot,
            taskId,
            taskSummary: 'Rebuild stale full-suite review context while preserving strict review reuse'
        });

        const priorPreflightPath = writePreflight(repoRoot, taskId, {
            changed_files: ['src/app.ts'],
            metrics: { changed_lines_total: 3 },
            required_reviews: {
                code: true,
                db: false,
                security: false,
                refactor: false,
                api: false,
                test: false,
                performance: false,
                infra: false,
                dependency: false
            }
        }, `${taskId}-prior-preflight.json`);
        writeCompilePassEvidence(repoRoot, taskId, priorPreflightPath);
        writeFullSuitePassEvidence(repoRoot, taskId, priorPreflightPath, 'prior');
        const reviewContextPath = path.join(reviewsRoot, `${taskId}-code-review-context.json`);
        seedReusableReviewEvidence(repoRoot, taskId, 'code', 'REVIEW PASSED', priorPreflightPath, reviewContextPath, 'agent:code-reviewer');

        const preflightPath = writePreflight(repoRoot, taskId, {
            changed_files: ['src/app.ts', 'tests/app.test.ts'],
            metrics: { changed_lines_total: 6 },
            required_reviews: {
                code: true,
                db: false,
                security: false,
                refactor: false,
                api: false,
                test: true,
                performance: false,
                infra: false,
                dependency: false
            }
        });
        writeCompilePassEvidence(repoRoot, taskId, preflightPath);
        const firstFullSuitePath = writeFullSuitePassEvidence(repoRoot, taskId, preflightPath, 'first-current');
        const firstFullSuiteSha256 = sha256File(firstFullSuitePath);

        const firstBuild = await runBuildReviewContextCommand({
            reviewType: 'code',
            depth: '2',
            preflightPath,
            outputPath: reviewContextPath,
            repoRoot
        });
        assert.equal(firstBuild.reusedReviewEvidence, true, firstBuild.outputLines.join('\n'));
        assert.ok(firstBuild.outputLines.includes('ReviewReuseDecision: accepted'), firstBuild.outputLines.join('\n'));
        const firstContext = JSON.parse(fs.readFileSync(reviewContextPath, 'utf8')) as Record<string, unknown>;
        const firstFullSuiteEvidence = firstContext.full_suite_validation as Record<string, unknown>;
        assert.equal(firstFullSuiteEvidence.artifact_sha256, firstFullSuiteSha256);

        const secondFullSuitePath = writeFullSuitePassEvidence(repoRoot, taskId, preflightPath, 'second-current');
        const secondFullSuiteSha256 = sha256File(secondFullSuitePath);
        assert.notEqual(secondFullSuiteSha256, firstFullSuiteSha256);

        const secondBuild = await runBuildReviewContextCommand({
            reviewType: 'code',
            depth: '2',
            preflightPath,
            outputPath: reviewContextPath,
            repoRoot
        });
        const secondOutput = secondBuild.outputLines.join('\n');
        assert.equal(secondBuild.reusedReviewEvidence, true, secondOutput);
        assert.ok(secondBuild.outputLines.includes('CurrentPassReviewEvidence: rejected'), secondOutput);
        assert.ok(
            secondBuild.outputLines.some((line) => line.includes('review context task test validation binding is stale')),
            secondOutput
        );
        assert.ok(secondBuild.outputLines.includes('ReviewReuseDecision: accepted'), secondOutput);
        assert.ok(!secondBuild.outputLines.some((line) => line.includes('review context rebuild skipped')), secondOutput);

        const secondContext = JSON.parse(fs.readFileSync(reviewContextPath, 'utf8')) as Record<string, unknown>;
        const secondFullSuiteEvidence = secondContext.full_suite_validation as Record<string, unknown>;
        assert.equal(secondFullSuiteEvidence.artifact_sha256, secondFullSuiteSha256);

        const events = readTaskTimelineEvents(repoRoot, taskId);
        const latestCompileSequence = findLastTimelineEventIndex(events, (event) => event.event_type === 'COMPILE_GATE_PASSED');
        assert.ok(latestCompileSequence >= 0);
        const codeReviewEventsAfterCompile = events
            .map((event, index) => ({ event, index }))
            .filter(({ event, index }) => {
                const details = event.details && typeof event.details === 'object' && !Array.isArray(event.details)
                    ? event.details as Record<string, unknown>
                    : {};
                return (
                    index > latestCompileSequence
                    && (
                        event.event_type === 'REVIEWER_DELEGATION_ROUTED'
                        || event.event_type === 'REVIEW_RECORDED'
                    )
                    && String(details.review_type || details.reviewType || '').trim().toLowerCase() === 'code'
                );
            });
        assert.equal(codeReviewEventsAfterCompile.filter(({ event }) => event.event_type === 'REVIEWER_DELEGATION_ROUTED').length, 0);
        const currentCycleRecorded = codeReviewEventsAfterCompile.filter(({ event }) => event.event_type === 'REVIEW_RECORDED');
        assert.equal(currentCycleRecorded.length, 2);
        assert.ok(currentCycleRecorded.every(({ event }) => (
            (event.details as Record<string, unknown>).reused_existing_review === true
        )));

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('reuses matching historical code-review evidence when later mutable and recorded receipts were overwritten by polluted scope', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-904a-historical-reuse-after-receipt-overwrite';
        seedTaskQueue(repoRoot, taskId);
        seedInitAnswers(repoRoot, 'Qwen');
        const reviewsRoot = getReviewsRoot(repoRoot);
        runEnterTaskMode({
            repoRoot,
            taskId,
            taskSummary: 'Reuse historical code review evidence after mutable receipt overwrite'
        });

        const priorPreflightPath = writePreflight(repoRoot, taskId, {
            changed_files: ['src/app.ts'],
            metrics: { changed_lines_total: 3 },
            required_reviews: {
                code: true,
                db: false,
                security: false,
                refactor: false,
                api: false,
                test: false,
                performance: false,
                infra: false,
                dependency: false
            }
        }, `${taskId}-prior-preflight.json`);
        const reviewContextPath = path.join(reviewsRoot, `${taskId}-code-review-context.json`);
        seedReusableReviewEvidence(repoRoot, taskId, 'code', 'REVIEW PASSED', priorPreflightPath, reviewContextPath, 'agent:code-reviewer');

        const artifactPath = path.join(reviewsRoot, `${taskId}-code.md`);
        const originalArtifactText = fs.readFileSync(artifactPath, 'utf8');
        const receiptPath = path.join(reviewsRoot, `${taskId}-code-receipt.json`);
        const originalReceipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as Record<string, unknown>;
        const originalHistoricalReviewRecorded = readTaskTimelineEvents(repoRoot, taskId)
            .reverse()
            .find((event) => (
                event.event_type === 'REVIEW_RECORDED'
                && typeof event.details === 'object'
                && event.details !== null
                && !Array.isArray(event.details)
                && String((event.details as Record<string, unknown>).review_type || '').trim() === 'code'
            ));
        assert.ok(originalHistoricalReviewRecorded);
        const originalHistoricalDetails = originalHistoricalReviewRecorded.details as Record<string, unknown>;
        const originalReceiptSnapshotSha256 = String(originalHistoricalDetails.receipt_snapshot_sha256 || '').trim();
        assert.ok(originalReceiptSnapshotSha256);
        fs.mkdirSync(path.join(repoRoot, 'scratch'), { recursive: true });
        fs.writeFileSync(path.join(repoRoot, 'scratch', 'foreign.ts'), 'export const unrelated = true;\n', 'utf8');
        const pollutedPreflightPath = writePreflight(repoRoot, taskId, {
            changed_files: ['src/app.ts', 'scratch/foreign.ts'],
            metrics: { changed_lines_total: 6 },
            required_reviews: {
                code: true,
                db: false,
                security: false,
                refactor: false,
                api: false,
                test: false,
                performance: false,
                infra: false,
                dependency: false
            }
        }, `${taskId}-polluted-preflight.json`);
        const pollutedPreflight = JSON.parse(fs.readFileSync(pollutedPreflightPath, 'utf8')) as Record<string, unknown>;
        const pollutedArtifactText = [
            '# Review',
            '',
            'This later polluted review artifact represents a real subsequent review cycle that overwrote the canonical markdown artifact for a broader scope.',
            '',
            '## Findings by Severity',
            'none',
            '',
            '## Residual Risks',
            'none',
            '',
            '## Verdict',
            'REVIEW PASSED'
        ].join('\n');
        fs.writeFileSync(artifactPath, pollutedArtifactText, 'utf8');
        const crypto = require('node:crypto');
        const pollutedArtifactHash = crypto
            .createHash('sha256')
            .update(pollutedArtifactText)
            .digest('hex');
        const pollutedArtifactSnapshotPath = artifactPath.replace(/\.md$/, `-artifact-${pollutedArtifactHash}.md`);
        fs.writeFileSync(pollutedArtifactSnapshotPath, pollutedArtifactText, 'utf8');
        const overwrittenReceipt = {
            ...originalReceipt,
            review_artifact_sha256: pollutedArtifactHash,
            code_scope_sha256: computeCodeReviewScopeFingerprint(pollutedPreflight, repoRoot).code_scope_sha256,
            review_scope_sha256: computeReviewRelevantScopeFingerprint(pollutedPreflight, repoRoot).review_scope_sha256
        };
        assert.notEqual(overwrittenReceipt.code_scope_sha256, originalReceipt.code_scope_sha256);
        writeCompilePassEvidence(repoRoot, taskId, pollutedPreflightPath);
        const pollutedReceiptText = JSON.stringify(overwrittenReceipt, null, 2) + '\n';
        const pollutedReceiptHash = crypto.createHash('sha256').update(pollutedReceiptText).digest('hex');
        const pollutedReceiptSnapshotPath = artifactPath.replace(/\.md$/, `-receipt-${pollutedReceiptHash}.json`);
        fs.writeFileSync(receiptPath, pollutedReceiptText, 'utf8');
        fs.writeFileSync(pollutedReceiptSnapshotPath, pollutedReceiptText, 'utf8');
        appendTaskEvent(getOrchestratorRoot(repoRoot), taskId, 'REVIEW_RECORDED', 'PASS', 'polluted review recorded', {
            ...overwrittenReceipt,
            receipt_path: path.normalize(receiptPath).replace(/\\/g, '/'),
            receipt_sha256: pollutedReceiptHash,
            receipt_snapshot_path: path.normalize(pollutedReceiptSnapshotPath).replace(/\\/g, '/'),
            receipt_snapshot_sha256: pollutedReceiptHash,
            review_artifact_path: path.normalize(artifactPath).replace(/\\/g, '/'),
            review_artifact_snapshot_path: path.normalize(pollutedArtifactSnapshotPath).replace(/\\/g, '/'),
            review_artifact_snapshot_sha256: pollutedArtifactHash,
            review_context_path: path.normalize(reviewContextPath).replace(/\\/g, '/')
        });

        const preflightPath = writePreflight(repoRoot, taskId, {
            changed_files: ['src/app.ts'],
            metrics: { changed_lines_total: 3 },
            required_reviews: {
                code: true,
                db: false,
                security: false,
                refactor: false,
                api: false,
                test: false,
                performance: false,
                infra: false,
                dependency: false
            }
        });
        writeCompilePassEvidence(repoRoot, taskId, preflightPath);

        const result = await runBuildReviewContextCommand({
            reviewType: 'code',
            depth: '2',
            preflightPath,
            outputPath: reviewContextPath,
            repoRoot
        });

        assert.equal(result.reusedReviewEvidence, true);
        assert.ok(result.outputLines.some((line) => line.includes('matched historical REVIEW_RECORDED')));
        assert.ok(result.outputLines.some((line) => line.includes('rejected latest mutable receipt')));
        const refreshedReceipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as Record<string, unknown>;
        assert.equal(refreshedReceipt.reused_existing_review, true);
        assert.equal(refreshedReceipt.reused_from_receipt_sha256, originalReceiptSnapshotSha256);
        assert.notEqual(refreshedReceipt.reused_from_receipt_sha256, pollutedReceiptHash);
        assert.equal(refreshedReceipt.reused_from_code_scope_sha256, originalReceipt.code_scope_sha256);
        assert.notEqual(refreshedReceipt.reused_from_code_scope_sha256, overwrittenReceipt.code_scope_sha256);
        assert.equal(refreshedReceipt.reused_from_review_scope_sha256, originalReceipt.review_scope_sha256);
        assert.equal(fs.readFileSync(artifactPath, 'utf8'), originalArtifactText);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('reuses prior code-review evidence for a docs-only post-review delta', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-904a-docs-only-reuse';
        seedTaskQueue(repoRoot, taskId);
        seedInitAnswers(repoRoot, 'Qwen');
        const reviewsRoot = getReviewsRoot(repoRoot);
        fs.writeFileSync(path.join(repoRoot, 'CHANGELOG.md'), '# Changelog\n\n- Updated docs.\n', 'utf8');
        runEnterTaskMode({
            repoRoot,
            taskId,
            taskSummary: 'Seed reusable code review evidence before a docs-only delta'
        });

        const priorPreflightPath = writePreflight(repoRoot, taskId, {
            changed_files: ['src/app.ts'],
            metrics: { changed_lines_total: 3 },
            required_reviews: {
                code: true,
                db: false,
                security: false,
                refactor: false,
                api: false,
                test: false,
                performance: false,
                infra: false,
                dependency: false
            }
        }, `${taskId}-prior-preflight.json`);
        const reviewContextPath = path.join(reviewsRoot, `${taskId}-code-review-context.json`);
        seedReusableReviewEvidence(repoRoot, taskId, 'code', 'REVIEW PASSED', priorPreflightPath, reviewContextPath, 'agent:code-reviewer');

        const preflightPath = writePreflight(repoRoot, taskId, {
            scope_category: 'mixed',
            changed_files: ['src/app.ts', 'CHANGELOG.md'],
            metrics: { changed_lines_total: 5 },
            required_reviews: {
                code: true,
                db: false,
                security: false,
                refactor: false,
                api: false,
                test: false,
                performance: false,
                infra: false,
                dependency: false
            }
        });
        writeCompilePassEvidence(repoRoot, taskId, preflightPath);

        const previousExitCode = process.exitCode;
        const previousCwd = process.cwd();
        process.exitCode = 0;
        try {
            process.chdir(repoRoot);
            await runCliMainWithHandling([
                'gate',
                'build-review-context',
                '--review-type', 'code',
                '--depth', '2',
                '--preflight-path', preflightPath,
                '--output-path', reviewContextPath,
                '--repo-root', repoRoot
            ]);
        } finally {
            process.chdir(previousCwd);
            process.exitCode = previousExitCode;
        }

        const refreshedReceipt = JSON.parse(
            fs.readFileSync(path.join(reviewsRoot, `${taskId}-code-receipt.json`), 'utf8')
        ) as Record<string, unknown>;
        assert.equal(
            refreshedReceipt.code_scope_sha256,
            computeReviewReuseCodeScopeFingerprint(
                'code',
                JSON.parse(fs.readFileSync(preflightPath, 'utf8')),
                repoRoot
            ).code_scope_sha256
        );
        const events = readTaskTimelineEvents(repoRoot, taskId);
        const recordedEvents = events.filter((event) => (
            event.event_type === 'REVIEW_RECORDED'
            && String((event.details as Record<string, unknown> | undefined)?.review_type || '').toLowerCase() === 'code'
        ));
        assert.ok(recordedEvents.length >= 1);
        assert.equal((recordedEvents.at(-1)?.details as Record<string, unknown>).reused_existing_review, true);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('reuses prior code and test review evidence when only changelog is added after reviews', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-904a-docs-only-code-test-reuse';
        seedTaskQueue(repoRoot, taskId);
        seedInitAnswers(repoRoot, 'Qwen');
        const reviewsRoot = getReviewsRoot(repoRoot);
        fs.writeFileSync(path.join(repoRoot, 'CHANGELOG.md'), '# Changelog\n', 'utf8');
        runEnterTaskMode({
            repoRoot,
            taskId,
            taskSummary: 'Reuse code and test review evidence after changelog-only delta'
        });

        const priorPreflightPath = writePreflight(repoRoot, taskId, {
            changed_files: ['src/app.ts'],
            metrics: { changed_lines_total: 3 },
            required_reviews: {
                code: true,
                db: false,
                security: false,
                refactor: false,
                api: false,
                test: true,
                performance: false,
                infra: false,
                dependency: false
            }
        }, `${taskId}-prior-preflight.json`);
        const codeReviewContextPath = path.join(reviewsRoot, `${taskId}-code-review-context.json`);
        const testReviewContextPath = path.join(reviewsRoot, `${taskId}-test-review-context.json`);
        seedReusableReviewEvidence(repoRoot, taskId, 'code', 'REVIEW PASSED', priorPreflightPath, codeReviewContextPath, 'agent:code-reviewer');
        seedReusableReviewEvidence(repoRoot, taskId, 'test', 'TEST REVIEW PASSED', priorPreflightPath, testReviewContextPath, 'agent:test-reviewer');

        fs.appendFileSync(path.join(repoRoot, 'CHANGELOG.md'), '- Documented the user-visible change.\n', 'utf8');
        const preflightPath = writePreflight(repoRoot, taskId, {
            scope_category: 'mixed',
            changed_files: ['src/app.ts', 'CHANGELOG.md'],
            metrics: { changed_lines_total: 4 },
            required_reviews: {
                code: true,
                db: false,
                security: false,
                refactor: false,
                api: false,
                test: true,
                performance: false,
                infra: false,
                dependency: false
            }
        });
        writeCompilePassEvidence(repoRoot, taskId, preflightPath);

        const codeBuild = await runBuildReviewContextCommand({
            repoRoot,
            reviewType: 'code',
            depth: 2,
            preflightPath,
            outputPath: codeReviewContextPath
        });
        assert.equal(codeBuild.reusedReviewEvidence, true);
        assert.ok(codeBuild.outputLines.includes('ReviewReuseDecision: accepted'));
        assert.ok(codeBuild.outputLines.some((line) => line.startsWith('ReviewReuseReason: accepted:')));

        const testBuild = await runBuildReviewContextCommand({
            repoRoot,
            reviewType: 'test',
            depth: 2,
            preflightPath,
            outputPath: testReviewContextPath
        });
        assert.equal(testBuild.reusedReviewEvidence, true);

        const preflight = JSON.parse(fs.readFileSync(preflightPath, 'utf8')) as Record<string, unknown>;
        const refreshedTestReceipt = JSON.parse(
            fs.readFileSync(path.join(reviewsRoot, `${taskId}-test-receipt.json`), 'utf8')
        ) as Record<string, unknown>;
        assert.equal(
            refreshedTestReceipt.review_scope_sha256,
            computeReviewRelevantScopeFingerprint(preflight, repoRoot).review_scope_sha256
        );
        const events = readTaskTimelineEvents(repoRoot, taskId);
        const testRecordedEvents = events.filter((event) => (
            event.event_type === 'REVIEW_RECORDED'
            && String((event.details as Record<string, unknown> | undefined)?.review_type || '').toLowerCase() === 'test'
        ));
        assert.equal((testRecordedEvents.at(-1)?.details as Record<string, unknown>).reused_existing_review, true);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('reuses prior review evidence across review-cycle limit-only workflow config changes', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-904a-workflow-limits-review-reuse';
        const workflowConfigPath = path.join(
            repoRoot,
            'garda-agent-orchestrator',
            'live',
            'config',
            'workflow-config.json'
        );
        const workflowConfigRelativePath = 'garda-agent-orchestrator/live/config/workflow-config.json';
        seedTaskQueue(repoRoot, taskId);
        seedInitAnswers(repoRoot, 'Qwen');
        initializeGitRepo(repoRoot);
        fs.appendFileSync(path.join(repoRoot, 'src', 'app.ts'), 'export const reviewedFeature = true;\n', 'utf8');
        runEnterTaskMode({
            repoRoot,
            taskId,
            taskSummary: 'Reuse reviews after one-shot limit configuration drift'
        });

        const reviewsRoot = getReviewsRoot(repoRoot);
        const requiredReviews = {
            code: true,
            db: false,
            security: true,
            refactor: true,
            api: false,
            test: true,
            performance: false,
            infra: false,
            dependency: false
        };
        const priorPreflightPath = writePreflight(repoRoot, taskId, {
            changed_files: ['src/app.ts'],
            metrics: { changed_lines_total: 3 },
            triggers: { security: true },
            required_reviews: requiredReviews
        }, `${taskId}-prior-preflight.json`);
        await seedTrustBoundaryChecklist(repoRoot, taskId, priorPreflightPath);
        const reviewTypes = [
            ['code', 'REVIEW PASSED', 'agent:code-reviewer'],
            ['security', 'SECURITY REVIEW PASSED', 'agent:security-reviewer'],
            ['refactor', 'REFACTOR REVIEW PASSED', 'agent:refactor-reviewer'],
            ['test', 'TEST REVIEW PASSED', 'agent:test-reviewer']
        ] as const;
        const priorCoverage = new Map<string, string>();
        for (const [reviewType, verdict, reviewerIdentity] of reviewTypes) {
            seedReusableReviewEvidence(
                repoRoot,
                taskId,
                reviewType,
                verdict,
                priorPreflightPath,
                path.join(reviewsRoot, `${taskId}-${reviewType}-review-context.json`),
                reviewerIdentity,
                { caseResolutions: buildCurrentReviewCycleCaseResolutions(repoRoot, taskId) }
            );
            const context = JSON.parse(fs.readFileSync(path.join(reviewsRoot, `${taskId}-${reviewType}-review-context.json`), 'utf8')) as {
                coverage_contract: ReviewCoverageContract;
            };
            priorCoverage.set(reviewType, context.coverage_contract.contract_sha256);
        }

        const workflowConfig = JSON.parse(fs.readFileSync(workflowConfigPath, 'utf8')) as Record<string, any>;
        workflowConfig.review_cycle_guard.max_failed_non_test_reviews += 1;
        workflowConfig.review_cycle_guard.max_total_non_test_reviews += 1;
        fs.writeFileSync(workflowConfigPath, JSON.stringify(workflowConfig, null, 2) + '\n', 'utf8');
        const preflightPath = writePreflight(repoRoot, taskId, {
            scope_category: 'mixed',
            changed_files: ['src/app.ts', workflowConfigRelativePath],
            metrics: { changed_lines_total: 5 },
            triggers: { security: true, changed_workflow_config_files: [workflowConfigRelativePath] },
            required_reviews: requiredReviews
        });
        await seedTrustBoundaryChecklist(repoRoot, taskId, preflightPath);

        const preflight = JSON.parse(fs.readFileSync(preflightPath, 'utf8')) as Record<string, unknown>;
        const currentPreflightSha256 = sha256File(preflightPath);
        const assertCurrentSemanticCoverage = (reviewType: string, contract: ReviewCoverageContract): void => {
            assert.notEqual(contract.contract_sha256, priorCoverage.get(reviewType));
            const validation = contract.obligations.filter(entry => entry.kind === 'validation');
            assert.ok(validation.length > 0);
            assert.ok(validation.every(entry => entry.validation_binding?.snapshot_sha256 === currentPreflightSha256));
        };
        for (const [reviewType] of reviewTypes) {
            const build = await runBuildReviewContextCommand({
                repoRoot,
                reviewType,
                depth: 2,
                preflightPath,
                outputPath: path.join(reviewsRoot, `${taskId}-${reviewType}-review-context.json`)
            });
            const context = JSON.parse(fs.readFileSync(path.join(reviewsRoot, `${taskId}-${reviewType}-review-context.json`), 'utf8')) as {
                coverage_contract: ReviewCoverageContract;
            };
            const semantic = reviewType === 'test';
            assert.equal(build.reusedReviewEvidence, !semantic, `${reviewType}: ${build.outputLines.join('\n')}`);
            assert.ok(build.outputLines.includes(`ReviewReuseDecision: ${semantic ? 'rejected' : 'accepted'}`));
            if (semantic) {
                assertCurrentSemanticCoverage(reviewType, context.coverage_contract);
                const { contract } = buildDeclaredReviewCoverageContract({ reviewType, repoRoot, preflight, preflightPath });
                assertCurrentSemanticCoverage(reviewType, contract);
            } else {
                assert.equal(context.coverage_contract.contract_sha256, priorCoverage.get(reviewType));
            }
        }

        const codeScopeFingerprint = computeReviewReuseCodeScopeFingerprint('security', preflight, repoRoot);
        const reviewScopeFingerprint = computeReviewRelevantScopeFingerprint(preflight, repoRoot);
        assert.deepEqual(codeScopeFingerprint.review_reuse_neutral_config_files, [workflowConfigRelativePath]);
        assert.deepEqual(reviewScopeFingerprint.review_reuse_neutral_config_files, [workflowConfigRelativePath]);
        assert.equal(codeScopeFingerprint.non_test_changed_files.includes(workflowConfigRelativePath), false);
        assert.equal(reviewScopeFingerprint.review_relevant_changed_files.includes(workflowConfigRelativePath), false);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('keeps task-owned manual-validation evidence out of non-test code scope but not generic review scope', async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-904a-manual-validation-neutral-reuse';
        const reviewsRoot = getReviewsRoot(repoRoot);
        seedTaskQueue(repoRoot, taskId);
        seedInitAnswers(repoRoot, 'Qwen');
        initializeGitRepo(repoRoot);
        fs.writeFileSync(path.join(repoRoot, 'src', 'app.ts'), 'export const app = 1;\n', 'utf8');
        runEnterTaskMode({
            repoRoot,
            taskId,
            taskSummary: 'Reuse non-test reviews after manual-validation evidence refresh'
        });

        const priorPreflightPath = writePreflight(repoRoot, taskId, {
            changed_files: ['src/app.ts'],
            metrics: { changed_lines_total: 2 }
        }, `${taskId}-prior-preflight.json`);
        const codeReviewContextPath = path.join(reviewsRoot, `${taskId}-code-review-context.json`);
        seedReusableReviewEvidence(
            repoRoot,
            taskId,
            'code',
            'REVIEW PASSED',
            priorPreflightPath,
            codeReviewContextPath,
            'agent:code-reviewer'
        );
        const priorPreflight = JSON.parse(fs.readFileSync(priorPreflightPath, 'utf8')) as Record<string, unknown>;
        const priorCodeScope = computeReviewReuseCodeScopeFingerprint('code', priorPreflight, repoRoot);
        const priorReviewScope = computeReviewRelevantScopeFingerprint(priorPreflight, repoRoot);
        const evidencePath = `garda-agent-orchestrator/runtime/manual-validation/${taskId}/review-evidence.json`;
        const selectorPath = `garda-agent-orchestrator/runtime/manual-validation/${taskId}/selector.json`;
        const logPath = `garda-agent-orchestrator/runtime/manual-validation/${taskId}/gradle-test.log`;
        fs.mkdirSync(path.dirname(path.join(repoRoot, evidencePath)), { recursive: true });
        fs.writeFileSync(path.join(repoRoot, evidencePath), JSON.stringify({ task_id: taskId }) + '\n', 'utf8');
        fs.writeFileSync(path.join(repoRoot, selectorPath), JSON.stringify({ files: [logPath] }) + '\n', 'utf8');
        fs.writeFileSync(path.join(repoRoot, logPath), 'BUILD SUCCESSFUL\n', 'utf8');

        const preflightPath = writePreflight(repoRoot, taskId, {
            changed_files: ['src/app.ts', evidencePath, selectorPath, logPath],
            metrics: { changed_lines_total: 4 }
        });
        const preflight = JSON.parse(fs.readFileSync(preflightPath, 'utf8')) as Record<string, unknown>;
        const codeScopeFingerprint = computeReviewReuseCodeScopeFingerprint('code', preflight, repoRoot);
        const reviewScopeFingerprint = computeReviewRelevantScopeFingerprint(preflight, repoRoot);

        assert.deepEqual(codeScopeFingerprint.review_reuse_neutral_evidence_files, [logPath, evidencePath, selectorPath]);
        assert.deepEqual(reviewScopeFingerprint.review_reuse_neutral_evidence_files, []);
        assert.equal(codeScopeFingerprint.non_test_changed_files.includes(evidencePath), false);
        assert.equal(codeScopeFingerprint.non_test_changed_files.includes(selectorPath), false);
        assert.equal(codeScopeFingerprint.non_test_changed_files.includes(logPath), false);
        assert.equal(reviewScopeFingerprint.review_relevant_changed_files.includes(evidencePath), true);
        assert.equal(reviewScopeFingerprint.review_relevant_changed_files.includes(selectorPath), true);
        assert.equal(reviewScopeFingerprint.review_relevant_changed_files.includes(logPath), true);
        assert.equal(codeScopeFingerprint.code_scope_sha256, priorCodeScope.code_scope_sha256);
        assert.notEqual(reviewScopeFingerprint.review_scope_sha256, priorReviewScope.review_scope_sha256);

        writeCompilePassEvidence(repoRoot, taskId, preflightPath);
        const codeBuild = await runBuildReviewContextCommand({
            repoRoot,
            reviewType: 'code',
            depth: 2,
            preflightPath,
            outputPath: codeReviewContextPath
        });
        assert.equal(codeBuild.reusedReviewEvidence, true);
        assert.ok(codeBuild.outputLines.includes('ReviewReuseDecision: accepted'));
        assert.ok(codeBuild.outputLines.some((line) => line.startsWith('ReviewReuseReason: accepted:')));

        const otherTaskSelectorPath = 'garda-agent-orchestrator/runtime/manual-validation/T-OTHER/review-evidence.json';
        const otherTaskPreflightPath = writePreflight(repoRoot, taskId, {
            changed_files: ['src/app.ts', otherTaskSelectorPath],
            metrics: { changed_lines_total: 4 }
        }, `${taskId}-other-task-preflight.json`);
        const otherTaskPreflight = JSON.parse(fs.readFileSync(otherTaskPreflightPath, 'utf8')) as Record<string, unknown>;
        const otherTaskCodeScope = computeReviewReuseCodeScopeFingerprint('code', otherTaskPreflight, repoRoot);

        assert.deepEqual(otherTaskCodeScope.review_reuse_neutral_evidence_files, []);
        assert.equal(otherTaskCodeScope.non_test_changed_files.includes(otherTaskSelectorPath), true);
        assert.notEqual(otherTaskCodeScope.code_scope_sha256, priorCodeScope.code_scope_sha256);

        const symlinkPath = selectorPath;
        const symlinkBlob = childProcess.spawnSync('git', ['hash-object', '-w', '--stdin'], {
            cwd: repoRoot,
            input: 'src/app.ts',
            encoding: 'utf8',
            windowsHide: true
        });
        assert.equal(symlinkBlob.status, 0, symlinkBlob.stderr);
        runGit(repoRoot, [
            'update-index',
            '--add',
            '--cacheinfo',
            `120000,${String(symlinkBlob.stdout || '').trim()},${symlinkPath}`
        ]);
        const symlinkPreflightPath = writePreflight(repoRoot, taskId, {
            detection_source: 'git_staged_only',
            changed_files: ['src/app.ts', symlinkPath],
            metrics: { changed_lines_total: 4 }
        }, `${taskId}-symlink-preflight.json`);
        const symlinkPreflight = JSON.parse(fs.readFileSync(symlinkPreflightPath, 'utf8')) as Record<string, unknown>;
        const symlinkCodeScope = computeReviewReuseCodeScopeFingerprint('code', symlinkPreflight, repoRoot);

        assert.deepEqual(symlinkCodeScope.review_reuse_neutral_evidence_files, []);
        assert.equal(symlinkCodeScope.non_test_changed_files.includes(symlinkPath), true);
        assert.notEqual(symlinkCodeScope.code_scope_sha256, priorCodeScope.code_scope_sha256);

        const escapedTailPath = `garda-agent-orchestrator/runtime/manual-validation/${taskId}/nested/../escaped.log`;
        fs.writeFileSync(path.join(repoRoot, escapedTailPath), 'BUILD SUCCESSFUL\n', 'utf8');
        const escapedTailPreflightPath = writePreflight(repoRoot, taskId, {
            changed_files: ['src/app.ts', escapedTailPath],
            metrics: { changed_lines_total: 4 }
        }, `${taskId}-escaped-tail-preflight.json`);
        const escapedTailPreflight = JSON.parse(
            fs.readFileSync(escapedTailPreflightPath, 'utf8')
        ) as Record<string, unknown>;
        const escapedTailCodeScope = computeReviewReuseCodeScopeFingerprint('code', escapedTailPreflight, repoRoot);

        assert.deepEqual(escapedTailCodeScope.review_reuse_neutral_evidence_files, []);
        assert.equal(escapedTailCodeScope.non_test_changed_files.includes(escapedTailPath), true);
        assert.notEqual(escapedTailCodeScope.code_scope_sha256, priorCodeScope.code_scope_sha256);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    it('keeps review-cycle policy workflow config changes in review reuse fingerprints', () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-904a-workflow-policy-no-reuse';
        const workflowConfigPath = path.join(
            repoRoot,
            'garda-agent-orchestrator',
            'live',
            'config',
            'workflow-config.json'
        );
        const workflowConfigRelativePath = 'garda-agent-orchestrator/live/config/workflow-config.json';
        initializeGitRepo(repoRoot);

        const priorPreflightPath = writePreflight(repoRoot, taskId, {
            changed_files: ['src/app.ts'],
            metrics: { changed_lines_total: 3 }
        }, `${taskId}-prior-preflight.json`);
        const priorPreflight = JSON.parse(fs.readFileSync(priorPreflightPath, 'utf8')) as Record<string, unknown>;
        const priorCodeScopeSha256 = computeReviewReuseCodeScopeFingerprint(
            'code',
            priorPreflight,
            repoRoot
        ).code_scope_sha256;
        const workflowConfig = JSON.parse(fs.readFileSync(workflowConfigPath, 'utf8')) as Record<string, any>;
        workflowConfig.review_cycle_guard.excluded_review_types = ['security'];
        fs.writeFileSync(workflowConfigPath, JSON.stringify(workflowConfig, null, 2) + '\n', 'utf8');

        const preflightPath = writePreflight(repoRoot, taskId, {
            scope_category: 'mixed',
            changed_files: ['src/app.ts', workflowConfigRelativePath],
            metrics: { changed_lines_total: 5 },
            triggers: { changed_workflow_config_files: [workflowConfigRelativePath] }
        });
        const preflight = JSON.parse(fs.readFileSync(preflightPath, 'utf8')) as Record<string, unknown>;
        const codeScopeFingerprint = computeReviewReuseCodeScopeFingerprint('code', preflight, repoRoot);
        const reviewScopeFingerprint = computeReviewRelevantScopeFingerprint(preflight, repoRoot);

        assert.deepEqual(codeScopeFingerprint.review_reuse_neutral_config_files, []);
        assert.deepEqual(reviewScopeFingerprint.review_reuse_neutral_config_files, []);
        assert.equal(codeScopeFingerprint.non_test_changed_files.includes(workflowConfigRelativePath), true);
        assert.equal(reviewScopeFingerprint.review_relevant_changed_files.includes(workflowConfigRelativePath), true);
        assert.notEqual(codeScopeFingerprint.code_scope_sha256, priorCodeScopeSha256);

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

    for (const existingObligation of [false, true]) it(`${existingObligation ? 'reuses code PASS for an existing' : 'requires FULL code review for a new'} performance obligation when support is delegated`, async () => {
        const repoRoot = createTempRepo();
        const taskId = 'T-904a-code-reuse-performance-support';
        seedTaskQueue(repoRoot, taskId);
        seedInitAnswers(repoRoot, 'Qwen');
        const reviewsRoot = getReviewsRoot(repoRoot);
        fs.mkdirSync(path.join(repoRoot, 'benchmark'), { recursive: true });
        runEnterTaskMode({
            repoRoot,
            taskId,
            taskSummary: 'Reuse code review when only benchmark support changes'
        });

        const priorPreflightPath = writePreflight(repoRoot, taskId, {
            changed_files: ['src/app.ts'],
            metrics: { changed_lines_total: 3 },
            triggers: { performance: existingObligation },
            required_reviews: {
                code: true,
                db: false,
                security: false,
                refactor: false,
                api: false,
                test: false,
                performance: existingObligation,
                infra: false,
                dependency: false
            }
        }, `${taskId}-prior-preflight.json`);
        const codeReviewContextPath = path.join(reviewsRoot, `${taskId}-code-review-context.json`);
        seedReusableReviewEvidence(repoRoot, taskId, 'code', 'REVIEW PASSED', priorPreflightPath, codeReviewContextPath, 'agent:code-reviewer');

        fs.writeFileSync(path.join(repoRoot, 'benchmark', 'reviewed.ts'), 'export const benchmark = "alpha";\n', 'utf8');
        const preflightPath = writePreflight(repoRoot, taskId, {
            scope_category: 'mixed',
            changed_files: ['src/app.ts', 'benchmark/reviewed.ts'],
            metrics: { changed_lines_total: 4 },
            triggers: { performance: true },
            required_reviews: {
                code: true,
                db: false,
                security: false,
                refactor: false,
                api: false,
                test: false,
                performance: true,
                infra: false,
                dependency: false
            }
        });
        writeCompilePassEvidence(repoRoot, taskId, preflightPath);

        const codeBuild = await runBuildReviewContextCommand({
            repoRoot,
            reviewType: 'code',
            depth: 2,
            preflightPath,
            outputPath: codeReviewContextPath
        });
        assert.equal(codeBuild.reusedReviewEvidence, existingObligation, codeBuild.outputLines.join('\n'));
        if (!existingObligation) {
            const context = JSON.parse(fs.readFileSync(codeReviewContextPath, 'utf8'));
            assert.ok(codeBuild.outputLines.some((line) => line.includes('FULL code review is required')),
                codeBuild.outputLines.join('\n'));
            assert.equal(context.review_execution.mode, 'FULL');
            fs.rmSync(repoRoot, { recursive: true, force: true });
            return;
        }
        assert.ok(codeBuild.outputLines.includes('ReviewReuseDecision: accepted'));
        assert.ok(codeBuild.outputLines.some((line) => line.includes('non-runtime performance support file(s) delegated')));

        const preflight = JSON.parse(fs.readFileSync(preflightPath, 'utf8')) as Record<string, unknown>;
        const refreshedReceipt = JSON.parse(
            fs.readFileSync(path.join(reviewsRoot, `${taskId}-code-receipt.json`), 'utf8')
        ) as Record<string, unknown>;
        assert.equal(
            refreshedReceipt.code_scope_sha256,
            computeReviewReuseCodeScopeFingerprint('code', preflight, repoRoot).code_scope_sha256
        );

        fs.rmSync(repoRoot, { recursive: true, force: true });
    });

});
