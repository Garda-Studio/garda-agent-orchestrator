import { readValidationResult } from '../../../../src/gates/project-validation/evidence';
import { authenticateRemediationReceiptFixture } from '../review-remediation/remediation-history-fixture';
import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { withInvocationReadObservation, registerInvocationDependency } from '../../../../src/core/invocation-read-observation';
import { withNextStepMeasurement, type NextStepMeasurement } from '../../../../src/core/next-step-measurement';
import { authenticateWorkflowMigration } from '../../../../src/core/auth/local-commit-availability';

import {
    appendMandatoryTaskEvent
} from '../../../../src/gate-runtime/task-events';

import {
    buildDefaultWorkflowConfig
} from '../../../../src/core/workflow-config';
import {
    TRUST_BOUNDARY_ANALYSIS_RULE_ID,
    assessBoundTrustBoundaryMatrix,
    assessTrustBoundaryAnalysisApplicability
} from '../../../../src/core/trust-boundary-analysis';
import {
    buildQualityChecklistArtifact,
    buildQualityChecklistAnswersTemplate,
    resolveDefaultQualityChecklistArtifactPath
} from '../../../../src/gates/quality-checklist';
import {
    buildTrustBoundaryAnalysisMarkdown,
    readQualityValidationPhaseAnalysis,
    readReviewContextTrustBoundaryAnalysis
} from '../../../../src/gates/review-context/review-context-trust-boundary-analysis';
import {
    fileSha256
} from '../../../../src/gates/shared/helpers';
import {
    createGateFixture,
    writeGateFixturePreflight
} from '../../gate-fixtures';
import { runQualityChecklistCommand } from '../../../../src/cli/commands/gate-flows/quality-checklist/quality-checklist-flow';
import { handleWorkflow } from '../../../../src/cli/commands/workflow-command';
import { runClassifyChangeCommand } from '../../../../src/cli/commands/gates';
import { executeValidationRecipe } from '../../../../src/gates/project-validation/execution';
import { evaluateValidationAttempt } from '../../../../src/gates/project-validation/result-evaluation';
import { readValidationReviewObligations } from '../../../../src/gates/review/validation-obligations';
import { buildReviewContext, getRulePack } from '../../../../src/gates/review-context/build-review-context';
import { getReviewContextContractViolations, buildReviewContextPreflightDiffExpectations } from '../../../../src/gates/review-context/review-context-contract';
import { buildReviewCoverageContract } from '../../../../src/gates/review/review-coverage-ledger';
import { buildAuthoritativeReviewCoverageContract, buildDeclaredReviewCoverageContract, resolveAuthoritativeReviewValidationObligations } from '../../../../src/gates/review-context/review-context-coverage';
import { getReusedReviewCoverageContractViolations } from '../../../../src/gates/review-reuse/review-reuse-materialization';
import { buildFocusedRecoveryCoverageContractSha256 } from '../../../../src/gates/next-step/next-step';
import { buildReviewCoverageAuditSummary } from '../../../../src/gates/task-audit/task-audit-summary-review-coverage';
import { checkRequiredReviews, validatePreflightForReview } from '../../../../src/gates/required-reviews/required-reviews-check';
import { REVIEW_CONTRACTS } from '../../../../src/gates/required-reviews/required-reviews-check-contracts';
import { collectRequiredReviewEvidence } from '../../../../src/gates/completion/completion-required-review-evidence';
import { getValidationTerminalViolations } from '../../../../src/gates/review/validation-terminal';
import { writeSchema4ReviewPackage } from '../review/review-execution-lineage-test-fixture';
import { buildReviewRemediationBaselineArtifact } from '../../../../src/gates/review-remediation/review-remediation-baseline';
import { buildReviewRemediationDeltaBase } from '../../../../src/gates/review-remediation/review-remediation-delta-contract';
import { classifyReviewRemediationDelta } from '../../../../src/gates/review-remediation/review-remediation-delta';
import { buildReviewRemediationReviewContract } from '../../../../src/gates/review-remediation/review-remediation-review-contract';
import { resolveAuthoritativeReviewRemediationDecision } from '../../../../src/gates/review-remediation/review-remediation-recovery-routing';
import { bindAuthoritativeRemediationDecisionToPreflight, buildAuthenticatedRemediationReviewExecution } from '../../../../src/cli/commands/gate-flows/review-context/review-context-flow';
import { buildReviewFindingsDispositionArtifact } from '../../../../src/gates/review/review-findings-disposition-artifact';
import { resolveLockedReviewFindingPolicyFromPreflight } from '../../../../src/gates/review/review-finding-disposition';
import { resolveReviewRemediationModePolicyFromSnapshot } from '../../../../src/policy/review-remediation-mode-policy';
import { REVIEW_FINDING_POLICY_PRESETS, type ReviewFindingPolicy } from '../../../../src/policy/profile-resolver';
import { collectRemediationLaneHistory, readAuthenticatedRemediationLaneReceipt } from '../../../../src/gates/review-remediation/review-remediation-scope-review-types';
import type { ReviewFindingsValidationArtifact } from '../../../../src/gates/review/review-findings-validation-artifact';
import type { QualityValidationPhases } from '../../../../src/gates/quality-checklist/quality-checklist-validation-phases';
import { createTempRepo, initializeGitRepo, loadTaskEntryRulePack, runEnterTaskMode, runHandshakeForTask,
    runShellSmokeForTask, seedInitAnswers, seedTaskQueue } from '../../cli/commands/gates/preflight/gates-preflight-fixtures';
import { removeTempRepoWithRetry } from '../../cli/commands/gate-test-repo-bootstrap';

function declaredReviewFixture(scope = 'security', options: {
    declared?: boolean; preflightFilename?: string; unchangedTarget?: boolean; taskModeFilename?: string;
    extraTest?: boolean; passing?: boolean; reviewFindingPolicy?: ReviewFindingPolicy;
} = {}) {
    const repoRoot = createTempRepo(), taskId = 'T-declared-review';
    const orchestratorRoot = path.join(repoRoot, 'garda-agent-orchestrator');
    const configPath = path.join(orchestratorRoot, 'live/config/workflow-config.json');
    const source = `src/${scope}/catalog.ts`;
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify(buildDefaultWorkflowConfig()));
    if (options.extraTest) for (const name of ['profiles.json', 'review-capabilities.json'])
        fs.copyFileSync(path.resolve('template/config', name), path.join(path.dirname(configPath), name));
    if (options.reviewFindingPolicy) {
        const profilesPath = path.join(path.dirname(configPath), 'profiles.json');
        const profiles = JSON.parse(fs.readFileSync(profilesPath, 'utf8'));
        profiles.built_in_profiles.balanced.review_finding_policy = options.reviewFindingPolicy;
        fs.writeFileSync(profilesPath, JSON.stringify(profiles));
    }
    fs.mkdirSync(path.dirname(path.join(repoRoot, source)), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, source), 'export const evidence = 1;\n');
    // Both IDs occur in the source so the matrix-only test still exercises the recipe-target check.
    fs.writeFileSync(path.join(repoRoot, 'RootSuite'), 'unknown project syntax: opaque-1 matrix-only-2\n');
    fs.writeFileSync(path.join(repoRoot, 'driver'), `process.stdout.write(${JSON.stringify(options.passing
        ? 'TAP version 13\n1..1\nok 1 - declared case\n' : 'opaque observed output')});`);
    const extraTest = 'tests/delta.test.ts';
    if (options.extraTest) {
        fs.mkdirSync(path.dirname(path.join(repoRoot, extraTest)), { recursive: true });
        fs.writeFileSync(path.join(repoRoot, extraTest), 'assert.equal(1, 1);\n');
    }
    fs.writeFileSync(path.join(repoRoot, 'recipes.json'), JSON.stringify({ schema_version: 1, recipes: [{
        id: 'neutral', purpose: 'test', executable: process.execPath, argv: ['driver', { target: 'opaque-1' }],
        cwd: '.', environment: {}, inputs: [{ path: source, role: 'source' }, { path: 'RootSuite', role: 'test' },
            { path: 'driver', role: 'helper' }], targets: [{ id: 'opaque-1', source: 'RootSuite', selector: 'declared case' }],
        timeout_ms: 5000, max_attempts: 3, max_output_bytes: 1024, max_input_bytes: 65536,
        required_capabilities: [], result_format: 'tap'
    }] }));
    seedInitAnswers(repoRoot); seedTaskQueue(repoRoot, taskId, 'TODO', 'default', '', 'Declared review evidence');
    initializeGitRepo(repoRoot);
    if (options.declared !== false) handleWorkflow(['set', '--target-root', repoRoot, '--project-validation-contract', 'recipes.json',
        '--operator-confirmed', 'yes', '--operator-confirmed-at-utc', new Date().toISOString()],
    { name: 'garda-agent-orchestrator', version: '1.0.0' });
    const taskModePath = path.join(orchestratorRoot, 'runtime/reviews', options.taskModeFilename ?? `${taskId}-task-mode.json`);
    runEnterTaskMode({ repoRoot, taskId, entryMode: 'EXPLICIT_TASK_EXECUTION', requestedDepth: 2,
        artifactPath: taskModePath, taskSummary: 'Declared review evidence', provider: 'Codex' });
    loadTaskEntryRulePack(repoRoot, taskId, taskModePath); runHandshakeForTask(repoRoot, taskId); runShellSmokeForTask(repoRoot, taskId);
    fs.appendFileSync(path.join(repoRoot, source), '\nexport const changed = 1;\n');
    if (!options.unchangedTarget) fs.appendFileSync(path.join(repoRoot, 'RootSuite'), '\ncurrent source\n');
    if (options.extraTest) fs.appendFileSync(path.join(repoRoot, extraTest), 'assert.equal(2, 2);\n');
    const preflightPath = path.join(orchestratorRoot, 'runtime/reviews', options.preflightFilename ?? `${taskId}-preflight.json`);
    const changedFiles = [...(options.unchangedTarget ? [source] : [source, 'RootSuite']), ...(options.extraTest ? [extraTest] : [])];
    const refresh = () => runClassifyChangeCommand({ repoRoot, taskId, taskModePath, taskIntent: 'Declared review evidence',
        outputPath: preflightPath, changedFiles, emitMetrics: false });
    refresh();
    const trust = buildAnswers().find(answer => answer.rule_id === TRUST_BOUNDARY_ANALYSIS_RULE_ID)!;
    const matrix = trust.trust_boundary_matrix as Array<Record<string, unknown>>;
    matrix[0].negative_paths = [{ kind: 'other', scenario: 'declared case', expected_behavior: 'Reject invalid evidence.',
        evidence_files: ['RootSuite#opaque-1'] }];
    const answers = buildQualityChecklistAnswersTemplate({ repoRoot, taskId, preflightPath }).answers
        .map(answer => answer.rule_id === TRUST_BOUNDARY_ANALYSIS_RULE_ID ? trust
            : { ...answer, status: 'PASS', answer: 'Checked current scope.' });
    const artifactPath = resolveDefaultQualityChecklistArtifactPath(repoRoot, taskId);
    return { repoRoot, taskId, orchestratorRoot, artifactPath, preflightPath, taskModePath, refresh, matrix,
        cleanup: () => removeTempRepoWithRetry(repoRoot),
        publish: () => runQualityChecklistCommand({ repoRoot, taskId, preflightPath, answersJson: JSON.stringify(answers), emitMetrics: false }),
        read: () => readReviewContextTrustBoundaryAnalysis({ repoRoot, taskId,
            preflight: JSON.parse(fs.readFileSync(preflightPath, 'utf8')), preflightSha256: fileSha256(preflightPath) }),
        readNavigation: () => readQualityValidationPhaseAnalysis({ repoRoot, taskId,
            preflight: JSON.parse(fs.readFileSync(preflightPath, 'utf8')), preflightSha256: fileSha256(preflightPath) }),
        matrixRequired: () => assessTrustBoundaryAnalysisApplicability(JSON.parse(fs.readFileSync(preflightPath, 'utf8'))).required,
        execute: async (signal?: AbortSignal) => {
            const attempt = await executeValidationRecipe({ repoRoot, taskId, recipeId: 'neutral', signal });
            return evaluateValidationAttempt({ repoRoot, taskId, attemptId: attempt.attempt_id });
        },
        phases: () => (JSON.parse(fs.readFileSync(artifactPath, 'utf8')) as { validation_phases: QualityValidationPhases }).validation_phases
    };
}

function buildAnswers(): Array<Record<string, unknown>> {
    const scenario = 'fails closed for missing, replaced, foreign, and stale matrix artifacts';
    const universalAnswers = buildDefaultWorkflowConfig().optional_quality_checks.rules
        .filter((rule) => !rule.included_changed_file_regexes?.length)
        .map((rule) => ({
            rule_id: rule.id,
            status: 'PASS',
            answer: `Checked ${rule.id}.`,
            evidence_files: ['src/gates/review/review-findings-schema.ts']
        }));
    return [...universalAnswers, {
        rule_id: TRUST_BOUNDARY_ANALYSIS_RULE_ID,
        status: 'PASS',
        answer: 'Mapped the reviewer output receipt boundary.',
        evidence_files: ['tests/node/gates/review-context/review-context-trust-boundary-analysis.test.ts'],
        trust_boundary_matrix: [{
            boundary_id: 'TB-001',
            boundary: 'Mutable reviewer output to authenticated receipt',
            authority_source: 'Gate-owned launch input and receipt bindings',
            mutable_inputs: ['provider reviewer output'],
            integrity_evidence: ['launch input sha256', 'review context sha256'],
            canonical_reconstruction: 'Rebuild the receipt from immutable launch input and normalized findings.',
            toctou_replay: 'Reject prior-cycle or pre-delegation output.',
            negative_paths: [{
                kind: 'foreign',
                scenario,
                expected_behavior: 'Reject without accepted review state.',
                evidence_files: [
                    `tests/node/gates/review-context/review-context-trust-boundary-analysis.test.ts#${scenario}`
                ]
            }]
        }]
    }];
}

function writeCurrentArtifact(fixture: ReturnType<typeof createGateFixture>, preflightPath: string): string {
    const evidencePath = path.join(
        fixture.repoRoot,
        'tests',
        'node',
        'gates',
        'review-context',
        'review-context-trust-boundary-analysis.test.ts'
    );
    fs.mkdirSync(path.dirname(evidencePath), { recursive: true });
    fs.writeFileSync(
        evidencePath,
        "test('fails closed for missing, replaced, foreign, and stale matrix artifacts', () => { assert.equal(true, true); });\n",
        'utf8'
    );
    const artifact = buildQualityChecklistArtifact({
        repoRoot: fixture.repoRoot,
        taskId: fixture.taskId,
        preflightPath,
        answers: buildAnswers()
    });
    const artifactPath = resolveDefaultQualityChecklistArtifactPath(fixture.repoRoot, fixture.taskId);
    fs.writeFileSync(artifactPath, `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');
    const artifactSha256 = fileSha256(artifactPath);
    appendMandatoryTaskEvent(
        fixture.orchestratorRoot,
        fixture.taskId,
        'QUALITY_CHECKLIST_RECORDED',
        artifact.outcome,
        `Quality checklist recorded: ${artifact.status}.`,
        {
            artifact_path: artifactPath.replace(/\\/gu, '/'),
            artifact_hash: artifactSha256,
            status: artifact.status,
            outcome: artifact.outcome,
            checklist_id: artifact.checklist_id,
            preflight_path: artifact.preflight_path,
            preflight_sha256: artifact.preflight_sha256
        }
    );
    return artifactPath;
}

describe('review-context trust-boundary handoff', () => {
    it('Q3 RED-only coverage stays lazy for an ineligible lane', async () => {
        const f = declaredReviewFixture('domain', { declared: false });
        try {
            seedTaskQueue(f.repoRoot, f.taskId, 'IN_PROGRESS', 'default', 'Test-first: expected-red.', 'Declared review evidence');
            const options = { ...f, preflight: JSON.parse(fs.readFileSync(f.preflightPath, 'utf8')) };
            let measurement: NextStepMeasurement | undefined;
            withNextStepMeasurement(() => withInvocationReadObservation(() => {
                assert.equal(resolveAuthoritativeReviewValidationObligations({ ...options, reviewType: 'infra' }), undefined);
                // No retained RED exists. Its failure belongs only to eligible semantic review lanes.
                assert.throws(() => resolveAuthoritativeReviewValidationObligations({ ...options, reviewType: 'code' }), /Expected-RED|expected-RED/u);
                assert.equal(resolveAuthoritativeReviewValidationObligations({ ...options, reviewType: 'infra' }), undefined);
                assert.throws(() => resolveAuthoritativeReviewValidationObligations({ ...options, reviewType: 'code' }), /Expected-RED|expected-RED/u);
            }), value => { measurement = value; });
            assert.equal(measurement!.work['derive:expected_red_review_obligations'], 1);
        } finally { await f.cleanup(); }
    });

    it('Q3 shared coverage does not suppress live preflight contract synchronization', async () => {
        const f = declaredReviewFixture('domain', { passing: true });
        const originalContracts = REVIEW_CONTRACTS.map(([lane, verdict]): [string, string] => [lane, verdict]);
        try {
            assert.equal((await f.execute()).status, 'PASSED');
            assert.equal(f.publish().exitCode, 0);
            const options = { ...f, preflight: JSON.parse(fs.readFileSync(f.preflightPath, 'utf8')), reviewType: 'test' };
            withInvocationReadObservation(() => {
                const first = resolveAuthoritativeReviewValidationObligations(options);
                assert.ok(first?.length);
                REVIEW_CONTRACTS.push(['q3-caller-poison', 'UNEXPECTED VERDICT']);
                assert.deepEqual(resolveAuthoritativeReviewValidationObligations(options), first);
                assert.equal(REVIEW_CONTRACTS.some(([lane]) => lane === 'q3-caller-poison'), false);
            });
        } finally {
            REVIEW_CONTRACTS.splice(0, REVIEW_CONTRACTS.length, ...originalContracts);
            await f.cleanup();
        }
    });

    it('Q3 quality graph retains workflow-migration key rotation and missing-key dependencies', async () => {
        const f = declaredReviewFixture('domain', { passing: true });
        try {
            assert.equal((await f.execute()).status, 'PASSED');
            assert.equal(f.publish().exitCode, 0);
            const configPath = path.join(f.orchestratorRoot, 'live/config/workflow-config.json');
            const preflight = JSON.parse(fs.readFileSync(f.preflightPath, 'utf8'));
            const configHash = fileSha256(configPath);
            const migration = authenticateWorkflowMigration(f.repoRoot, {
                event_source: 'workflow-config-set', command: 'lifecycle configuration migration',
                mutation_source: 'lifecycle', migration_version: 1, permissions_preserved: true,
                config_path: configPath, before_sha256: configHash, after_sha256: configHash,
                changed_fields: [], project_validation_preserved_sha256: preflight.project_validation.contract_sha256
            });
            fs.appendFileSync(path.join(f.orchestratorRoot, 'runtime/workflow-config-audit.jsonl'), JSON.stringify(migration) + '\n');
            const keyPath = path.join(f.repoRoot, '.git/garda-private/workflow-migration-key');
            const originalKey = fs.readFileSync(keyPath);
            const expected = f.read();
            assert.equal(expected.status, 'current');
            try {
                assert.throws(() => withInvocationReadObservation(() => {
                    registerInvocationDependency({}, () => fs.writeFileSync(keyPath, '0'.repeat(64) + '\n'));
                    assert.deepEqual(f.read(), expected);
                    assert.deepEqual(f.read(), expected);
                }), /Invocation file observation changed/u);
                assert.equal(f.read().status, 'invalid');
                fs.unlinkSync(keyPath);
                assert.throws(() => withInvocationReadObservation(() => {
                    registerInvocationDependency({}, () => fs.writeFileSync(keyPath, originalKey));
                    assert.equal(f.read().status, 'invalid');
                    assert.equal(f.read().status, 'invalid');
                }), /Invocation file observation changed/u);
                assert.deepEqual(f.read(), expected);
            } finally { fs.writeFileSync(keyPath, originalKey); }
        } finally { await f.cleanup(); }
    });

    it('Q3 shares real quality evidence but keeps soft and strict verdicts separate in either order', async () => {
        const f = declaredReviewFixture();
        try {
            assert.equal(f.publish().exitCode, 0);
            const expectedSoft = f.readNavigation(), expectedStrict = f.read();
            assert.equal(expectedSoft.status, 'current');
            assert.equal(expectedSoft.validation_phases?.execution, 'PENDING');
            assert.equal(expectedStrict.status, 'invalid');
            for (const strictFirst of [false, true]) {
                let measurement: NextStepMeasurement | undefined;
                withNextStepMeasurement(() => withInvocationReadObservation(() => {
                    const first = strictFirst ? f.read() : f.readNavigation();
                    assert.deepEqual(first, strictFirst ? expectedStrict : expectedSoft);
                    // Public consumers can mutate their returned graphs without poisoning later readers.
                    first.violations.push('caller-owned diagnostic');
                    if (first.validation_phases) first.validation_phases.obligations.length = 0;
                    assert.deepEqual(f.readNavigation(), expectedSoft);
                    assert.deepEqual(f.read(), expectedStrict);
                    assert.deepEqual(f.readNavigation(), expectedSoft);
                }), value => { measurement = value; });
                assert.equal(measurement!.work['derive:readBoundQualityAnalysis'], 1);
                assert.equal(measurement!.work['derive:quality_validation_phases'], 1);
                assert.equal(measurement!.work['derive:trust_boundary_analysis'], 1);
                assert.equal(measurement!.work['derive:quality_phase_analysis'], 1);
            }
        } finally { await f.cleanup(); }
    });

    it('Q3 audit and obligation readers share the declared graph across real lane contracts', async () => {
        const f = declaredReviewFixture('domain', { passing: true });
        try {
            assert.equal((await f.execute()).status, 'PASSED');
            assert.equal(f.publish().exitCode, 0);
            const expected = readValidationReviewObligations(f);
            const reviewsRoot = path.join(f.orchestratorRoot, 'runtime/reviews');
            const laneContracts: Array<Record<string, boolean>> = [
                { code: true }, { code: true, test: true, db: true, security: true, infra: true }
            ];
            for (const requiredReviews of laneContracts) {
                const before = buildReviewCoverageAuditSummary({ reviewsRoot, taskId: f.taskId, requiredReviews });
                let measurement: NextStepMeasurement | undefined;
                withNextStepMeasurement(() => withInvocationReadObservation(() => {
                    assert.deepEqual(buildReviewCoverageAuditSummary({ reviewsRoot, taskId: f.taskId, requiredReviews }), before);
                    const first = readValidationReviewObligations(f);
                    assert.deepEqual(first, expected);
                    first.obligations[0].source_identity.sha256 = '0'.repeat(64);
                    first.semantic_review_lanes.length = 0;
                    assert.deepEqual(readValidationReviewObligations(f), expected);
                }), value => { measurement = value; });
                assert.equal(measurement!.work['derive:readValidationReviewObligations'], 1);
                assert.equal(measurement!.work['derive:resolveAuthoritativeReviewValidationObligations'], 1);
                assert.equal(measurement!.work['derive:readBoundQualityAnalysis'], 1);
                assert.equal(measurement!.work['derive:quality_validation_phases'], 1);
            }
        } finally { await f.cleanup(); }
    });

    it('Q3 final dependency check rejects changes after the last quality graph consumer', async () => {
        const f = declaredReviewFixture('domain', { passing: true });
        try {
            assert.equal((await f.execute()).status, 'PASSED');
            assert.equal(f.publish().exitCode, 0);
            const expected = f.read();
            assert.equal(expected.status, 'current');
            for (const file of [f.artifactPath, path.join(f.repoRoot, 'RootSuite'),
                path.join(f.orchestratorRoot, 'live/config/workflow-config.json')]) {
                const original = fs.readFileSync(file);
                try {
                    assert.throws(() => withInvocationReadObservation(() => {
                        registerInvocationDependency({}, () => fs.appendFileSync(file, '\n'));
                        assert.deepEqual(f.read(), expected);
                        assert.deepEqual(f.read(), expected);
                    }), /(?:Invocation file observation changed|Validation .*changed|Destination .*changed)/u);
                } finally { fs.writeFileSync(file, original); }
            }
        } finally { await f.cleanup(); }
    });

    it('Q3 retains missing quality paths while leaving unused quality artifacts unread', async () => {
        const f = declaredReviewFixture('domain');
        try {
            assert.equal(f.publish().exitCode, 0);
            const original = fs.readFileSync(f.artifactPath);
            fs.unlinkSync(f.artifactPath);
            assert.throws(() => withInvocationReadObservation(() => {
                registerInvocationDependency({}, () => fs.writeFileSync(f.artifactPath, original));
                assert.equal(f.read().status, 'missing');
            }), /Invocation file observation changed/u);
        } finally { await f.cleanup(); }
        const unused = declaredReviewFixture('domain', { declared: false });
        try {
            fs.writeFileSync(unused.artifactPath, 'invalid unused JSON');
            withInvocationReadObservation(() => {
                registerInvocationDependency({}, () => fs.writeFileSync(unused.artifactPath, 'changed unused JSON'));
                assert.equal(unused.read().status, 'not_required');
            });
        } finally { await unused.cleanup(); }
    });

    it('Q3 retained completion inspection never authorizes active execution inspection', async () => {
        const f = declaredReviewFixture('domain', { passing: true });
        try {
            assert.equal((await f.execute()).status, 'PASSED');
            assert.equal(f.publish().exitCode, 0);
            const expected = readValidationReviewObligations(f);
            seedTaskQueue(f.repoRoot, f.taskId, 'DONE', 'default', '', 'Declared review evidence');
            appendMandatoryTaskEvent(f.orchestratorRoot, f.taskId, 'COMPLETION_GATE_PASSED', 'PASS',
                'Closed-state inspection fixture.', { status: 'PASSED', outcome: 'PASS', preflight_path: f.preflightPath, violations: [] });
            for (const retainedFirst of [false, true]) withInvocationReadObservation(() => {
                if (retainedFirst) assert.deepEqual(readValidationReviewObligations({ ...f, inspection: 'retained_completed' }), expected);
                assert.throws(() => readValidationReviewObligations(f), /active native task/u);
                assert.deepEqual(readValidationReviewObligations({ ...f, inspection: 'retained_completed' }), expected);
                assert.throws(() => readValidationReviewObligations(f), /active native task/u);
            });
        } finally { await f.cleanup(); }
    });

    it('rejects matrix-only declared case even when its source and another case are current', async () => {
        const f = declaredReviewFixture('security', { passing: true });
        try {
            assert.equal((await f.execute()).status, 'PASSED');
            assert.equal(f.publish().exitCode, 0);
            assert.equal(f.read().status, 'current');
            const original = f.matrix[0].negative_paths;
            assert.ok(Array.isArray(original));
            f.matrix[0].negative_paths = [...original, {
                kind: 'other', scenario: 'A second selected case must not disappear.',
                expected_behavior: 'Reject closure without an execution binding for the second case.',
                evidence_files: ['RootSuite#matrix-only-2']
            }];
            const rejected = f.publish();
            assert.notEqual(rejected.exitCode, 0, 'The same source identity cannot authorize an undeclared selected case.');
            assert.ok(rejected.outputLines.some(line => line.includes('declared validation target')),
                rejected.outputLines.join('\n'));
            assert.equal(f.read().status, 'invalid');
            f.matrix[0].negative_paths = original;
            assert.equal(f.publish().exitCode, 0);
            assert.equal(f.read().status, 'current');
        } finally { await f.cleanup(); }
    });

    it('binds test edits and repeated execution only to the semantic lane while retaining trust-boundary evidence', async () => {
        const f = declaredReviewFixture('security', { extraTest: true, passing: true });
        const contracts = () => {
            const preflight = JSON.parse(fs.readFileSync(f.preflightPath, 'utf8'));
            return Object.fromEntries(['code', 'test', 'security', 'refactor'].map(reviewType => [reviewType,
                buildDeclaredReviewCoverageContract({ ...f, reviewType, preflight })]));
        };
        try {
            assert.equal((await f.execute()).status, 'PASSED');
            assert.equal(f.publish().exitCode, 0);
            const before = contracts(), boundary = f.read();
            const boundaryBinding = assessBoundTrustBoundaryMatrix(boundary.matrix, { repoRoot: f.repoRoot }).source_bindings_sha256;
            assert.equal(boundary.required, true);
            assert.equal(before.code.validationObligations, undefined);
            assert.ok(before.test.validationObligations?.length);
            for (const edit of [false, true]) {
                if (edit) {
                    fs.appendFileSync(path.join(f.repoRoot, 'RootSuite'), '\nfocused boundary assertion');
                    f.refresh();
                    assert.notEqual(f.read().status, 'current', 'Changed trust-boundary evidence must be refreshed.');
                    const preflight = JSON.parse(fs.readFileSync(f.preflightPath, 'utf8'));
                    assert.equal(resolveAuthoritativeReviewValidationObligations({ ...f, preflight, reviewType: 'code' }), undefined);
                    assert.throws(() => resolveAuthoritativeReviewValidationObligations({ ...f, preflight, reviewType: 'test' }));
                }
                assert.equal((await f.execute()).status, 'PASSED');
                assert.equal(f.publish().exitCode, 0);
                const after = contracts();
                for (const lane of ['code', 'security', 'refactor']) {
                    assert.equal(after[lane].validationObligations, undefined, lane);
                    assert.equal(after[lane].contract.contract_sha256, before[lane].contract.contract_sha256, lane);
                }
                assert.notEqual(after.test.contract.contract_sha256, before.test.contract.contract_sha256);
            }
            assert.equal(f.read().status, 'current');
            assert.notEqual(assessBoundTrustBoundaryMatrix(f.read().matrix, { repoRoot: f.repoRoot }).source_bindings_sha256,
                boundaryBinding);
        } finally { await f.cleanup(); }
    });

    it('rejects skipped lanes open findings risks and changed sources after accepted terminal coverage', async () => {
        const f = declaredReviewFixture('domain', { unchangedTarget: true, extraTest: true, passing: true });
        try {
            const result = await f.execute(); assert.equal(result.status, 'PASSED'); f.publish();
            const preflight = JSON.parse(fs.readFileSync(f.preflightPath, 'utf8'));
            const reviewsRoot = path.join(f.orchestratorRoot, 'runtime/reviews');
            const requiredReviews = { code: true, test: true };
            const targets = readValidationReviewObligations({ ...f }).obligations;
            const artifacts: Record<string, { content: string; receipt: unknown }> = {};
            // Authenticated schema-4 packages are isolated unit evidence, not actual delegated reviews.
            for (const reviewType of ['code', 'test']) {
                const scope = buildAuthoritativeReviewCoverageContract({ reviewType, preflight, repoRoot: f.repoRoot });
                const pkg = writeSchema4ReviewPackage({ ...f, reviewsRoot, reviewType, preflight,
                    reviewExecution: buildReviewRemediationReviewContract({ taskId: f.taskId, reviewType,
                        preflightSha256: fileSha256(f.preflightPath)!, fullReviewScope: scope.changedFiles }),
                    coverageContract: buildReviewCoverageContract({ reviewType, changedFiles: scope.changedFiles,
                        categoryIds: scope.categoryIds, validationObligations: reviewType === 'test' ? targets : undefined }) });
                artifacts[reviewType] = { content: fs.readFileSync(pkg.artifactPath, 'utf8'), receipt: pkg.receipt };
            }
            const options = { ...f, preflight, requiredReviews, artifacts };
            assert.deepEqual(getValidationTerminalViolations(options), []);
            // Policy-only reuse fixture: caller-owned native reuse authentication is not claimed here.
            const reused = structuredClone(artifacts), receipt = reused.code.receipt as Record<string, unknown>;
            receipt.reused_existing_review = true;
            receipt.review_output_contract = { coverage_contract_sha256: JSON.parse(reused.code.content).coverage_ledger.coverage_contract_sha256 };
            receipt.review_coverage = { ...(receipt.review_coverage as Record<string, unknown>), contract_sha256: 'b'.repeat(64) };
            assert.deepEqual(getValidationTerminalViolations({ ...options, artifacts: reused }), []);
            const audit = buildReviewCoverageAuditSummary({ reviewsRoot, taskId: f.taskId, requiredReviews });
            assert.equal(audit.status, 'COMPLETE', JSON.stringify(audit));
            // This validator owns case semantics; the required-review gate still requires code review itself.
            assert.deepEqual(getValidationTerminalViolations({ ...options, skipReviews: ['code'] }), []);
            assert.ok(getValidationTerminalViolations({ ...options, skipReviews: ['test'] }).some(v => /cannot be omitted or skipped/u.test(v)));
            const report = JSON.parse(artifacts.test.content);
            const target = report.coverage_ledger.entries.find((entry: { obligation_id: string }) => entry.obligation_id.startsWith('VALIDATION-'));
            target.finding_ids = ['F-001'];
            const open = { ...artifacts, test: { ...artifacts.test, content: JSON.stringify(report) } };
            assert.ok(getValidationTerminalViolations({ ...options, artifacts: open }).some(v => /finding disposal is not closure/u.test(v)));
            target.finding_ids = [];
            report.residual_risks = [{ id: 'R-001', evidence: [{ location: 'RootSuite:1', observation: 'Unresolved declared behavior.' }] }];
            assert.ok(getValidationTerminalViolations({ ...options, artifacts: {
                ...artifacts, test: { ...artifacts.test, content: JSON.stringify(report) }
            } }).some(v => /follow-up is not closure/u.test(v)));
            fs.appendFileSync(path.join(f.repoRoot, 'RootSuite'), '\nchanged source');
            assert.ok(getValidationTerminalViolations(options).some(v => /terminal rejected/iu.test(v)));
        } finally { await f.cleanup(); }
    });

    it('rejects unresolved declared results at review completion and retained audit boundaries', async () => {
        const f = declaredReviewFixture('domain', { unchangedTarget: true, extraTest: true });
        try {
            await f.execute(); f.publish();
            assert.equal(f.phases().obligations[0].result_status, 'UNRESOLVED');
            assert.ok(f.phases().obligations[0].case_execution);
            const missingSemantics = (messages: string[]) => {
                assert.ok(messages.some(message => message.includes(
                    'Declared validation terminal test: independent semantic report is missing or unreadable.'
                )), messages.join('\n'));
                assert.ok(!messages.some(message => message.includes('Declared validation terminal code:')));
            };
            const preflight = JSON.parse(fs.readFileSync(f.preflightPath, 'utf8'));
            const reviewsRoot = path.join(f.orchestratorRoot, 'runtime/reviews');
            const required = { code: true, test: true };
            const review = checkRequiredReviews({ validatedPreflight: validatePreflightForReview(f.preflightPath, f.taskId, f.taskModePath),
                preflightPayload: preflight, repoRoot: f.repoRoot, sourceOfTruth: 'Codex', taskModePath: f.taskModePath });
            missingSemantics(review.violations);
            const errors: string[] = [];
            collectRequiredReviewEvidence({ reviewsRoot, taskId: f.taskId, preflight, preflightPath: f.preflightPath,
                preflightSha256: fileSha256(f.preflightPath)!, reviewEvidencePath: path.join(reviewsRoot, 'absent-gate.json'),
                requiredReviews: required, scopeCategory: preflight.scope_category, orderedEvents: [], errors });
            missingSemantics(errors);
            // Retained lifecycle metadata is unit evidence, not real task acceptance.
            seedTaskQueue(f.repoRoot, f.taskId, 'DONE', 'default', '', 'Declared terminal unit fixture');
            appendMandatoryTaskEvent(f.orchestratorRoot, f.taskId, 'COMPLETION_GATE_PASSED', 'PASS', 'Retained terminal unit fixture.',
                { status: 'PASSED', outcome: 'PASS', preflight_path: f.preflightPath, violations: [] });
            const audit = buildReviewCoverageAuditSummary({ reviewsRoot, taskId: f.taskId, requiredReviews: required });
            assert.equal(audit.status, 'INCOMPLETE');
            assert.ok(audit.visible_summary_line.includes(
                'Declared validation terminal test: independent semantic coverage is not accepted.'
            ));
        } finally { await f.cleanup(); }
    });

    // Each scenario signs compile events before or after the receipt is recorded and returns the lane status.
    async function pendingGroupedFollowUpLaneStatus(signBeforeRecord: string[], signAfterRecord: string[],
        localCompileJson = false): Promise<[boolean, boolean]> {
        const f = declaredReviewFixture('domain', { unchangedTarget: true, extraTest: true, passing: true });
        const reviewType = 'test';
        const reviewsRoot = path.join(f.orchestratorRoot, 'runtime/reviews');
        const read = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));
        try {
            await f.execute(); f.publish();
            const preflight = read(f.preflightPath);
            const preflightSha256 = fileSha256(f.preflightPath)!;
            const base = writeSchema4ReviewPackage({ ...f, reviewsRoot, reviewType, preflight, withDispositionEvidence: true,
                lowFindings: ['Fixture follow-up in the test target.'], evidenceFile: 'tests/delta.test.ts',
                coverageContract: buildReviewCoverageContract({ reviewType, changedFiles: ['tests/delta.test.ts'] }),
                reviewExecution: buildReviewRemediationReviewContract({ taskId: f.taskId, reviewType, preflightSha256,
                    fullReviewScope: preflight.changed_files }) });
            const receipt = base.receipt as unknown as Record<string, unknown>;
            const dispositionReference = receipt.review_findings_disposition_artifact as Record<string, unknown>;
            assert.ok(Number(dispositionReference.follow_up_pending_count) > 0, JSON.stringify(dispositionReference));
            const policySnapshot = read(f.taskModePath).profile_policy_snapshot as Record<string, unknown>;
            const grouped = { ...policySnapshot, review_follow_up_policy: { schema_version: 1, materialization_mode: 'grouped_by_parent' } };
            const signCompile = (cycle: string) => appendMandatoryTaskEvent(f.orchestratorRoot, f.taskId, 'COMPILE_GATE_PASSED', 'PASS',
                'Unit compile policy fixture.', { task_id: f.taskId, preflight_hash_sha256: cycle === 'own' ? preflightSha256 : 'f'.repeat(64),
                    task_mode: { profile_policy_snapshot_status: 'PASS', profile_policy_snapshot: grouped } });
            if (localCompileJson) {
                fs.writeFileSync(path.join(reviewsRoot, `${f.taskId}-compile-gate.json`), JSON.stringify({
                    task_id: f.taskId, status: 'PASSED', preflight_hash_sha256: preflightSha256,
                    task_mode: { profile_policy_snapshot_status: 'PASS', profile_policy_snapshot: grouped } }));
            }
            signBeforeRecord.forEach(signCompile);
            const recordBaseline = authenticateRemediationReceiptFixture({ repoRoot: f.repoRoot, taskId: f.taskId, reviewType,
                receipt, receiptPath: base.receiptPath,
                contextPath: path.join(reviewsRoot, `${f.taskId}-${reviewType}-review-context.json`),
                artifactPath: base.artifactPath, validationPath: base.validationArtifactPath,
                dispositionPath: String(dispositionReference.artifact_path), fullReviewScope: preflight.changed_files });
            const baselinePath = path.join(reviewsRoot, 'fixture-baseline.json');
            fs.writeFileSync(baselinePath, '{}\n');
            recordBaseline(baselinePath);
            signAfterRecord.forEach(signCompile);
            const history = collectRemediationLaneHistory({ repoRoot: f.repoRoot, taskId: f.taskId });
            const status = readAuthenticatedRemediationLaneReceipt({ repoRoot: f.repoRoot, taskId: f.taskId, reviewType,
                details: history.lanes.get(reviewType)!.details, timingEvents: history.timingEvents,
                trustedReceipts: history.trustedReceipts });
            return [status.authenticated, status.passed];
        } finally { await f.cleanup(); }
    }

    // T-437: a passed review whose follow-up waits for grouped publication at completion was read as a missing
    // per-finding follow-up, so the PASS counted as failed and its semantic validation bindings were dropped.
    it('keeps an authenticated PASS with a pending grouped follow-up under its own cycle signed compile policy', async () => {
        assert.deepEqual(await pendingGroupedFollowUpLaneStatus(['own'], ['other']), [true, true],
            'the signed compile of the receipt cycle, before its record, keeps the pending grouped follow-up');
    });

    it('never lends a grouped policy from local compile JSON, a newer cycle, or a compile signed after the record', async () => {
        assert.deepEqual(await pendingGroupedFollowUpLaneStatus([], [], true), [true, false],
            'a local compile JSON naming the grouped policy authenticates nothing');
        assert.deepEqual(await pendingGroupedFollowUpLaneStatus(['own', 'other'], []), [true, false],
            'a newer compile of another preflight before the record ends the receipt cycle');
        assert.deepEqual(await pendingGroupedFollowUpLaneStatus([], ['own']), [true, false],
            'a compile signed or replayed after REVIEW_RECORDED does not supply policy to the earlier receipt');
    });

    it('rejects omitted or altered declared obligations through authenticated DELTA audit', async () => {
        const f = declaredReviewFixture('domain', { unchangedTarget: true, extraTest: true, passing: true,
            reviewFindingPolicy: REVIEW_FINDING_POLICY_PRESETS.balanced });
        const reviewType = 'test', deltaFile = 'tests/delta.test.ts';
        const reviewsRoot = path.join(f.orchestratorRoot, 'runtime/reviews');
        const write = (p: string, value: unknown) => fs.writeFileSync(p, `${JSON.stringify(value, null, 2)}\n`);
        const read = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));
        const projectCoverage = () => {
            const preflight = read(f.preflightPath);
            const scope = buildAuthoritativeReviewCoverageContract({ reviewType, preflight, repoRoot: f.repoRoot });
            const projection = readValidationReviewObligations({ repoRoot: f.repoRoot, taskId: f.taskId,
                preflightPath: f.preflightPath, taskModePath: f.taskModePath });
            assert.ok(projection.semantic_review_lanes.includes(reviewType), JSON.stringify(projection.semantic_review_lanes));
            const targets = projection.obligations;
            return { preflight, scope, targets, policySnapshot: read(f.taskModePath).profile_policy_snapshot };
        };
        try {
            await f.execute(); f.publish();
            const initial = projectCoverage();
            const coverageContract = buildReviewCoverageContract({ reviewType, changedFiles: initial.scope.changedFiles,
                categoryIds: initial.scope.categoryIds, validationObligations: initial.targets });
            // Schema-4 packages are unit evidence; they do not attest real delegation or task acceptance.
            const base = writeSchema4ReviewPackage({ ...f, reviewsRoot, reviewType, preflight: initial.preflight,
                coverageContract, evidenceFile: deltaFile, mediumFindings: ['Fixture finding in the delta target.'] });
            const validationArtifact = read(base.validationArtifactPath) as ReviewFindingsValidationArtifact;
            const dispositionPath = path.join(reviewsRoot, 'fixture-disposition.json');
            const dispositionArtifact = buildReviewFindingsDispositionArtifact({ taskId: f.taskId, reviewType,
                validationArtifact, validationArtifactPath: base.validationArtifactPath,
                validationArtifactSha256: fileSha256(base.validationArtifactPath)!,
                policyResolution: resolveLockedReviewFindingPolicyFromPreflight(initial.preflight) });
            write(dispositionPath, dispositionArtifact);
            Object.assign(base.receipt, { review_findings_report_sha256:
                ((base.receipt as unknown as Record<string, unknown>).review_output_contract as Record<string, unknown>).report_sha256 });
            write(base.receiptPath, base.receipt);
            const recordBaseline = authenticateRemediationReceiptFixture({ repoRoot: f.repoRoot, taskId: f.taskId, reviewType,
                receipt: base.receipt as unknown as Record<string, unknown>, receiptPath: base.receiptPath,
                contextPath: path.join(reviewsRoot, `${f.taskId}-${reviewType}-review-context.json`),
                artifactPath: base.artifactPath, validationPath: base.validationArtifactPath, dispositionPath,
                fullReviewScope: initial.preflight.changed_files, validationArtifact, dispositionArtifact });
            const baseline = buildReviewRemediationBaselineArtifact({ taskId: f.taskId, reviewType,
                reviewArtifactPath: base.artifactPath, reviewArtifactSha256: base.artifactSha256,
                receiptPath: base.receiptPath, receiptSha256: fileSha256(base.receiptPath)!, receipt: base.receipt as unknown as Record<string, unknown>,
                validationArtifactPath: base.validationArtifactPath, validationArtifactSha256: fileSha256(base.validationArtifactPath)!,
                validationArtifact, dispositionArtifactPath: dispositionPath, dispositionArtifactSha256: fileSha256(dispositionPath)!,
                dispositionArtifact, profilePolicySnapshot: initial.policySnapshot, originCoverageContract: coverageContract,
                deltaBase: buildReviewRemediationDeltaBase({ repoRoot: f.repoRoot, taskId: f.taskId, reviewType,
                    reviewTreeStateSha256: String(base.context.tree_state && (base.context.tree_state as Record<string, unknown>).tree_state_sha256),
                    changedFiles: initial.preflight.changed_files }) });
            for (const key of ['receipt', 'review_artifact', 'findings_validation', 'findings_disposition'] as const) {
                const binding = baseline.bindings[key]; fs.copyFileSync(binding.artifact_path, binding.snapshot_path);
            }
            const baselinePath = path.join(reviewsRoot, 'fixture-baseline.json'); write(baselinePath, baseline);
            const authenticatedBaselinePath = recordBaseline(baselinePath);
            fs.appendFileSync(path.join(f.repoRoot, deltaFile), 'assert.equal(3, 3);\n');
            const modePolicy = resolveReviewRemediationModePolicyFromSnapshot(initial.policySnapshot);
            const modePolicyValidationInputs = { consecutiveDeltaReviews: 0, protectedBoundarySignals: [], scopeReviewTypes: ['test'],
                taskCriteriaChanged: false, policyChanged: false, uncertainCrossFileImpact: false };
            const delta = classifyReviewRemediationDelta({ repoRoot: f.repoRoot, taskId: f.taskId, reviewType,
                baselineArtifactPath: authenticatedBaselinePath, baselineArtifactSha256: fileSha256(authenticatedBaselinePath)!,
                currentChangedFiles: initial.preflight.changed_files, modePolicy: modePolicy.policy,
                modePolicyLegacyFallback: modePolicy.legacy_fallback, ...modePolicyValidationInputs });
            assert.deepEqual(delta.scope.required_delta_targets, [deltaFile]);
            f.refresh(); await f.execute(); f.publish();
            const current = projectCoverage(), preflightSha256 = fileSha256(f.preflightPath)!;
            const classification = { source: 'delta' as const, delta, profilePolicySnapshot: current.policySnapshot,
                baselineProfilePolicySnapshotSha256: initial.policySnapshot.snapshot_hash };
            const decision = bindAuthoritativeRemediationDecisionToPreflight(resolveAuthoritativeReviewRemediationDecision({
                taskId: f.taskId, currentReviewType: reviewType, classification, requiredReviews: { test: true },
                reviewExecutionPolicyMode: 'strict_sequential', modePolicyValidationInputs }), preflightSha256);
            assert.equal(decision.status, 'READY', JSON.stringify(decision.blocked_reasons));
            appendMandatoryTaskEvent(f.orchestratorRoot, f.taskId, 'REVIEW_CYCLE_RESTARTED', 'PASS', 'Unit DELTA audit fixture.', {
                task_id: f.taskId, event_type: 'REVIEW_CYCLE_RESTARTED', status: 'PASSED', preflight_sha256: preflightSha256,
                authoritative_review_decision: decision, authoritative_review_classification: classification });
            const authenticatedExecution = buildAuthenticatedRemediationReviewExecution({ taskId: f.taskId, reviewType,
                preflightSha256, fullReviewScope: current.preflight.changed_files,
                authoritativeDecision: decision, authoritativeClassification: classification });
            const reviewExecution = authenticatedExecution.contract;
            assert.equal(reviewExecution.mode, 'DELTA');
            const publish = (targets: typeof current.targets) => writeSchema4ReviewPackage({ ...f, reviewsRoot, reviewType,
                preflight: current.preflight, reviewExecution, evidenceFile: deltaFile,
                coverageContract: buildReviewCoverageContract({ reviewType, changedFiles: [deltaFile],
                    categoryIds: current.scope.categoryIds, validationObligations: targets }) });
            const codeScope = buildAuthoritativeReviewCoverageContract({ reviewType: 'code', preflight: current.preflight, repoRoot: f.repoRoot });
            writeSchema4ReviewPackage({ ...f, reviewsRoot, reviewType: 'code', preflight: current.preflight,
                reviewExecution: buildReviewRemediationReviewContract({ taskId: f.taskId, reviewType: 'code',
                    preflightSha256, fullReviewScope: codeScope.changedFiles }),
                coverageContract: buildReviewCoverageContract({ reviewType: 'code', changedFiles: codeScope.changedFiles,
                    categoryIds: codeScope.categoryIds }) });
            const audit = () => buildReviewCoverageAuditSummary({ reviewsRoot, taskId: f.taskId, requiredReviews: { code: true, test: true } });
            const deltaPackage = publish(current.targets);
            const reusedCoverageOptions = { reviewType, preflight: current.preflight, repoRoot: f.repoRoot,
                preflightPath: f.preflightPath, preflightSha256,
                reviewContextPath: path.join(reviewsRoot, `${f.taskId}-${reviewType}-review-context.json`),
                receiptPath: deltaPackage.receiptPath, reviewContext: deltaPackage.context,
                coverageContract: deltaPackage.context.coverage_contract,
                reviewExecutionValidationAuthority: authenticatedExecution.validationAuthority };
            assert.ok(current.scope.changedFiles.length > reviewExecution.delta!.required_delta_targets.length,
                'The FULL task domain must be wider than the accepted DELTA for this regression');
            assert.deepEqual(getReusedReviewCoverageContractViolations(reusedCoverageOptions), [],
                'Materialization must validate the authenticated DELTA domain, preserving every current declared target');
            assert.ok(getReusedReviewCoverageContractViolations({ ...reusedCoverageOptions, preflightSha256: 'f'.repeat(64) }).length);
            assert.ok(getReusedReviewCoverageContractViolations({ ...reusedCoverageOptions,
                reviewExecutionValidationAuthority: { ...authenticatedExecution.validationAuthority, taskId: 'T-foreign' } }).length);
            assert.ok(getReusedReviewCoverageContractViolations({ ...reusedCoverageOptions,
                reviewContext: { ...deltaPackage.context, review_execution_preserved_by: { current_preflight_sha256: preflightSha256 } } }).length,
            'A marker cannot invent current preservation authority');
            assert.ok(getReusedReviewCoverageContractViolations({ ...reusedCoverageOptions,
                reviewContext: { ...deltaPackage.context, review_execution: { ...reviewExecution,
                    delta: { ...reviewExecution.delta, required_delta_targets: [] } } } }).length,
            'A narrowed unbound execution must fail even if the provided coverage ledger looks valid');
            let reuseMeasurement: NextStepMeasurement | undefined;
            withNextStepMeasurement(() => withInvocationReadObservation(() => {
                assert.deepEqual(getReusedReviewCoverageContractViolations(reusedCoverageOptions), []);
                assert.ok(getReusedReviewCoverageContractViolations({ ...reusedCoverageOptions,
                    reviewContext: { ...deltaPackage.context, review_execution_preserved_by: { forged: true } } }).length);
            }), measurement => { reuseMeasurement = measurement; });
            assert.equal(reuseMeasurement?.work['derive:coverage_contract'], 1,
                'Changing handoff metadata must not rebuild the same declared graph, or bypass independent authority validation');
            const valid = audit(); assert.equal(valid.status, 'COMPLETE', JSON.stringify(valid));
            assert.equal(valid.review_execution_modes.delta_count, 1);
            assert.equal(valid.entries.find(entry => entry.review_type === 'test')!.obligation_count, buildReviewCoverageContract({ reviewType, changedFiles: [deltaFile],
                categoryIds: current.scope.categoryIds, validationObligations: current.targets }).obligation_count);
            assert.ok(!current.preflight.changed_files.includes('RootSuite'));
            for (const mutation of ['omitted', 'altered']) {
                const targets = structuredClone(current.targets);
                if (mutation === 'omitted') targets.length = 0; else targets[0].attempt_id = 'foreign';
                publish(targets);
                assert.ok(getReusedReviewCoverageContractViolations({ ...reusedCoverageOptions,
                    coverageContract: buildReviewCoverageContract({ reviewType, changedFiles: [deltaFile],
                        categoryIds: current.scope.categoryIds, validationObligations: targets }) }).length,
                'DELTA does not excuse omitted or altered current validation obligations');
                const rejected = audit(); assert.equal(rejected.status, 'INCOMPLETE');
                assert.ok(rejected.entries.find(entry => entry.review_type === 'test')!.violations.some(v => /does not match.*current-scope/iu.test(v)), mutation);
            }
        } finally { await f.cleanup(); }
    });

    it('rejects omitted or changed declared targets during reuse and binds focused recovery', async () => {
        const f = declaredReviewFixture('domain', { unchangedTarget: true, preflightFilename: 'reuse-custom.json', taskModeFilename: 'reuse-mode.json' });
        try {
            await f.execute(); f.publish();
            const preflight = JSON.parse(fs.readFileSync(f.preflightPath, 'utf8'));
            const options = { reviewType: 'code', preflight, repoRoot: f.repoRoot, preflightPath: f.preflightPath, taskModePath: f.taskModePath };
            const scope = buildAuthoritativeReviewCoverageContract(options);
            const targets = readValidationReviewObligations({ ...options, taskId: f.taskId }).obligations;
            const contract = buildReviewCoverageContract({ reviewType: 'code', changedFiles: scope.changedFiles,
                categoryIds: scope.categoryIds, validationObligations: targets });
            assert.deepEqual(getReusedReviewCoverageContractViolations({ ...options, coverageContract: contract }), []);
            assert.equal(buildFocusedRecoveryCoverageContractSha256(options), contract.contract_sha256);
            for (const mutation of ['omitted', 'changed']) {
                const altered = structuredClone(targets);
                if (mutation === 'omitted') altered.length = 0;
                else altered[0].attempt_id = 'foreign';
                const rejected = buildReviewCoverageContract({ reviewType: 'code', changedFiles: scope.changedFiles,
                    categoryIds: scope.categoryIds, validationObligations: altered });
                assert.ok(getReusedReviewCoverageContractViolations({ ...options, coverageContract: rejected }).length > 0, mutation);
            }
        } finally { await f.cleanup(); }
    });

    it('retains declared audit obligations after closure and rejects changed sources without inventing receipts', async () => {
        const f = declaredReviewFixture('domain', { unchangedTarget: true, preflightFilename: 'audit-custom.json', taskModeFilename: 'audit-mode.json' });
        try {
            await f.execute(); f.publish();
            const preflight = JSON.parse(fs.readFileSync(f.preflightPath, 'utf8'));
            const scope = buildAuthoritativeReviewCoverageContract({ reviewType: 'code', preflight, repoRoot: f.repoRoot });
            const targets = readValidationReviewObligations({ repoRoot: f.repoRoot, taskId: f.taskId,
                preflightPath: f.preflightPath, taskModePath: f.taskModePath }).obligations;
            const contract = buildReviewCoverageContract({ reviewType: 'code', changedFiles: scope.changedFiles,
                categoryIds: scope.categoryIds, validationObligations: targets });
            // Closed metadata and context are unit fixtures; no delegated review or complete task acceptance is claimed.
            seedTaskQueue(f.repoRoot, f.taskId, 'DONE', 'default', '', 'Declared review evidence');
            appendMandatoryTaskEvent(f.orchestratorRoot, f.taskId, 'COMPLETION_GATE_PASSED', 'PASS',
                'Closed-state audit fixture.', { status: 'PASSED', outcome: 'PASS', preflight_path: f.preflightPath, violations: [] });
            const reviewsRoot = path.join(f.orchestratorRoot, 'runtime/reviews');
            fs.writeFileSync(path.join(reviewsRoot, `${f.taskId}-code-review-context.json`),
                JSON.stringify({ schema_version: 3, task_id: f.taskId, review_type: 'code', coverage_contract: contract }));
            const audit = () => buildReviewCoverageAuditSummary({ reviewsRoot, taskId: f.taskId, requiredReviews: { code: true } });
            const retained = audit();
            assert.equal(retained.status, 'INCOMPLETE');
            assert.equal(retained.entries[0].obligation_count, contract.obligation_count);
            assert.ok(contract.obligations.filter(entry => entry.kind === 'validation')
                .every(entry => retained.entries[0].omitted_obligation_ids.includes(entry.id)));
            fs.appendFileSync(path.join(f.repoRoot, 'RootSuite'), '\nchanged after closure');
            const changed = audit();
            assert.equal(changed.status, 'INCOMPLETE');
            assert.ok(changed.entries[0].violations.some(violation => /declared.*reject/iu.test(violation)));
        } finally { await f.cleanup(); }
    });

    it('rejects missing or changed retained evidence and blocks DONE execution', async () => {
        const f = declaredReviewFixture('domain', { unchangedTarget: true, preflightFilename: 'retained-custom.json', taskModeFilename: 'retained-mode.json' });
        try {
            await f.execute(); f.publish();
            const current = { repoRoot: f.repoRoot, taskId: f.taskId, preflightPath: f.preflightPath, taskModePath: f.taskModePath };
            const active = readValidationReviewObligations(current);
            const retained = { ...current, inspection: 'retained_completed' as const };
            // Model closed lifecycle metadata only; this fixture is not delegated review or native task acceptance evidence.
            seedTaskQueue(f.repoRoot, f.taskId, 'DONE', 'default', '', 'Declared review evidence');
            assert.throws(() => readValidationReviewObligations(retained));
            appendMandatoryTaskEvent(f.orchestratorRoot, f.taskId, 'COMPLETION_GATE_PASSED', 'PASS',
                'Closed-state inspection fixture.', { status: 'PASSED', outcome: 'PASS', preflight_path: f.preflightPath, violations: [] });
            assert.deepEqual(readValidationReviewObligations(retained), active);
            assert.equal(active.obligations[0].result_status, 'UNRESOLVED');
            assert.throws(() => readValidationReviewObligations(current), /active native task/u);
            await assert.rejects(executeValidationRecipe({ repoRoot: f.repoRoot, taskId: f.taskId, recipeId: 'neutral' }), /active native task/u);
            await assert.rejects(evaluateValidationAttempt({ repoRoot: f.repoRoot, taskId: f.taskId,
                attemptId: active.obligations[0].attempt_id! }), /active native task/u);
            fs.appendFileSync(path.join(f.repoRoot, 'RootSuite'), '\nchanged after closure');
            assert.throws(() => readValidationReviewObligations(retained));
        } finally { await f.cleanup(); }
    });

    it('legacy coverage inspection preserves pending declared evidence without claiming target closure', async () => {
        const f = declaredReviewFixture('domain');
        try {
            const preflight = JSON.parse(fs.readFileSync(f.preflightPath, 'utf8'));
            const coverage = buildAuthoritativeReviewCoverageContract({ reviewType: 'code', preflight, repoRoot: f.repoRoot });
            assert.equal(coverage.contract.obligations.some(entry => entry.kind === 'validation'), false);
        } finally { await f.cleanup(); }
    });

    it('binds native declared context coverage and rejects missing or stale targets on a custom preflight', async () => {
        const f = declaredReviewFixture('domain', { unchangedTarget: true, preflightFilename: 'current-custom.json', taskModeFilename: 'current-mode.json' });
        try {
            await f.execute(); f.publish();
            fs.writeFileSync(path.join(f.orchestratorRoot, 'runtime/reviews', `${f.taskId}-task-mode.json`), JSON.stringify({ task_id: 'foreign', profile_policy_snapshot_required: true }));
            const preflight = JSON.parse(fs.readFileSync(f.preflightPath, 'utf8'));
            const lane = preflight.effective_review_snapshot.lanes.find((entry: { id: string }) => entry.id === 'code');
            for (const rule of getRulePack('code').full) {
                const target = path.join(f.orchestratorRoot, 'live/docs/agent-rules', rule);
                fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, `# ${rule}\n`);
            }
            for (const id of lane.definition.skill_ids) {
                const target = path.join(f.orchestratorRoot, 'live/skills', id, 'SKILL.md');
                fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, `# ${id}\nFixture review skill.\n`);
            }
            const contextPath = path.join(f.orchestratorRoot, 'runtime/reviews', `${f.taskId}-code-review-context.json`);
            const context = buildReviewContext({ repoRoot: f.repoRoot, reviewType: 'code', depth: 2,
                preflightPath: f.preflightPath, taskModePath: f.taskModePath, outputPath: contextPath, scopedDiffMetadataPath: '',
                tokenEconomyConfigPath: '', tokenEconomyConfigData: { enabled: false } });
            const bindings = context.coverage_contract.obligations.filter(entry => entry.kind === 'validation');
            assert.deepEqual(bindings.map(entry => entry.validation_binding), f.phases().obligations);
            assert.equal(bindings[0].source, 'RootSuite');
            assert.ok(!context.coverage_scope.changed_files.includes('RootSuite'));
            const inspect = (candidate: typeof context) => getReviewContextContractViolations({
                contextPath, reviewContext: candidate, expectedTaskId: f.taskId, expectedReviewType: 'code',
                expectedPreflightPath: f.preflightPath, expectedPreflightSha256: fileSha256(f.preflightPath),
                expectedPreflightPayload: preflight, repoRoot: f.repoRoot,
                ...buildReviewContextPreflightDiffExpectations(preflight, 'code') });
            assert.deepEqual(inspect(context), []);
            for (const mutation of ['omitted', 'stale']) {
                const altered = structuredClone(context);
                const targets = structuredClone(f.phases().obligations);
                if (mutation === 'omitted') targets.length = 0;
                else targets[0].attempt_id = 'borrowed';
                altered.coverage_contract = buildReviewCoverageContract({ reviewType: 'code',
                    changedFiles: context.coverage_scope.changed_files, validationObligations: targets });
                assert.ok(inspect(altered).some(violation => /coverage contract/u.test(violation)), mutation);
            }
        } finally { await f.cleanup(); }
    });

    it('projects authentic declared targets and rejects stale or superseded evidence without promoting opaque results', async () => {
        const f = declaredReviewFixture('domain', { preflightFilename: 'custom-current-preflight.json' });
        try {
            const projection = readValidationReviewObligations;
            f.publish();
            assert.throws(() => projection(f), /required trust-boundary analysis/u);
            await f.execute(); f.publish();
            const defaultPath = path.join(f.orchestratorRoot, 'runtime/reviews', `${f.taskId}-preflight.json`);
            fs.writeFileSync(defaultPath, JSON.stringify({ task_id: 'foreign' }));
            const result = projection(f);
            assert.deepEqual(result.obligations, f.phases().obligations);
            assert.equal(result.preflight_sha256, fileSha256(f.preflightPath));
            assert.equal(result.validation_phases_sha256, f.phases().sha256);
            assert.ok(result.semantic_review_lanes.length > 0);
            assert.equal(result.obligations[0].source_identity.path, 'RootSuite');
            assert.equal(result.obligations[0].result_status, 'UNRESOLVED');
            assert.equal(f.phases().semantic, 'PENDING_INDEPENDENT_REVIEW');
            assert.throws(() => projection({ ...f, preflightPath: defaultPath }), /latest native classification/u);
            const quality = fs.readFileSync(f.artifactPath);
            fs.appendFileSync(f.artifactPath, ' ');
            assert.throws(() => projection(f), /required trust-boundary analysis/u);
            fs.writeFileSync(f.artifactPath, quality);
            const original = fs.readFileSync(f.preflightPath);
            const preflight = JSON.parse(original.toString());
            preflight.required_reviews.test = !preflight.required_reviews.test;
            fs.writeFileSync(f.preflightPath, JSON.stringify(preflight));
            assert.throws(() => projection(f), /preflight/u);
            fs.writeFileSync(f.preflightPath, original);
            const controller = new AbortController(); controller.abort();
            await f.execute(controller.signal);
            assert.throws(() => projection(f), /required trust-boundary analysis/u);
        } finally { await f.cleanup(); }
    });

    it('preserves an empty validation projection for a current project without declarations', async () => {
        const f = declaredReviewFixture('domain', { declared: false });
        try {
            f.publish();
            assert.deepEqual(readValidationReviewObligations(f), { preflight_sha256: fileSha256(f.preflightPath),
                validation_phases_sha256: null, semantic_review_lanes: [], obligations: [] });
        } finally { await f.cleanup(); }
    });

    it('admits observed declared execution with exact pending semantics and rejects superseded evidence', async () => {
        const f = declaredReviewFixture();
        try {
            f.publish();
            assert.equal(JSON.parse(fs.readFileSync(f.artifactPath, 'utf8')).status, 'PENDING_VALIDATION');
            assert.equal(f.read().status, 'invalid');
            assert.equal(f.readNavigation().status, 'current');
            assert.equal(f.readNavigation().validation_phases?.execution, 'PENDING');
            const result = await f.execute();
            assert.equal(result.status, 'UNRESOLVED');
            f.publish();
            const analysis = f.read() as ReturnType<typeof f.read> & { validation_phases?: QualityValidationPhases };
            assert.equal(analysis.status, 'current');
            assert.deepEqual(analysis.validation_phases, f.phases());
            assert.equal(analysis.validation_phases?.semantic, 'PENDING_INDEPENDENT_REVIEW');
            assert.match(buildTrustBoundaryAnalysisMarkdown(analysis).join('\n'), /opaque-1.*PENDING_INDEPENDENT_REVIEW/u);
            const controller = new AbortController(); controller.abort();
            await f.execute(controller.signal);
            assert.equal(f.read().status, 'invalid');
        } finally { await f.cleanup(); }
    });

    it('requires declared execution even for a scope without a trust-matrix trigger', async () => {
        const f = declaredReviewFixture('domain');
        try {
            assert.equal(f.matrixRequired(), false);
            f.publish();
            assert.equal(f.read().required, true);
            assert.equal(f.read().status, 'invalid');
            await f.execute(); f.publish();
            assert.equal(f.read().status, 'current');
        } finally { await f.cleanup(); }
    });

    it('rejects old-schema and altered declared phases even with an authentic current artifact binding', async () => {
        const f = declaredReviewFixture();
        try {
            await f.execute(); f.publish();
            const original = JSON.parse(fs.readFileSync(f.artifactPath, 'utf8'));
            for (const mutation of ['legacy', 'semantic', 'foreign', 'preflight', 'obligation']) {
                const artifact = structuredClone(original);
                if (mutation === 'legacy') { artifact.status = 'PASS'; delete artifact.validation_phases; }
                else if (mutation === 'semantic') artifact.validation_phases.semantic = 'PASS';
                else if (mutation === 'foreign') artifact.validation_phases.task_id = 'T-foreign';
                else if (mutation === 'preflight') artifact.validation_phases.preflight_sha256 = '0'.repeat(64);
                else artifact.validation_phases.obligations = [];
                fs.writeFileSync(f.artifactPath, JSON.stringify(artifact));
                appendMandatoryTaskEvent(f.orchestratorRoot, f.taskId, 'QUALITY_CHECKLIST_RECORDED', 'INFO', 'Negative fixture binding.', {
                    artifact_path: f.artifactPath.replace(/\\/gu, '/'), artifact_hash: fileSha256(f.artifactPath),
                    checklist_id: artifact.checklist_id, preflight_sha256: artifact.preflight_sha256
                });
                assert.equal(f.read().status, 'invalid', mutation);
                assert.match(f.read().violations.join(' '), /phase/u, mutation);
            }
            assert.equal(f.read().status, 'invalid');
        } finally { await f.cleanup(); }
    });
    it('renders the authenticated current matrix into reviewer prompt content', async () => {
        const fixture = declaredReviewFixture('security', { passing: true });
        try {
            await fixture.execute(); fixture.publish();
            const analysis = fixture.read();

            assert.equal(analysis.status, 'current');
            assert.equal(analysis.artifact_sha256, analysis.recorded_artifact_sha256);
            assert.match(String(analysis.binding_event_sha256), /^[a-f0-9]{64}$/u);
            assert.equal(analysis.matrix.length, 1);
            const promptSection = buildTrustBoundaryAnalysisMarkdown(analysis).join('\n');
            assert.ok(promptSection.split('\n').includes(`- ${analysis.matrix[0].boundary_id} — ${analysis.matrix[0].boundary}`));
            assert.match(promptSection, /Trust-Boundary Analysis/u);
            assert.match(promptSection, /Mutable reviewer output to authenticated receipt/u);
            assert.match(promptSection, /\[other\]/u);
            assert.match(promptSection, /verify every listed boundary and negative path/u);
        } finally {
            await fixture.cleanup();
        }
    });

    it('fails closed for missing, replaced, foreign, and stale matrix artifacts', () => {
        const scenarios = ['missing', 'replaced', 'foreign', 'stale'] as const;
        for (const scenario of scenarios) {
            const fixture = createGateFixture({ taskId: `T-review-trust-${scenario}` });
            try {
                const preflightPath = writeGateFixturePreflight(fixture, {
                    changed_files: ['src/gates/review/review-findings-schema.ts'],
                    triggers: { security: true }
                });
                const artifactPath = resolveDefaultQualityChecklistArtifactPath(fixture.repoRoot, fixture.taskId);
                if (scenario !== 'missing') {
                    writeCurrentArtifact(fixture, preflightPath);
                    if (scenario === 'replaced') {
                        const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8'));
                        const answer = artifact.answers.find((entry: Record<string, unknown>) => (
                            entry.rule_id === TRUST_BOUNDARY_ANALYSIS_RULE_ID
                        ));
                        answer.trust_boundary_matrix[0].boundary = 'Syntactically valid replacement matrix';
                        fs.writeFileSync(artifactPath, `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');
                    } else {
                        const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8'));
                        if (scenario === 'foreign') artifact.task_id = 'T-foreign';
                        if (scenario === 'stale') artifact.preflight_sha256 = '0'.repeat(64);
                        fs.writeFileSync(artifactPath, `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');
                    }
                }
                const analysis = readReviewContextTrustBoundaryAnalysis({
                    repoRoot: fixture.repoRoot,
                    taskId: fixture.taskId,
                    preflight: JSON.parse(fs.readFileSync(preflightPath, 'utf8')),
                    preflightSha256: fileSha256(preflightPath)
                });
                assert.notEqual(analysis.status, 'current', scenario);
                assert.equal(analysis.matrix.length, 0, scenario);
                assert.ok(analysis.violations.length > 0, scenario);
                if (scenario === 'replaced') {
                    assert.match(analysis.violations.join(' '), /does not match its gate-recorded/u);
                }
            } finally {
                fixture.cleanup();
            }
        }
        assert.equal(scenarios.length, 4);
    });

    it('hashes and parses one immutable artifact byte snapshot', async () => {
        const fixture = declaredReviewFixture('security', { passing: true });
        try {
            await fixture.execute(); fixture.publish();
            const { preflightPath, artifactPath } = fixture;
            const originalReadFileSync = fs.readFileSync;
            let artifactReadCount = 0;
            const readMock = mock.method(fs, 'readFileSync', (
                filePath: fs.PathOrFileDescriptor,
                options?: BufferEncoding | null
            ) => {
                const result = options
                    ? originalReadFileSync(filePath, options)
                    : originalReadFileSync(filePath);
                if (path.resolve(String(filePath)) === path.resolve(artifactPath)) {
                    artifactReadCount += 1;
                    if (artifactReadCount === 1) {
                        const replacement = JSON.parse(Buffer.isBuffer(result) ? result.toString('utf8') : result);
                        replacement.task_id = 'T-foreign-after-read';
                        fs.writeFileSync(artifactPath, `${JSON.stringify(replacement, null, 2)}\n`, 'utf8');
                    }
                }
                return result;
            });
            try {
                const analysis = readReviewContextTrustBoundaryAnalysis({
                    repoRoot: fixture.repoRoot,
                    taskId: fixture.taskId,
                    preflight: JSON.parse(originalReadFileSync(preflightPath, 'utf8')),
                    preflightSha256: fileSha256(preflightPath)
                });

                assert.equal(analysis.status, 'current');
                assert.equal(artifactReadCount, 1);
                assert.equal(readMock.mock.callCount() > 0, true);
            } finally {
                mock.restoreAll();
            }
        } finally {
            await fixture.cleanup();
        }
    });

    it('rejects an external artifact junction before hashing its target', (t) => {
        const fixture = createGateFixture({ taskId: 'T-review-trust-external-junction' });
        const outsideRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'garda-review-trust-outside-'));
        let linkedReviewsRoot: string | null = null;
        try {
            const preflightPath = writeGateFixturePreflight(fixture, {
                changed_files: ['src/gates/review/review-findings-schema.ts'],
                triggers: { security: true }
            });
            const artifactPath = writeCurrentArtifact(fixture, preflightPath);
            const preflight = JSON.parse(fs.readFileSync(preflightPath, 'utf8')) as Record<string, unknown>;
            const preflightSha256 = fileSha256(preflightPath);
            const reviewsRoot = path.dirname(artifactPath);
            const outsideReviewsRoot = path.join(outsideRoot, 'reviews');
            fs.cpSync(reviewsRoot, outsideReviewsRoot, { recursive: true });
            fs.rmSync(reviewsRoot, { recursive: true, force: true });
            try {
                fs.symlinkSync(
                    outsideReviewsRoot,
                    reviewsRoot,
                    process.platform === 'win32' ? 'junction' : 'dir'
                );
                linkedReviewsRoot = reviewsRoot;
            } catch (error: unknown) {
                t.skip(`directory junction creation unavailable in this environment: ${error instanceof Error ? error.message : String(error)}`);
                return;
            }

            const analysis = readReviewContextTrustBoundaryAnalysis({
                repoRoot: fixture.repoRoot,
                taskId: fixture.taskId,
                preflight,
                preflightSha256
            });

            assert.equal(analysis.status, 'invalid');
            assert.equal(analysis.artifact_sha256, null);
            assert.match(analysis.violations.join(' '), /escapes the repository through a symlink or junction/u);
        } finally {
            if (linkedReviewsRoot) {
                fs.rmSync(linkedReviewsRoot, { recursive: true, force: true });
            }
            fixture.cleanup();
            fs.rmSync(outsideRoot, { recursive: true, force: true });
        }
    });

    it('skips unrelated low-risk changes', () => {
        const fixture = createGateFixture({ taskId: 'T-review-trust-skip' });
        try {
            const preflightPath = writeGateFixturePreflight(fixture, {
                changed_files: ['src/domain/catalog.ts'],
                triggers: {}
            });
            const analysis = readReviewContextTrustBoundaryAnalysis({
                repoRoot: fixture.repoRoot,
                taskId: fixture.taskId,
                preflight: JSON.parse(fs.readFileSync(preflightPath, 'utf8')),
                preflightSha256: fileSha256(preflightPath)
            });
            assert.equal(analysis.status, 'not_required');
            assert.deepEqual(buildTrustBoundaryAnalysisMarkdown(analysis), []);
        } finally {
            fixture.cleanup();
        }
    });
});

it('Q5 declared quality consumes canonical current queries without parsing or scanning history again', async () => {
    const f = declaredReviewFixture('security', { passing: true });
    try {
        await f.execute();
        f.publish();
        const native = f.read();
        let measured: NextStepMeasurement | undefined;
        const actual = withNextStepMeasurement(() => withInvocationReadObservation(() => {
            const strict = f.read();
            f.readNavigation();
            return strict;
        }), value => { measured = value; });
        assert.deepEqual(actual, native);
        for (const key of ['visit:validation_timeline_parse_event', 'visit:validation_timeline_query_event',
            'visit:quality_timeline_event', 'visit:task_mode_timeline_event'])
            assert.equal(measured?.work[key] ?? 0, 0, key);
        assert.ok((measured?.work.timeline_verify ?? 0) > 0);
        assert.ok((measured?.work.validation_attempt_multiplicity_lookup ?? 0) > 0);
    } finally { await f.cleanup(); }
});

it('Q5 current result preserves closed-cycle duplicate completion rejection through the real facade', async () => {
    const f = declaredReviewFixture('security', { passing: true });
    try {
        const evaluated = await f.execute();
        const timelinePath = path.join(f.orchestratorRoot, 'runtime/task-events', `${f.taskId}.jsonl`);
        const events = fs.readFileSync(timelinePath, 'utf8').trimEnd().split('\n')
            .map(line => JSON.parse(line) as { event_type: string; details: Record<string, unknown> });
        const mode = events.filter(event => event.event_type === 'TASK_MODE_ENTERED').at(-1)!;
        const classified = events.filter(event => event.event_type === 'PREFLIGHT_CLASSIFIED').at(-1)!;
        const completed = events.find(event => event.event_type === 'PROJECT_VALIDATION_COMPLETED'
            && event.details.attempt_id === evaluated.attempt_id)!;
        // Native append creates an integrity-valid second cycle. Reusing an old
        // attempt id must not erase its earlier completion multiplicity.
        for (const event of [mode, classified, completed])
            appendMandatoryTaskEvent(f.orchestratorRoot, f.taskId, event.event_type, 'PASS',
                'Duplicate-history regression', event.details, { lowNoiseRuntimeWrites: true });
        const read = () => readValidationResult({ repoRoot: f.repoRoot, taskId: f.taskId,
            attemptId: evaluated.attempt_id });
        assert.throws(read, /Missing or ambiguous canonical completed attempt/);
        assert.throws(() => withInvocationReadObservation(read), /Missing or ambiguous canonical completed attempt/);
    } finally { await f.cleanup(); }
});
