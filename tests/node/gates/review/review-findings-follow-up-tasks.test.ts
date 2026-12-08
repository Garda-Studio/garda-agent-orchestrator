import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
    getReviewFindingsFollowUpTasksArtifactPath,
    materializeReviewFindingsFollowUpTaskBatch,
    materializeReviewFindingsFollowUpTasks
} from '../../../../src/gates/review/review-findings-follow-up-tasks';
import {
    buildReviewFollowUpAttemptInputSha256,
    readMatchingReviewFollowUpBlockedAttempt,
    resolveGardaRuntimeVersion
} from '../../../../src/gates/review/review-follow-up-attempt-binding';
import { resolveCompletedCloseoutRouteFromState } from '../../../../src/gates/next-step/next-step-closeout-routing';
import { resolveGroupedFollowUpMaterializationRoute } from '../../../../src/gates/next-step/next-step-post-review-routes';
import { runMaterializeReviewFollowUpTasksCommand } from '../../../../src/cli/commands/gate-flows/review/review-follow-up-task-flow';
import {
    followUpArtifactMatchesCurrentTaskQueue,
    readReviewArtifactState,
    resolveAuthenticatedGroupedReviewFollowUpScope
} from '../../../../src/gates/next-step/next-step-review-artifact-readers';
import {
    buildBaselineOnlyPreImplementationRoute
} from '../../../../src/gates/next-step/next-step-pre-implementation-routing';
import { resolveNextStep } from '../../../../src/gates/next-step/next-step';
import {
    readTaskTimelineEventWindow
} from '../../../../src/gates/next-step/next-step-review-timeline-evidence';
import { validateStrictReusedReviewEvidence } from '../../../../src/gates/review-reuse/review-reuse-telemetry';
import { buildReviewCoverageContract } from '../../../../src/gates/review/review-coverage-ledger';
import {
    buildReviewFindingsDispositionArtifact,
    getReviewFindingsDispositionArtifactSnapshotPath
} from '../../../../src/gates/review/review-findings-disposition-artifact';
import {
    getReviewFindingsValidationArtifactSnapshotPath,
    type ReviewFindingsValidationArtifact
} from '../../../../src/gates/review/review-findings-validation-artifact';
import { resolveLockedReviewFindingPolicyFromReceiptDispositionEvidence } from '../../../../src/gates/review/review-finding-disposition';
import {
    parseCanonicalActiveTaskQueue
} from '../../../../src/core/task-md-table';
import {
    appendEvent,
    markReviewEvidenceAsStrictReuse,
    seedCompletedReviewerLaunchAndInvocation
} from '../next-step/next-step-full-suite-fixtures';

const TASK_ID = 'T-REVIEW-FOLLOWUP';
const REVIEW_TYPE = 'code';

const tempRoots: string[] = [];

function normalizeForArtifact(filePath: string): string {
    return filePath.replace(/\\/g, '/');
}

function sha256JsonPayload(value: unknown): string {
    return createHash('sha256')
        .update(`${JSON.stringify(value, null, 2)}\n`)
        .digest('hex');
}

function fileSha256(filePath: string): string {
    return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function textSha256(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
}

function writeJson(filePath: string, value: unknown): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function readJson(filePath: string): Record<string, unknown> {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
}

function seedTaskQueue(repoRoot: string, taskId = TASK_ID, profile = 'strict'): void {
    fs.writeFileSync(path.join(repoRoot, 'TASK.md'), [
        '# TASK.md',
        '',
        '## Active Queue',
        '',
        '| ID | Status | Priority | Area | Title | Owner | Updated | Profile | Notes |',
        '|---|---|---|---|---|---|---|---|---|',
        `| ${taskId} | IN_PROGRESS | P1 | workflow/review-follow-up-tasks | Parent task | gpt-5.5 | 2026-07-13 | ${profile} | Parent notes. |`,
        ''
    ].join('\n'), 'utf8');
}

function makeRepo(taskId = TASK_ID, profile = 'strict'): string {
    const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'garda-review-followups-'));
    tempRoots.push(repoRoot);
    seedTaskQueue(repoRoot, taskId, profile);
    return repoRoot;
}

interface SeededReviewArtifacts {
    reviewArtifactPath: string;
    validationArtifactPath: string;
    dispositionArtifactPath: string;
    receiptPath: string;
    validationArtifactSha256: string;
    validationResultSha256: string;
    dispositionArtifactSha256: string;
    dispositionResultSha256: string;
    receiptSha256: string;
}

function emptyFindingsBySeverity(): Record<'critical' | 'high' | 'medium' | 'low', Record<string, unknown>[]> {
    return {
        critical: [],
        high: [],
        medium: [],
        low: []
    };
}

function seedReviewArtifacts(repoRoot: string, options: {
    title?: string;
    description?: string;
    dispositionSourceValidationSha256?: string;
    includeFixNowFinding?: boolean;
    includeGroupedAttestation?: boolean;
    validationStatus?: 'accepted' | 'rejected';
    reviewType?: string;
    followUpSeverity?: 'critical' | 'high' | 'medium' | 'low';
    taskId?: string;
    artifactStem?: string;
    receiptPath?: string;
    includeFullSuiteValidation?: boolean;
    includeReuseScopeBindings?: boolean;
    emptyFindings?: boolean;
    evidenceLocations?: string[];
    secondDeferredFinding?: boolean;
} = {}): SeededReviewArtifacts {
    const taskId = options.taskId || TASK_ID;
    const reviewType = options.reviewType || REVIEW_TYPE;
    const followUpSeverity = options.followUpSeverity || 'medium';
    const reviewsRoot = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'reviews');
    const artifactStem = options.artifactStem || `${taskId}-${reviewType}`;
    const reviewArtifactPath = path.join(reviewsRoot, `${artifactStem}.md`);
    const validationArtifactPath = path.join(reviewsRoot, `${artifactStem}-findings-validation.json`);
    const dispositionArtifactPath = path.join(reviewsRoot, `${artifactStem}-findings-disposition.json`);
    const receiptPath = options.receiptPath
        ? path.resolve(options.receiptPath)
        : path.join(reviewsRoot, `${artifactStem}-receipt.json`);
    const preflightPath = path.join(reviewsRoot, `${taskId}-preflight.json`);
    const compileGatePath = path.join(reviewsRoot, `${taskId}-compile-gate.json`);
    fs.mkdirSync(reviewsRoot, { recursive: true });
    fs.writeFileSync(reviewArtifactPath,
        options.includeReuseScopeBindings ? `${reviewType.toUpperCase()} REVIEW PASSED\n` : 'review output\n', 'utf8');
    const preflightSha256 = fs.existsSync(preflightPath) ? fileSha256(preflightPath) : null;
    const compileGate = fs.existsSync(compileGatePath) ? readJson(compileGatePath) : null;
    const taskEventsPath = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'task-events', `${taskId}.jsonl`);
    const compileTimelineTimestamp = fs.existsSync(taskEventsPath)
        ? fs.readFileSync(taskEventsPath, 'utf8')
            .split(/\r?\n/u)
            .filter(Boolean)
            .map((line) => JSON.parse(line) as Record<string, unknown>)
            .filter((event) => event.event_type === 'COMPILE_GATE_PASSED')
            .at(-1)?.timestamp_utc
        : null;
    const compileGateTimestamp = String(compileTimelineTimestamp || compileGate?.timestamp_utc || '').trim() || null;
    const reviewContextPath = path.join(reviewsRoot, `${artifactStem}-review-context.json`);
    const reviewExecutionEvidence = {
        review_execution_mode: 'FULL',
        review_execution_contract_sha256: '2'.repeat(64),
        review_execution_full_scope_sha256: '3'.repeat(64),
        review_execution_complete_scope_lineage_sha256: '4'.repeat(64),
        review_execution_finding_reconciliation_sha256: '5'.repeat(64)
    };
    const reviewTreeStateSha256 = sha256JsonPayload({ task_id: taskId, review_type: reviewType });
    const coverageContract = options.includeReuseScopeBindings
        ? buildReviewCoverageContract({ reviewType, changedFiles: [] }) : null;
    let reviewContextSha256: string | null = null;
    if (preflightSha256 && compileGateTimestamp) {
        writeJson(reviewContextPath, {
            ...(options.includeReuseScopeBindings ? { schema_version: 3 } : {}),
            ...(coverageContract ? { coverage_contract: coverageContract } : {}),
            task_id: taskId,
            review_type: reviewType,
            preflight_path: normalizeForArtifact(preflightPath),
            preflight_sha256: preflightSha256,
            tree_state: {
                tree_state_sha256: reviewTreeStateSha256
            },
            reviewer_routing: {
                actual_execution_mode: 'delegated_subagent',
                reviewer_session_id: `agent:${reviewType}-reviewer`
            },
            review_execution: reviewExecutionEvidence,
            full_suite_validation: options.includeFullSuiteValidation === false ? null : {
                ...(options.includeReuseScopeBindings ? {
                    enabled: false, command: '__FULL_SUITE_COMMAND_UNCONFIGURED__', placement: 'after_compile_before_reviews'
                } : {}),
                cycle_binding_valid: true,
                matches_current_preflight: true,
                matches_current_compile_gate: true,
                compile_gate_timestamp_utc: compileGateTimestamp,
                cycle_binding: {
                    preflight_sha256: preflightSha256,
                    compile_gate_timestamp: compileGateTimestamp
                }
            }
        });
        reviewContextSha256 = fileSha256(reviewContextPath);
    }

    const findingsBySeverity = emptyFindingsBySeverity();
    if (!options.emptyFindings) findingsBySeverity[followUpSeverity].push({
        id: 'F-001',
        severity: followUpSeverity,
        title: options.title || 'Persist follow-up evidence',
        description: options.description || 'The review found a deferred workflow issue that needs a backlog task.',
        evidence_locations: options.evidenceLocations || ['src/gates/review/example.ts:10', 'tests/node/gates/review/example.test.ts:20'],
        coverage_obligation_ids: ['C-001']
    });
    if (options.secondDeferredFinding) findingsBySeverity[followUpSeverity].push({
        ...findingsBySeverity[followUpSeverity][0], id: 'F-002', title: 'Second deferred test finding'
    });
    if (options.includeFixNowFinding) {
        findingsBySeverity.high.push({
            id: 'F-002',
            severity: 'high',
            title: 'Fix blocking evidence first',
            description: 'The review also found a blocking issue that must be fixed in the current task.',
            evidence_locations: ['src/gates/review/blocking-example.ts:30'],
            coverage_obligation_ids: ['C-002']
        });
    }
    if (options.includeReuseScopeBindings) {
        writeJson(reviewArtifactPath, {
            schema_version: 2,
            task_id: taskId,
            review_type: reviewType,
            review_context_sha256: reviewContextSha256,
            tree_state_sha256: reviewTreeStateSha256,
            findings: findingsBySeverity,
            residual_risks: [],
            validation_notes: [],
            coverage_ledger: { coverage_contract_sha256: coverageContract?.contract_sha256, entries: [] }
        });
    }
    const validationResult = {
        status: options.validationStatus || 'accepted',
        accepted: true,
        detected: true,
        violations: [],
        coverage_status: null,
        normalized_inventory: {
            finding_count: Object.values(findingsBySeverity).reduce((count, findings) => count + findings.length, 0),
            residual_risk_count: 0,
            findings_by_severity: findingsBySeverity,
            residual_risks: []
        },
        evidence_diagnostics: {
            validation_note_evidence_locations: [],
            coverage_evidence_locations: [],
            finding_evidence_locations: options.emptyFindings ? []
                : options.evidenceLocations || ['src/gates/review/example.ts:10', 'tests/node/gates/review/example.test.ts:20'],
            residual_risk_evidence_locations: [],
            total_evidence_locations: options.emptyFindings ? 0 : options.evidenceLocations?.length ?? 2
        },
        bindings: {
            input: {
                review_output_sha256: '1'.repeat(64)
            },
            output: {
                review_artifact_path: normalizeForArtifact(reviewArtifactPath),
                review_artifact_sha256: fileSha256(reviewArtifactPath)
            },
            context: {
                review_context_path: reviewContextSha256 ? normalizeForArtifact(reviewContextPath) : null,
                review_context_sha256: reviewContextSha256
            },
            scope: {
                preflight_path: preflightSha256 ? normalizeForArtifact(preflightPath) : null,
                preflight_sha256: preflightSha256,
                scope_sha256: null,
                review_scope_sha256: options.includeReuseScopeBindings ? textSha256('') : null,
                code_scope_sha256: options.includeReuseScopeBindings ? textSha256('') : null
            },
            tree: {
                review_tree_state_sha256: reviewContextSha256 ? reviewTreeStateSha256 : null
            },
            coverage_contract_sha256: coverageContract?.contract_sha256 || null,
            execution: reviewExecutionEvidence
        }
    };
    const validationArtifact = {
        schema_version: 1,
        artifact_type: 'review_findings_validation',
        task_id: taskId,
        review_type: reviewType,
        validation_result: validationResult,
        validation_result_sha256: sha256JsonPayload(validationResult)
    };
    writeJson(validationArtifactPath, validationArtifact);
    const validationArtifactSha256 = fileSha256(validationArtifactPath);
    const validationSnapshotPath = getReviewFindingsValidationArtifactSnapshotPath(
        validationArtifactPath,
        validationArtifactSha256
    );
    fs.copyFileSync(validationArtifactPath, validationSnapshotPath);

    const dispositionResult = {
        schema_version: 1,
        policy_id: 'custom',
        policy_source: 'preflight_profile_policy_snapshot',
        policy_diagnostics: [],
        findings: {
            critical: { action: followUpSeverity === 'critical' ? 'create_follow_up' : 'fix_now', ids: followUpSeverity === 'critical' ? ['F-001'] : [], count: followUpSeverity === 'critical' ? 1 : 0 },
            high: { action: followUpSeverity === 'high' ? 'create_follow_up' : 'fix_now', ids: [...(followUpSeverity === 'high' ? ['F-001'] : []), ...(options.includeFixNowFinding ? ['F-002'] : [])], count: (followUpSeverity === 'high' ? 1 : 0) + (options.includeFixNowFinding ? 1 : 0) },
            medium: { action: 'create_follow_up', ids: followUpSeverity === 'medium' ? ['F-001'] : [], count: followUpSeverity === 'medium' ? 1 : 0 },
            low: { action: followUpSeverity === 'low' ? 'create_follow_up' : 'ignore', ids: followUpSeverity === 'low' ? ['F-001'] : [], count: followUpSeverity === 'low' ? 1 : 0 }
        },
        residual_risks: { action: 'ignore', ids: [], count: 0 },
        counts_by_action: {
            fix_now: options.includeFixNowFinding ? 1 : 0,
            create_follow_up: 1,
            ignore: 0
        },
        blocking_count: options.includeFixNowFinding ? 1 : 0,
        blocking_ids: options.includeFixNowFinding ? ['F-002'] : [],
        non_blocking_count: 1,
        total_count: options.includeFixNowFinding ? 2 : 1,
        verdict: options.includeFixNowFinding
            ? 'fail_for_fix_now'
            : 'pass_with_follow_up_or_ignored_findings'
    };
    const reviewFindingPolicy = {
        schema_version: 1,
        policy_id: 'custom',
        findings: {
            critical: followUpSeverity === 'critical' ? 'create_follow_up' : 'fix_now',
            high: followUpSeverity === 'high' ? 'create_follow_up' : 'fix_now',
            medium: 'create_follow_up',
            low: followUpSeverity === 'low' ? 'create_follow_up' : 'ignore'
        },
        residual_risk: 'ignore'
    };
    const preflight = fs.existsSync(preflightPath) ? readJson(preflightPath) : null;
    const profilePolicySnapshot = preflight?.profile_policy_snapshot as Record<string, unknown> | undefined;
    const closurePolicy = profilePolicySnapshot?.review_follow_up_task_closure_policy as
        | Record<string, unknown>
        | undefined;
    if (closurePolicy) {
        Object.assign(dispositionResult, {
            base_review_finding_policy: reviewFindingPolicy,
            review_follow_up_task_closure_policy: closurePolicy,
            review_follow_up_task_closure_policy_source: 'preflight_profile_policy_snapshot'
        });
    }
    const dispositionArtifact = options.emptyFindings || options.secondDeferredFinding ? buildReviewFindingsDispositionArtifact({
        taskId, reviewType, validationArtifact: validationArtifact as unknown as ReviewFindingsValidationArtifact,
        validationArtifactPath, validationArtifactSha256,
        policyResolution: resolveLockedReviewFindingPolicyFromReceiptDispositionEvidence({
            review_findings_disposition: dispositionResult
        })
    }) : {
        schema_version: 1,
        artifact_type: 'review_findings_disposition',
        task_id: taskId,
        review_type: reviewType,
        derivation_source: 'garda_locked_policy_evaluation',
        source_validation: {
            artifact_path: normalizeForArtifact(validationArtifactPath),
            artifact_sha256: options.dispositionSourceValidationSha256 || validationArtifactSha256,
            validation_result_sha256: validationArtifact.validation_result_sha256,
            status: 'accepted',
            accepted: true
        },
        policy: {
            policy_id: 'custom',
            policy_source: 'preflight_profile_policy_snapshot',
            policy_diagnostics: [],
            review_finding_policy: reviewFindingPolicy,
            ...(closurePolicy
                ? {
                    base_review_finding_policy: reviewFindingPolicy,
                    review_follow_up_task_closure_policy: closurePolicy,
                    review_follow_up_task_closure_policy_source: 'preflight_profile_policy_snapshot'
                }
                : {})
        },
        disposition_result: dispositionResult,
        disposition_result_sha256: sha256JsonPayload(dispositionResult),
        items: [
            {
                id: 'F-001',
                kind: 'finding',
                severity: followUpSeverity,
                action: 'create_follow_up',
                source_rule: `review_finding_policy.findings.${followUpSeverity}`,
                policy_source: 'preflight_profile_policy_snapshot',
                blocking: false,
                materialization_status: 'pending_follow_up_materialization',
                audit_status: 'retained_in_disposition_artifact'
            },
            ...(options.includeFixNowFinding
                ? [{
                    id: 'F-002',
                    kind: 'finding',
                    severity: 'high',
                    action: 'fix_now',
                    source_rule: 'review_finding_policy.findings.high',
                    policy_source: 'preflight_profile_policy_snapshot',
                    blocking: true,
                    materialization_status: 'requires_fix_now',
                    audit_status: 'retained_in_disposition_artifact'
                }]
                : [])
        ],
        summary: {
            item_count: options.includeFixNowFinding ? 2 : 1,
            fix_now_count: options.includeFixNowFinding ? 1 : 0,
            follow_up_pending_count: 1,
            ignored_count: 0,
            blocking_count: options.includeFixNowFinding ? 1 : 0,
            non_blocking_count: 1
        }
    };
    writeJson(dispositionArtifactPath, dispositionArtifact);
    const dispositionArtifactSha256 = fileSha256(dispositionArtifactPath);
    const dispositionSnapshotPath = getReviewFindingsDispositionArtifactSnapshotPath(
        dispositionArtifactPath,
        dispositionArtifactSha256
    );
    fs.copyFileSync(dispositionArtifactPath, dispositionSnapshotPath);

    const receipt = {
        schema_version: 2,
        task_id: taskId,
        review_type: reviewType,
        preflight_sha256: preflightSha256,
        review_context_sha256: reviewContextSha256,
        ...(options.includeReuseScopeBindings ? {
            review_scope_sha256: textSha256(''),
            code_scope_sha256: textSha256(''),
            review_context_reuse_sha256: textSha256(`${taskId}:${reviewType}:unchanged-contract`)
        } : {}),
        ...reviewExecutionEvidence,
        review_findings_validation: {
            artifact_path: normalizeForArtifact(validationArtifactPath),
            artifact_sha256: validationArtifactSha256,
            snapshot_path: normalizeForArtifact(validationSnapshotPath),
            snapshot_sha256: validationArtifactSha256,
            status: 'accepted',
            accepted: true,
            validation_result_sha256: validationArtifact.validation_result_sha256,
            violation_count: 0
        },
        review_findings_disposition_artifact: {
            artifact_path: normalizeForArtifact(dispositionArtifactPath),
            artifact_sha256: dispositionArtifactSha256,
            snapshot_path: normalizeForArtifact(dispositionSnapshotPath),
            snapshot_sha256: dispositionArtifactSha256,
            disposition_result_sha256: dispositionArtifact.disposition_result_sha256,
            policy_id: 'custom',
            policy_source: 'preflight_profile_policy_snapshot',
            item_count: dispositionArtifact.summary.item_count,
            fix_now_count: dispositionArtifact.summary.fix_now_count,
            follow_up_pending_count: dispositionArtifact.summary.follow_up_pending_count,
            ignored_count: dispositionArtifact.summary.ignored_count,
            blocking_count: dispositionArtifact.summary.blocking_count
        },
        review_findings_disposition: dispositionArtifact.disposition_result,
        review_output_contract: {
            schema_version: 1,
            format: 'findings_json',
            validation_artifact_sha256: validationArtifactSha256,
            validation_result_sha256: validationArtifact.validation_result_sha256,
            disposition_artifact_sha256: dispositionArtifactSha256,
            disposition_result_sha256: dispositionArtifact.disposition_result_sha256,
            review_artifact_sha256: fileSha256(reviewArtifactPath),
            ...reviewExecutionEvidence
        }
    };
    writeJson(receiptPath, receipt);

    const groupedPolicy = isGroupedFollowUpPolicy(preflightPath);
    const includeAuthenticatedSnapshot = Boolean(
        reviewContextSha256
        && (groupedPolicy ? options.includeGroupedAttestation !== false : options.includeGroupedAttestation === true)
    );
    if (includeAuthenticatedSnapshot) {
        const reviewerIdentity = `agent:${reviewType}-reviewer`;
        seedCompletedReviewerLaunchAndInvocation(repoRoot, taskId, reviewType, reviewerIdentity, {
            reviewContextPath
        });
        const taskEventsPath = path.join(
            repoRoot,
            'garda-agent-orchestrator',
            'runtime',
            'task-events',
            `${taskId}.jsonl`
        );
        const invocationEvent = fs.readFileSync(taskEventsPath, 'utf8')
            .split(/\r?\n/u)
            .filter(Boolean)
            .map((line) => JSON.parse(line) as Record<string, unknown>)
            .reverse()
            .find((event) => event.event_type === 'REVIEWER_INVOCATION_ATTESTED');
        assert.ok(invocationEvent);
        const invocationIntegrity = invocationEvent.integrity as Record<string, unknown>;
        const invocationDetails = invocationEvent.details as Record<string, unknown>;
        const reviewContext = readJson(reviewContextPath);
        const treeState = reviewContext.tree_state as Record<string, unknown>;
        Object.assign(receipt, {
            review_artifact_sha256: fileSha256(reviewArtifactPath),
            reviewer_execution_mode: 'delegated_subagent',
            reviewer_identity: reviewerIdentity,
            review_tree_state_sha256: treeState.tree_state_sha256,
            trust_level: 'INDEPENDENT_AUDITED',
            reviewer_provenance: {
                schema_version: 1,
                attestation_type: 'reviewer_invocation_attestation',
                controller_event_type: 'REVIEWER_INVOCATION_ATTESTED',
                task_sequence: invocationIntegrity.task_sequence,
                prev_event_sha256: invocationIntegrity.prev_event_sha256,
                event_sha256: invocationIntegrity.event_sha256,
                task_id: taskId,
                review_type: reviewType,
                reviewer_execution_mode: 'delegated_subagent',
                reviewer_identity: reviewerIdentity,
                review_context_sha256: fileSha256(reviewContextPath),
                review_tree_state_sha256: treeState.tree_state_sha256,
                routing_event_sha256: invocationDetails.routing_event_sha256
            }
        });
        writeJson(receiptPath, receipt);
    }

    const receiptSha256 = fileSha256(receiptPath);
    if (includeAuthenticatedSnapshot) {
        const receiptRecord = receipt as Record<string, unknown>;
        const receiptSnapshotPath = receiptPath.replace(/\.json$/u, `-${receiptSha256}.json`);
        fs.copyFileSync(receiptPath, receiptSnapshotPath);
        const reviewArtifactSha256 = fileSha256(reviewArtifactPath);
        const reviewArtifactSnapshotPath = reviewArtifactPath.replace(
            /\.md$/u,
            `-artifact-${reviewArtifactSha256}.md`
        );
        fs.copyFileSync(reviewArtifactPath, reviewArtifactSnapshotPath);
        appendEvent(repoRoot, taskId, 'REVIEW_RECORDED', 'PASS', {
            task_id: taskId,
            review_type: reviewType,
            review_context_sha256: receiptRecord.review_context_sha256,
            review_tree_state_sha256: receiptRecord.review_tree_state_sha256,
            review_artifact_sha256: reviewArtifactSha256,
            reviewer_execution_mode: receiptRecord.reviewer_execution_mode,
            reviewer_identity: receiptRecord.reviewer_identity,
            reviewer_provenance: receiptRecord.reviewer_provenance,
            receipt_path: normalizeForArtifact(receiptPath),
            receipt_sha256: receiptSha256,
            receipt_snapshot_path: normalizeForArtifact(receiptSnapshotPath),
            receipt_snapshot_sha256: receiptSha256,
            review_artifact_path: normalizeForArtifact(reviewArtifactPath),
            review_artifact_snapshot_path: normalizeForArtifact(reviewArtifactSnapshotPath),
            review_artifact_snapshot_sha256: reviewArtifactSha256,
            review_context_path: normalizeForArtifact(reviewContextPath)
        });
    }

    if (includeAuthenticatedSnapshot) appendEvent(repoRoot, taskId, 'COMPLETION_GATE_PASSED');
    return {
        reviewArtifactPath,
        validationArtifactPath,
        dispositionArtifactPath,
        receiptPath,
        validationArtifactSha256,
        validationResultSha256: validationArtifact.validation_result_sha256,
        dispositionArtifactSha256,
        dispositionResultSha256: dispositionArtifact.disposition_result_sha256,
        receiptSha256
    };
}

function isGroupedFollowUpPolicy(preflightPath: string): boolean {
    if (!fs.existsSync(preflightPath)) {
        return false;
    }
    const preflight = readJson(preflightPath);
    const snapshot = preflight.profile_policy_snapshot as Record<string, unknown> | undefined;
    const policy = snapshot?.review_follow_up_policy as Record<string, unknown> | undefined;
    return policy?.materialization_mode === 'grouped_by_parent';
}

function taskRows(repoRoot: string) {
    return parseCanonicalActiveTaskQueue(fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8')).rows;
}

function rowFor(repoRoot: string, taskId: string) {
    return taskRows(repoRoot).find((row) => row.taskId === taskId) || null;
}

function seedGroupedPreflight(
    repoRoot: string,
    compileTimestamp = '2026-07-17T12:30:00.000Z',
    artifactTimestamp = compileTimestamp
): void {
    seedGroupedPreflightForTask(repoRoot, TASK_ID, {
        parent_profile: 'strict',
        profile: 'balanced',
        source: 'one_level_lighter',
        configured_mode: 'one_level_lighter',
        diagnostics: ["Follow-up task profile lowered from 'strict' to 'balanced'."]
    }, compileTimestamp, artifactTimestamp);
}

function seedAuthenticatedPerFindingPreflight(repoRoot: string): void {
    seedGroupedPreflight(repoRoot);
    const reviewsRoot = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'reviews');
    const preflightPath = path.join(reviewsRoot, `${TASK_ID}-preflight.json`);
    const preflight = readJson(preflightPath);
    const snapshot = preflight.profile_policy_snapshot as Record<string, unknown>;
    const policy = snapshot.review_follow_up_policy as Record<string, unknown>;
    policy.materialization_mode = 'per_finding';
    writeJson(preflightPath, preflight);
    const compileGatePath = path.join(reviewsRoot, `${TASK_ID}-compile-gate.json`);
    const compileGate = readJson(compileGatePath);
    compileGate.preflight_hash_sha256 = fileSha256(preflightPath);
    writeJson(compileGatePath, compileGate);
}

function persistFollowUpReceiptEvent(
    repoRoot: string, artifacts: SeededReviewArtifacts, receipt: Record<string, unknown>
): void {
    writeJson(artifacts.receiptPath, receipt);
    const receiptSha256 = fileSha256(artifacts.receiptPath);
    const receiptSnapshotPath = artifacts.receiptPath.replace(/\.json$/u, `-${receiptSha256}.json`);
    fs.copyFileSync(artifacts.receiptPath, receiptSnapshotPath);
    const reviewArtifactSha256 = fileSha256(artifacts.reviewArtifactPath);
    const reviewArtifactSnapshotPath = artifacts.reviewArtifactPath.replace(/\.md$/u, `-artifact-${reviewArtifactSha256}.md`);
    fs.copyFileSync(artifacts.reviewArtifactPath, reviewArtifactSnapshotPath);
    appendEvent(repoRoot, TASK_ID, 'REVIEW_RECORDED', 'PASS', {
        ...receipt,
        receipt_path: artifacts.receiptPath,
        receipt_sha256: receiptSha256,
        receipt_snapshot_path: receiptSnapshotPath,
        receipt_snapshot_sha256: receiptSha256,
        review_artifact_path: artifacts.reviewArtifactPath,
        review_artifact_sha256: reviewArtifactSha256,
        review_artifact_snapshot_path: reviewArtifactSnapshotPath,
        review_artifact_snapshot_sha256: reviewArtifactSha256,
        review_context_path: path.join(path.dirname(artifacts.receiptPath), `${TASK_ID}-${receipt.review_type}-review-context.json`)
    });
    appendEvent(repoRoot, TASK_ID, 'COMPLETION_GATE_PASSED');
}

function restartGroupedCycleWithAcceptedReuse(
    repoRoot: string, artifactsInput: SeededReviewArtifacts | SeededReviewArtifacts[],
    currentTreeStateSha256?: string,
    currentTimestamp = '2026-07-17T14:30:00.000Z'
): number {
    const sourceArtifacts = Array.isArray(artifactsInput) ? artifactsInput : [artifactsInput];
    const reviewsRoot = path.dirname(sourceArtifacts[0].receiptPath);
    const preflightPath = path.join(reviewsRoot, `${TASK_ID}-preflight.json`);
    const compilePath = path.join(reviewsRoot, `${TASK_ID}-compile-gate.json`);
    const preflight = readJson(preflightPath);
    preflight.timestamp_utc = currentTimestamp;
    writeJson(preflightPath, preflight);
    const preflightSha256 = fileSha256(preflightPath);
    const compileGate = readJson(compilePath);
    compileGate.timestamp_utc = currentTimestamp;
    compileGate.preflight_hash_sha256 = preflightSha256;
    writeJson(compilePath, compileGate);
    const compileIntegrity = appendEvent(repoRoot, TASK_ID, 'COMPILE_GATE_PASSED', 'PASS', {
        preflight_hash_sha256: preflightSha256,
        task_mode: { profile_policy_snapshot_hash: (preflight.profile_policy_snapshot as Record<string, unknown>).snapshot_hash }
    }, currentTimestamp);
    for (const artifacts of sourceArtifacts) {
        acceptGroupedReuseInCurrentCycle(repoRoot, artifacts, compileIntegrity.task_sequence, currentTreeStateSha256);
    }
    appendEvent(repoRoot, TASK_ID, 'COMPLETION_GATE_PASSED');
    return compileIntegrity.task_sequence;
}

function acceptGroupedReuseInCurrentCycle(
    repoRoot: string, artifacts: SeededReviewArtifacts, compileTaskSequence: number,
    currentTreeStateSha256?: string
): void {
    const reviewsRoot = path.dirname(artifacts.receiptPath);
    const preflightSha256 = fileSha256(path.join(reviewsRoot, `${TASK_ID}-preflight.json`));
    const currentTimestamp = readJson(path.join(reviewsRoot, `${TASK_ID}-compile-gate.json`)).timestamp_utc;
    const historicalReceipt = readJson(artifacts.receiptPath);
    const historicalReceiptSha256 = fileSha256(artifacts.receiptPath);
    const reviewType = String(historicalReceipt.review_type);
    const contextPath = path.join(reviewsRoot, `${TASK_ID}-${reviewType}-review-context.json`);
    const reviewContext = readJson(contextPath);
    reviewContext.preflight_sha256 = preflightSha256;
    if (currentTreeStateSha256) {
        (reviewContext.tree_state as Record<string, unknown>).tree_state_sha256 = currentTreeStateSha256;
    }
    reviewContext.full_suite_validation = {
        ...(reviewContext.full_suite_validation as Record<string, unknown>),
        cycle_binding_valid: true,
        matches_current_preflight: true,
        matches_current_compile_gate: true,
        compile_gate_timestamp_utc: currentTimestamp,
        cycle_binding: { preflight_sha256: preflightSha256, compile_gate_timestamp: currentTimestamp }
    };
    writeJson(contextPath, reviewContext);
    const receipt: Record<string, unknown> = {
        ...historicalReceipt,
        review_tree_state_sha256: currentTreeStateSha256 || historicalReceipt.review_tree_state_sha256,
        preflight_sha256: preflightSha256,
        review_context_sha256: fileSha256(contextPath),
        reused_existing_review: true,
        reused_from_receipt_path: artifacts.receiptPath,
        reused_from_receipt_sha256: historicalReceiptSha256,
        reused_from_review_context_sha256: historicalReceipt.review_context_sha256,
        reused_from_review_context_reuse_sha256: historicalReceipt.review_context_reuse_sha256,
        reused_from_review_tree_state_sha256: historicalReceipt.review_tree_state_sha256,
        reused_from_review_scope_sha256: historicalReceipt.review_scope_sha256,
        reused_from_code_scope_sha256: historicalReceipt.code_scope_sha256,
        reused_from_review_execution_mode: historicalReceipt.review_execution_mode,
        reused_from_review_execution_contract_sha256: historicalReceipt.review_execution_contract_sha256,
        reused_from_review_execution_full_scope_sha256: historicalReceipt.review_execution_full_scope_sha256,
        reused_from_review_execution_complete_scope_lineage_sha256:
            historicalReceipt.review_execution_complete_scope_lineage_sha256,
        reused_from_review_execution_finding_reconciliation_sha256:
            historicalReceipt.review_execution_finding_reconciliation_sha256
    };
    persistFollowUpReceiptEvent(repoRoot, artifacts, receipt);
    const receiptSha256 = fileSha256(artifacts.receiptPath);
    const reviewArtifactSha256 = fileSha256(artifacts.reviewArtifactPath);
    const eventsRoot = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'task-events');
    const provenance = receipt.reviewer_provenance as Record<string, unknown>;
    const strictReuse = validateStrictReusedReviewEvidence({
        repoRoot, taskId: TASK_ID, reviewType,
        events: readTaskTimelineEventWindow(eventsRoot, TASK_ID).events,
        receiptPath: artifacts.receiptPath, receiptSha256,
        reviewContextSha256: String(receipt.review_context_sha256),
        reviewContextReuseSha256: String(receipt.review_context_reuse_sha256),
        reviewTreeStateSha256: String(receipt.review_tree_state_sha256),
        reviewScopeSha256: String(receipt.review_scope_sha256),
        codeScopeSha256: String(receipt.code_scope_sha256), reviewArtifactSha256,
        reusedFromReceiptPath: artifacts.receiptPath,
        reusedFromReceiptSha256: historicalReceiptSha256,
        reusedFromReviewContextSha256: String(receipt.reused_from_review_context_sha256),
        reusedFromReviewContextReuseSha256: String(receipt.reused_from_review_context_reuse_sha256),
        reusedFromReviewTreeStateSha256: String(receipt.reused_from_review_tree_state_sha256),
        reusedFromReviewScopeSha256: String(receipt.reused_from_review_scope_sha256),
        reusedFromCodeScopeSha256: String(receipt.reused_from_code_scope_sha256),
        reviewerExecutionMode: String(receipt.reviewer_execution_mode),
        reviewerIdentity: String(receipt.reviewer_identity), reviewerProvenance: provenance,
        latestCompileTaskSequence: compileTaskSequence
    });
    assert.equal(strictReuse.valid, true, strictReuse.reason || undefined);
}

function seedPendingGroupedFollowUpForReuse(
    repoRoot: string, reviewType = REVIEW_TYPE, additionalFreshLanes: string[] = []
): SeededReviewArtifacts {
    seedGroupedPreflight(repoRoot);
    const reviewsRoot = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'reviews');
    const preflightPath = path.join(reviewsRoot, `${TASK_ID}-preflight.json`);
    const preflight = readJson(preflightPath);
    const emptyScopeSha256 = textSha256('');
    preflight.metrics = { domain_scope_fingerprints: { legacy: {
        review_scope_sha256: emptyScopeSha256, code_scope_sha256: emptyScopeSha256
    } } };
    (preflight.profile_policy_snapshot as Record<string, unknown>).review_finding_policy = {
        schema_version: 1, policy_id: 'custom',
        findings: { critical: 'fix_now', high: 'fix_now', medium: 'create_follow_up', low: 'ignore' },
        residual_risk: 'ignore'
    };
    writeJson(preflightPath, preflight);
    const compilePath = path.join(reviewsRoot, `${TASK_ID}-compile-gate.json`);
    const compileGate = readJson(compilePath);
    compileGate.preflight_hash_sha256 = fileSha256(preflightPath);
    writeJson(compilePath, compileGate);
    const artifacts = seedReviewArtifacts(repoRoot, { reviewType, includeReuseScopeBindings: true });
    const receipt = readJson(artifacts.receiptPath);
    persistFollowUpReceiptEvent(repoRoot, artifacts, receipt);
    for (const lane of additionalFreshLanes) {
        const pending = seedReviewArtifacts(repoRoot, { reviewType: lane, includeReuseScopeBindings: true });
        persistFollowUpReceiptEvent(repoRoot, pending, readJson(pending.receiptPath));
    }
    const materialized = materializeReviewFindingsFollowUpTasks({
        repoRoot, taskId: TASK_ID, reviewType,
        dispositionArtifactPath: artifacts.dispositionArtifactPath
    });
    assert.equal(materialized.status, 'MATERIALIZED', materialized.output_lines.join('\n'));
    const child = rowFor(repoRoot, `${TASK_ID}-F1`);
    assert.ok(child);
    const scope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, child);
    assert.equal(scope.status, additionalFreshLanes.length > 0 ? 'invalid' : 'valid', scope.diagnostics.join('\n'));
    return artifacts;
}

function readGroupedFollowUpState(repoRoot: string, reviewType = REVIEW_TYPE) {
    const reviewsRoot = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'reviews');
    const preflightPath = path.join(reviewsRoot, `${TASK_ID}-preflight.json`);
    return readReviewArtifactState(
        reviewsRoot, TASK_ID, reviewType, preflightPath, fileSha256(preflightPath), readJson(preflightPath), repoRoot
    );
}

function seedGroupedPreflightForTask(
    repoRoot: string,
    taskId: string,
    assignment: {
        parent_profile: string;
        profile: string;
        source: 'one_level_lighter' | 'inherit_parent' | 'fixed_profile' | 'safe_inherit_parent';
        configured_mode: 'one_level_lighter' | 'inherit_parent' | 'fixed_profile';
        diagnostics: string[];
    },
    compileTimestamp = '2026-07-17T12:30:00.000Z',
    artifactTimestamp = compileTimestamp
): void {
    const reviewsRoot = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'reviews');
    const preflightPath = path.join(reviewsRoot, `${taskId}-preflight.json`);
    writeJson(
        preflightPath,
        {
            task_id: taskId,
            profile_policy_snapshot: {
                schema_version: 1,
                lock_timestamp_utc: '2026-07-17T12:00:00.000Z',
                snapshot_hash: 'a'.repeat(64),
                review_follow_up_policy: {
                    schema_version: 1,
                    materialization_mode: 'grouped_by_parent',
                    task_profile: {
                        mode: assignment.configured_mode,
                        fixed_profile: assignment.configured_mode === 'fixed_profile' ? assignment.profile : null
                    }
                },
                review_follow_up_task_profile_assignment: {
                    ...assignment
                }
            }
        }
    );
    writeJson(path.join(reviewsRoot, `${taskId}-compile-gate.json`), {
        task_id: taskId,
        status: 'PASSED',
        timestamp_utc: artifactTimestamp,
        preflight_path: normalizeForArtifact(preflightPath),
        preflight_hash_sha256: fileSha256(preflightPath)
    });
    fs.mkdirSync(
        path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'task-events'),
        { recursive: true }
    );
    appendEvent(repoRoot, taskId, 'COMPILE_GATE_PASSED', 'PASS', {}, compileTimestamp);
}

function closurePolicySnapshot(
    skipLowFindings: boolean,
    forbidChildTasks: boolean,
    provenance: 'per_finding' | 'grouped_by_parent',
    sourceNotes: string
): Record<string, unknown> {
    return {
        schema_version: 1,
        eligible: true,
        configured: true,
        valid: true,
        provenance,
        source_notes_sha256: textSha256(sourceNotes),
        skip_low_findings: skipLowFindings,
        forbid_child_tasks: forbidChildTasks,
        diagnostics: [`Frozen from explicit ${provenance} task metadata.`]
    };
}

function seedPerFindingClosurePreflight(
    repoRoot: string,
    taskId: string,
    skipLowFindings: boolean,
    forbidChildTasks: boolean
): void {
    const reviewsRoot = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'reviews');
    writeJson(path.join(reviewsRoot, `${taskId}-preflight.json`), {
        task_id: taskId,
        profile_policy_snapshot: {
            schema_version: 1,
            snapshot_hash: 'a'.repeat(64),
            review_follow_up_policy: {
                schema_version: 1,
                materialization_mode: 'per_finding'
            },
            review_follow_up_task_profile_assignment: {
                parent_profile: 'fast',
                profile: 'fast',
                source: 'safe_inherit_parent',
                configured_mode: 'inherit_parent',
                diagnostics: []
            },
            review_follow_up_task_closure_policy: closurePolicySnapshot(
                skipLowFindings,
                forbidChildTasks,
                'per_finding',
                rowFor(repoRoot, taskId)?.notes || ''
            )
        }
    });
}

function addGroupedClosurePolicy(
    repoRoot: string,
    taskId: string,
    skipLowFindings: boolean,
    forbidChildTasks: boolean
): void {
    const reviewsRoot = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'reviews');
    const preflightPath = path.join(reviewsRoot, `${taskId}-preflight.json`);
    const preflight = readJson(preflightPath);
    const snapshot = preflight.profile_policy_snapshot as Record<string, unknown>;
    snapshot.review_follow_up_task_closure_policy = closurePolicySnapshot(
        skipLowFindings,
        forbidChildTasks,
        'grouped_by_parent',
        rowFor(repoRoot, taskId)?.notes || ''
    );
    writeJson(preflightPath, preflight);
    const compileGatePath = path.join(reviewsRoot, `${taskId}-compile-gate.json`);
    const compileGate = readJson(compileGatePath);
    compileGate.preflight_hash_sha256 = fileSha256(preflightPath);
    writeJson(compileGatePath, compileGate);
}

describe('review findings follow-up task materialization', () => {
    it('rejects an F10 alias when recovering the exact F1 parent link', () => {
        const repoRoot = makeRepo();
        seedGroupedPreflight(repoRoot);
        const artifacts = seedReviewArtifacts(repoRoot);
        const options = {
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        };
        const first = materializeReviewFindingsFollowUpTasks(options);
        assert.equal(first.status, 'MATERIALIZED', first.output_lines.join('\n'));
        assert.deepEqual(first.created_task_ids, [`${TASK_ID}-F1`]);
        const artifactPath = getReviewFindingsFollowUpTasksArtifactPath(artifacts.dispositionArtifactPath);
        assert.equal(first.artifact_path, normalizeForArtifact(artifactPath));
        const taskPath = path.join(repoRoot, 'TASK.md');
        fs.writeFileSync(taskPath, fs.readFileSync(taskPath, 'utf8').replace(
            `Review follow-up tasks materialized: \`${TASK_ID}-F1\`;`,
            `Review follow-up tasks materialized: \`${TASK_ID}-F10\`;`
        ), 'utf8');
        const sourceHashes = [artifacts.validationArtifactPath, artifacts.dispositionArtifactPath, artifacts.receiptPath]
            .map(fileSha256);

        const recovered = materializeReviewFindingsFollowUpTasks(options);

        assert.equal(recovered.status, 'ALREADY_MATERIALIZED', recovered.output_lines.join('\n'));
        assert.deepEqual(recovered.created_task_ids, []);
        assert.deepEqual(recovered.reused_task_ids, [`${TASK_ID}-F1`]);
        assert.ok(rowFor(repoRoot, TASK_ID)?.notes.includes(`\`${TASK_ID}-F1\``));
        assert.ok(rowFor(repoRoot, TASK_ID)?.notes.includes(`\`${TASK_ID}-F10\``));
        assert.deepEqual([artifacts.validationArtifactPath, artifacts.dispositionArtifactPath, artifacts.receiptPath]
            .map(fileSha256), sourceHashes);
        const scope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, rowFor(repoRoot, `${TASK_ID}-F1`)!);
        assert.equal(scope.status, 'valid', scope.diagnostics.join('\n'));
        const recoveredTaskBytes = fs.readFileSync(taskPath, 'utf8');
        const repeated = materializeReviewFindingsFollowUpTasks(options);
        assert.equal(repeated.status, 'ALREADY_MATERIALIZED', repeated.output_lines.join('\n'));
        assert.equal(fs.readFileSync(taskPath, 'utf8'), recoveredTaskBytes);
    });

    it('excludes unrelated F-prefix and nested infrastructure rows from follow-up insertion', () => {
        const taskId = 'T-9';
        const repoRoot = makeRepo(taskId);
        seedGroupedPreflightForTask(repoRoot, taskId, {
            parent_profile: 'strict', profile: 'balanced', source: 'one_level_lighter',
            configured_mode: 'one_level_lighter', diagnostics: []
        });
        const artifacts = seedReviewArtifacts(repoRoot, { taskId });
        const taskPath = path.join(repoRoot, 'TASK.md');
        const foreignIds = ['T-9-Future', 'T-9-1', 'T-9-F1-I1', 'T-90-F1'];
        const foreignRows = foreignIds.map(id =>
            `| ${id} | TODO | P2 | infrastructure | Independent work | Codex | 2026-07-13 | balanced | Preserve this row. |`
        );
        fs.appendFileSync(taskPath, `${foreignRows.join('\n')}\n`, 'utf8');

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId, reviewType: REVIEW_TYPE, dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'MATERIALIZED', result.output_lines.join('\n'));
        assert.deepEqual(result.created_task_ids, ['T-9-F1']);
        assert.deepEqual(taskRows(repoRoot).map(row => row.taskId), [taskId, 'T-9-F1', ...foreignIds]);
        assert.deepEqual(foreignIds.map(id => rowFor(repoRoot, id)?.notes), foreignIds.map(() => 'Preserve this row.'));
        assert.ok(rowFor(repoRoot, taskId)?.notes.includes('`T-9-F1`'));
        assert.equal(rowFor(repoRoot, 'T-90-F1')?.notes, 'Preserve this row.');
    });

    afterEach(() => {
        for (const tempRoot of tempRoots.splice(0)) {
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });

    it('rebinds a pending grouped follow-up after authenticated unchanged parent-cycle reuse', () => {
        const repoRoot = makeRepo();
        const artifacts = seedPendingGroupedFollowUpForReuse(repoRoot);
        const originalValidation = fs.readFileSync(artifacts.validationArtifactPath);
        const originalDisposition = fs.readFileSync(artifacts.dispositionArtifactPath);
        const originalChild = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(originalChild);
        assert.equal(readGroupedFollowUpState(repoRoot).reviewFindingsFollowUpSatisfied, true,
            JSON.stringify(readGroupedFollowUpState(repoRoot)));
        restartGroupedCycleWithAcceptedReuse(repoRoot, artifacts);
        assert.equal(readGroupedFollowUpState(repoRoot).reviewFindingsFollowUpSatisfied, false);
        const restored = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(restored.status, 'ALREADY_MATERIALIZED', restored.output_lines.join('\n'));
        assert.deepEqual(restored.reused_task_ids, [`${TASK_ID}-F1`]);
        assert.deepEqual(restored.created_task_ids, []);
        const child = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(child);
        assert.notEqual(child.notes, originalChild.notes);
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
        const scope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, child);
        assert.equal(scope.status, 'valid', scope.diagnostics.join('\n'));
        assert.deepEqual(scope.files, ['src/gates/review/example.ts', 'tests/node/gates/review/example.test.ts']);
        assert.deepEqual(fs.readFileSync(artifacts.validationArtifactPath), originalValidation);
        assert.deepEqual(fs.readFileSync(artifacts.dispositionArtifactPath), originalDisposition);
        assert.equal(readGroupedFollowUpState(repoRoot).reviewFindingsFollowUpSatisfied, true);
        const repeat = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(repeat.status, 'ALREADY_MATERIALIZED', repeat.output_lines.join('\n'));
        assert.deepEqual(repeat.reused_task_ids, [`${TASK_ID}-F1`]);
    });

    it('rebinds grouped authenticated reuse after the current tree changes', () => {
        const repoRoot = makeRepo();
        const artifacts = seedPendingGroupedFollowUpForReuse(repoRoot);
        const sourceReceipt = readJson(artifacts.receiptPath);
        const originalValidation = fs.readFileSync(artifacts.validationArtifactPath);
        const originalDisposition = fs.readFileSync(artifacts.dispositionArtifactPath);
        const eventsRoot = path.join(repoRoot, 'garda-agent-orchestrator/runtime/task-events');
        const invocationEvents = readTaskTimelineEventWindow(eventsRoot, TASK_ID).events
            .filter((event) => event.event_type === 'REVIEWER_INVOCATION_ATTESTED');
        const currentTree = textSha256('current cycle with unchanged reviewed source domain');
        assert.notEqual(currentTree, sourceReceipt.review_tree_state_sha256);
        restartGroupedCycleWithAcceptedReuse(repoRoot, artifacts, currentTree);
        const receipt = readJson(artifacts.receiptPath);
        assert.equal(receipt.review_tree_state_sha256, currentTree);
        assert.equal(receipt.reused_from_review_tree_state_sha256, sourceReceipt.review_tree_state_sha256);
        const restored = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(restored.status, 'ALREADY_MATERIALIZED', restored.output_lines.join('\n'));
        assert.deepEqual(restored.reused_task_ids, [`${TASK_ID}-F1`]);
        assert.deepEqual(restored.created_task_ids, []);
        const scope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, rowFor(repoRoot, `${TASK_ID}-F1`));
        assert.equal(scope.status, 'valid', scope.diagnostics.join('\n'));
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
        assert.deepEqual(fs.readFileSync(artifacts.validationArtifactPath), originalValidation);
        assert.deepEqual(fs.readFileSync(artifacts.dispositionArtifactPath), originalDisposition);
        assert.deepEqual(readTaskTimelineEventWindow(eventsRoot, TASK_ID).events
            .filter((event) => event.event_type === 'REVIEWER_INVOCATION_ATTESTED'), invocationEvents);
    });

    it('routes a changed-tree test follow-up with authenticated empty code, api and security lanes', () => {
        const repoRoot = makeRepo();
        const testArtifacts = seedPendingGroupedFollowUpForReuse(repoRoot, 'test');
        const emptyLanes = ['code', 'api', 'security'].map((reviewType) => {
            const artifacts = seedReviewArtifacts(repoRoot, { reviewType, includeReuseScopeBindings: true, emptyFindings: true });
            persistFollowUpReceiptEvent(repoRoot, artifacts, readJson(artifacts.receiptPath));
            assert.equal(materializeReviewFindingsFollowUpTasks({
                repoRoot, taskId: TASK_ID, reviewType, dispositionArtifactPath: artifacts.dispositionArtifactPath
            }).status, 'NOT_REQUIRED');
            return artifacts;
        });
        restartGroupedCycleWithAcceptedReuse(repoRoot, [testArtifacts, ...emptyLanes], textSha256('new grouped test-only cycle'));
        const restored = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: 'test', dispositionArtifactPath: testArtifacts.dispositionArtifactPath
        });
        assert.equal(restored.status, 'ALREADY_MATERIALIZED', restored.output_lines.join('\n'));
        assert.deepEqual(restored.created_task_ids, []);
        assert.deepEqual(restored.reused_task_ids, [`${TASK_ID}-F1`]);
        const scope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, rowFor(repoRoot, `${TASK_ID}-F1`));
        assert.equal(scope.status, 'valid', scope.diagnostics.join('\n'));
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
        for (const artifacts of emptyLanes) {
            assert.equal((readJson(artifacts.dispositionArtifactPath).summary as Record<string, unknown>).item_count, 0);
        }
    });

    for (const corruption of ['missing-source-tree', 'source-tree', 'identity', 'sequence', 'fresh-tree'] as const) {
    it(`rejects ${corruption} evidence without mutating a grouped child`, () => {
        const repoRoot = makeRepo();
        const artifacts = seedPendingGroupedFollowUpForReuse(repoRoot);
        if (corruption !== 'fresh-tree') {
            restartGroupedCycleWithAcceptedReuse(repoRoot, artifacts, textSha256('changed current tree for negative reuse'));
        }
        const receipt = readJson(artifacts.receiptPath);
        if (corruption === 'missing-source-tree') delete receipt.reused_from_review_tree_state_sha256;
        else if (corruption === 'source-tree') receipt.reused_from_review_tree_state_sha256 = 'f'.repeat(64);
        else if (corruption === 'identity') receipt.reviewer_identity = 'agent:another-reviewer';
        else if (corruption === 'sequence') (receipt.reviewer_provenance as Record<string, unknown>).task_sequence = 99999;
        else receipt.review_tree_state_sha256 = textSha256('fresh receipt with an unattested tree');
        persistFollowUpReceiptEvent(repoRoot, artifacts, receipt);
        const taskPath = path.join(repoRoot, 'TASK.md');
        const queue = fs.readFileSync(taskPath);
        const artifactPath = getReviewFindingsFollowUpTasksArtifactPath(artifacts.dispositionArtifactPath);
        const canonicalBytes = fs.readFileSync(artifactPath);
        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE, dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(result.status, 'BLOCKED', result.output_lines.join('\n'));
        assert.deepEqual(fs.readFileSync(taskPath), queue);
        assert.deepEqual(fs.readFileSync(artifactPath), canonicalBytes);
        assert.equal(resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, rowFor(repoRoot, `${TASK_ID}-F1`)).status, 'invalid');
    });
    }

    it('does not rebind an active grouped child after authenticated parent-cycle reuse', () => {
        const repoRoot = makeRepo();
        const artifacts = seedPendingGroupedFollowUpForReuse(repoRoot);
        restartGroupedCycleWithAcceptedReuse(repoRoot, artifacts);
        const taskPath = path.join(repoRoot, 'TASK.md');
        const activeQueue = fs.readFileSync(taskPath, 'utf8').replace(
            new RegExp(`(\\| ${TASK_ID}-F1 \\| )[^|]+(\\|)`), '$1IN_PROGRESS $2'
        );
        fs.writeFileSync(taskPath, activeQueue, 'utf8');
        assert.match(rowFor(repoRoot, `${TASK_ID}-F1`)?.status || '', /IN_PROGRESS/u);
        const restored = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(restored.status, 'BLOCKED');
        assert.equal(fs.readFileSync(taskPath, 'utf8'), activeQueue);
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
    });


    it('rebinds all grouped lanes to the same child after authenticated parent-cycle reuse', () => {
        const repoRoot = makeRepo();
        const artifacts = seedPendingGroupedFollowUpForReuse(repoRoot);
        const testArtifacts = seedReviewArtifacts(repoRoot, { reviewType: 'test', includeReuseScopeBindings: true });
        persistFollowUpReceiptEvent(repoRoot, testArtifacts, readJson(testArtifacts.receiptPath));
        const secondLane = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: 'test',
            dispositionArtifactPath: testArtifacts.dispositionArtifactPath
        });
        assert.equal(secondLane.status, 'ALREADY_MATERIALIZED', secondLane.output_lines.join('\n'));
        restartGroupedCycleWithAcceptedReuse(repoRoot, [artifacts, testArtifacts]);
        for (const [reviewType, lane] of [['code', artifacts], ['test', testArtifacts]] as const) {
            const restored = materializeReviewFindingsFollowUpTasks({
                repoRoot, taskId: TASK_ID, reviewType, dispositionArtifactPath: lane.dispositionArtifactPath
            });
            assert.equal(restored.status, 'ALREADY_MATERIALIZED', restored.output_lines.join('\n'));
            assert.deepEqual(restored.reused_task_ids, [`${TASK_ID}-F1`]);
            assert.deepEqual(restored.created_task_ids, []);
        }
        const child = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(child);
        assert.equal((child.notes.match(/review_follow_up_lane_binding=/gu) || []).length, 2);
        const scope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, child);
        assert.equal(scope.status, 'valid', scope.diagnostics.join('\n'));
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
    });

    it('rejects ambiguous current grouped children without mutating either owner', () => {
        const repoRoot = makeRepo();
        const artifacts = seedPendingGroupedFollowUpForReuse(repoRoot);
        restartGroupedCycleWithAcceptedReuse(repoRoot, artifacts);
        assert.equal(materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE, dispositionArtifactPath: artifacts.dispositionArtifactPath
        }).status, 'ALREADY_MATERIALIZED');
        const taskPath = path.join(repoRoot, 'TASK.md');
        const initialQueue = fs.readFileSync(taskPath, 'utf8');
        const childLine = initialQueue.split('\n').find((line) => line.startsWith(`| ${TASK_ID}-F1 |`));
        assert.ok(childLine);
        const aliasLine = childLine.replace(`| ${TASK_ID}-F1 |`, `| ${TASK_ID}-F2 |`);
        const artifactPath = artifacts.dispositionArtifactPath.replace(/-findings-disposition\.json$/u, '-findings-follow-ups.json');
        const queue = initialQueue.replace(childLine, aliasLine + '\n' + childLine)
            .replace('Parent notes.', 'Parent notes. Review follow-up tasks materialized: `' + TASK_ID
                + '-F2`; artifact `' + normalizeForArtifact(artifactPath) + '`.');
        fs.writeFileSync(taskPath, queue);
        const canonicalBytes = fs.readFileSync(artifactPath);
        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE, dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(result.status, 'BLOCKED', result.output_lines.join('\n'));
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
        assert.deepEqual(fs.readFileSync(artifactPath), canonicalBytes);
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 2);
    });

    it('rejects a foreign candidate child whose historical artifacts bind another child', () => {
        const repoRoot = makeRepo();
        const artifacts = seedPendingGroupedFollowUpForReuse(repoRoot);
        const taskPath = path.join(repoRoot, 'TASK.md');
        const originalQueue = fs.readFileSync(taskPath, 'utf8');
        restartGroupedCycleWithAcceptedReuse(repoRoot, artifacts);
        const oldChildLine = originalQueue.split('\n').find((line) => line.startsWith(`| ${TASK_ID}-F1 |`));
        assert.ok(oldChildLine);
        // F1 still satisfies its artifact's queue fingerprint, but its removed
        // snapshot claim makes only the copied F2 row a recovery candidate.
        const incompleteOwner = oldChildLine.replace(/review_follow_up_snapshot_sha256=[0-9a-f]{64}\.\s*/u, '');
        const aliasLine = oldChildLine.replace(`| ${TASK_ID}-F1 |`, `| ${TASK_ID}-F2 |`);
        const artifactPath = artifacts.dispositionArtifactPath.replace(/-findings-disposition\.json$/u, '-findings-follow-ups.json');
        const queue = originalQueue.replace(oldChildLine, aliasLine + '\n' + incompleteOwner)
            .replace('Parent notes.', 'Parent notes. Review follow-up tasks materialized: `' + TASK_ID
                + '-F2`; artifact `' + normalizeForArtifact(artifactPath) + '`.');
        fs.writeFileSync(taskPath, queue);
        const canonicalBytes = fs.readFileSync(artifactPath);
        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE, dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(result.status, 'BLOCKED', result.output_lines.join('\n'));
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
        assert.deepEqual(fs.readFileSync(artifactPath), canonicalBytes);
    });

    it('blocks incomplete grouped-lane reuse without creating a duplicate child', () => {
        const repoRoot = makeRepo();
        const artifacts = seedPendingGroupedFollowUpForReuse(repoRoot);
        const testArtifacts = seedReviewArtifacts(repoRoot, { reviewType: 'test', includeReuseScopeBindings: true });
        persistFollowUpReceiptEvent(repoRoot, testArtifacts, readJson(testArtifacts.receiptPath));
        const secondLane = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: 'test',
            dispositionArtifactPath: testArtifacts.dispositionArtifactPath
        });
        assert.equal(secondLane.status, 'ALREADY_MATERIALIZED', secondLane.output_lines.join('\n'));
        const originalArtifactPath = artifacts.dispositionArtifactPath.replace(
            /-findings-disposition\.json$/u, '-findings-follow-ups.json'
        );
        const originalArtifact = fs.readFileSync(originalArtifactPath);
        const compileTaskSequence = restartGroupedCycleWithAcceptedReuse(repoRoot, artifacts);
        const queue = fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8');
        const restored = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(restored.status, 'BLOCKED', restored.output_lines.join('\n'));
        assert.equal(fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8'), queue);
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
        assert.deepEqual(fs.readFileSync(originalArtifactPath), originalArtifact);
        assert.notEqual(restored.artifact_path, normalizeForArtifact(originalArtifactPath));
        assert.equal(readJson(restored.artifact_path).status, 'BLOCKED');
        assert.equal(readGroupedFollowUpState(repoRoot).reviewFindingsFollowUpSatisfied, false);
        acceptGroupedReuseInCurrentCycle(repoRoot, testArtifacts, compileTaskSequence);
        for (const [reviewType, lane] of [['code', artifacts], ['test', testArtifacts]] as const) {
            const retried = materializeReviewFindingsFollowUpTasks({
                repoRoot, taskId: TASK_ID, reviewType, dispositionArtifactPath: lane.dispositionArtifactPath
            });
            assert.equal(retried.status, 'ALREADY_MATERIALIZED', retried.output_lines.join('\n'));
            assert.deepEqual(retried.reused_task_ids, [`${TASK_ID}-F1`]);
        }
        const child = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(child);
        const scope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, child);
        assert.equal(scope.status, 'valid', scope.diagnostics.join('\n'));
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
    });

    it('blocks narrowed grouped lane registries before recovery or current-cycle retry', () => {
        const outcomes: string[] = [];
        for (const currentCycle of [false, true]) {
            const repoRoot = makeRepo();
            const artifacts = seedPendingGroupedFollowUpForReuse(repoRoot);
            const testArtifacts = seedReviewArtifacts(repoRoot, { reviewType: 'test', includeReuseScopeBindings: true });
            persistFollowUpReceiptEvent(repoRoot, testArtifacts, readJson(testArtifacts.receiptPath));
            assert.equal(materializeReviewFindingsFollowUpTasks({
                repoRoot, taskId: TASK_ID, reviewType: 'test', dispositionArtifactPath: testArtifacts.dispositionArtifactPath
            }).status, 'ALREADY_MATERIALIZED');
            restartGroupedCycleWithAcceptedReuse(repoRoot, currentCycle ? [artifacts, testArtifacts] : artifacts);
            if (currentCycle) {
                for (const [reviewType, lane] of [['code', artifacts], ['test', testArtifacts]] as const) {
                    assert.equal(materializeReviewFindingsFollowUpTasks({
                        repoRoot, taskId: TASK_ID, reviewType, dispositionArtifactPath: lane.dispositionArtifactPath
                    }).status, 'ALREADY_MATERIALIZED');
                }
            }
            const taskPath = path.join(repoRoot, 'TASK.md');
            const queue = fs.readFileSync(taskPath, 'utf8')
                .replace(/review_follow_up_lane_binding=test:[^|]+?\.\s*/u, '')
                .replace(new RegExp('review_follow_up_lane_artifact=test:`[^`]+`\\.\\s*', 'u'), '');
            fs.writeFileSync(taskPath, queue);
            const result = materializeReviewFindingsFollowUpTasks({
                repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE, dispositionArtifactPath: artifacts.dispositionArtifactPath
            });
            assert.equal(result.status, 'BLOCKED', result.output_lines.join('\n'));
            outcomes.push(result.status);
            assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
            assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
        }
        assert.deepEqual(outcomes, ['BLOCKED', 'BLOCKED']);
    });

    it('blocks an omitted historical lane after partial grouped recovery', () => {
        const repoRoot = makeRepo();
        const artifacts = seedPendingGroupedFollowUpForReuse(repoRoot);
        const testArtifacts = seedReviewArtifacts(repoRoot, { reviewType: 'test', includeReuseScopeBindings: true });
        persistFollowUpReceiptEvent(repoRoot, testArtifacts, readJson(testArtifacts.receiptPath));
        assert.equal(materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: 'test', dispositionArtifactPath: testArtifacts.dispositionArtifactPath
        }).status, 'ALREADY_MATERIALIZED');
        restartGroupedCycleWithAcceptedReuse(repoRoot, [artifacts, testArtifacts]);
        assert.equal(materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE, dispositionArtifactPath: artifacts.dispositionArtifactPath
        }).status, 'ALREADY_MATERIALIZED');
        const testArtifactPath = testArtifacts.dispositionArtifactPath.replace(
            /-findings-disposition\.json$/u, '-findings-follow-ups.json'
        );
        const historicalTestArtifact = fs.readFileSync(testArtifactPath);
        const taskPath = path.join(repoRoot, 'TASK.md');
        const queue = fs.readFileSync(taskPath, 'utf8')
            .replace(/review_follow_up_lane_binding=test:[^|]+?\.\s*/u, '')
            .replace(new RegExp('review_follow_up_lane_artifact=test:`[^`]+`\\.\\s*', 'u'), '')
            .replace('Review follow-up tasks materialized: `' + TASK_ID + '-F1`; artifact `'
                + normalizeForArtifact(testArtifactPath) + '`.', '');
        fs.writeFileSync(taskPath, queue);
        const child = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(child);
        const scope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, child);
        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE, dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(scope.status, 'invalid', scope.diagnostics.join('\n'));
        assert.equal(result.status, 'BLOCKED', result.output_lines.join('\n'));
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
        assert.deepEqual(fs.readFileSync(testArtifactPath), historicalTestArtifact);
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
    });

    it('preserves the remaining lane provenance when partial recovery blocks and retries', () => {
        const repoRoot = makeRepo();
        const artifacts = seedPendingGroupedFollowUpForReuse(repoRoot);
        const testArtifacts = seedReviewArtifacts(repoRoot, { reviewType: 'test', includeReuseScopeBindings: true });
        persistFollowUpReceiptEvent(repoRoot, testArtifacts, readJson(testArtifacts.receiptPath));
        assert.equal(materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: 'test', dispositionArtifactPath: testArtifacts.dispositionArtifactPath
        }).status, 'ALREADY_MATERIALIZED');
        restartGroupedCycleWithAcceptedReuse(repoRoot, [artifacts, testArtifacts]);
        assert.equal(materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE, dispositionArtifactPath: artifacts.dispositionArtifactPath
        }).status, 'ALREADY_MATERIALIZED');
        const testArtifactPath = testArtifacts.dispositionArtifactPath.replace(
            /-findings-disposition\.json$/u, '-findings-follow-ups.json'
        );
        const originalTestArtifact = fs.readFileSync(testArtifactPath);
        const originalReceipt = fs.readFileSync(testArtifacts.receiptPath);
        const substitutedReceipt = readJson(testArtifacts.receiptPath);
        substitutedReceipt.reused_from_receipt_sha256 = 'f'.repeat(64);
        writeJson(testArtifacts.receiptPath, substitutedReceipt);
        const taskPath = path.join(repoRoot, 'TASK.md');
        const queue = fs.readFileSync(taskPath, 'utf8');
        const blocked = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: 'test', dispositionArtifactPath: testArtifacts.dispositionArtifactPath
        });
        assert.equal(blocked.status, 'BLOCKED');
        assert.deepEqual(fs.readFileSync(testArtifactPath), originalTestArtifact);
        assert.notEqual(blocked.artifact_path, normalizeForArtifact(testArtifactPath));
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
        fs.writeFileSync(testArtifacts.receiptPath, originalReceipt);
        const retried = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: 'test', dispositionArtifactPath: testArtifacts.dispositionArtifactPath
        });
        assert.equal(retried.status, 'ALREADY_MATERIALIZED', retried.output_lines.join('\n'));
        assert.deepEqual(retried.reused_task_ids, [`${TASK_ID}-F1`]);
        const child = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(child);
        const scope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, child);
        assert.equal(scope.status, 'valid', scope.diagnostics.join('\n'));
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
    });

    for (const linkKind of ['symbolic', 'hard'] as const) {
    describe(`diagnostic ${linkKind} link`, () => {
    it('blocks linked diagnostics without overwriting an outside file', (context) => {
        const repoRoot = makeRepo();
        const artifacts = seedPendingGroupedFollowUpForReuse(repoRoot);
        const child = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(child);
        const artifactPath = artifacts.dispositionArtifactPath.replace(/-findings-disposition\.json$/u, '-findings-follow-ups.json');
        const originalArtifact = fs.readFileSync(artifactPath);
        const outsideRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'garda-follow-up-outside-'));
        tempRoots.push(outsideRoot);
        const outsidePath = path.join(outsideRoot, 'preserved.txt');
        fs.writeFileSync(outsidePath, 'preserved outside data');
        const diagnosticPath = artifactPath.replace(/\.json$/u, '-blocked.json');
        try {
            if (linkKind === 'symbolic') fs.symlinkSync(outsidePath, diagnosticPath, 'file');
            else fs.linkSync(outsidePath, diagnosticPath);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EPERM') {
                context.skip('File symlinks require privileges unavailable on this Windows host.');
                return;
            }
            throw error;
        }
        restartGroupedCycleWithAcceptedReuse(repoRoot, artifacts);
        const taskPath = path.join(repoRoot, 'TASK.md');
        const queue = fs.readFileSync(taskPath, 'utf8').replace(
            new RegExp(`(\\| ${TASK_ID}-F1 \\| )[^|]+(\\|)`), '$1IN_PROGRESS $2'
        );
        fs.writeFileSync(taskPath, queue);
        assert.match(rowFor(repoRoot, `${TASK_ID}-F1`)?.status || '', /IN_PROGRESS/u);
        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE, dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(result.status, 'BLOCKED', result.output_lines.join('\n'));
        assert.equal(fs.readFileSync(outsidePath, 'utf8'), 'preserved outside data');
        assert.deepEqual(fs.readFileSync(artifactPath), originalArtifact);
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
        assert.match(result.violations.join(' '), /symbolic|link|outside|unsafe/iu);
    });
    });
    }

    it('rejects a substituted current reuse receipt without mutating the grouped child', () => {
        const repoRoot = makeRepo();
        const artifacts = seedPendingGroupedFollowUpForReuse(repoRoot);
        restartGroupedCycleWithAcceptedReuse(repoRoot, artifacts);
        const receipt = readJson(artifacts.receiptPath);
        receipt.reused_from_receipt_sha256 = 'f'.repeat(64);
        writeJson(artifacts.receiptPath, receipt);
        const queue = fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8');
        const restored = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(restored.status, 'BLOCKED', restored.output_lines.join('\n'));
        assert.equal(fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8'), queue);
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
    });

    it('rejects a forged grouped source digest during authenticated reuse recovery', () => {
        const repoRoot = makeRepo();
        const artifacts = seedPendingGroupedFollowUpForReuse(repoRoot);
        restartGroupedCycleWithAcceptedReuse(repoRoot, artifacts);
        const taskPath = path.join(repoRoot, 'TASK.md');
        const originalQueue = fs.readFileSync(taskPath, 'utf8');
        const artifactPath = artifacts.dispositionArtifactPath.replace(/-findings-disposition\.json$/u, '-findings-follow-ups.json');
        const originalArtifact = fs.readFileSync(artifactPath);
        const queue = originalQueue.replace(
            /(review_follow_up_lane_binding=code:1:[0-9a-f]{64}:)[0-9a-f]{64}/u,
            `$1${'f'.repeat(64)}`
        );
        fs.writeFileSync(taskPath, queue, 'utf8');
        const restored = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(restored.status, 'BLOCKED', restored.output_lines.join('\n'));
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
        assert.deepEqual(fs.readFileSync(artifactPath), originalArtifact);
        fs.writeFileSync(taskPath, originalQueue);
        const retried = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE, dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(retried.status, 'ALREADY_MATERIALIZED', retried.output_lines.join('\n'));
        assert.deepEqual(retried.reused_task_ids, [`${TASK_ID}-F1`]);
        assert.equal(resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, rowFor(repoRoot, `${TASK_ID}-F1`)).status, 'valid');
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
    });

    it('preserves historical provenance while disposition evidence is unavailable', () => {
        const repoRoot = makeRepo();
        const artifacts = seedPendingGroupedFollowUpForReuse(repoRoot);
        const artifactPath = artifacts.dispositionArtifactPath.replace(/-findings-disposition\.json$/u, '-findings-follow-ups.json');
        const originalArtifact = fs.readFileSync(artifactPath);
        const originalDisposition = fs.readFileSync(artifacts.dispositionArtifactPath);
        restartGroupedCycleWithAcceptedReuse(repoRoot, artifacts);
        const taskPath = path.join(repoRoot, 'TASK.md');
        const queue = fs.readFileSync(taskPath, 'utf8');
        fs.unlinkSync(artifacts.dispositionArtifactPath);
        const blocked = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE, dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(blocked.status, 'BLOCKED');
        assert.deepEqual(fs.readFileSync(artifactPath), originalArtifact);
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
        fs.writeFileSync(artifacts.dispositionArtifactPath, originalDisposition);
        const retried = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE, dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(retried.status, 'ALREADY_MATERIALIZED', retried.output_lines.join('\n'));
        assert.deepEqual(retried.reused_task_ids, [`${TASK_ID}-F1`]);
        assert.equal(resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, rowFor(repoRoot, `${TASK_ID}-F1`)).status, 'valid');
    });

    for (const sourceKind of ['validation', 'disposition'] as const) {
    describe(`historical ${sourceKind} source`, () => {
    it('rejects coordinated historical source and queue digest substitution', () => {
        const repoRoot = makeRepo();
        const artifacts = seedPendingGroupedFollowUpForReuse(repoRoot);
        const testArtifacts = seedReviewArtifacts(repoRoot, { reviewType: 'test', includeReuseScopeBindings: true });
        persistFollowUpReceiptEvent(repoRoot, testArtifacts, readJson(testArtifacts.receiptPath));
        assert.equal(materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: 'test', dispositionArtifactPath: testArtifacts.dispositionArtifactPath
        }).status, 'ALREADY_MATERIALIZED');
        restartGroupedCycleWithAcceptedReuse(repoRoot, [artifacts, testArtifacts]);
        const testArtifactPath = testArtifacts.dispositionArtifactPath.replace(/-findings-disposition\.json$/u, '-findings-follow-ups.json');
        const artifact = readJson(testArtifactPath);
        if (sourceKind === 'validation') {
            (artifact.source_validation as Record<string, unknown>).artifact_sha256 = 'f'.repeat(64);
        } else {
            const disposition = readJson(testArtifacts.dispositionArtifactPath);
            disposition.timestamp_utc = '2026-07-14T00:00:00.000Z';
            writeJson(testArtifacts.dispositionArtifactPath, disposition);
            (artifact.source_disposition as Record<string, unknown>).artifact_sha256 = fileSha256(testArtifacts.dispositionArtifactPath);
        }
        writeJson(testArtifactPath, artifact);
        const validation = artifact.source_validation as Record<string, unknown>;
        const disposition = artifact.source_disposition as Record<string, unknown>;
        const receipt = artifact.source_receipt as Record<string, unknown>;
        const sourceDigest = sha256JsonPayload({
            schema_version: 1, review_type: 'test',
            validation_artifact_sha256: validation.artifact_sha256,
            validation_result_sha256: validation.validation_result_sha256,
            receipt_sha256: receipt.receipt_sha256,
            disposition_artifact_sha256: disposition.artifact_sha256,
            disposition_result_sha256: disposition.disposition_result_sha256
        });
        const taskPath = path.join(repoRoot, 'TASK.md');
        const queue = fs.readFileSync(taskPath, 'utf8').replace(
            /(review_follow_up_lane_binding=test:1:[0-9a-f]{64}:)[0-9a-f]{64}/u, `$1${sourceDigest}`
        );
        fs.writeFileSync(taskPath, queue);
        const canonicalPath = artifacts.dispositionArtifactPath.replace(/-findings-disposition\.json$/u, '-findings-follow-ups.json');
        const canonicalBytes = fs.readFileSync(canonicalPath);
        const blocked = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE, dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(blocked.status, 'BLOCKED', blocked.output_lines.join('\n'));
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
        assert.deepEqual(fs.readFileSync(canonicalPath), canonicalBytes);
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
    });
    });
    }

    it('rejects missing native artifacts after registry references are removed and recovers on restore', () => {
        const outcomes: string[] = [];
        for (const removal of ['delete', 'rename'] as const) {
            const repoRoot = makeRepo();
            const artifacts = seedPendingGroupedFollowUpForReuse(repoRoot);
            const testArtifacts = seedReviewArtifacts(repoRoot, { reviewType: 'test', includeReuseScopeBindings: true });
            persistFollowUpReceiptEvent(repoRoot, testArtifacts, readJson(testArtifacts.receiptPath));
            assert.equal(materializeReviewFindingsFollowUpTasks({
                repoRoot, taskId: TASK_ID, reviewType: 'test', dispositionArtifactPath: testArtifacts.dispositionArtifactPath
            }).status, 'ALREADY_MATERIALIZED');
            restartGroupedCycleWithAcceptedReuse(repoRoot, [artifacts, testArtifacts]);
            assert.equal(materializeReviewFindingsFollowUpTasks({
                repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE, dispositionArtifactPath: artifacts.dispositionArtifactPath
            }).status, 'ALREADY_MATERIALIZED');
            const missingPath = testArtifacts.dispositionArtifactPath.replace(/-findings-disposition\.json$/u, '-findings-follow-ups.json');
            const missingBytes = fs.readFileSync(missingPath);
            if (removal === 'delete') fs.unlinkSync(missingPath);
            else fs.renameSync(missingPath, missingPath + '.removed');
            const taskPath = path.join(repoRoot, 'TASK.md');
            const originalQueue = fs.readFileSync(taskPath, 'utf8');
            const queue = originalQueue
                .replace(/review_follow_up_lane_binding=test:[^|]+?\.\s*/u, '')
                .replace(/review_follow_up_lane_artifact=test:`[^`]+`\.\s*/u, '')
                .replace('Review follow-up tasks materialized: `' + TASK_ID + '-F1`; artifact `'
                    + normalizeForArtifact(missingPath) + '`.', '');
            fs.writeFileSync(taskPath, queue);
            const canonicalPath = artifacts.dispositionArtifactPath.replace(/-findings-disposition\.json$/u, '-findings-follow-ups.json');
            const canonicalBytes = fs.readFileSync(canonicalPath);
            const child = rowFor(repoRoot, `${TASK_ID}-F1`);
            assert.ok(child);
            const scope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, child);
            const blocked = materializeReviewFindingsFollowUpTasks({
                repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE, dispositionArtifactPath: artifacts.dispositionArtifactPath
            });
            assert.equal(scope.status, 'invalid', scope.diagnostics.join('\n'));
            assert.equal(blocked.status, 'BLOCKED', blocked.output_lines.join('\n'));
            assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
            assert.deepEqual(fs.readFileSync(canonicalPath), canonicalBytes);
            assert.equal(fs.existsSync(missingPath), false);
            outcomes.push(scope.status, blocked.status);
            fs.writeFileSync(missingPath, missingBytes);
            fs.writeFileSync(taskPath, originalQueue);
            const restored = materializeReviewFindingsFollowUpTasks({
                repoRoot, taskId: TASK_ID, reviewType: 'test', dispositionArtifactPath: testArtifacts.dispositionArtifactPath
            });
            assert.equal(restored.status, 'ALREADY_MATERIALIZED', restored.output_lines.join('\n'));
            assert.deepEqual(restored.reused_task_ids, [`${TASK_ID}-F1`]);
            const restoredChild = rowFor(repoRoot, `${TASK_ID}-F1`);
            assert.ok(restoredChild);
            assert.equal(resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, restoredChild).status, 'valid');
            assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
        }
        assert.deepEqual(outcomes, ['invalid', 'BLOCKED', 'invalid', 'BLOCKED']);
    });

    it('keeps fresh deferred lane publication possible before all lane artifacts exist', () => {
        const repoRoot = makeRepo();
        seedPendingGroupedFollowUpForReuse(repoRoot);
        const testArtifacts = seedReviewArtifacts(repoRoot, { reviewType: 'test', includeReuseScopeBindings: true });
        persistFollowUpReceiptEvent(repoRoot, testArtifacts, readJson(testArtifacts.receiptPath));
        const child = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(child);
        assert.equal(resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, child).status, 'invalid');
        const published = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: 'test', dispositionArtifactPath: testArtifacts.dispositionArtifactPath
        });
        assert.equal(published.status, 'ALREADY_MATERIALIZED', published.output_lines.join('\n'));
        const completeChild = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(completeChild);
        const scope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, completeChild);
        assert.equal(scope.status, 'valid', scope.diagnostics.join('\n'));
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
    });

    it('materializes three authenticated fresh deferred lanes without circular admission', () => {
        const laneOrders = [
            ['security', 'refactor', 'test'], ['security', 'test', 'refactor'],
            ['refactor', 'security', 'test'], ['refactor', 'test', 'security'],
            ['test', 'security', 'refactor'], ['test', 'refactor', 'security']
        ];
        for (const [first, second, third] of laneOrders) {
            const repoRoot = makeRepo();
            seedPendingGroupedFollowUpForReuse(repoRoot, first, [second, third]);
            const childBefore = rowFor(repoRoot, `${TASK_ID}-F1`);
            assert.ok(childBefore);
            assert.equal(resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, childBefore).status, 'invalid');
            for (const [index, lane] of [second, third].entries()) {
                const published = materializeReviewFindingsFollowUpTasks({ repoRoot, taskId: TASK_ID, reviewType: lane });
                assert.equal(published.status, 'ALREADY_MATERIALIZED', published.output_lines.join('\n'));
                assert.deepEqual(published.reused_task_ids, [`${TASK_ID}-F1`]);
                const child = rowFor(repoRoot, `${TASK_ID}-F1`);
                assert.ok(child);
                const scope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, child);
                assert.equal(scope.status, index === 0 ? 'invalid' : 'valid', scope.diagnostics.join('\n'));
                assert.equal(taskRows(repoRoot).filter(row => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
            }
            for (const lane of [first, second, third]) {
                assert.equal(readGroupedFollowUpState(repoRoot, lane).reviewFindingsFollowUpSatisfied, true);
            }
        }
    });

    it('rejects a missing registered fresh lane while another fresh lane is pending', () => {
        const repoRoot = makeRepo();
        const first = seedPendingGroupedFollowUpForReuse(repoRoot, 'security', ['refactor', 'test']);
        const originalPath = first.dispositionArtifactPath.replace(/-findings-disposition\.json$/u, '-findings-follow-ups.json');
        const originalBytes = fs.readFileSync(originalPath);
        fs.unlinkSync(originalPath);
        const taskPath = path.join(repoRoot, 'TASK.md');
        const queue = fs.readFileSync(taskPath);
        const blocked = materializeReviewFindingsFollowUpTasks({ repoRoot, taskId: TASK_ID, reviewType: 'refactor' });
        assert.equal(blocked.status, 'BLOCKED', blocked.output_lines.join('\n'));
        assert.deepEqual(fs.readFileSync(taskPath), queue);
        assert.equal(fs.existsSync(originalPath), false);
        fs.writeFileSync(originalPath, originalBytes);
        const resumed = materializeReviewFindingsFollowUpTasks({ repoRoot, taskId: TASK_ID, reviewType: 'refactor' });
        assert.equal(resumed.status, 'ALREADY_MATERIALIZED', resumed.output_lines.join('\n'));
        assert.equal(resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, rowFor(repoRoot, `${TASK_ID}-F1`)).status, 'invalid');
    });

    it('rejects forged pending lane receipt provenance before extending the group', () => {
        const repoRoot = makeRepo();
        seedPendingGroupedFollowUpForReuse(repoRoot, 'security', ['refactor', 'test']);
        const receiptPath = path.join(repoRoot, 'garda-agent-orchestrator/runtime/reviews', `${TASK_ID}-test-receipt.json`);
        const originalBytes = fs.readFileSync(receiptPath);
        const receipt = readJson(receiptPath);
        receipt.review_output_sha256 = 'f'.repeat(64);
        writeJson(receiptPath, receipt);
        const taskPath = path.join(repoRoot, 'TASK.md');
        const queue = fs.readFileSync(taskPath);
        const blocked = materializeReviewFindingsFollowUpTasks({ repoRoot, taskId: TASK_ID, reviewType: 'refactor' });
        assert.equal(blocked.status, 'BLOCKED', blocked.output_lines.join('\n'));
        assert.deepEqual(fs.readFileSync(taskPath), queue);
        fs.writeFileSync(receiptPath, originalBytes);
        const resumed = materializeReviewFindingsFollowUpTasks({ repoRoot, taskId: TASK_ID, reviewType: 'refactor' });
        assert.equal(resumed.status, 'ALREADY_MATERIALIZED', resumed.output_lines.join('\n'));
    });

    it('blocks a fresh high-severity lane relabeled as a deferred obligation', () => {
        const repoRoot = makeRepo();
        seedPendingGroupedFollowUpForReuse(repoRoot);
        const artifacts = seedReviewArtifacts(repoRoot, { reviewType: 'test', followUpSeverity: 'high' });
        const taskPath = path.join(repoRoot, 'TASK.md');
        const queue = fs.readFileSync(taskPath, 'utf8');
        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: 'test', dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(result.status, 'BLOCKED', result.output_lines.join('\n'));
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
    });

    it('rejects hidden native lane obligations after both registry references are removed', () => {
        for (const corruption of ['empty-items', 'unreadable', 'forged-metadata'] as const) {
            const repoRoot = makeRepo();
            const artifacts = seedPendingGroupedFollowUpForReuse(repoRoot);
            const testArtifacts = seedReviewArtifacts(repoRoot, { reviewType: 'test', includeReuseScopeBindings: true });
            persistFollowUpReceiptEvent(repoRoot, testArtifacts, readJson(testArtifacts.receiptPath));
            assert.equal(materializeReviewFindingsFollowUpTasks({
                repoRoot, taskId: TASK_ID, reviewType: 'test', dispositionArtifactPath: testArtifacts.dispositionArtifactPath
            }).status, 'ALREADY_MATERIALIZED');
            restartGroupedCycleWithAcceptedReuse(repoRoot, [artifacts, testArtifacts]);
            assert.equal(materializeReviewFindingsFollowUpTasks({
                repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE, dispositionArtifactPath: artifacts.dispositionArtifactPath
            }).status, 'ALREADY_MATERIALIZED');
            const hiddenPath = testArtifacts.dispositionArtifactPath.replace(/-findings-disposition\.json$/u, '-findings-follow-ups.json');
            const hidden = readJson(hiddenPath);
            if (corruption === 'unreadable') fs.writeFileSync(hiddenPath, '{invalid');
            else {
                hidden.items = [];
                hidden.status = 'NOT_REQUIRED';
                (hidden.summary as Record<string, unknown>).follow_up_obligation_count = 0;
                if (corruption === 'forged-metadata') {
                    hidden.task_id = 'T-OTHER';
                    (hidden.materialization_policy as Record<string, unknown>).mode = 'per_finding';
                    (hidden.materialization_policy as Record<string, unknown>).snapshot_hash = 'f'.repeat(64);
                }
                writeJson(hiddenPath, hidden);
            }
            const taskPath = path.join(repoRoot, 'TASK.md');
            const queue = fs.readFileSync(taskPath, 'utf8')
                .replace(/review_follow_up_lane_binding=test:[^|]+?\.\s*/u, '')
                .replace(/review_follow_up_lane_artifact=test:`[^`]+`\.\s*/u, '')
                .replace('Review follow-up tasks materialized: `' + TASK_ID + '-F1`; artifact `'
                    + normalizeForArtifact(hiddenPath) + '`.', '');
            fs.writeFileSync(taskPath, queue);
            const canonicalPath = artifacts.dispositionArtifactPath.replace(/-findings-disposition\.json$/u, '-findings-follow-ups.json');
            const canonicalBytes = fs.readFileSync(canonicalPath);
            const hiddenBytes = fs.readFileSync(hiddenPath);
            const child = rowFor(repoRoot, `${TASK_ID}-F1`);
            assert.ok(child);
            const scope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, child);
            const result = materializeReviewFindingsFollowUpTasks({
                repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE, dispositionArtifactPath: artifacts.dispositionArtifactPath
            });
            assert.equal(scope.status, 'invalid', corruption + ': ' + scope.diagnostics.join('\n'));
            assert.equal(result.status, 'BLOCKED', corruption + ': ' + result.output_lines.join('\n'));
            assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
            assert.deepEqual(fs.readFileSync(canonicalPath), canonicalBytes);
            assert.deepEqual(fs.readFileSync(hiddenPath), hiddenBytes);
            assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
        }
    });

    it('rejects a zero-obligation lane that has authenticated deferred findings', () => {
        const repoRoot = makeRepo();
        const artifacts = seedPendingGroupedFollowUpForReuse(repoRoot);
        const testArtifacts = seedReviewArtifacts(repoRoot, { reviewType: 'test', includeReuseScopeBindings: true });
        persistFollowUpReceiptEvent(repoRoot, testArtifacts, readJson(testArtifacts.receiptPath));
        assert.equal(materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: 'test', dispositionArtifactPath: testArtifacts.dispositionArtifactPath
        }).status, 'ALREADY_MATERIALIZED');
        restartGroupedCycleWithAcceptedReuse(repoRoot, [artifacts, testArtifacts]);
        const testArtifactPath = testArtifacts.dispositionArtifactPath.replace(/-findings-disposition\.json$/u, '-findings-follow-ups.json');
        const artifact = readJson(testArtifactPath);
        artifact.status = 'NOT_REQUIRED';
        artifact.items = [];
        (artifact.summary as Record<string, unknown>).follow_up_obligation_count = 0;
        writeJson(testArtifactPath, artifact);
        const taskPath = path.join(repoRoot, 'TASK.md');
        const queue = fs.readFileSync(taskPath, 'utf8').replace('review_follow_up_lane_binding=test:1:', 'review_follow_up_lane_binding=test:0:');
        fs.writeFileSync(taskPath, queue);
        const blocked = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE, dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(blocked.status, 'BLOCKED', blocked.output_lines.join('\n'));
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
    });

    for (const linkKind of ['symbolic', 'hard'] as const) {
    describe(`canonical ${linkKind} link`, () => {
    it('preserves outside data when a blocked canonical destination is linked', (context) => {
        const repoRoot = makeRepo();
        const artifacts = seedPendingGroupedFollowUpForReuse(repoRoot);
        const artifactPath = artifacts.dispositionArtifactPath.replace(/-findings-disposition\.json$/u, '-findings-follow-ups.json');
        fs.unlinkSync(artifactPath);
        const outsideRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'garda-follow-up-outside-'));
        tempRoots.push(outsideRoot);
        const outsidePath = path.join(outsideRoot, 'preserved.txt');
        fs.writeFileSync(outsidePath, 'preserved outside data');
        try {
            if (linkKind === 'symbolic') fs.symlinkSync(outsidePath, artifactPath, 'file');
            else fs.linkSync(outsidePath, artifactPath);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EPERM') {
                context.skip('File symlinks require privileges unavailable on this Windows host.');
                return;
            }
            throw error;
        }
        fs.unlinkSync(artifacts.dispositionArtifactPath);
        const taskPath = path.join(repoRoot, 'TASK.md');
        const queue = fs.readFileSync(taskPath, 'utf8');
        const blocked = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE, dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(blocked.status, 'BLOCKED');
        assert.equal(fs.readFileSync(outsidePath, 'utf8'), 'preserved outside data');
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
    });
    });
    }

    it('ignores follow-up-only closure controls for an ordinary task', () => {
        const repoRoot = makeRepo(TASK_ID, 'fast');
        seedPerFindingClosurePreflight(repoRoot, TASK_ID, false, true);
        const artifacts = seedReviewArtifacts(repoRoot, { taskId: TASK_ID });
        const taskPath = path.join(repoRoot, 'TASK.md');
        fs.writeFileSync(
            taskPath,
            fs.readFileSync(taskPath, 'utf8').replace('Parent notes.', 'Replacement notes.'),
            'utf8'
        );

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'MATERIALIZED', result.output_lines.join('\n'));
        assert.deepEqual(result.created_task_ids, [`${TASK_ID}-F1`]);
        assert.ok(rowFor(repoRoot, `${TASK_ID}-F1`));
    });

    it('blocks nested follow-up materialization for an existing F task', () => {
        const taskId = 'T-REVIEW-FOLLOWUP-F1';
        const repoRoot = makeRepo(taskId, 'fast');
        const artifacts = seedReviewArtifacts(repoRoot, { taskId });

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'BLOCKED');
        assert.match(result.violations.join(' '), /nested follow-up materialization remains fail-closed/u);
        assert.equal(parseCanonicalActiveTaskQueue(
            fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8')
        ).rows.length, 1);
    });

    it('allows an explicitly eligible F task to materialize descendants when both controls are off', () => {
        const taskId = 'T-REVIEW-FOLLOWUP-F1';
        const repoRoot = makeRepo(taskId, 'fast');
        seedPerFindingClosurePreflight(repoRoot, taskId, false, false);
        const artifacts = seedReviewArtifacts(repoRoot, { taskId });

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'MATERIALIZED', result.output_lines.join('\n'));
        assert.deepEqual(result.created_task_ids, [`${taskId}-F1`]);
        assert.ok(rowFor(repoRoot, `${taskId}-F1`));

        const rerun = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(rerun.status, 'ALREADY_MATERIALIZED', rerun.output_lines.join('\n'));
        assert.deepEqual(rerun.reused_task_ids, [`${taskId}-F1`]);
    });

    it('accepts base-policy provenance when skip-low does not change the low action', () => {
        const taskId = 'T-REVIEW-FOLLOWUP-F1';
        const repoRoot = makeRepo(taskId, 'fast');
        seedPerFindingClosurePreflight(repoRoot, taskId, true, false);
        const artifacts = seedReviewArtifacts(repoRoot, { taskId });

        const validation = readJson(artifacts.validationArtifactPath);
        const validationResult = validation.validation_result as Record<string, unknown>;
        const inventory = validationResult.normalized_inventory as Record<string, unknown>;
        const findingsBySeverity = inventory.findings_by_severity as Record<string, Record<string, unknown>[]>;
        findingsBySeverity.low.push({
            id: 'F-002',
            severity: 'low',
            title: 'Audited low finding',
            description: 'The base policy already ignores this accepted low finding.',
            evidence_locations: ['src/gates/review/low.ts:10'],
            coverage_obligation_ids: ['C-002']
        });
        inventory.finding_count = 2;
        validation.validation_result_sha256 = sha256JsonPayload(validationResult);
        writeJson(artifacts.validationArtifactPath, validation);
        const validationArtifactSha256 = fileSha256(artifacts.validationArtifactPath);

        const disposition = readJson(artifacts.dispositionArtifactPath);
        const sourceValidation = disposition.source_validation as Record<string, unknown>;
        sourceValidation.artifact_sha256 = validationArtifactSha256;
        sourceValidation.validation_result_sha256 = validation.validation_result_sha256;
        const dispositionResult = disposition.disposition_result as Record<string, unknown>;
        const resultFindings = dispositionResult.findings as Record<string, Record<string, unknown>>;
        resultFindings.low.ids = ['F-002'];
        dispositionResult.counts_by_action = { fix_now: 0, create_follow_up: 1, ignore: 1 };
        disposition.disposition_result_sha256 = sha256JsonPayload(dispositionResult);
        (disposition.items as Record<string, unknown>[]).push({
            id: 'F-002',
            kind: 'finding',
            severity: 'low',
            action: 'ignore',
            source_rule: 'review_finding_policy.findings.low',
            policy_source: 'preflight_profile_policy_snapshot',
            blocking: false,
            materialization_status: 'audited_ignored',
            audit_status: 'retained_in_disposition_artifact'
        });
        writeJson(artifacts.dispositionArtifactPath, disposition);
        const dispositionArtifactSha256 = fileSha256(artifacts.dispositionArtifactPath);

        const receipt = readJson(artifacts.receiptPath);
        receipt.review_findings_disposition = disposition.disposition_result;
        const receiptValidation = receipt.review_findings_validation as Record<string, unknown>;
        receiptValidation.artifact_sha256 = validationArtifactSha256;
        receiptValidation.validation_result_sha256 = validation.validation_result_sha256;
        const receiptDisposition = receipt.review_findings_disposition_artifact as Record<string, unknown>;
        receiptDisposition.artifact_sha256 = dispositionArtifactSha256;
        receiptDisposition.disposition_result_sha256 = disposition.disposition_result_sha256;
        const contract = receipt.review_output_contract as Record<string, unknown>;
        contract.validation_artifact_sha256 = validationArtifactSha256;
        contract.validation_result_sha256 = validation.validation_result_sha256;
        contract.disposition_artifact_sha256 = dispositionArtifactSha256;
        contract.disposition_result_sha256 = disposition.disposition_result_sha256;
        writeJson(artifacts.receiptPath, receipt);

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'MATERIALIZED', result.output_lines.join('\n'));
        assert.deepEqual(result.created_task_ids, [`${taskId}-F1`]);
    });

    it('blocks a hash-consistent low follow-up action that bypasses frozen skip-low policy', () => {
        const taskId = 'T-REVIEW-FOLLOWUP-F1';
        const repoRoot = makeRepo(taskId, 'fast');
        seedPerFindingClosurePreflight(repoRoot, taskId, true, false);
        const artifacts = seedReviewArtifacts(repoRoot, { taskId, followUpSeverity: 'low' });
        const disposition = readJson(artifacts.dispositionArtifactPath);
        const policy = disposition.policy as Record<string, unknown>;
        const effectivePolicy = policy.review_finding_policy as Record<string, unknown>;
        const effectiveFindings = effectivePolicy.findings as Record<string, unknown>;
        effectiveFindings.low = 'ignore';
        const item = (disposition.items as Record<string, unknown>[])[0];
        item.source_rule = 'review_follow_up_task_closure_policy.skip_low_findings';
        disposition.disposition_result_sha256 = sha256JsonPayload(disposition.disposition_result);
        writeJson(artifacts.dispositionArtifactPath, disposition);
        const dispositionArtifactSha256 = fileSha256(artifacts.dispositionArtifactPath);

        const receipt = readJson(artifacts.receiptPath);
        const receiptDisposition = receipt.review_findings_disposition_artifact as Record<string, unknown>;
        receiptDisposition.artifact_sha256 = dispositionArtifactSha256;
        const contract = receipt.review_output_contract as Record<string, unknown>;
        contract.disposition_artifact_sha256 = dispositionArtifactSha256;
        writeJson(artifacts.receiptPath, receipt);
        const originalTaskMd = fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8');

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'BLOCKED');
        assert.match(result.violations.join(' '), /must use action 'ignore' under frozen skip_low_findings/u);
        assert.equal(fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8'), originalTaskMd);
        assert.equal(rowFor(repoRoot, `${taskId}-F1`), null);
    });

    it('blocks eligible F-task descendants when live parent notes no longer match frozen policy evidence', () => {
        const taskId = 'T-REVIEW-FOLLOWUP-F1';
        const repoRoot = makeRepo(taskId, 'fast');
        seedPerFindingClosurePreflight(repoRoot, taskId, false, false);
        const artifacts = seedReviewArtifacts(repoRoot, { taskId });
        const taskPath = path.join(repoRoot, 'TASK.md');
        const originalTaskMd = fs.readFileSync(taskPath, 'utf8');
        fs.writeFileSync(taskPath, originalTaskMd.replace('Parent notes.', 'Replacement notes.'), 'utf8');

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'BLOCKED');
        assert.match(result.violations.join(' '), /source_notes_sha256/u);
        assert.equal(rowFor(repoRoot, `${taskId}-F1`), null);
        assert.equal(fs.readFileSync(taskPath, 'utf8'), originalTaskMd.replace('Parent notes.', 'Replacement notes.'));
    });

    it('accepts a later eligible F-task review cycle frozen after an earlier materialization suffix', () => {
        const taskId = 'T-REVIEW-FOLLOWUP-F1';
        const repoRoot = makeRepo(taskId, 'fast');
        seedPerFindingClosurePreflight(repoRoot, taskId, false, false);
        const firstArtifacts = seedReviewArtifacts(repoRoot, { taskId });
        const first = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: firstArtifacts.dispositionArtifactPath
        });
        assert.equal(first.status, 'MATERIALIZED', first.output_lines.join('\n'));

        seedPerFindingClosurePreflight(repoRoot, taskId, false, false);
        const laterArtifacts = seedReviewArtifacts(repoRoot, {
            taskId,
            reviewType: 'test',
            title: 'Persist later-cycle follow-up evidence'
        });
        const later = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId,
            reviewType: 'test',
            dispositionArtifactPath: laterArtifacts.dispositionArtifactPath
        });

        assert.equal(later.status, 'MATERIALIZED', later.output_lines.join('\n'));
        assert.deepEqual(later.created_task_ids, [`${taskId}-F2`]);
        assert.ok(rowFor(repoRoot, `${taskId}-F2`));
    });

    it('forbid child tasks blocks per-finding descendants after validating bound source evidence', () => {
        const taskId = 'T-REVIEW-FOLLOWUP-F1';
        const repoRoot = makeRepo(taskId, 'fast');
        seedPerFindingClosurePreflight(repoRoot, taskId, false, true);
        const artifacts = seedReviewArtifacts(repoRoot, { taskId });

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'BLOCKED');
        assert.match(result.violations.join(' '), /closure policy forbids child tasks/u);
        assert.equal(taskRows(repoRoot).length, 1);
        const artifact = readJson(result.artifact_path);
        const sourceReceipt = artifact.source_receipt as Record<string, unknown>;
        const materializationPolicy = artifact.materialization_policy as Record<string, unknown>;
        const policy = materializationPolicy.review_follow_up_task_closure_policy as Record<string, unknown>;
        assert.equal(sourceReceipt.receipt_sha256, artifacts.receiptSha256);
        assert.equal(policy.forbid_child_tasks, true);
        assert.equal((artifact.items as Record<string, unknown>[])[0].materialization_status, 'blocked');
    });

    it('forbid child tasks blocks grouped descendants without mutating TASK.md', () => {
        const taskId = 'T-REVIEW-FOLLOWUP-F1';
        const repoRoot = makeRepo(taskId, 'fast');
        seedGroupedPreflightForTask(repoRoot, taskId, {
            parent_profile: 'fast',
            profile: 'fast',
            source: 'safe_inherit_parent',
            configured_mode: 'inherit_parent',
            diagnostics: []
        });
        addGroupedClosurePolicy(repoRoot, taskId, false, true);
        const artifacts = seedReviewArtifacts(repoRoot, { taskId });

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'BLOCKED', result.output_lines.join('\n'));
        assert.match(result.violations.join(' '), /closure policy forbids child tasks/u);
        assert.equal(taskRows(repoRoot).length, 1);
        const artifact = readJson(result.artifact_path);
        assert.equal((artifact.materialization_policy as Record<string, unknown>).mode, 'grouped_by_parent');
    });

    it('creates exactly one hash-bound F task and reruns without duplicates', () => {
        const repoRoot = makeRepo();
        seedAuthenticatedPerFindingPreflight(repoRoot);
        const artifacts = seedReviewArtifacts(repoRoot, { includeGroupedAttestation: true });

        const materialized = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(materialized.status, 'MATERIALIZED', materialized.output_lines.join('\n'));
        assert.deepEqual(materialized.created_task_ids, [`${TASK_ID}-F1`]);
        const childRow = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(childRow);
        assert.equal(childRow.status, '🟦 TODO');
        assert.equal(childRow.priority, 'P2');
        assert.equal(rowFor(repoRoot, TASK_ID)?.status, '🟨 IN_PROGRESS');
        assert.match(childRow.notes, /validation_sha256=/u);
        assert.match(childRow.notes, /validation_result_sha256=/u);
        assert.match(childRow.notes, /receipt_sha256=/u);
        assert.match(childRow.notes, /disposition_sha256=/u);
        assert.match(childRow.notes, /review_follow_up_fingerprint=[0-9a-f]{64}/u);
        assert.match(childRow.notes, /src\/gates\/review\/example\.ts:10/u);
        assert.match(childRow.notes, /Remediation:/u);
        assert.match(childRow.notes, new RegExp(artifacts.receiptSha256, 'u'));
        const perFindingScope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, childRow);
        assert.equal(perFindingScope.status, 'valid', perFindingScope.diagnostics.join('\n'));
        assert.deepEqual(perFindingScope.files, [
            'src/gates/review/example.ts',
            'tests/node/gates/review/example.test.ts'
        ]);

        const artifact = readJson(materialized.artifact_path);
        assert.equal(artifact.status, 'MATERIALIZED');
        assert.equal((artifact.summary as Record<string, unknown>).created_task_count, 1);
        assert.equal((artifact.summary as Record<string, unknown>).reused_task_count, 0);
        assert.equal((artifact.source_validation as Record<string, unknown>).artifact_sha256, artifacts.validationArtifactSha256);
        assert.equal((artifact.source_receipt as Record<string, unknown>).receipt_sha256, artifacts.receiptSha256);

        const rerun = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(rerun.status, 'ALREADY_MATERIALIZED', rerun.output_lines.join('\n'));
        assert.deepEqual(rerun.created_task_ids, []);
        assert.deepEqual(rerun.reused_task_ids, [`${TASK_ID}-F1`]);
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
    });

    it('resolves authenticated per-finding scope from custom bound review artifact paths', () => {
        const repoRoot = makeRepo();
        seedAuthenticatedPerFindingPreflight(repoRoot);
        const artifacts = seedReviewArtifacts(repoRoot, {
            includeGroupedAttestation: true,
            artifactStem: 'custom-bound-code-review'
        });
        const materialized = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(materialized.status, 'MATERIALIZED', materialized.output_lines.join('\n'));
        const childRow = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(childRow);
        const scope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, childRow);
        assert.equal(scope.status, 'valid', scope.diagnostics.join('\n'));
        assert.deepEqual(scope.files, [
            'src/gates/review/example.ts',
            'tests/node/gates/review/example.test.ts'
        ]);
    });

    it('resolves a custom receipt snapshot outside the standard reviews root', () => {
        const repoRoot = makeRepo();
        seedAuthenticatedPerFindingPreflight(repoRoot);
        const customReceiptPath = path.join(repoRoot, 'custom-review-evidence', 'bound-code-receipt.json');
        const artifacts = seedReviewArtifacts(repoRoot, {
            includeGroupedAttestation: true,
            receiptPath: customReceiptPath
        });
        const materialized = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath,
            receiptPath: customReceiptPath
        });
        assert.equal(materialized.status, 'MATERIALIZED', materialized.output_lines.join('\n'));
        const childRow = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(childRow);
        const scope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, childRow);
        assert.equal(scope.status, 'valid', scope.diagnostics.join('\n'));
        assert.deepEqual(scope.files, [
            'src/gates/review/example.ts',
            'tests/node/gates/review/example.test.ts'
        ]);
    });

    it('resolves authenticated scope when a code lane does not require full-suite evidence', () => {
        const repoRoot = makeRepo();
        seedAuthenticatedPerFindingPreflight(repoRoot);
        const artifacts = seedReviewArtifacts(repoRoot, {
            includeGroupedAttestation: true,
            includeFullSuiteValidation: false
        });
        const materialized = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(materialized.status, 'MATERIALIZED', materialized.output_lines.join('\n'));
        const childRow = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(childRow);
        const scope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, childRow);
        assert.equal(scope.status, 'valid', scope.diagnostics.join('\n'));
        assert.deepEqual(scope.files, [
            'src/gates/review/example.ts',
            'tests/node/gates/review/example.test.ts'
        ]);
    });

    it('rejects rerecording a non-reused no-full-suite context after a same-preflight recompile', () => {
        const repoRoot = makeRepo();
        seedAuthenticatedPerFindingPreflight(repoRoot);
        const artifacts = seedReviewArtifacts(repoRoot, {
            includeGroupedAttestation: true,
            includeFullSuiteValidation: false
        });
        const materialized = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(materialized.status, 'MATERIALIZED', materialized.output_lines.join('\n'));

        const reviewsRoot = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'reviews');
        const preflightPath = path.join(reviewsRoot, `${TASK_ID}-preflight.json`);
        const preflightSha256 = fileSha256(preflightPath);
        const currentCompileTimestamp = '2026-07-17T13:45:00.000Z';
        const compileGatePath = path.join(reviewsRoot, `${TASK_ID}-compile-gate.json`);
        const compileGate = readJson(compileGatePath);
        compileGate.timestamp_utc = currentCompileTimestamp;
        compileGate.preflight_hash_sha256 = preflightSha256;
        writeJson(compileGatePath, compileGate);
        appendEvent(repoRoot, TASK_ID, 'COMPILE_GATE_PASSED', 'PASS', {}, currentCompileTimestamp);

        const taskEventsPath = path.join(
            repoRoot,
            'garda-agent-orchestrator',
            'runtime',
            'task-events',
            `${TASK_ID}.jsonl`
        );
        const historicalReviewRecorded = fs.readFileSync(taskEventsPath, 'utf8')
            .split(/\r?\n/u)
            .filter(Boolean)
            .map((line) => JSON.parse(line) as Record<string, unknown>)
            .reverse()
            .find((event) => event.event_type === 'REVIEW_RECORDED');
        assert.ok(historicalReviewRecorded);
        appendEvent(
            repoRoot,
            TASK_ID,
            'REVIEW_RECORDED',
            'PASS',
            historicalReviewRecorded.details as Record<string, unknown>,
            '2026-07-17T13:46:00.000Z'
        );

        const currentCycleId = sha256JsonPayload({
            schema_version: 1,
            preflight_sha256: preflightSha256,
            compile_gate_timestamp: currentCompileTimestamp
        });
        const followUpArtifact = readJson(materialized.artifact_path);
        const materializationPolicy = followUpArtifact.materialization_policy as Record<string, unknown>;
        materializationPolicy.cycle_id = currentCycleId;
        writeJson(materialized.artifact_path, followUpArtifact);

        const childRow = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(childRow);
        const scope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, childRow);
        assert.equal(scope.status, 'invalid');
        assert.deepEqual(scope.files, []);
        assert.ok(scope.diagnostics.some((diagnostic) => /reviewer invocation.*compile cycle/iu.test(diagnostic)));
    });

    it('rejects a reused receipt rerecorded without strict reuse telemetry after the current compile', () => {
        const repoRoot = makeRepo();
        seedGroupedPreflight(repoRoot);
        const reviewsRoot = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'reviews');
        const preflightPath = path.join(reviewsRoot, `${TASK_ID}-preflight.json`);
        const preflight = readJson(preflightPath);
        preflight.metrics = {
            domain_scope_fingerprints: {
                legacy: {
                    review_scope_sha256: '6'.repeat(64),
                    code_scope_sha256: '7'.repeat(64)
                }
            }
        };
        writeJson(preflightPath, preflight);
        const compileGatePath = path.join(reviewsRoot, `${TASK_ID}-compile-gate.json`);
        const compileGate = readJson(compileGatePath);
        compileGate.preflight_hash_sha256 = fileSha256(preflightPath);
        writeJson(compileGatePath, compileGate);

        const artifacts = seedReviewArtifacts(repoRoot);
        const originalMaterialization = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(originalMaterialization.status, 'MATERIALIZED', originalMaterialization.output_lines.join('\n'));
        markReviewEvidenceAsStrictReuse(repoRoot, TASK_ID, REVIEW_TYPE);
        const timelinePath = path.join(
            repoRoot,
            'garda-agent-orchestrator',
            'runtime',
            'task-events',
            `${TASK_ID}.jsonl`
        );
        const reusedRecordedEvent = fs.readFileSync(timelinePath, 'utf8')
            .split(/\r?\n/u)
            .filter(Boolean)
            .map((line) => JSON.parse(line) as Record<string, unknown>)
            .at(-1);
        assert.equal(reusedRecordedEvent?.event_type, 'REVIEW_RECORDED');
        const compileTimestamp = String(compileGate.timestamp_utc);
        appendEvent(repoRoot, TASK_ID, 'COMPILE_GATE_PASSED', 'PASS', {}, compileTimestamp);
        const genericRecordedDetails = {
            ...(reusedRecordedEvent?.details as Record<string, unknown>)
        };
        for (const key of [
            'reused_existing_review',
            'reused_from_receipt_path',
            'reused_from_receipt_sha256',
            'review_context_reuse_sha256',
            'reused_from_review_context_sha256',
            'reused_from_review_context_reuse_sha256',
            'reused_from_review_tree_state_sha256',
            'reused_from_review_scope_sha256',
            'reused_from_code_scope_sha256'
        ]) {
            delete genericRecordedDetails[key];
        }
        appendEvent(repoRoot, TASK_ID, 'REVIEW_RECORDED', 'PASS', genericRecordedDetails);
        const originalQueue = fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8');
        const materialized = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(materialized.status, 'BLOCKED', materialized.output_lines.join('\n'));
        assert.equal(fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8'), originalQueue);
        const childRow = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(childRow);
        const scope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, childRow);
        assert.equal(scope.status, 'invalid');
        assert.deepEqual(scope.files, []);
        assert.ok(materialized.violations.some((diagnostic) => /strict|reuse|reused receipt/iu.test(diagnostic)));
    });

    it('does not raw-reread compile evidence outside the resolver artifact snapshot', (context) => {
        const repoRoot = makeRepo();
        seedGroupedPreflight(repoRoot);
        const artifacts = seedReviewArtifacts(repoRoot);
        const materialized = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(materialized.status, 'MATERIALIZED', materialized.output_lines.join('\n'));
        const childRow = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(childRow);

        const compileGatePath = path.join(
            repoRoot,
            'garda-agent-orchestrator',
            'runtime',
            'reviews',
            `${TASK_ID}-compile-gate.json`
        );
        const fsModule = require('node:fs') as typeof fs;
        const originalReadFileSync = fsModule.readFileSync;
        let rawCompileReadCount = 0;
        context.mock.method(fsModule, 'readFileSync', ((targetPath: fs.PathLike, ...args: unknown[]) => {
            if (path.resolve(String(targetPath)) === path.resolve(compileGatePath)) {
                rawCompileReadCount += 1;
                writeJson(compileGatePath, {
                    task_id: TASK_ID,
                    status: 'FAILED',
                    timestamp_utc: '2026-07-17T13:45:00.000Z',
                    preflight_hash_sha256: '0'.repeat(64)
                });
            }
            return (originalReadFileSync as (...parameters: unknown[]) => unknown)(targetPath, ...args);
        }) as typeof fs.readFileSync);

        const scope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, childRow);
        assert.equal(scope.status, 'valid', scope.diagnostics.join('\n'));
        assert.equal(rawCompileReadCount, 0);
    });

    it('rejects a historical review chain relabeled with the current materialization cycle', () => {
        const repoRoot = makeRepo();
        seedGroupedPreflight(repoRoot);
        const artifacts = seedReviewArtifacts(repoRoot);
        const materialized = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(materialized.status, 'MATERIALIZED', materialized.output_lines.join('\n'));

        const reviewsRoot = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'reviews');
        const preflightPath = path.join(reviewsRoot, `${TASK_ID}-preflight.json`);
        const preflight = readJson(preflightPath);
        const profilePolicySnapshot = preflight.profile_policy_snapshot as Record<string, unknown>;
        const currentSnapshotHash = 'b'.repeat(64);
        profilePolicySnapshot.snapshot_hash = currentSnapshotHash;
        writeJson(preflightPath, preflight);
        const currentPreflightSha256 = fileSha256(preflightPath);
        const currentCompileTimestamp = '2026-07-17T13:30:00.000Z';
        const compileGatePath = path.join(reviewsRoot, `${TASK_ID}-compile-gate.json`);
        const compileGate = readJson(compileGatePath);
        compileGate.preflight_hash_sha256 = currentPreflightSha256;
        compileGate.timestamp_utc = currentCompileTimestamp;
        writeJson(compileGatePath, compileGate);
        appendEvent(repoRoot, TASK_ID, 'COMPILE_GATE_PASSED', 'PASS', {}, currentCompileTimestamp);

        const currentCycleId = sha256JsonPayload({
            schema_version: 1,
            preflight_sha256: currentPreflightSha256,
            compile_gate_timestamp: currentCompileTimestamp
        });
        const currentGroupFingerprint = sha256JsonPayload({
            schema_version: 1,
            parent_task_id: TASK_ID,
            snapshot_hash: currentSnapshotHash,
            cycle_id: currentCycleId,
            materialization_mode: 'grouped_by_parent'
        });
        const followUpArtifact = readJson(materialized.artifact_path);
        const materializationPolicy = followUpArtifact.materialization_policy as Record<string, unknown>;
        materializationPolicy.snapshot_hash = currentSnapshotHash;
        materializationPolicy.cycle_id = currentCycleId;
        materializationPolicy.group_fingerprint = currentGroupFingerprint;
        writeJson(materialized.artifact_path, followUpArtifact);

        const taskPath = path.join(repoRoot, 'TASK.md');
        const relabeledTaskText = fs.readFileSync(taskPath, 'utf8')
            .replace(/review_follow_up_group_fingerprint=[0-9a-f]{64}/u, `review_follow_up_group_fingerprint=${currentGroupFingerprint}`)
            .replace(/review_follow_up_snapshot_sha256=[0-9a-f]{64}/u, `review_follow_up_snapshot_sha256=${currentSnapshotHash}`)
            .replace(/review_follow_up_cycle=[0-9a-f]{64}/u, `review_follow_up_cycle=${currentCycleId}`);
        fs.writeFileSync(taskPath, relabeledTaskText, 'utf8');

        const childRow = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(childRow);
        const scope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, childRow);
        assert.equal(scope.status, 'invalid');
        assert.deepEqual(scope.files, []);
        assert.ok(scope.diagnostics.some((diagnostic) => /preflight|compile cycle/u.test(diagnostic)));
    });

    it('keeps grouped scope when the bounded parent timeline retains the latest compile', () => {
        const repoRoot = makeRepo();
        fs.mkdirSync(
            path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'task-events'),
            { recursive: true }
        );
        appendEvent(repoRoot, TASK_ID, 'HISTORICAL_PADDING', 'PASS', {
            payload: 'x'.repeat(2 * 1024 * 1024)
        });
        seedGroupedPreflight(repoRoot);
        const artifacts = seedReviewArtifacts(repoRoot);
        const materialized = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(materialized.status, 'MATERIALIZED', materialized.output_lines.join('\n'));

        const window = readTaskTimelineEventWindow(
            path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'task-events'), TASK_ID
        );
        assert.equal(window.truncated, true);
        assert.equal(window.invalidJson, false);
        assert.ok(window.events.some((event) => event.event_type === 'COMPILE_GATE_PASSED'));

        const childRow = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(childRow);
        const scope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, childRow);
        assert.equal(scope.status, 'valid', scope.diagnostics.join('\n'));
        assert.deepEqual(scope.files, [
            'src/gates/review/example.ts',
            'tests/node/gates/review/example.test.ts'
        ]);

        appendEvent(repoRoot, TASK_ID, 'RECENT_PADDING', 'PASS', {
            payload: 'y'.repeat(2 * 1024 * 1024)
        });
        const missingCompileScope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, childRow);
        assert.equal(missingCompileScope.status, 'invalid');
        assert.deepEqual(missingCompileScope.files, []);
    });

    it('groups deferred items into one snapshot-bound pending child and reruns idempotently', () => {
        const repoRoot = makeRepo();
        seedGroupedPreflight(repoRoot);
        const artifacts = seedReviewArtifacts(repoRoot);

        const materialized = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(materialized.status, 'MATERIALIZED', materialized.output_lines.join('\n'));
        assert.deepEqual(materialized.created_task_ids, [`${TASK_ID}-F1`]);
        const childRow = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(childRow);
        assert.equal(childRow.status, '🟦 TODO');
        assert.equal(childRow.profile, 'balanced');
        assert.match(childRow.notes, /review_follow_up_group_fingerprint=[0-9a-f]{64}/u);
        assert.match(childRow.notes, /review_follow_up_snapshot_sha256=a{64}/u);
        assert.match(childRow.notes, /review_follow_up_lane_binding=code:1:[0-9a-f]{64}:[0-9a-f]{64}\./u);
        assert.match(childRow.notes, /review_follow_up_task_profile=balanced/u);
        assert.match(childRow.notes, /review_follow_up_task_profile_source=one_level_lighter/u);
        assert.ok(childRow.notes.includes(
            `review_follow_up_lane_artifact=code:\`${normalizeForArtifact(path.relative(repoRoot, materialized.artifact_path))}\`.`
        ));

        const authenticatedScope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, childRow);
        assert.equal(authenticatedScope.status, 'valid', authenticatedScope.diagnostics.join('\n'));
        assert.deepEqual(authenticatedScope.files, [
            'src/gates/review/example.ts',
            'tests/node/gates/review/example.test.ts'
        ]);
        const configRoot = path.join(repoRoot, 'garda-agent-orchestrator', 'live', 'config');
        fs.mkdirSync(configRoot, { recursive: true });
        writeJson(path.join(configRoot, 'paths.json'), {
            protected_control_plane_roots: ['src/']
        });
        const baselineRoute = buildBaselineOnlyPreImplementationRoute({
            repoRoot,
            cliPrefix: 'node bin/garda.js',
            taskEntry: childRow,
            taskMode: {
                task_id: `${TASK_ID}-F1`,
                task_summary: childRow.title,
                provider: 'Codex',
                requested_depth: 2,
                orchestrator_work: false
            },
            preflight: {
                changed_files: [],
                zero_diff_guard: {
                    zero_diff_detected: true,
                    completion_requires_audited_no_op: true
                }
            },
            auditedNoOpPassed: false
        });
        assert.equal(baselineRoute?.nextGate, 'enter-task-mode');
        assert.match(baselineRoute?.reason || '', /protected orchestrator files/u);
        assert.ok(baselineRoute?.commands[0]?.command.includes('--orchestrator-work'));
        assert.ok(baselineRoute?.commands[0]?.command.includes('--planned-changed-file "src/gates/review/example.ts"'));
        assert.ok(baselineRoute?.commands[0]?.command.includes('--operator-confirmed yes'));
        // T-437-F1: the same protected scope is known before the first entry, so its first command declares it.
        // Under the self-guard of an installed project, entry refuses agent-declared orchestrator work outright.
        const guardedEntry = resolveNextStep({ repoRoot, taskId: `${TASK_ID}-F1` });
        assert.equal(guardedEntry.next_gate, 'operator-maintenance', guardedEntry.reason);
        assert.match(guardedEntry.reason,
            /The authenticated review follow-up scope includes protected Garda control-plane files: src\/gates\/review\/example\.ts\./u);
        assert.doesNotMatch(guardedEntry.commands[0]?.command || '', /enter-task-mode/u);
        // A Garda source checkout lets the agent declare orchestrator work with the operator's confirmation.
        const sourceCheckoutMarker = path.join(repoRoot, 'package.json');
        fs.writeFileSync(sourceCheckoutMarker, `${JSON.stringify({ name: 'garda-agent-orchestrator' })}\n`);
        const freshEntry = resolveNextStep({ repoRoot, taskId: `${TASK_ID}-F1` });
        fs.rmSync(sourceCheckoutMarker);
        assert.equal(freshEntry.next_gate, 'enter-task-mode', freshEntry.reason);
        assert.match(freshEntry.reason,
            /The authenticated review follow-up scope includes protected orchestrator files: src\/gates\/review\/example\.ts\./u);
        assert.equal(freshEntry.commands.length, 1);
        const freshEntryCommand = freshEntry.commands[0].command;
        assert.match(freshEntryCommand, / --orchestrator-work /u);
        assert.ok(freshEntryCommand.includes('--planned-changed-file "src/gates/review/example.ts"'), freshEntryCommand);
        assert.ok(freshEntryCommand.includes('--planned-changed-file "tests/node/gates/review/example.test.ts"'), freshEntryCommand);
        assert.match(freshEntryCommand, /--operator-confirmed yes --operator-confirmed-at-utc "<ISO-8601 timestamp>"/u);
        assert.doesNotMatch(freshEntryCommand, /--upgrade-existing-task-mode|--workflow-config-work/u);
        // The operator's confirmation is never supplied by the navigator or run by a composite.
        assert.equal(freshEntry.commands[0].execution_boundary, 'operator');
        const partialPlannedRoute = buildBaselineOnlyPreImplementationRoute({
            repoRoot,
            cliPrefix: 'node bin/garda.js',
            taskEntry: childRow,
            taskMode: {
                task_id: `${TASK_ID}-F1`,
                task_summary: childRow.title,
                provider: 'Codex',
                requested_depth: 2,
                orchestrator_work: false,
                planned_changed_files: ['docs/ordinary.md']
            },
            preflight: {
                changed_files: [],
                zero_diff_guard: {
                    zero_diff_detected: true,
                    completion_requires_audited_no_op: true
                }
            },
            auditedNoOpPassed: false
        });
        assert.equal(partialPlannedRoute?.nextGate, 'enter-task-mode');
        assert.ok(partialPlannedRoute?.commands[0]?.command.includes('--planned-changed-file "docs/ordinary.md"'));
        assert.ok(partialPlannedRoute?.commands[0]?.command.includes('--planned-changed-file "src/gates/review/example.ts"'));
        const auditedNoOpRoute = buildBaselineOnlyPreImplementationRoute({
            repoRoot,
            cliPrefix: 'node bin/garda.js',
            taskEntry: childRow,
            taskMode: {
                task_id: `${TASK_ID}-F1`,
                task_summary: childRow.title,
                provider: 'Codex',
                requested_depth: 2,
                orchestrator_work: false
            },
            preflight: {
                changed_files: [],
                zero_diff_guard: {
                    zero_diff_detected: true,
                    completion_requires_audited_no_op: true
                }
            },
            auditedNoOpPassed: true
        });
        assert.equal(auditedNoOpRoute?.nextGate, 'enter-task-mode');
        assert.ok(auditedNoOpRoute?.commands[0]?.command.includes('--orchestrator-work'));
        const changedPreflightRoute = buildBaselineOnlyPreImplementationRoute({
            repoRoot,
            cliPrefix: 'node bin/garda.js',
            taskEntry: childRow,
            taskMode: {
                task_id: `${TASK_ID}-F1`,
                task_summary: childRow.title,
                provider: 'Codex',
                requested_depth: 2,
                orchestrator_work: false
            },
            preflight: {
                changed_files: ['src/gates/review/example.ts'],
                zero_diff_guard: {
                    zero_diff_detected: false,
                    completion_requires_audited_no_op: false
                }
            },
            auditedNoOpPassed: false
        });
        assert.equal(changedPreflightRoute?.nextGate, 'enter-task-mode');
        assert.ok(changedPreflightRoute?.commands[0]?.command.includes('--orchestrator-work'));

        const artifact = readJson(materialized.artifact_path);
        assert.equal((artifact.materialization_policy as Record<string, unknown>).mode, 'grouped_by_parent');
        assert.equal((artifact.materialization_policy as Record<string, unknown>).task_profile, 'balanced');
        assert.equal((artifact.materialization_policy as Record<string, unknown>).task_profile_source, 'one_level_lighter');
        assert.equal((artifact.summary as Record<string, unknown>).created_task_count, 1);

        const dispositionArtifact = readJson(artifacts.dispositionArtifactPath);
        const matchesCurrentQueue = () => followUpArtifactMatchesCurrentTaskQueue({
            artifact: readJson(materialized.artifact_path),
            dispositionArtifact,
            dispositionArtifactSha256: artifacts.dispositionArtifactSha256,
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            expectedFollowUpCount: 1,
            materializationMode: 'grouped_by_parent',
            followUpArtifactPath: materialized.artifact_path
        });
        assert.equal(matchesCurrentQueue(), true);

        const originalFollowUpArtifact = fs.readFileSync(materialized.artifact_path, 'utf8');
        const substitutedValidationPath = path.join(
            path.dirname(artifacts.validationArtifactPath),
            `${TASK_ID}-${REVIEW_TYPE}-substituted-findings-validation.json`
        );
        fs.copyFileSync(artifacts.validationArtifactPath, substitutedValidationPath);
        const substitutedFollowUpArtifact = readJson(materialized.artifact_path);
        (substitutedFollowUpArtifact.source_validation as Record<string, unknown>).artifact_path =
            normalizeForArtifact(substitutedValidationPath);
        writeJson(materialized.artifact_path, substitutedFollowUpArtifact);
        assert.equal(matchesCurrentQueue(), true);
        const substitutedScope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, childRow);
        assert.equal(substitutedScope.status, 'invalid');
        assert.deepEqual(substitutedScope.files, []);
        fs.writeFileSync(materialized.artifact_path, originalFollowUpArtifact, 'utf8');

        const taskPath = path.join(repoRoot, 'TASK.md');
        const currentTaskText = fs.readFileSync(taskPath, 'utf8');
        const originalReceiptArtifact = fs.readFileSync(artifacts.receiptPath, 'utf8');
        const historicalSnapshotHash = 'b'.repeat(64);
        const historicalCycleId = 'c'.repeat(64);
        const historicalGroupFingerprint = sha256JsonPayload({
            schema_version: 1,
            parent_task_id: TASK_ID,
            snapshot_hash: historicalSnapshotHash,
            cycle_id: historicalCycleId,
            materialization_mode: 'grouped_by_parent'
        });
        const historicalFollowUpArtifact = JSON.parse(originalFollowUpArtifact) as Record<string, unknown>;
        const historicalMaterializationPolicy = historicalFollowUpArtifact.materialization_policy as Record<string, unknown>;
        historicalMaterializationPolicy.snapshot_hash = historicalSnapshotHash;
        historicalMaterializationPolicy.cycle_id = historicalCycleId;
        historicalMaterializationPolicy.group_fingerprint = historicalGroupFingerprint;
        writeJson(materialized.artifact_path, historicalFollowUpArtifact);
        const historicalTaskText = currentTaskText
            .replace(/review_follow_up_group_fingerprint=[0-9a-f]{64}/u, `review_follow_up_group_fingerprint=${historicalGroupFingerprint}`)
            .replace(/review_follow_up_snapshot_sha256=[0-9a-f]{64}/u, `review_follow_up_snapshot_sha256=${historicalSnapshotHash}`)
            .replace(/review_follow_up_cycle=[0-9a-f]{64}/u, `review_follow_up_cycle=${historicalCycleId}`);
        fs.writeFileSync(taskPath, historicalTaskText, 'utf8');
        const historicalChildRow = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(historicalChildRow);
        const historicalScope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, historicalChildRow);
        assert.equal(historicalScope.status, 'invalid');
        assert.deepEqual(historicalScope.files, []);
        fs.writeFileSync(materialized.artifact_path, originalFollowUpArtifact, 'utf8');
        fs.writeFileSync(taskPath, currentTaskText, 'utf8');
        const staleValidationPath = path.join(
            path.dirname(artifacts.validationArtifactPath),
            `${TASK_ID}-${REVIEW_TYPE}-stale-findings-validation.json`
        );
        const staleValidation = readJson(artifacts.validationArtifactPath);
        const staleValidationResult = staleValidation.validation_result as Record<string, unknown>;
        const staleInventory = staleValidationResult.normalized_inventory as Record<string, unknown>;
        const staleFindings = staleInventory.findings_by_severity as Record<string, Record<string, unknown>[]>;
        staleFindings.medium[0].evidence_locations = ['docs/reduced-safe-scope.md:1'];
        staleValidation.validation_result_sha256 = sha256JsonPayload(staleValidationResult);
        writeJson(staleValidationPath, staleValidation);
        const staleValidationArtifactSha256 = fileSha256(staleValidationPath);
        const staleValidationSnapshotPath = getReviewFindingsValidationArtifactSnapshotPath(
            staleValidationPath,
            staleValidationArtifactSha256
        );
        fs.copyFileSync(staleValidationPath, staleValidationSnapshotPath);

        const staleDispositionPath = path.join(
            path.dirname(artifacts.dispositionArtifactPath),
            `${TASK_ID}-${REVIEW_TYPE}-stale-findings-disposition.json`
        );
        const staleDisposition = readJson(artifacts.dispositionArtifactPath);
        const staleDispositionSourceValidation = staleDisposition.source_validation as Record<string, unknown>;
        staleDispositionSourceValidation.artifact_path = normalizeForArtifact(staleValidationPath);
        staleDispositionSourceValidation.artifact_sha256 = staleValidationArtifactSha256;
        staleDispositionSourceValidation.validation_result_sha256 = staleValidation.validation_result_sha256;
        writeJson(staleDispositionPath, staleDisposition);
        const staleDispositionArtifactSha256 = fileSha256(staleDispositionPath);
        const staleDispositionSnapshotPath = getReviewFindingsDispositionArtifactSnapshotPath(
            staleDispositionPath,
            staleDispositionArtifactSha256
        );
        fs.copyFileSync(staleDispositionPath, staleDispositionSnapshotPath);

        const substitutedReceipt = JSON.parse(originalReceiptArtifact) as Record<string, unknown>;
        const substitutedReceiptValidation = substitutedReceipt.review_findings_validation as Record<string, unknown>;
        substitutedReceiptValidation.artifact_path = normalizeForArtifact(staleValidationPath);
        substitutedReceiptValidation.artifact_sha256 = staleValidationArtifactSha256;
        substitutedReceiptValidation.snapshot_path = normalizeForArtifact(staleValidationSnapshotPath);
        substitutedReceiptValidation.snapshot_sha256 = staleValidationArtifactSha256;
        substitutedReceiptValidation.validation_result_sha256 = staleValidation.validation_result_sha256;
        const substitutedReceiptDisposition = substitutedReceipt.review_findings_disposition_artifact as Record<string, unknown>;
        substitutedReceiptDisposition.artifact_path = normalizeForArtifact(staleDispositionPath);
        substitutedReceiptDisposition.artifact_sha256 = staleDispositionArtifactSha256;
        substitutedReceiptDisposition.snapshot_path = normalizeForArtifact(staleDispositionSnapshotPath);
        substitutedReceiptDisposition.snapshot_sha256 = staleDispositionArtifactSha256;
        const substitutedReceiptContract = substitutedReceipt.review_output_contract as Record<string, unknown>;
        substitutedReceiptContract.validation_artifact_sha256 = staleValidationArtifactSha256;
        substitutedReceiptContract.validation_result_sha256 = staleValidation.validation_result_sha256;
        substitutedReceiptContract.disposition_artifact_sha256 = staleDispositionArtifactSha256;
        writeJson(artifacts.receiptPath, substitutedReceipt);
        const substitutedReceiptSha256 = fileSha256(artifacts.receiptPath);

        const staleFollowUp = JSON.parse(originalFollowUpArtifact) as Record<string, unknown>;
        const staleFollowUpSourceValidation = staleFollowUp.source_validation as Record<string, unknown>;
        staleFollowUpSourceValidation.artifact_path = normalizeForArtifact(staleValidationPath);
        staleFollowUpSourceValidation.artifact_sha256 = staleValidationArtifactSha256;
        staleFollowUpSourceValidation.validation_result_sha256 = staleValidation.validation_result_sha256;
        const staleFollowUpSourceDisposition = staleFollowUp.source_disposition as Record<string, unknown>;
        staleFollowUpSourceDisposition.artifact_path = normalizeForArtifact(staleDispositionPath);
        staleFollowUpSourceDisposition.artifact_sha256 = staleDispositionArtifactSha256;
        const staleFollowUpSourceReceipt = staleFollowUp.source_receipt as Record<string, unknown>;
        staleFollowUpSourceReceipt.receipt_sha256 = substitutedReceiptSha256;
        const staleDispositionItem = (staleDisposition.items as Record<string, unknown>[])[0];
        const staleFingerprint = sha256JsonPayload({
            schema_version: 1,
            parent_task_id: TASK_ID,
            review_type: REVIEW_TYPE,
            item_id: staleDispositionItem.id,
            item_kind: staleDispositionItem.kind,
            severity: staleDispositionItem.severity,
            action: staleDispositionItem.action,
            source_rule: staleDispositionItem.source_rule,
            validation_artifact_sha256: staleValidationArtifactSha256,
            validation_result_sha256: staleValidation.validation_result_sha256,
            disposition_artifact_sha256: staleDispositionArtifactSha256,
            disposition_result_sha256: staleDisposition.disposition_result_sha256
        });
        ((staleFollowUp.items as Record<string, unknown>[])[0]).fingerprint = staleFingerprint;
        writeJson(materialized.artifact_path, staleFollowUp);
        const staleItemFingerprintsSha256 = sha256JsonPayload([staleFingerprint]);
        const staleSourceBindingSha256 = sha256JsonPayload({
            schema_version: 1,
            review_type: REVIEW_TYPE,
            validation_artifact_sha256: staleValidationArtifactSha256,
            validation_result_sha256: staleValidation.validation_result_sha256,
            receipt_sha256: substitutedReceiptSha256,
            disposition_artifact_sha256: staleDispositionArtifactSha256,
            disposition_result_sha256: staleDisposition.disposition_result_sha256
        });
        const substitutedTaskText = currentTaskText.replace(
            /review_follow_up_lane_binding=code:1:[0-9a-f]{64}:[0-9a-f]{64}\./u,
            `review_follow_up_lane_binding=code:1:${staleItemFingerprintsSha256}:${staleSourceBindingSha256}.`
        );
        assert.notEqual(substitutedTaskText, currentTaskText);
        fs.writeFileSync(taskPath, substitutedTaskText, 'utf8');
        assert.equal(followUpArtifactMatchesCurrentTaskQueue({
            artifact: staleFollowUp,
            dispositionArtifact: staleDisposition,
            dispositionArtifactSha256: staleDispositionArtifactSha256,
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            expectedFollowUpCount: 1,
            materializationMode: 'grouped_by_parent',
            followUpArtifactPath: materialized.artifact_path
        }), true);
        const substitutedDispositionScope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, childRow);
        assert.equal(substitutedDispositionScope.status, 'invalid');
        assert.deepEqual(substitutedDispositionScope.files, []);
        assert.ok(substitutedDispositionScope.diagnostics.some((diagnostic) => (
            /receipt|validation source binding|disposition/u.test(diagnostic)
        )));
        fs.writeFileSync(materialized.artifact_path, originalFollowUpArtifact, 'utf8');
        fs.writeFileSync(artifacts.receiptPath, originalReceiptArtifact, 'utf8');
        fs.writeFileSync(taskPath, currentTaskText, 'utf8');

        const missingLaneTaskText = currentTaskText
            .replace(/review_follow_up_lane_binding=code:[^|]+?\.\s*/u, '')
            .replace(/review_follow_up_lane_artifact=code:`[^`]+`\.\s*/u, '');
        assert.notEqual(missingLaneTaskText, currentTaskText);
        fs.writeFileSync(taskPath, missingLaneTaskText, 'utf8');
        const missingLaneRow = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(missingLaneRow);
        const missingLaneScope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, missingLaneRow);
        assert.equal(missingLaneScope.status, 'invalid');
        assert.deepEqual(missingLaneScope.files, []);
        const missingLaneRoute = buildBaselineOnlyPreImplementationRoute({
            repoRoot,
            cliPrefix: 'node bin/garda.js',
            taskEntry: missingLaneRow,
            taskMode: {
                task_id: `${TASK_ID}-F1`,
                task_summary: missingLaneRow.title,
                provider: 'Codex',
                requested_depth: 2,
                orchestrator_work: false
            },
            preflight: {
                changed_files: [],
                zero_diff_guard: {
                    zero_diff_detected: true,
                    completion_requires_audited_no_op: true
                }
            },
            auditedNoOpPassed: false
        });
        assert.equal(missingLaneRoute?.nextGate, 'follow-up-scope-evidence');
        assert.deepEqual(missingLaneRoute?.commands, []);
        const missingLaneAuditedNoOpRoute = buildBaselineOnlyPreImplementationRoute({
            repoRoot,
            cliPrefix: 'node bin/garda.js',
            taskEntry: missingLaneRow,
            taskMode: {
                task_id: `${TASK_ID}-F1`,
                task_summary: missingLaneRow.title,
                provider: 'Codex',
                requested_depth: 2,
                orchestrator_work: false
            },
            preflight: {
                changed_files: [],
                zero_diff_guard: {
                    zero_diff_detected: true,
                    completion_requires_audited_no_op: true
                }
            },
            auditedNoOpPassed: true
        });
        assert.equal(missingLaneAuditedNoOpRoute?.nextGate, 'follow-up-scope-evidence');
        assert.deepEqual(missingLaneAuditedNoOpRoute?.commands, []);
        const missingLaneChangedPreflightRoute = buildBaselineOnlyPreImplementationRoute({
            repoRoot,
            cliPrefix: 'node bin/garda.js',
            taskEntry: missingLaneRow,
            taskMode: {
                task_id: `${TASK_ID}-F1`,
                task_summary: missingLaneRow.title,
                provider: 'Codex',
                requested_depth: 2,
                orchestrator_work: false
            },
            preflight: {
                changed_files: ['src/gates/review/example.ts'],
                zero_diff_guard: {
                    zero_diff_detected: false,
                    completion_requires_audited_no_op: false
                }
            },
            auditedNoOpPassed: false
        });
        assert.equal(missingLaneChangedPreflightRoute?.nextGate, 'follow-up-scope-evidence');
        assert.deepEqual(missingLaneChangedPreflightRoute?.commands, []);
        fs.writeFileSync(taskPath, currentTaskText, 'utf8');

        fs.writeFileSync(
            taskPath,
            currentTaskText.replace(
                /review_follow_up_group_fingerprint=[0-9a-f]{64}/u,
                `review_follow_up_group_fingerprint=${'0'.repeat(64)}`
            ),
            'utf8'
        );
        assert.equal(matchesCurrentQueue(), false);
        const tamperedScope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, childRow);
        assert.equal(tamperedScope.status, 'invalid');
        assert.deepEqual(tamperedScope.files, []);
        fs.writeFileSync(taskPath, currentTaskText, 'utf8');

        const rerun = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(rerun.status, 'ALREADY_MATERIALIZED', rerun.output_lines.join('\n'));
        assert.deepEqual(rerun.reused_task_ids, [`${TASK_ID}-F1`]);
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);

        const testArtifacts = seedReviewArtifacts(repoRoot, {
            reviewType: 'test',
            title: 'Deferred test-lane finding',
            followUpSeverity: 'medium'
        });
        const secondLane = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: 'test',
            dispositionArtifactPath: testArtifacts.dispositionArtifactPath
        });
        assert.equal(secondLane.status, 'ALREADY_MATERIALIZED', secondLane.output_lines.join('\n')
            + '\n' + resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, childRow).diagnostics.join('\n'));
        assert.deepEqual(secondLane.reused_task_ids, [`${TASK_ID}-F1`]);
        const updatedChild = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(updatedChild);
        assert.equal(updatedChild.priority, 'P2');
        assert.match(updatedChild.notes, /review_follow_up_lane_binding=code:1:[0-9a-f]{64}:[0-9a-f]{64}\./u);
        assert.match(updatedChild.notes, /review_follow_up_lane_binding=test:1:[0-9a-f]{64}:[0-9a-f]{64}\./u);
        assert.equal((updatedChild.notes.match(/review_follow_up_lane_binding=/gu) || []).length, 2);
        assert.ok(updatedChild.notes.includes(
            `review_follow_up_lane_artifact=code:\`${normalizeForArtifact(path.relative(repoRoot, materialized.artifact_path))}\`.`
        ));
        assert.ok(updatedChild.notes.includes(
            `review_follow_up_lane_artifact=test:\`${normalizeForArtifact(path.relative(repoRoot, secondLane.artifact_path))}\`.`
        ));
        const updatedParent = rowFor(repoRoot, TASK_ID);
        assert.ok(updatedParent);
        assert.ok(updatedParent.notes.includes(
            `artifact \`${normalizeForArtifact(secondLane.artifact_path)}\`.`
        ));
        assert.equal((updatedChild.notes.match(/review_follow_up_lane_artifact=/gu) || []).length, 2);
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
        const twoLaneTaskText = fs.readFileSync(taskPath, 'utf8');
        const narrowedLaneTaskText = twoLaneTaskText
            .replace(/review_follow_up_lane_binding=code:[^|]+?\.\s*/u, '')
            .replace(/review_follow_up_lane_artifact=code:`[^`]+`\.\s*/u, '');
        assert.notEqual(narrowedLaneTaskText, twoLaneTaskText);
        fs.writeFileSync(taskPath, narrowedLaneTaskText, 'utf8');
        const narrowedLaneRow = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(narrowedLaneRow);
        const narrowedLaneScope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, narrowedLaneRow);
        assert.equal(narrowedLaneScope.status, 'invalid');
        assert.deepEqual(narrowedLaneScope.files, []);
        fs.writeFileSync(taskPath, twoLaneTaskText, 'utf8');

        seedGroupedPreflight(repoRoot, '2026-07-17T13:30:00.000Z');
        const staleCycle = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(staleCycle.status, 'BLOCKED');
        assert.ok(
            staleCycle.violations.some((violation) => violation.includes('compile gate timestamp mismatch')),
            staleCycle.violations.join('\n')
        );
        const nextCycleArtifacts = seedReviewArtifacts(repoRoot);
        const nextCycle = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: nextCycleArtifacts.dispositionArtifactPath
        });
        assert.equal(nextCycle.status, 'BLOCKED', nextCycle.output_lines.join('\n'));
        assert.deepEqual(nextCycle.created_task_ids, []);
        assert.equal(fs.readFileSync(taskPath, 'utf8'), twoLaneTaskText);
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
    });

    it('materializes inherited, fixed, and safe fallback child profiles', () => {
        const scenarios = [
            {
                taskId: 'T-FOLLOWUP-INHERIT',
                parentProfile: 'strict',
                expectedProfile: 'strict',
                source: 'inherit_parent' as const,
                configuredMode: 'inherit_parent' as const
            },
            {
                taskId: 'T-FOLLOWUP-FIXED',
                parentProfile: 'strict',
                expectedProfile: 'fast',
                source: 'fixed_profile' as const,
                configuredMode: 'fixed_profile' as const
            },
            {
                taskId: 'T-FOLLOWUP-CUSTOM',
                parentProfile: 'custom-review',
                expectedProfile: 'custom-review',
                source: 'safe_inherit_parent' as const,
                configuredMode: 'one_level_lighter' as const
            }
        ];

        for (const scenario of scenarios) {
            const repoRoot = makeRepo(scenario.taskId, scenario.parentProfile);
            seedGroupedPreflightForTask(repoRoot, scenario.taskId, {
                parent_profile: scenario.parentProfile,
                profile: scenario.expectedProfile,
                source: scenario.source,
                configured_mode: scenario.configuredMode,
                diagnostics: [`Resolved ${scenario.source}.`]
            });
            const artifacts = seedReviewArtifacts(repoRoot, { taskId: scenario.taskId });

            const materialized = materializeReviewFindingsFollowUpTasks({
                repoRoot,
                taskId: scenario.taskId,
                reviewType: REVIEW_TYPE,
                dispositionArtifactPath: artifacts.dispositionArtifactPath
            });

            assert.equal(materialized.status, 'MATERIALIZED', materialized.output_lines.join('\n'));
            const childTaskId = `${scenario.taskId}-F1`;
            const childRow = rowFor(repoRoot, childTaskId);
            assert.ok(childRow);
            assert.equal(childRow.profile, scenario.expectedProfile);
            assert.match(childRow.notes, new RegExp(`review_follow_up_task_profile=${scenario.expectedProfile}`, 'u'));
            assert.match(childRow.notes, new RegExp(`review_follow_up_task_profile_source=${scenario.source}`, 'u'));
            const artifact = readJson(materialized.artifact_path);
            const materializationPolicy = artifact.materialization_policy as Record<string, unknown>;
            assert.equal(materializationPolicy.task_profile, scenario.expectedProfile);
            assert.equal(materializationPolicy.task_profile_source, scenario.source);
        }
    });

    it('recovers from a missing canonical lower profile with the frozen safe fallback', () => {
        const taskId = 'T-FOLLOWUP-SAFE-FALLBACK';
        const parentProfile = 'custom-review';
        const repoRoot = makeRepo(taskId, parentProfile);
        seedGroupedPreflightForTask(repoRoot, taskId, {
            parent_profile: parentProfile,
            profile: parentProfile,
            source: 'safe_inherit_parent',
            configured_mode: 'one_level_lighter',
            diagnostics: ['No canonical lower profile exists; safely inherited the parent profile.']
        });
        const artifacts = seedReviewArtifacts(repoRoot, { taskId });

        const materialized = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(materialized.status, 'MATERIALIZED', materialized.output_lines.join('\n'));
        const childRow = rowFor(repoRoot, `${taskId}-F1`);
        assert.ok(childRow);
        assert.equal(childRow.profile, parentProfile);
        assert.match(childRow.notes, /review_follow_up_task_profile_source=safe_inherit_parent/u);
    });

    it('keeps representative large grouped materialization bounded and deterministic', () => {
        const repoRoot = makeRepo();
        seedGroupedPreflight(repoRoot);
        const artifacts = seedReviewArtifacts(repoRoot);
        const itemCount = 200;
        const itemIds = Array.from({ length: itemCount }, (_, index) => `F-${String(index + 1).padStart(3, '0')}`);
        const validation = readJson(artifacts.validationArtifactPath);
        const validationResult = validation.validation_result as Record<string, unknown>;
        const inventory = validationResult.normalized_inventory as Record<string, unknown>;
        const findingsBySeverity = inventory.findings_by_severity as Record<string, unknown>;
        findingsBySeverity.medium = itemIds.map((id, index) => ({
            id,
            severity: 'medium',
            title: `Grouped deferred finding ${index + 1}`,
            description: `Grouped deferred finding ${index + 1} must retain its source metadata.`,
            evidence_locations: [`src/gates/review/grouped-evidence-${index + 1}.ts:10`],
            coverage_obligation_ids: [`C-${String(index + 1).padStart(3, '0')}`]
        }));
        inventory.finding_count = itemCount;
        validationResult.evidence_diagnostics = {
            validation_note_evidence_locations: [],
            coverage_evidence_locations: [],
            finding_evidence_locations: itemIds.map((_, index) => `src/gates/review/grouped-evidence-${index + 1}.ts:10`),
            residual_risk_evidence_locations: [],
            total_evidence_locations: itemCount
        };
        validation.validation_result_sha256 = sha256JsonPayload(validation.validation_result);
        writeJson(artifacts.validationArtifactPath, validation);
        const validationArtifactSha256 = fileSha256(artifacts.validationArtifactPath);

        const disposition = buildReviewFindingsDispositionArtifact({
            taskId: TASK_ID, reviewType: REVIEW_TYPE,
            validationArtifact: validation as unknown as ReviewFindingsValidationArtifact,
            validationArtifactPath: artifacts.validationArtifactPath,
            validationArtifactSha256,
            policyResolution: resolveLockedReviewFindingPolicyFromReceiptDispositionEvidence(readJson(artifacts.receiptPath))
        });
        writeJson(artifacts.dispositionArtifactPath, disposition);
        const dispositionArtifactSha256 = fileSha256(artifacts.dispositionArtifactPath);

        const receipt = readJson(artifacts.receiptPath);
        receipt.review_findings_disposition = disposition.disposition_result;
        const receiptValidation = receipt.review_findings_validation as Record<string, unknown>;
        receiptValidation.artifact_sha256 = validationArtifactSha256;
        receiptValidation.validation_result_sha256 = validation.validation_result_sha256;
        const receiptDisposition = receipt.review_findings_disposition_artifact as Record<string, unknown>;
        receiptDisposition.artifact_sha256 = dispositionArtifactSha256;
        receiptDisposition.disposition_result_sha256 = disposition.disposition_result_sha256;
        receiptDisposition.follow_up_pending_count = itemCount;
        const receiptContract = receipt.review_output_contract as Record<string, unknown>;
        receiptContract.validation_artifact_sha256 = validationArtifactSha256;
        receiptContract.validation_result_sha256 = validation.validation_result_sha256;
        receiptContract.disposition_artifact_sha256 = dispositionArtifactSha256;
        receiptContract.disposition_result_sha256 = disposition.disposition_result_sha256;
        const validationSnapshotPath = getReviewFindingsValidationArtifactSnapshotPath(
            artifacts.validationArtifactPath, validationArtifactSha256
        );
        fs.copyFileSync(artifacts.validationArtifactPath, validationSnapshotPath);
        receiptValidation.snapshot_path = normalizeForArtifact(validationSnapshotPath);
        receiptValidation.snapshot_sha256 = validationArtifactSha256;
        const dispositionSnapshotPath = getReviewFindingsDispositionArtifactSnapshotPath(
            artifacts.dispositionArtifactPath, dispositionArtifactSha256
        );
        fs.copyFileSync(artifacts.dispositionArtifactPath, dispositionSnapshotPath);
        receiptDisposition.snapshot_path = normalizeForArtifact(dispositionSnapshotPath);
        receiptDisposition.snapshot_sha256 = dispositionArtifactSha256;
        persistFollowUpReceiptEvent(repoRoot, artifacts, receipt);

        const startedAt = process.hrtime.bigint();
        const materialized = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;

        assert.equal(materialized.status, 'MATERIALIZED', materialized.output_lines.join('\n'));
        assert.ok(elapsedMs < 10_000, `grouped materialization took ${elapsedMs.toFixed(1)}ms`);
        const childRow = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(childRow);
        assert.ok(childRow.notes.length < 1000, childRow.notes);
        assert.match(childRow.notes, /review_follow_up_lane_binding=code:200:[0-9a-f]{64}:[0-9a-f]{64}\./u);
        assert.match(childRow.notes, /review_follow_up_lane_artifact=code:`[^`]+`\./u);
        assert.doesNotMatch(childRow.notes, /Grouped deferred finding 200/u);
        assert.doesNotMatch(childRow.notes, /grouped-evidence-200/u);

        const followUpArtifact = readJson(materialized.artifact_path);
        const materializedItems = followUpArtifact.items as Array<Record<string, unknown>>;
        assert.equal(materializedItems.length, itemCount);
        assert.equal(materializedItems[199].source_item_id, 'F-200');
        assert.deepEqual(materializedItems[199].evidence_locations, ['src/gates/review/grouped-evidence-200.ts:10']);
        assert.equal((followUpArtifact.source_validation as Record<string, unknown>).artifact_sha256, validationArtifactSha256);
        assert.equal((followUpArtifact.source_disposition as Record<string, unknown>).artifact_sha256, dispositionArtifactSha256);
        assert.equal((followUpArtifact.source_receipt as Record<string, unknown>).receipt_sha256, fileSha256(artifacts.receiptPath));

        const stableMaterializationItems = (items: unknown): string => JSON.stringify(
            (Array.isArray(items) ? items : []).map((item) => Object.fromEntries(
                Object.entries(item as Record<string, unknown>)
                    .filter(([key]) => key !== 'materialization_status')
            ))
        );
        const firstMaterializationItems = stableMaterializationItems(followUpArtifact.items);
        const rerunStartedAt = process.hrtime.bigint();
        const rerun = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        const rerunElapsedMs = Number(process.hrtime.bigint() - rerunStartedAt) / 1_000_000;
        assert.equal(rerun.status, 'ALREADY_MATERIALIZED', rerun.output_lines.join('\n'));
        assert.ok(rerunElapsedMs < 10_000, `grouped materialization rerun took ${rerunElapsedMs.toFixed(1)}ms`);
        assert.equal(stableMaterializationItems(readJson(materialized.artifact_path).items), firstMaterializationItems);
    });

    it('uses the canonical compile timeline timestamp when the artifact timestamp differs', () => {
        const repoRoot = makeRepo();
        const timelineTimestamp = '2026-07-17T12:30:00.000Z';
        seedGroupedPreflight(repoRoot, timelineTimestamp, '2026-07-17T12:30:00.999Z');
        const artifacts = seedReviewArtifacts(repoRoot);

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'MATERIALIZED', result.violations.join('\n'));
        const artifact = readJson(result.artifact_path);
        assert.equal(
            (artifact.materialization_policy as Record<string, unknown>).compile_gate_timestamp,
            timelineTimestamp
        );
    });

    it('blocks explicit grouped mode when its current compile-cycle binding is missing', () => {
        const repoRoot = makeRepo();
        seedGroupedPreflight(repoRoot);
        const artifacts = seedReviewArtifacts(repoRoot);
        fs.rmSync(
            path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'reviews', `${TASK_ID}-compile-gate.json`),
            { force: true }
        );

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'BLOCKED');
        assert.ok(
            result.violations.some((violation) => violation.includes('current materialization cycle is incomplete')),
            result.violations.join('\n')
        );
        assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
        const artifact = readJson(result.artifact_path);
        assert.equal((artifact.materialization_policy as Record<string, unknown>).mode, 'grouped_by_parent');
    });

    it('blocks grouped materialization until every current required review lane is complete', () => {
        const repoRoot = makeRepo();
        seedGroupedPreflight(repoRoot);
        const reviewsRoot = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'reviews');
        const preflightPath = path.join(reviewsRoot, `${TASK_ID}-preflight.json`);
        const preflight = readJson(preflightPath);
        preflight.required_reviews = { code: true, test: true };
        writeJson(preflightPath, preflight);
        const compileGatePath = path.join(reviewsRoot, `${TASK_ID}-compile-gate.json`);
        const compileGate = readJson(compileGatePath);
        compileGate.preflight_hash_sha256 = fileSha256(preflightPath);
        writeJson(compileGatePath, compileGate);
        const artifacts = seedReviewArtifacts(repoRoot);

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'BLOCKED');
        assert.ok(
            result.violations.some((violation) => violation.includes("required review lane 'test' is not complete")),
            result.violations.join('\n')
        );
        assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
    });

    it('blocks direct grouped materialization when ready review artifacts lack independent attestation', () => {
        const repoRoot = makeRepo();
        seedGroupedPreflight(repoRoot);
        const reviewsRoot = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'reviews');
        const preflightPath = path.join(reviewsRoot, `${TASK_ID}-preflight.json`);
        const preflight = readJson(preflightPath);
        preflight.required_reviews = { code: true };
        writeJson(preflightPath, preflight);
        const compileGatePath = path.join(reviewsRoot, `${TASK_ID}-compile-gate.json`);
        const compileGate = readJson(compileGatePath);
        compileGate.preflight_hash_sha256 = fileSha256(preflightPath);
        writeJson(compileGatePath, compileGate);
        const artifacts = seedReviewArtifacts(repoRoot, { includeGroupedAttestation: false });

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'BLOCKED');
        assert.ok(
            result.violations.some((violation) => (
                violation.includes("required review lane 'code'")
                && violation.includes('independently attested evidence')
            )),
            result.violations.join('\n')
        );
        assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
    });

    it('blocks grouped materialization for a lane outside current required_reviews', () => {
        const repoRoot = makeRepo();
        seedGroupedPreflight(repoRoot);
        const reviewsRoot = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'reviews');
        const preflightPath = path.join(reviewsRoot, `${TASK_ID}-preflight.json`);
        const preflight = readJson(preflightPath);
        preflight.required_reviews = { code: true };
        writeJson(preflightPath, preflight);
        const compileGatePath = path.join(reviewsRoot, `${TASK_ID}-compile-gate.json`);
        const compileGate = readJson(compileGatePath);
        compileGate.preflight_hash_sha256 = fileSha256(preflightPath);
        writeJson(compileGatePath, compileGate);
        seedReviewArtifacts(repoRoot);
        const testArtifacts = seedReviewArtifacts(repoRoot, { reviewType: 'test' });

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: 'test',
            dispositionArtifactPath: testArtifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'BLOCKED');
        assert.ok(
            result.violations.some((violation) => violation.includes("lane 'test' is not configured in current required_reviews")),
            result.violations.join('\n')
        );
        assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
    });

    it('preserves fix_now disposition items as blocked without creating follow-up tasks', () => {
        const repoRoot = makeRepo();
        const artifacts = seedReviewArtifacts(repoRoot);
        const disposition = readJson(artifacts.dispositionArtifactPath);
        const policy = disposition.policy as Record<string, unknown>;
        const reviewFindingPolicy = (policy.review_finding_policy as Record<string, unknown>);
        const policyFindings = reviewFindingPolicy.findings as Record<string, unknown>;
        policyFindings.medium = 'fix_now';
        disposition.disposition_result = {
            findings: {
                critical: { action: 'fix_now', ids: [] },
                high: { action: 'fix_now', ids: [] },
                medium: { action: 'fix_now', ids: ['F-001'] },
                low: { action: 'ignore', ids: [] }
            },
            residual_risks: { action: 'ignore', ids: [] },
            counts_by_action: {
                fix_now: 1,
                create_follow_up: 0,
                ignore: 0
            },
            blocking_count: 1,
            verdict: 'fix_required'
        };
        disposition.disposition_result_sha256 = sha256JsonPayload(disposition.disposition_result);
        const dispositionItems = disposition.items as Array<Record<string, unknown>>;
        dispositionItems[0].action = 'fix_now';
        dispositionItems[0].blocking = true;
        dispositionItems[0].materialization_status = 'requires_fix_now';
        disposition.summary = {
            item_count: 1,
            fix_now_count: 1,
            follow_up_pending_count: 0,
            ignored_count: 0,
            blocking_count: 1,
            non_blocking_count: 0
        };
        writeJson(artifacts.dispositionArtifactPath, disposition);
        const dispositionArtifactSha256 = fileSha256(artifacts.dispositionArtifactPath);
        const receipt = readJson(artifacts.receiptPath);
        receipt.review_findings_disposition = disposition.disposition_result;
        const receiptDisposition = receipt.review_findings_disposition_artifact as Record<string, unknown>;
        receiptDisposition.artifact_sha256 = dispositionArtifactSha256;
        receiptDisposition.disposition_result_sha256 = disposition.disposition_result_sha256;
        receiptDisposition.follow_up_pending_count = 0;
        receiptDisposition.blocking_count = 1;
        const contract = receipt.review_output_contract as Record<string, unknown>;
        contract.disposition_artifact_sha256 = dispositionArtifactSha256;
        contract.disposition_result_sha256 = disposition.disposition_result_sha256;
        writeJson(artifacts.receiptPath, receipt);

        const canonicalPath = artifacts.dispositionArtifactPath.replace(/-findings-disposition\.json$/u, '-findings-follow-ups.json');
        const canonicalBytes = Buffer.from('preserved canonical provenance');
        fs.writeFileSync(canonicalPath, canonicalBytes);
        const taskPath = path.join(repoRoot, 'TASK.md');
        const queue = fs.readFileSync(taskPath, 'utf8');
        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'BLOCKED', result.output_lines.join('\n'));
        assert.deepEqual(result.created_task_ids, []);
        assert.deepEqual(result.reused_task_ids, []);
        assert.deepEqual(result.violations, []);
        assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
        const artifact = readJson(result.artifact_path);
        const artifactItems = artifact.items as Array<Record<string, unknown>>;
        const summary = artifact.summary as Record<string, unknown>;
        assert.equal(artifact.status, 'BLOCKED');
        assert.equal(artifactItems[0].materialization_status, 'requires_fix_now');
        assert.equal(artifactItems[0].task_id, null);
        assert.equal(summary.follow_up_obligation_count, 0);
        assert.equal(summary.blocked_task_count, 1);
        assert.equal(summary.not_required_count, 0);
        assert.notEqual(result.artifact_path, normalizeForArtifact(canonicalPath));
        assert.deepEqual(fs.readFileSync(canonicalPath), canonicalBytes);
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
        fs.unlinkSync(canonicalPath);
        const outsideRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'garda-fix-now-outside-'));
        tempRoots.push(outsideRoot);
        const outsidePath = path.join(outsideRoot, 'preserved.txt');
        fs.writeFileSync(outsidePath, canonicalBytes);
        fs.linkSync(outsidePath, canonicalPath);
        const linkedResult = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE, dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(linkedResult.status, 'BLOCKED', linkedResult.output_lines.join('\n'));
        assert.notEqual(linkedResult.artifact_path, normalizeForArtifact(canonicalPath));
        assert.deepEqual(fs.readFileSync(outsidePath), canonicalBytes);
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
    });

    it('rolls back deferred child creation when canonical publication targets a hard link', () => {
        const repoRoot = makeRepo();
        const artifacts = seedReviewArtifacts(repoRoot);
        const canonicalPath = artifacts.dispositionArtifactPath.replace(/-findings-disposition\.json$/u, '-findings-follow-ups.json');
        const outsideRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'garda-publish-outside-'));
        tempRoots.push(outsideRoot);
        const outsidePath = path.join(outsideRoot, 'preserved.txt');
        fs.writeFileSync(outsidePath, 'preserved outside data');
        fs.linkSync(outsidePath, canonicalPath);
        const taskPath = path.join(repoRoot, 'TASK.md');
        const queue = fs.readFileSync(taskPath, 'utf8');
        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE, dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(result.status, 'BLOCKED', result.output_lines.join('\n'));
        assert.equal(fs.readFileSync(outsidePath, 'utf8'), 'preserved outside data');
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
        assert.deepEqual(result.created_task_ids, []);
        assert.notEqual(result.artifact_path, normalizeForArtifact(canonicalPath));
        assert.equal(readJson(result.artifact_path).status, 'BLOCKED');
    });

    it('blocks mixed fix_now and follow-up dispositions before mutating TASK.md', () => {
        const repoRoot = makeRepo();
        const artifacts = seedReviewArtifacts(repoRoot, { includeFixNowFinding: true });
        const taskPath = path.join(repoRoot, 'TASK.md');
        const taskBefore = fs.readFileSync(taskPath, 'utf8');

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'BLOCKED', result.output_lines.join('\n'));
        assert.deepEqual(result.created_task_ids, []);
        assert.deepEqual(result.reused_task_ids, []);
        assert.equal(fs.readFileSync(taskPath, 'utf8'), taskBefore);
        assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
        const artifact = readJson(result.artifact_path);
        const artifactItems = artifact.items as Array<Record<string, unknown>>;
        const followUpItem = artifactItems.find((item) => item.source_item_id === 'F-001');
        const fixNowItem = artifactItems.find((item) => item.source_item_id === 'F-002');
        assert.equal(followUpItem?.materialization_status, 'blocked');
        assert.equal(followUpItem?.task_id, null);
        assert.equal(fixNowItem?.materialization_status, 'requires_fix_now');
        assert.equal(fixNowItem?.task_id, null);
    });

    it('records ignore-only disposition items as not required without creating follow-up tasks', () => {
        const repoRoot = makeRepo();
        const artifacts = seedReviewArtifacts(repoRoot);
        const disposition = readJson(artifacts.dispositionArtifactPath);
        const policy = disposition.policy as Record<string, unknown>;
        const reviewFindingPolicy = policy.review_finding_policy as Record<string, unknown>;
        const policyFindings = reviewFindingPolicy.findings as Record<string, unknown>;
        policyFindings.medium = 'ignore';
        disposition.disposition_result = {
            findings: {
                critical: { action: 'fix_now', ids: [] },
                high: { action: 'fix_now', ids: [] },
                medium: { action: 'ignore', ids: ['F-001'] },
                low: { action: 'ignore', ids: [] }
            },
            residual_risks: { action: 'ignore', ids: [] },
            counts_by_action: {
                fix_now: 0,
                create_follow_up: 0,
                ignore: 1
            },
            blocking_count: 0,
            verdict: 'no_action_required'
        };
        disposition.disposition_result_sha256 = sha256JsonPayload(disposition.disposition_result);
        const dispositionItems = disposition.items as Array<Record<string, unknown>>;
        dispositionItems[0].action = 'ignore';
        dispositionItems[0].blocking = false;
        dispositionItems[0].materialization_status = 'audited_ignored';
        disposition.summary = {
            item_count: 1,
            fix_now_count: 0,
            follow_up_pending_count: 0,
            ignored_count: 1,
            blocking_count: 0,
            non_blocking_count: 1
        };
        writeJson(artifacts.dispositionArtifactPath, disposition);
        const dispositionArtifactSha256 = fileSha256(artifacts.dispositionArtifactPath);
        const receipt = readJson(artifacts.receiptPath);
        receipt.review_findings_disposition = disposition.disposition_result;
        const receiptDisposition = receipt.review_findings_disposition_artifact as Record<string, unknown>;
        receiptDisposition.artifact_sha256 = dispositionArtifactSha256;
        receiptDisposition.disposition_result_sha256 = disposition.disposition_result_sha256;
        receiptDisposition.follow_up_pending_count = 0;
        receiptDisposition.blocking_count = 0;
        const contract = receipt.review_output_contract as Record<string, unknown>;
        contract.disposition_artifact_sha256 = dispositionArtifactSha256;
        contract.disposition_result_sha256 = disposition.disposition_result_sha256;
        writeJson(artifacts.receiptPath, receipt);

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'NOT_REQUIRED', result.output_lines.join('\n'));
        assert.deepEqual(result.created_task_ids, []);
        assert.deepEqual(result.reused_task_ids, []);
        assert.deepEqual(result.violations, []);
        assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
        const artifact = readJson(result.artifact_path);
        const artifactItems = artifact.items as Array<Record<string, unknown>>;
        const summary = artifact.summary as Record<string, unknown>;
        assert.equal(artifact.status, 'NOT_REQUIRED');
        assert.equal(artifactItems[0].materialization_status, 'not_required');
        assert.equal(artifactItems[0].task_id, null);
        assert.equal(summary.follow_up_obligation_count, 0);
        assert.equal(summary.blocked_task_count, 0);
        assert.equal(summary.not_required_count, 1);
    });

    it('creates a follow-up task for residual risk disposition items', () => {
        const repoRoot = makeRepo();
        const artifacts = seedReviewArtifacts(repoRoot);
        const validation = readJson(artifacts.validationArtifactPath);
        const validationResult = validation.validation_result as Record<string, unknown>;
        validationResult.normalized_inventory = {
            finding_count: 0,
            residual_risk_count: 1,
            findings_by_severity: emptyFindingsBySeverity(),
            residual_risks: [{
                id: 'R-001',
                description: 'Residual deployment risk needs owner confirmation before closeout.',
                evidence_locations: ['src/gates/review/residual-risk.ts:12']
            }]
        };
        validationResult.evidence_diagnostics = {
            validation_note_evidence_locations: [],
            coverage_evidence_locations: [],
            finding_evidence_locations: [],
            residual_risk_evidence_locations: ['src/gates/review/residual-risk.ts:12'],
            total_evidence_locations: 1
        };
        validation.validation_result_sha256 = sha256JsonPayload(validationResult);
        writeJson(artifacts.validationArtifactPath, validation);
        const validationArtifactSha256 = fileSha256(artifacts.validationArtifactPath);

        const disposition = readJson(artifacts.dispositionArtifactPath);
        const sourceValidation = disposition.source_validation as Record<string, unknown>;
        sourceValidation.artifact_sha256 = validationArtifactSha256;
        sourceValidation.validation_result_sha256 = validation.validation_result_sha256;
        const policy = disposition.policy as Record<string, unknown>;
        const reviewFindingPolicy = policy.review_finding_policy as Record<string, unknown>;
        reviewFindingPolicy.residual_risk = 'create_follow_up';
        disposition.disposition_result = {
            findings: {
                critical: { action: 'fix_now', ids: [] },
                high: { action: 'fix_now', ids: [] },
                medium: { action: 'create_follow_up', ids: [] },
                low: { action: 'ignore', ids: [] }
            },
            residual_risks: { action: 'create_follow_up', ids: ['R-001'] },
            counts_by_action: {
                fix_now: 0,
                create_follow_up: 1,
                ignore: 0
            },
            blocking_count: 0,
            verdict: 'follow_up_required'
        };
        disposition.disposition_result_sha256 = sha256JsonPayload(disposition.disposition_result);
        disposition.items = [{
            id: 'R-001',
            kind: 'residual_risk',
            severity: 'residual_risk',
            action: 'create_follow_up',
            source_rule: 'review_finding_policy.residual_risk',
            policy_source: 'preflight_profile_policy_snapshot',
            blocking: false,
            materialization_status: 'pending_follow_up_materialization',
            audit_status: 'retained_in_disposition_artifact'
        }];
        disposition.summary = {
            item_count: 1,
            fix_now_count: 0,
            follow_up_pending_count: 1,
            ignored_count: 0,
            blocking_count: 0,
            non_blocking_count: 1
        };
        writeJson(artifacts.dispositionArtifactPath, disposition);
        const dispositionArtifactSha256 = fileSha256(artifacts.dispositionArtifactPath);

        const receipt = readJson(artifacts.receiptPath);
        receipt.review_findings_disposition = disposition.disposition_result;
        const receiptValidation = receipt.review_findings_validation as Record<string, unknown>;
        receiptValidation.artifact_sha256 = validationArtifactSha256;
        receiptValidation.validation_result_sha256 = validation.validation_result_sha256;
        const receiptDisposition = receipt.review_findings_disposition_artifact as Record<string, unknown>;
        receiptDisposition.artifact_sha256 = dispositionArtifactSha256;
        receiptDisposition.disposition_result_sha256 = disposition.disposition_result_sha256;
        receiptDisposition.follow_up_pending_count = 1;
        receiptDisposition.blocking_count = 0;
        const contract = receipt.review_output_contract as Record<string, unknown>;
        contract.validation_artifact_sha256 = validationArtifactSha256;
        contract.validation_result_sha256 = validation.validation_result_sha256;
        contract.disposition_artifact_sha256 = dispositionArtifactSha256;
        contract.disposition_result_sha256 = disposition.disposition_result_sha256;
        writeJson(artifacts.receiptPath, receipt);

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'MATERIALIZED', result.output_lines.join('\n'));
        assert.deepEqual(result.created_task_ids, [`${TASK_ID}-F1`]);
        const childRow = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(childRow);
        assert.match(childRow.title, /\[code\] Follow up residual risk R-001/u);
        assert.match(childRow.notes, /src\/gates\/review\/residual-risk\.ts:12/u);
        const artifact = readJson(result.artifact_path);
        const artifactItems = artifact.items as Array<Record<string, unknown>>;
        assert.equal(artifact.status, 'MATERIALIZED');
        assert.equal(artifactItems[0].source_item_kind, 'residual_risk');
        assert.equal(artifactItems[0].severity, 'residual_risk');
        assert.equal(artifactItems[0].materialization_status, 'created');
        assert.equal(artifactItems[0].task_id, `${TASK_ID}-F1`);
    });

    it('blocks duplicate accepted validation residual risk inventory ids before materializing ambiguous follow-ups', () => {
        const repoRoot = makeRepo();
        const artifacts = seedReviewArtifacts(repoRoot);
        const validation = readJson(artifacts.validationArtifactPath);
        const validationResult = validation.validation_result as Record<string, unknown>;
        validationResult.normalized_inventory = {
            finding_count: 0,
            residual_risk_count: 2,
            findings_by_severity: emptyFindingsBySeverity(),
            residual_risks: [
                {
                    id: 'R-001',
                    description: 'Residual deployment risk needs owner confirmation before closeout.',
                    evidence_locations: ['src/gates/review/residual-risk.ts:12']
                },
                {
                    id: 'R-001',
                    description: 'Ambiguous duplicate residual deployment risk must fail closed.',
                    evidence_locations: ['src/gates/review/residual-risk-duplicate.ts:18']
                }
            ]
        };
        validationResult.evidence_diagnostics = {
            validation_note_evidence_locations: [],
            coverage_evidence_locations: [],
            finding_evidence_locations: [],
            residual_risk_evidence_locations: [
                'src/gates/review/residual-risk.ts:12',
                'src/gates/review/residual-risk-duplicate.ts:18'
            ],
            total_evidence_locations: 2
        };
        validation.validation_result_sha256 = sha256JsonPayload(validationResult);
        writeJson(artifacts.validationArtifactPath, validation);
        const validationArtifactSha256 = fileSha256(artifacts.validationArtifactPath);

        const disposition = readJson(artifacts.dispositionArtifactPath);
        const sourceValidation = disposition.source_validation as Record<string, unknown>;
        sourceValidation.artifact_sha256 = validationArtifactSha256;
        sourceValidation.validation_result_sha256 = validation.validation_result_sha256;
        const policy = disposition.policy as Record<string, unknown>;
        const reviewFindingPolicy = policy.review_finding_policy as Record<string, unknown>;
        reviewFindingPolicy.residual_risk = 'create_follow_up';
        disposition.disposition_result = {
            findings: {
                critical: { action: 'fix_now', ids: [] },
                high: { action: 'fix_now', ids: [] },
                medium: { action: 'create_follow_up', ids: [] },
                low: { action: 'ignore', ids: [] }
            },
            residual_risks: { action: 'create_follow_up', ids: ['R-001'] },
            counts_by_action: {
                fix_now: 0,
                create_follow_up: 1,
                ignore: 0
            },
            blocking_count: 0,
            verdict: 'follow_up_required'
        };
        disposition.disposition_result_sha256 = sha256JsonPayload(disposition.disposition_result);
        disposition.items = [{
            id: 'R-001',
            kind: 'residual_risk',
            severity: 'residual_risk',
            action: 'create_follow_up',
            source_rule: 'review_finding_policy.residual_risk',
            policy_source: 'preflight_profile_policy_snapshot',
            blocking: false,
            materialization_status: 'pending_follow_up_materialization',
            audit_status: 'retained_in_disposition_artifact'
        }];
        disposition.summary = {
            item_count: 1,
            fix_now_count: 0,
            follow_up_pending_count: 1,
            ignored_count: 0,
            blocking_count: 0,
            non_blocking_count: 1
        };
        writeJson(artifacts.dispositionArtifactPath, disposition);
        const dispositionArtifactSha256 = fileSha256(artifacts.dispositionArtifactPath);

        const receipt = readJson(artifacts.receiptPath);
        receipt.review_findings_disposition = disposition.disposition_result;
        const receiptValidation = receipt.review_findings_validation as Record<string, unknown>;
        receiptValidation.artifact_sha256 = validationArtifactSha256;
        receiptValidation.validation_result_sha256 = validation.validation_result_sha256;
        const receiptDisposition = receipt.review_findings_disposition_artifact as Record<string, unknown>;
        receiptDisposition.artifact_sha256 = dispositionArtifactSha256;
        receiptDisposition.disposition_result_sha256 = disposition.disposition_result_sha256;
        receiptDisposition.follow_up_pending_count = 1;
        receiptDisposition.blocking_count = 0;
        const contract = receipt.review_output_contract as Record<string, unknown>;
        contract.validation_artifact_sha256 = validationArtifactSha256;
        contract.validation_result_sha256 = validation.validation_result_sha256;
        contract.disposition_artifact_sha256 = dispositionArtifactSha256;
        contract.disposition_result_sha256 = disposition.disposition_result_sha256;
        writeJson(artifacts.receiptPath, receipt);
        const originalTaskMd = fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8');

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'BLOCKED');
        assert.ok(
            result.violations.some((violation) => violation.includes("duplicate residual risk inventory id 'R-001'")),
            result.violations.join('\n')
        );
        assert.equal(fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8'), originalTaskMd);
        assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
    });

    it('does not reuse matching fingerprints from unrelated task rows', () => {
        const repoRoot = makeRepo();
        const artifacts = seedReviewArtifacts(repoRoot);
        const first = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(first.status, 'MATERIALIZED');
        const fingerprint = rowFor(repoRoot, `${TASK_ID}-F1`)?.notes.match(/review_follow_up_fingerprint=([0-9a-f]{64})/u)?.[1];
        assert.ok(fingerprint);

        seedTaskQueue(repoRoot);
        const taskPath = path.join(repoRoot, 'TASK.md');
        const taskMd = fs.readFileSync(taskPath, 'utf8');
        fs.writeFileSync(taskPath, taskMd.replace(
            /\n$/u,
            `\n| T-UNRELATED | TODO | P1 | workflow/review-follow-up-tasks | Unrelated row | gpt-5.5 | 2026-07-13 | strict | review_follow_up_fingerprint=${fingerprint}. |\n`
        ), 'utf8');

        const rerun = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(rerun.status, 'MATERIALIZED', rerun.output_lines.join('\n'));
        assert.deepEqual(rerun.created_task_ids, [`${TASK_ID}-F1`]);
        assert.deepEqual(rerun.reused_task_ids, []);
        assert.ok(rowFor(repoRoot, 'T-UNRELATED'));
        assert.ok(rowFor(repoRoot, `${TASK_ID}-F1`));
    });

    it('allocates a new F task when the accepted finding changes without overwriting the previous follow-up', () => {
        const repoRoot = makeRepo();
        let artifacts = seedReviewArtifacts(repoRoot, {
            title: 'Persist original follow-up evidence'
        });
        const first = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });
        assert.equal(first.status, 'MATERIALIZED');
        const firstNotes = rowFor(repoRoot, `${TASK_ID}-F1`)?.notes || '';

        artifacts = seedReviewArtifacts(repoRoot, {
            title: 'Persist changed follow-up evidence',
            description: 'The accepted finding changed and needs a separate backlog task.'
        });
        const second = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(second.status, 'MATERIALIZED', second.output_lines.join('\n'));
        assert.deepEqual(second.created_task_ids, [`${TASK_ID}-F2`]);
        assert.ok(rowFor(repoRoot, `${TASK_ID}-F1`));
        assert.ok(rowFor(repoRoot, `${TASK_ID}-F2`));
        assert.equal(rowFor(repoRoot, `${TASK_ID}-F1`)?.notes, firstNotes);
        assert.notEqual(
            rowFor(repoRoot, `${TASK_ID}-F1`)?.notes.match(/review_follow_up_fingerprint=([0-9a-f]{64})/u)?.[1],
            rowFor(repoRoot, `${TASK_ID}-F2`)?.notes.match(/review_follow_up_fingerprint=([0-9a-f]{64})/u)?.[1]
        );
    });

    it('blocks stale hash bindings and does not mutate TASK.md', () => {
        const repoRoot = makeRepo();
        const artifacts = seedReviewArtifacts(repoRoot, {
            dispositionSourceValidationSha256: 'a'.repeat(64)
        });
        const originalTaskMd = fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8');

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'BLOCKED');
        assert.ok(result.violations.some((violation) => violation.includes('sha256 mismatch')));
        assert.equal(fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8'), originalTaskMd);
        assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
        const artifact = readJson(result.artifact_path);
        assert.equal(artifact.status, 'BLOCKED');
        assert.equal((artifact.violations as string[]).some((violation) => violation.includes('sha256 mismatch')), true);
    });

    it('blocks rejected validation status even when the accepted flag and hashes match', () => {
        const repoRoot = makeRepo();
        const artifacts = seedReviewArtifacts(repoRoot, {
            validationStatus: 'rejected'
        });
        const originalTaskMd = fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8');

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'BLOCKED');
        assert.ok(result.violations.some((violation) => violation.includes('status must be accepted')));
        assert.equal(fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8'), originalTaskMd);
        assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
    });

    it('blocks malformed disposition item shape without throwing or mutating TASK.md', () => {
        const repoRoot = makeRepo();
        const artifacts = seedReviewArtifacts(repoRoot);
        const disposition = readJson(artifacts.dispositionArtifactPath);
        disposition.items = [null];
        writeJson(artifacts.dispositionArtifactPath, disposition);
        const originalTaskMd = fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8');

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'BLOCKED');
        assert.ok(result.violations.some((violation) => violation.includes('invalid shape')));
        assert.equal(fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8'), originalTaskMd);
        assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
    });

    it('blocks disposition items whose action conflicts with the hashed disposition result', () => {
        const repoRoot = makeRepo();
        const artifacts = seedReviewArtifacts(repoRoot);
        const disposition = readJson(artifacts.dispositionArtifactPath);
        disposition.disposition_result = {
            findings: {
                critical: { action: 'fix_now', ids: [] },
                high: { action: 'fix_now', ids: [] },
                medium: { action: 'fix_now', ids: ['F-001'] },
                low: { action: 'ignore', ids: [] }
            },
            residual_risks: { action: 'ignore', ids: [] },
            counts_by_action: {
                fix_now: 1,
                create_follow_up: 0,
                ignore: 0
            },
            blocking_count: 1,
            verdict: 'fix_required'
        };
        disposition.disposition_result_sha256 = sha256JsonPayload(disposition.disposition_result);
        writeJson(artifacts.dispositionArtifactPath, disposition);
        const originalTaskMd = fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8');

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'BLOCKED');
        assert.ok(result.violations.some((violation) => violation.includes('does not match disposition_result action')));
        assert.equal(fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8'), originalTaskMd);
        assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
    });

    it('blocks disposition_result ids that are omitted from disposition items', () => {
        const repoRoot = makeRepo();
        const artifacts = seedReviewArtifacts(repoRoot);
        const disposition = readJson(artifacts.dispositionArtifactPath);
        disposition.items = [];
        writeJson(artifacts.dispositionArtifactPath, disposition);
        const originalTaskMd = fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8');

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'BLOCKED');
        assert.ok(
            result.violations.some((violation) => (
                violation.includes("disposition_result.findings.medium id 'F-001' is missing a matching disposition item")
            ))
        );
        assert.equal(fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8'), originalTaskMd);
        assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
    });

    it('blocks accepted inventory findings omitted from both disposition result and items', () => {
        const repoRoot = makeRepo();
        const artifacts = seedReviewArtifacts(repoRoot);
        const disposition = readJson(artifacts.dispositionArtifactPath);
        const dispositionResult = disposition.disposition_result as Record<string, unknown>;
        const findings = dispositionResult.findings as Record<string, Record<string, unknown>>;
        findings.medium.ids = [];
        dispositionResult.counts_by_action = { fix_now: 0, create_follow_up: 0, ignore: 0 };
        dispositionResult.blocking_count = 0;
        dispositionResult.verdict = 'pass_no_findings';
        disposition.disposition_result_sha256 = sha256JsonPayload(dispositionResult);
        disposition.items = [];
        writeJson(artifacts.dispositionArtifactPath, disposition);
        const originalTaskMd = fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8');

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'BLOCKED');
        assert.ok(result.violations.some((violation) => (
            violation.includes("Accepted validation inventory finding 'F-001' at severity 'medium' is missing from disposition_result")
        )));
        assert.ok(result.violations.some((violation) => (
            violation.includes("Accepted validation inventory finding 'F-001' at severity 'medium' is missing a disposition item")
        )));
        assert.equal(fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8'), originalTaskMd);
        assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
    });

    it('blocks hash-consistent disposition items that omit required provenance fields', () => {
        const repoRoot = makeRepo();
        const artifacts = seedReviewArtifacts(repoRoot);
        const disposition = readJson(artifacts.dispositionArtifactPath);
        const items = disposition.items as Array<Record<string, unknown>>;
        delete items[0].source_rule;
        delete items[0].policy_source;
        writeJson(artifacts.dispositionArtifactPath, disposition);
        const originalTaskMd = fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8');

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'BLOCKED');
        assert.ok(result.violations.some((violation) => violation.includes('source_rule')));
        assert.ok(result.violations.some((violation) => violation.includes('policy_source')));
        assert.equal(fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8'), originalTaskMd);
        assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
    });

    it('blocks explicit artifact paths outside the reviews root before mutating TASK.md', () => {
        const repoRoot = makeRepo();
        const artifacts = seedReviewArtifacts(repoRoot);
        const originalTaskMd = fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8');

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath,
            artifactPath: path.join(repoRoot, 'TASK.md')
        });

        assert.equal(result.status, 'BLOCKED');
        assert.ok(result.violations.some((violation) => violation.includes('ArtifactPath must stay inside reviews root')));
        assert.equal(fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8'), originalTaskMd);
        assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
    });

    it('blocks default follow-up artifact paths derived outside the reviews root', () => {
        const repoRoot = makeRepo();
        const artifacts = seedReviewArtifacts(repoRoot);
        const externalDispositionPath = path.join(repoRoot, 'tmp-artifacts', `${TASK_ID}-${REVIEW_TYPE}-findings-disposition.json`);
        fs.mkdirSync(path.dirname(externalDispositionPath), { recursive: true });
        fs.copyFileSync(artifacts.dispositionArtifactPath, externalDispositionPath);
        const externalFollowUpPath = path.join(repoRoot, 'tmp-artifacts', `${TASK_ID}-${REVIEW_TYPE}-findings-follow-ups.json`);
        const originalTaskMd = fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8');

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: externalDispositionPath
        });

        assert.equal(result.status, 'BLOCKED');
        assert.ok(result.violations.some((violation) => violation.includes('ArtifactPath must stay inside reviews root')));
        assert.equal(fs.existsSync(externalFollowUpPath), false);
        assert.equal(fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8'), originalTaskMd);
        assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
    });

    it('rolls back TASK.md when the final materialization artifact cannot be written', () => {
        const repoRoot = makeRepo();
        const artifacts = seedReviewArtifacts(repoRoot);
        const artifactDirectoryPath = path.join(
            repoRoot,
            'garda-agent-orchestrator',
            'runtime',
            'reviews',
            `${TASK_ID}-${REVIEW_TYPE}-findings-follow-ups.json`
        );
        fs.mkdirSync(artifactDirectoryPath, { recursive: true });
        const originalTaskMd = fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8');

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath,
            artifactPath: artifactDirectoryPath
        });

        assert.equal(result.status, 'BLOCKED');
        assert.ok(result.violations.some((violation) => violation.includes('artifact write failed')));
        assert.ok(result.violations.some((violation) => violation.includes('TASK.md changes were rolled back')));
        assert.equal(fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8'), originalTaskMd);
        assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
    });

    it('blocks malformed accepted validation inventory shape without throwing or mutating TASK.md', () => {
        const repoRoot = makeRepo();
        const artifacts = seedReviewArtifacts(repoRoot);
        const validation = readJson(artifacts.validationArtifactPath);
        const validationResult = validation.validation_result as Record<string, unknown>;
        const inventory = validationResult.normalized_inventory as Record<string, unknown>;
        const findingsBySeverity = inventory.findings_by_severity as Record<string, unknown>;
        findingsBySeverity.medium = { malformed: true };
        validation.validation_result_sha256 = sha256JsonPayload(validation.validation_result);
        writeJson(artifacts.validationArtifactPath, validation);
        const validationArtifactSha256 = fileSha256(artifacts.validationArtifactPath);

        const disposition = readJson(artifacts.dispositionArtifactPath);
        const sourceValidation = disposition.source_validation as Record<string, unknown>;
        sourceValidation.artifact_sha256 = validationArtifactSha256;
        sourceValidation.validation_result_sha256 = validation.validation_result_sha256;
        writeJson(artifacts.dispositionArtifactPath, disposition);
        const dispositionArtifactSha256 = fileSha256(artifacts.dispositionArtifactPath);

        const receipt = readJson(artifacts.receiptPath);
        receipt.review_findings_disposition = disposition.disposition_result;
        const receiptValidation = receipt.review_findings_validation as Record<string, unknown>;
        receiptValidation.artifact_sha256 = validationArtifactSha256;
        receiptValidation.validation_result_sha256 = validation.validation_result_sha256;
        const receiptDisposition = receipt.review_findings_disposition_artifact as Record<string, unknown>;
        receiptDisposition.artifact_sha256 = dispositionArtifactSha256;
        const contract = receipt.review_output_contract as Record<string, unknown>;
        contract.validation_artifact_sha256 = validationArtifactSha256;
        contract.validation_result_sha256 = validation.validation_result_sha256;
        contract.disposition_artifact_sha256 = dispositionArtifactSha256;
        writeJson(artifacts.receiptPath, receipt);
        const originalTaskMd = fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8');

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'BLOCKED');
        assert.ok(result.violations.some((violation) => violation.includes('findings_by_severity.medium must be an array')));
        assert.equal(fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8'), originalTaskMd);
        assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
    });

    it('blocks disposition items that are absent from the accepted validation inventory', () => {
        const repoRoot = makeRepo();
        const artifacts = seedReviewArtifacts(repoRoot);
        const validation = readJson(artifacts.validationArtifactPath);
        const validationResult = validation.validation_result as Record<string, unknown>;
        const inventory = validationResult.normalized_inventory as Record<string, unknown>;
        const findingsBySeverity = inventory.findings_by_severity as Record<string, unknown>;
        findingsBySeverity.medium = [];
        validation.validation_result_sha256 = sha256JsonPayload(validation.validation_result);
        writeJson(artifacts.validationArtifactPath, validation);
        const validationArtifactSha256 = fileSha256(artifacts.validationArtifactPath);

        const disposition = readJson(artifacts.dispositionArtifactPath);
        const sourceValidation = disposition.source_validation as Record<string, unknown>;
        sourceValidation.artifact_sha256 = validationArtifactSha256;
        sourceValidation.validation_result_sha256 = validation.validation_result_sha256;
        writeJson(artifacts.dispositionArtifactPath, disposition);
        const dispositionArtifactSha256 = fileSha256(artifacts.dispositionArtifactPath);

        const receipt = readJson(artifacts.receiptPath);
        receipt.review_findings_disposition = disposition.disposition_result;
        const receiptValidation = receipt.review_findings_validation as Record<string, unknown>;
        receiptValidation.artifact_sha256 = validationArtifactSha256;
        receiptValidation.validation_result_sha256 = validation.validation_result_sha256;
        const receiptDisposition = receipt.review_findings_disposition_artifact as Record<string, unknown>;
        receiptDisposition.artifact_sha256 = dispositionArtifactSha256;
        const contract = receipt.review_output_contract as Record<string, unknown>;
        contract.validation_artifact_sha256 = validationArtifactSha256;
        contract.validation_result_sha256 = validation.validation_result_sha256;
        contract.disposition_artifact_sha256 = dispositionArtifactSha256;
        writeJson(artifacts.receiptPath, receipt);
        const originalTaskMd = fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8');

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'BLOCKED');
        assert.ok(result.violations.some((violation) => violation.includes('is not present in the accepted validation inventory')));
        assert.equal(fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8'), originalTaskMd);
        assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
    });

    it('blocks duplicate accepted validation finding inventory ids before materializing ambiguous follow-ups', () => {
        const repoRoot = makeRepo();
        const artifacts = seedReviewArtifacts(repoRoot);
        const validation = readJson(artifacts.validationArtifactPath);
        const validationResult = validation.validation_result as Record<string, unknown>;
        const inventory = validationResult.normalized_inventory as Record<string, unknown>;
        const findingsBySeverity = inventory.findings_by_severity as Record<string, unknown>;
        const mediumFindings = findingsBySeverity.medium as Array<Record<string, unknown>>;
        const lowFindings = findingsBySeverity.low as Array<Record<string, unknown>>;
        lowFindings.push({
            ...mediumFindings[0],
            severity: 'low',
            title: 'Ambiguous duplicate follow-up evidence',
            description: 'The same accepted finding id appears twice and must not be silently overwritten.'
        });
        inventory.finding_count = 2;
        validation.validation_result_sha256 = sha256JsonPayload(validation.validation_result);
        writeJson(artifacts.validationArtifactPath, validation);
        const validationArtifactSha256 = fileSha256(artifacts.validationArtifactPath);

        const disposition = readJson(artifacts.dispositionArtifactPath);
        const sourceValidation = disposition.source_validation as Record<string, unknown>;
        sourceValidation.artifact_sha256 = validationArtifactSha256;
        sourceValidation.validation_result_sha256 = validation.validation_result_sha256;
        writeJson(artifacts.dispositionArtifactPath, disposition);
        const dispositionArtifactSha256 = fileSha256(artifacts.dispositionArtifactPath);

        const receipt = readJson(artifacts.receiptPath);
        const receiptValidation = receipt.review_findings_validation as Record<string, unknown>;
        receiptValidation.artifact_sha256 = validationArtifactSha256;
        receiptValidation.validation_result_sha256 = validation.validation_result_sha256;
        const receiptDisposition = receipt.review_findings_disposition_artifact as Record<string, unknown>;
        receiptDisposition.artifact_sha256 = dispositionArtifactSha256;
        const contract = receipt.review_output_contract as Record<string, unknown>;
        contract.validation_artifact_sha256 = validationArtifactSha256;
        contract.validation_result_sha256 = validation.validation_result_sha256;
        contract.disposition_artifact_sha256 = dispositionArtifactSha256;
        writeJson(artifacts.receiptPath, receipt);
        const originalTaskMd = fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8');

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'BLOCKED');
        assert.ok(
            result.violations.some((violation) => violation.includes("duplicate finding inventory id 'F-001'")),
            result.violations.join('\n')
        );
        assert.equal(fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8'), originalTaskMd);
        assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
    });

    it('uses the accepted validation inventory index for large follow-up sets without scanning ambiguity', () => {
        const repoRoot = makeRepo();
        const artifacts = seedReviewArtifacts(repoRoot);
        const targetFindingId = 'F-240';
        const validation = readJson(artifacts.validationArtifactPath);
        const validationResult = validation.validation_result as Record<string, unknown>;
        const inventory = validationResult.normalized_inventory as Record<string, unknown>;
        const findingsBySeverity = inventory.findings_by_severity as Record<string, unknown>;
        const largeFindings = Array.from({ length: 250 }, (_, index) => {
            const id = `F-${String(index + 1).padStart(3, '0')}`;
            return {
                id,
                severity: id === targetFindingId ? 'medium' : 'low',
                title: `Large inventory finding ${index + 1}`,
                description: `Large inventory entry ${index + 1} should remain addressable by id.`,
                evidence_locations: [`src/gates/review/large-inventory-${index + 1}.ts:10`],
                coverage_obligation_ids: [`C-${String(index + 1).padStart(3, '0')}`]
            };
        });
        findingsBySeverity.medium = largeFindings.filter((finding) => finding.severity === 'medium');
        findingsBySeverity.low = largeFindings.filter((finding) => finding.severity === 'low');
        inventory.finding_count = 250;
        validationResult.evidence_diagnostics = {
            validation_note_evidence_locations: [],
            coverage_evidence_locations: [],
            finding_evidence_locations: ['src/gates/review/large-inventory-240.ts:10'],
            residual_risk_evidence_locations: [],
            total_evidence_locations: 250
        };
        validation.validation_result_sha256 = sha256JsonPayload(validation.validation_result);
        writeJson(artifacts.validationArtifactPath, validation);
        const validationArtifactSha256 = fileSha256(artifacts.validationArtifactPath);

        const disposition = readJson(artifacts.dispositionArtifactPath);
        const sourceValidation = disposition.source_validation as Record<string, unknown>;
        sourceValidation.artifact_sha256 = validationArtifactSha256;
        sourceValidation.validation_result_sha256 = validation.validation_result_sha256;
        disposition.disposition_result = {
            findings: {
                critical: { action: 'fix_now', ids: [] },
                high: { action: 'fix_now', ids: [] },
                medium: { action: 'create_follow_up', ids: [targetFindingId] },
                low: {
                    action: 'ignore',
                    ids: largeFindings
                        .filter((finding) => finding.severity === 'low')
                        .map((finding) => finding.id)
                }
            },
            residual_risks: { action: 'ignore', ids: [] },
            counts_by_action: {
                fix_now: 0,
                create_follow_up: 1,
                ignore: 249
            },
            blocking_count: 0,
            verdict: 'follow_up_required'
        };
        disposition.disposition_result_sha256 = sha256JsonPayload(disposition.disposition_result);
        const dispositionItems = disposition.items as Array<Record<string, unknown>>;
        const followUpItem = { ...dispositionItems[0], id: targetFindingId };
        disposition.items = [
            followUpItem,
            ...largeFindings
                .filter((finding) => finding.severity === 'low')
                .map((finding) => ({
                    id: finding.id,
                    kind: 'finding',
                    severity: 'low',
                    action: 'ignore',
                    source_rule: 'review_finding_policy.findings.low',
                    policy_source: 'preflight_profile_policy_snapshot',
                    blocking: false,
                    materialization_status: 'audited_ignored',
                    audit_status: 'retained_in_disposition_artifact'
                }))
        ];
        writeJson(artifacts.dispositionArtifactPath, disposition);
        const dispositionArtifactSha256 = fileSha256(artifacts.dispositionArtifactPath);

        const receipt = readJson(artifacts.receiptPath);
        receipt.review_findings_disposition = disposition.disposition_result;
        const receiptValidation = receipt.review_findings_validation as Record<string, unknown>;
        receiptValidation.artifact_sha256 = validationArtifactSha256;
        receiptValidation.validation_result_sha256 = validation.validation_result_sha256;
        const receiptDisposition = receipt.review_findings_disposition_artifact as Record<string, unknown>;
        receiptDisposition.artifact_sha256 = dispositionArtifactSha256;
        receiptDisposition.disposition_result_sha256 = disposition.disposition_result_sha256;
        const contract = receipt.review_output_contract as Record<string, unknown>;
        contract.validation_artifact_sha256 = validationArtifactSha256;
        contract.validation_result_sha256 = validation.validation_result_sha256;
        contract.disposition_artifact_sha256 = dispositionArtifactSha256;
        contract.disposition_result_sha256 = disposition.disposition_result_sha256;
        writeJson(artifacts.receiptPath, receipt);

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'MATERIALIZED', result.output_lines.join('\n'));
        assert.deepEqual(result.created_task_ids, [`${TASK_ID}-F1`]);
        const childRow = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(childRow);
        assert.match(childRow.title, /Large inventory finding 240/u);
        assert.match(childRow.notes, /src\/gates\/review\/large-inventory-240\.ts:10/u);
        assert.doesNotMatch(childRow.title, /Large inventory finding 1\b/u);
    });

    it('blocks missing receipts before writing follow-up task rows', () => {
        const repoRoot = makeRepo();
        const artifacts = seedReviewArtifacts(repoRoot);
        fs.rmSync(artifacts.receiptPath, { force: true });
        const originalTaskMd = fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8');

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: TASK_ID,
            reviewType: REVIEW_TYPE,
            dispositionArtifactPath: artifacts.dispositionArtifactPath
        });

        assert.equal(result.status, 'BLOCKED');
        assert.ok(result.violations.some((violation) => violation.includes('Review receipt')));
        assert.equal(fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8'), originalTaskMd);
        assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
    });

    const staleHash = 'f'.repeat(64);
    const receiptBindingTamperCases: Array<{
        name: string;
        expectedViolation: string;
        mutate: (receipt: Record<string, unknown>, artifacts: SeededReviewArtifacts) => void;
    }> = [
        {
            name: 'validation artifact path',
            expectedViolation: 'Review receipt review_findings_validation.artifact_path mismatch',
            mutate: (receipt, artifacts) => {
                const validationReference = receipt.review_findings_validation as Record<string, unknown>;
                validationReference.artifact_path = normalizeForArtifact(path.join(
                    path.dirname(artifacts.validationArtifactPath),
                    'stale-validation.json'
                ));
            }
        },
        {
            name: 'validation artifact hash',
            expectedViolation: 'Review receipt review_findings_validation.artifact_sha256 mismatch',
            mutate: (receipt) => {
                const validationReference = receipt.review_findings_validation as Record<string, unknown>;
                validationReference.artifact_sha256 = staleHash;
            }
        },
        {
            name: 'validation result hash',
            expectedViolation: 'Review receipt review_findings_validation.validation_result_sha256 mismatch',
            mutate: (receipt) => {
                const validationReference = receipt.review_findings_validation as Record<string, unknown>;
                validationReference.validation_result_sha256 = staleHash;
            }
        },
        {
            name: 'disposition artifact path',
            expectedViolation: 'Review receipt review_findings_disposition_artifact.artifact_path mismatch',
            mutate: (receipt, artifacts) => {
                const dispositionReference = receipt.review_findings_disposition_artifact as Record<string, unknown>;
                dispositionReference.artifact_path = normalizeForArtifact(path.join(
                    path.dirname(artifacts.dispositionArtifactPath),
                    'stale-disposition.json'
                ));
            }
        },
        {
            name: 'disposition artifact hash',
            expectedViolation: 'Review receipt review_findings_disposition_artifact.artifact_sha256 mismatch',
            mutate: (receipt) => {
                const dispositionReference = receipt.review_findings_disposition_artifact as Record<string, unknown>;
                dispositionReference.artifact_sha256 = staleHash;
            }
        },
        {
            name: 'disposition result hash',
            expectedViolation: 'Review receipt review_findings_disposition_artifact.disposition_result_sha256 mismatch',
            mutate: (receipt) => {
                const dispositionReference = receipt.review_findings_disposition_artifact as Record<string, unknown>;
                dispositionReference.disposition_result_sha256 = staleHash;
            }
        },
        {
            name: 'embedded disposition payload',
            expectedViolation: 'Review receipt review_findings_disposition payload sha256 mismatch',
            mutate: (receipt) => {
                const embeddedDisposition = receipt.review_findings_disposition as Record<string, unknown>;
                embeddedDisposition.verdict = 'stale_verdict';
            }
        },
        {
            name: 'missing embedded disposition payload',
            expectedViolation: 'Review receipt is missing review_findings_disposition evidence',
            mutate: (receipt) => {
                delete receipt.review_findings_disposition;
            }
        },
        {
            name: 'contract validation artifact hash',
            expectedViolation: 'Review receipt review_output_contract.validation_artifact_sha256 mismatch',
            mutate: (receipt) => {
                const contract = receipt.review_output_contract as Record<string, unknown>;
                contract.validation_artifact_sha256 = staleHash;
            }
        },
        {
            name: 'contract validation result hash',
            expectedViolation: 'Review receipt review_output_contract.validation_result_sha256 mismatch',
            mutate: (receipt) => {
                const contract = receipt.review_output_contract as Record<string, unknown>;
                contract.validation_result_sha256 = staleHash;
            }
        },
        {
            name: 'contract disposition artifact hash',
            expectedViolation: 'Review receipt review_output_contract.disposition_artifact_sha256 mismatch',
            mutate: (receipt) => {
                const contract = receipt.review_output_contract as Record<string, unknown>;
                contract.disposition_artifact_sha256 = staleHash;
            }
        },
        {
            name: 'contract disposition result hash',
            expectedViolation: 'Review receipt review_output_contract.disposition_result_sha256 mismatch',
            mutate: (receipt) => {
                const contract = receipt.review_output_contract as Record<string, unknown>;
                contract.disposition_result_sha256 = staleHash;
            }
        }
    ];

    for (const tamperCase of receiptBindingTamperCases) {
        it(`blocks stale receipt binding for ${tamperCase.name} before writing follow-up task rows`, () => {
            const repoRoot = makeRepo();
            const artifacts = seedReviewArtifacts(repoRoot);
            const receipt = readJson(artifacts.receiptPath);
            tamperCase.mutate(receipt, artifacts);
            writeJson(artifacts.receiptPath, receipt);
            const originalTaskMd = fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8');

            const result = materializeReviewFindingsFollowUpTasks({
                repoRoot,
                taskId: TASK_ID,
                reviewType: REVIEW_TYPE,
                dispositionArtifactPath: artifacts.dispositionArtifactPath
            });

            assert.equal(result.status, 'BLOCKED');
            assert.ok(
                result.violations.some((violation) => violation.includes(tamperCase.expectedViolation)),
                result.violations.join('\n')
            );
            assert.equal(fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8'), originalTaskMd);
            assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
        });
    }

    it('blocks traversal in default artifact path inputs before writing outside the repo', () => {
        const repoRoot = makeRepo();
        const outsideRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'garda-review-followups-outside-'));
        tempRoots.push(outsideRoot);
        const reviewsRoot = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'reviews');
        const outsideBasePath = path.join(outsideRoot, 'pwn');
        const traversalTaskId = path.relative(reviewsRoot, outsideBasePath);
        const oldTraversalArtifactPath = path.resolve(
            reviewsRoot,
            `${traversalTaskId}-${REVIEW_TYPE}-findings-follow-ups.json`
        );
        const originalTaskMd = fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8');

        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot,
            taskId: traversalTaskId,
            reviewType: REVIEW_TYPE
        });

        assert.equal(result.status, 'BLOCKED');
        assert.ok(result.violations.some((violation) => violation.includes('must match semantic pattern')));
        assert.equal(fs.existsSync(oldTraversalArtifactPath), false);
        assert.equal(fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8'), originalTaskMd);
        assert.equal(taskRows(repoRoot).some((row) => row.taskId === `${TASK_ID}-F1`), false);
        const artifactRelativePath = path.relative(path.resolve(repoRoot), path.resolve(result.artifact_path));
        assert.ok(artifactRelativePath && !artifactRelativePath.startsWith('..') && !path.isAbsolute(artifactRelativePath));
    });
});

function seedMixedReuseGroupedCycleWithoutChild(repoRoot: string, refactorEvidence?: string[]): {
    lanes: string[];
    artifacts: Record<string, SeededReviewArtifacts>;
} {
    // Field case OP-043: cycle 1 completes every lane, a fix restarts the cycle,
    // cycle 2 reuses some lanes and reviews the rest freshly, and the first cycle
    // never reached grouped follow-up materialization.
    const reusedLanes: Array<[string, boolean]> = [['code', true], ['api', true], ['db', false], ['security', false]];
    const freshLanes: Array<[string, boolean]> = [['refactor', true], ['test', false]];
    const lanes = [...reusedLanes, ...freshLanes].map(([lane]) => lane);
    seedGroupedPreflight(repoRoot);
    const reviewsRoot = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'reviews');
    const preflightPath = path.join(reviewsRoot, `${TASK_ID}-preflight.json`);
    const preflight = readJson(preflightPath);
    const emptyScopeSha256 = textSha256('');
    preflight.metrics = { domain_scope_fingerprints: { legacy: {
        review_scope_sha256: emptyScopeSha256, code_scope_sha256: emptyScopeSha256
    } } };
    (preflight.profile_policy_snapshot as Record<string, unknown>).review_finding_policy = {
        schema_version: 1, policy_id: 'custom',
        findings: { critical: 'fix_now', high: 'fix_now', medium: 'create_follow_up', low: 'ignore' },
        residual_risk: 'ignore'
    };
    writeJson(preflightPath, preflight);
    const compilePath = path.join(reviewsRoot, `${TASK_ID}-compile-gate.json`);
    const compileGate = readJson(compilePath);
    compileGate.preflight_hash_sha256 = fileSha256(preflightPath);
    writeJson(compilePath, compileGate);
    const artifacts: Record<string, SeededReviewArtifacts> = {};
    for (const [lane, deferred] of reusedLanes) {
        artifacts[lane] = seedReviewArtifacts(repoRoot, {
            reviewType: lane, includeReuseScopeBindings: true, emptyFindings: !deferred
        });
        persistFollowUpReceiptEvent(repoRoot, artifacts[lane], readJson(artifacts[lane].receiptPath));
    }
    restartGroupedCycleWithAcceptedReuse(repoRoot, reusedLanes.map(([lane]) => artifacts[lane]));
    for (const [lane, deferred] of freshLanes) {
        artifacts[lane] = seedReviewArtifacts(repoRoot, {
            reviewType: lane, includeReuseScopeBindings: true, emptyFindings: !deferred,
            evidenceLocations: lane === 'refactor' ? refactorEvidence : undefined
        });
        persistFollowUpReceiptEvent(repoRoot, artifacts[lane], readJson(artifacts[lane].receiptPath));
    }
    for (const [lane] of reusedLanes) {
        assert.equal(readJson(artifacts[lane].receiptPath).reused_existing_review, true);
    }
    for (const [lane] of freshLanes) {
        assert.notEqual(readJson(artifacts[lane].receiptPath).reused_existing_review, true);
    }
    return { lanes, artifacts };
}

function resolveGroupedFollowUpNavigatorRoute(repoRoot: string, lanes: readonly string[]) {
    const reviewsRoot = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'reviews');
    const reviewStates = lanes.map(lane => readGroupedFollowUpState(repoRoot, lane));
    return resolveGroupedFollowUpMaterializationRoute({ repoRoot, reviewsRoot, taskId: TASK_ID,
        cliPrefix: 'node bin/garda.js', reviewStates }, true)
        ?? resolveCompletedCloseoutRouteFromState({
            postDoneDriftBlocked: false, postDoneDriftReason: '', finalReportContractReady: true,
            finalReportContractBlocker: '', finalReport: null,
            taskAuditCommand: 'node bin/garda.js gate task-audit-summary --task-id ' + TASK_ID
        });
}

function runPrescribedMaterializationCommand(repoRoot: string, command: string) {
    const options: Record<string, string> = {};
    for (const match of command.matchAll(/--([a-z-]+) "([^"]*)"/gu)) {
        options[match[1].replace(/-([a-z])/gu, (_match, letter: string) => letter.toUpperCase())] = match[2];
    }
    return runMaterializeReviewFollowUpTasksCommand({ ...options, repoRoot });
}

function blockedAttemptRecordPath(repoRoot: string): string {
    return path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'reviews',
        `${TASK_ID}-review-follow-up-materialization-blocked-attempt.json`);
}

function followUpArtifactPathFor(artifacts: SeededReviewArtifacts): string {
    return artifacts.dispositionArtifactPath.replace(/-findings-disposition\.json$/u, '-findings-follow-ups.json');
}

function readTaskEvents(repoRoot: string): Array<Record<string, unknown>> {
    const eventsPath = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'task-events', `${TASK_ID}.jsonl`);
    return fs.readFileSync(eventsPath, 'utf8').split(/\r?\n/u).filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function readTaskEventTypes(repoRoot: string): string[] {
    return readTaskEvents(repoRoot).map((event) => String(event.event_type));
}

function confirmedCommand(command: string, confirmedAtUtc: string): string {
    return command
        .replace('--operator-confirmed "<yes, only after genuine operator approval>"', '--operator-confirmed "yes"')
        .replace('--operator-confirmed-at-utc "<ISO-8601 timestamp of the operator approval>"',
            `--operator-confirmed-at-utc "${confirmedAtUtc}"`);
}

function seedStuckGroupedChild(repoRoot: string): {
    lanes: string[];
    artifacts: Record<string, SeededReviewArtifacts>;
    taskPath: string;
    queue: string;
} {
    const { lanes, artifacts } = seedMixedReuseGroupedCycleWithoutChild(repoRoot);
    // The old single-lane flow created the grouped child with only the code lane.
    const first = materializeReviewFindingsFollowUpTasks({ repoRoot, taskId: TASK_ID, reviewType: 'code' });
    assert.equal(first.status, 'MATERIALIZED', first.output_lines.join('\n'));
    const prescribedRoute = resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes);
    assert.equal(prescribedRoute.nextGate, 'materialize-review-follow-up-tasks');
    const command = prescribedRoute.commands[0]?.command || '';
    assert.match(command, /--review-types "api,refactor"/u);
    const taskPath = path.join(repoRoot, 'TASK.md');
    const queue = fs.readFileSync(taskPath, 'utf8');
    const blocked = runPrescribedMaterializationCommand(repoRoot, command);
    assert.notEqual(blocked.exitCode, 0);
    assert.match(blocked.outputLines.join('\n'), /incomplete or inconsistent authenticated lane registry/u);
    assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
    return { lanes, artifacts, taskPath, queue };
}

describe('grouped review follow-up batch materialization', () => {
    afterEach(() => {
        for (const tempRoot of tempRoots.splice(0)) {
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }
    });

    it('binds every deferred lane of a mixed fresh and reused cycle to one grouped child in one navigator step', () => {
        const repoRoot = makeRepo();
        const { lanes, artifacts } = seedMixedReuseGroupedCycleWithoutChild(repoRoot);
        assert.equal(taskRows(repoRoot).some((row) => row.taskId.startsWith(`${TASK_ID}-F`)), false);

        const prescribed: string[] = [];
        for (let step = 0; step < lanes.length; step++) {
            const route = resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes);
            if (route.nextGate !== 'materialize-review-follow-up-tasks') break;
            const command = route.commands[0]?.command || '';
            prescribed.push(command);
            const result = runPrescribedMaterializationCommand(repoRoot, command);
            assert.equal(result.exitCode, 0, `${command}\n${result.outputLines.join('\n')}`);
        }

        assert.equal(prescribed.length, 1, prescribed.join('\n'));
        assert.match(prescribed[0], /--review-types "api,code,refactor"/u);
        assert.doesNotMatch(prescribed[0], /--review-type "/u);
        const groupedRows = taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`));
        assert.deepEqual(groupedRows.map((row) => row.taskId), [`${TASK_ID}-F1`]);
        const child = groupedRows[0];
        assert.deepEqual(
            [...child.notes.matchAll(/review_follow_up_lane_binding=([a-z]+):/gu)].map((match) => match[1]),
            ['api', 'code', 'refactor']
        );
        const scope = resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, child);
        assert.equal(scope.status, 'valid', scope.diagnostics.join('\n'));
        for (const lane of ['api', 'code', 'refactor']) {
            assert.equal(readGroupedFollowUpState(repoRoot, lane).reviewFindingsFollowUpSatisfied, true, lane);
            assert.equal(readJson(followUpArtifactPathFor(artifacts[lane])).status, 'MATERIALIZED', lane);
        }
        assert.notEqual(resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes).nextGate, 'materialize-review-follow-up-tasks');

        // Reruns over the mixed child stay idempotent for the batch and for a
        // single reused lane: the fresh refactor binding authenticates through
        // its current receipt instead of requiring reuse evidence.
        const taskPath = path.join(repoRoot, 'TASK.md');
        const queue = fs.readFileSync(taskPath, 'utf8');
        const batchRerun = materializeReviewFindingsFollowUpTaskBatch({
            repoRoot, taskId: TASK_ID, reviewTypes: ['refactor', 'code', 'api']
        });
        assert.equal(batchRerun.status, 'ALREADY_MATERIALIZED', batchRerun.output_lines.join('\n'));
        assert.deepEqual(batchRerun.reused_task_ids, [`${TASK_ID}-F1`]);
        assert.deepEqual(batchRerun.created_task_ids, []);
        const singleRerun = materializeReviewFindingsFollowUpTasks({ repoRoot, taskId: TASK_ID, reviewType: 'api' });
        assert.equal(singleRerun.status, 'ALREADY_MATERIALIZED', singleRerun.output_lines.join('\n'));
        assert.deepEqual(singleRerun.reused_task_ids, [`${TASK_ID}-F1`]);
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
        assert.equal(resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, rowFor(repoRoot, `${TASK_ID}-F1`)).status, 'valid');
        assert.notEqual(resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes).nextGate, 'materialize-review-follow-up-tasks');
    });

    it('refuses a fresh single-lane publication when a prior grouped child already exists', () => {
        const repoRoot = makeRepo();
        const previous = seedPendingGroupedFollowUpForReuse(repoRoot);
        restartGroupedCycleWithAcceptedReuse(repoRoot, previous);
        const fresh = seedReviewArtifacts(repoRoot, { reviewType: 'refactor', includeReuseScopeBindings: true });
        persistFollowUpReceiptEvent(repoRoot, fresh, readJson(fresh.receiptPath));
        const taskPath = path.join(repoRoot, 'TASK.md');
        const queue = fs.readFileSync(taskPath);
        const oldArtifact = fs.readFileSync(followUpArtifactPathFor(previous));
        const result = materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: 'refactor'
        });
        assert.equal(result.status, 'BLOCKED');
        assert.deepEqual(fs.readFileSync(taskPath), queue);
        assert.deepEqual(fs.readFileSync(followUpArtifactPathFor(previous)), oldArtifact);
        assert.ok(!fs.existsSync(followUpArtifactPathFor(fresh)));
    });

    it('recovers the field stuck state through an operator-confirmed batch command', () => {
        const repoRoot = makeRepo();
        const { lanes, taskPath, queue } = seedStuckGroupedChild(repoRoot);

        const recoveryRoute = resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes);
        assert.equal(recoveryRoute.status, 'BLOCKED');
        assert.equal(recoveryRoute.nextGate, 'operator-maintenance', `${recoveryRoute.title} :: ${recoveryRoute.reason}`);
        assert.match(recoveryRoute.reason, /incomplete or inconsistent authenticated lane registry/u);
        assert.match(recoveryRoute.reason, /Ask the operator to confirm that these lanes were never materialized/u);
        assert.match(recoveryRoute.reason, /never fill them in without it/u);
        assert.equal(recoveryRoute.commands.length, 1);
        const recoveryCommand = recoveryRoute.commands[0].command;
        assert.match(recoveryCommand, /--review-types "api,refactor"/u);
        assert.match(recoveryCommand, /--operator-confirmed-unmaterialized-lanes "api,refactor"/u);
        assert.match(recoveryCommand, /--operator-confirmed "<yes, only after genuine operator approval>"/u);
        assert.doesNotMatch(recoveryCommand, /--operator-confirmed yes|--operator-confirmed "yes"/u);
        assert.equal(resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes).commands[0]?.command, recoveryCommand);

        // The printed placeholders and a stale approval are rejected without writes.
        const eventsBefore = readTaskEventTypes(repoRoot);
        const unconfirmed = runPrescribedMaterializationCommand(repoRoot, recoveryCommand);
        assert.notEqual(unconfirmed.exitCode, 0);
        assert.match(unconfirmed.outputLines.join('\n'), /requires the exact value "yes"/u);
        const stale = runPrescribedMaterializationCommand(repoRoot, confirmedCommand(recoveryCommand,
            new Date(Date.now() - 11 * 60 * 1000).toISOString()));
        assert.notEqual(stale.exitCode, 0);
        assert.match(stale.outputLines.join('\n'), /stale/u);
        const missingTimestamp = materializeReviewFindingsFollowUpTaskBatch({
            repoRoot, taskId: TASK_ID, reviewTypes: ['api', 'refactor'],
            operatorConfirmedUnmaterializedLanes: ['api', 'refactor'], operatorConfirmed: 'yes'
        });
        assert.equal(missingTimestamp.status, 'BLOCKED');
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
        assert.deepEqual(readTaskEventTypes(repoRoot), eventsBefore);
        assert.equal(resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes).nextGate, 'operator-maintenance');

        const confirmedAtUtc = new Date().toISOString();
        const recovered = runPrescribedMaterializationCommand(repoRoot, confirmedCommand(recoveryCommand, confirmedAtUtc));
        assert.equal(recovered.exitCode, 0, recovered.outputLines.join('\n'));
        assert.ok(recovered.outputLines.some((line) => line.startsWith(
            `OperatorConfirmedLaneRecovery: lanes=api,refactor child=${TASK_ID}-F1 confirmed_at_utc=${confirmedAtUtc}`
        )), recovered.outputLines.join('\n'));
        const groupedRows = taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`));
        assert.deepEqual(groupedRows.map((row) => row.taskId), [`${TASK_ID}-F1`]);
        assert.deepEqual(
            [...groupedRows[0].notes.matchAll(/review_follow_up_lane_binding=([a-z]+):/gu)].map((match) => match[1]),
            ['api', 'code', 'refactor']
        );
        assert.equal(resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, groupedRows[0]).status, 'valid');
        const recoveryEvents = readTaskEvents(repoRoot).filter((event) => event.event_type === 'REVIEW_FOLLOW_UP_LANES_RECOVERED');
        assert.equal(recoveryEvents.length, 1);
        const details = recoveryEvents[0].details as Record<string, unknown>;
        assert.deepEqual(details.recovered_review_types, ['api', 'refactor']);
        assert.equal(details.child_task_id, `${TASK_ID}-F1`);
        assert.equal(details.operator_confirmed_at_utc, confirmedAtUtc);
        assert.match(String(details.group_fingerprint), /^[0-9a-f]{64}$/u);
        assert.match(String(details.cycle_id), /^[0-9a-f]{64}$/u);
        assert.ok(recoveryEvents[0].integrity, 'recovery event must be integrity-bound');
        assert.equal(fs.existsSync(blockedAttemptRecordPath(repoRoot)), false);
        for (const lane of ['api', 'code', 'refactor']) {
            assert.equal(readGroupedFollowUpState(repoRoot, lane).reviewFindingsFollowUpSatisfied, true, lane);
        }
        assert.notEqual(resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes).nextGate, 'materialize-review-follow-up-tasks');
        assert.notEqual(resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes).nextGate, 'operator-maintenance');

        const recoveredQueue = fs.readFileSync(taskPath, 'utf8');
        const rerun = materializeReviewFindingsFollowUpTaskBatch({ repoRoot, taskId: TASK_ID, reviewTypes: ['api', 'code', 'refactor'] });
        assert.equal(rerun.status, 'ALREADY_MATERIALIZED', rerun.output_lines.join('\n'));
        assert.equal(fs.readFileSync(taskPath, 'utf8'), recoveredQueue);
        assert.equal(readTaskEvents(repoRoot).filter((event) => event.event_type === 'REVIEW_FOLLOW_UP_LANES_RECOVERED').length, 1);
    });

    it('stops repeating a refused grouped materialization until an input changes', () => {
        const repoRoot = makeRepo();
        const { lanes, taskPath, queue } = seedStuckGroupedChild(repoRoot);
        assert.equal(resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes).nextGate, 'operator-maintenance');
        // A changed input (here the queue rows) makes the old failure inapplicable.
        fs.writeFileSync(taskPath, queue.replace('Parent notes.', 'Parent notes changed.'));
        assert.equal(resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes).nextGate, 'materialize-review-follow-up-tasks');
        fs.writeFileSync(taskPath, queue);
        assert.equal(resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes).nextGate, 'operator-maintenance');
        // So does a new parent timeline event.
        appendEvent(repoRoot, TASK_ID, 'OPERATOR_NOTE_RECORDED', 'INFO', { note: 'repaired input' });
        assert.equal(resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes).nextGate, 'materialize-review-follow-up-tasks');
    });

    it('fingerprints lane validation artifacts and the timeline tail of the refused attempt', () => {
        const repoRoot = makeRepo();
        const { lanes, artifacts } = seedStuckGroupedChild(repoRoot);
        const reviewsRoot = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'reviews');
        const input = { repoRoot, reviewsRoot, taskId: TASK_ID, reviewTypes: ['api', 'refactor'] };
        const before = buildReviewFollowUpAttemptInputSha256(input);
        assert.match(String(before), /^[0-9a-f]{64}$/u);
        assert.equal(buildReviewFollowUpAttemptInputSha256(input), before);
        const validationBytes = fs.readFileSync(artifacts.refactor.validationArtifactPath);
        fs.writeFileSync(artifacts.refactor.validationArtifactPath, Buffer.concat([validationBytes, Buffer.from('\n')]));
        assert.notEqual(buildReviewFollowUpAttemptInputSha256(input), before);
        fs.writeFileSync(artifacts.refactor.validationArtifactPath, validationBytes);
        assert.equal(buildReviewFollowUpAttemptInputSha256(input), before);
        assert.equal(resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes).nextGate, 'operator-maintenance');
    });

    it('keeps the navigator prescription after refused single-lane and explicit-path runs', () => {
        const repoRoot = makeRepo();
        const { lanes } = seedMixedReuseGroupedCycleWithoutChild(repoRoot);
        const created = materializeReviewFindingsFollowUpTaskBatch({ repoRoot, taskId: TASK_ID, reviewTypes: ['api', 'code'] });
        assert.equal(created.status, 'MATERIALIZED', created.output_lines.join('\n'));
        const route = resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes);
        assert.equal(route.nextGate, 'materialize-review-follow-up-tasks');
        const command = route.commands[0]?.command || '';
        // A current-group child exists, so even one pending lane uses the batch form.
        assert.match(command, /--review-types "refactor"/u);
        const reviewsRoot = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'reviews');

        const typo = runMaterializeReviewFollowUpTasksCommand({
            repoRoot, taskId: TASK_ID, reviewType: 'refactor',
            dispositionArtifactPath: path.join(reviewsRoot, `${TASK_ID}-refactor-typo-findings-disposition.json`)
        });

        assert.notEqual(typo.exitCode, 0);
        assert.equal(fs.existsSync(blockedAttemptRecordPath(repoRoot)), false);
        const unchanged = resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes);
        assert.equal(unchanged.nextGate, 'materialize-review-follow-up-tasks');
        assert.equal(unchanged.commands[0]?.command, command);
        const prescribed = runPrescribedMaterializationCommand(repoRoot, command);
        assert.equal(prescribed.exitCode, 0, prescribed.outputLines.join('\n'));
        assert.notEqual(resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes).nextGate, 'materialize-review-follow-up-tasks');
    });

    it('offers the grouped materialization again once the operator removes a hand-written child row', () => {
        // Route side of walk coverage-hand-written-grouped-child: the walk reruns the refused command right after the
        // operator edit (its state hash ignores TASK.md), so the re-offer after the row fix is proven here.
        const repoRoot = makeRepo();
        const { lanes } = seedMixedReuseGroupedCycleWithoutChild(repoRoot);
        const offered = resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes);
        assert.equal(offered.nextGate, 'materialize-review-follow-up-tasks');
        const command = offered.commands[0]?.command || '';
        const taskPath = path.join(repoRoot, 'TASK.md');
        const queue = fs.readFileSync(taskPath, 'utf8');
        const parent = queue.split('\n').find((line) => line.startsWith(`| ${TASK_ID} |`));
        assert.ok(parent, 'TASK.md has the parent row');
        const handWritten = parent.replace(`| ${TASK_ID} |`, `| ${TASK_ID}-F1 |`).replace(/\| [^|]* \|$/u, '| Written by hand. |');
        fs.writeFileSync(taskPath, queue.replace(parent, `${parent}\n${handWritten}`));

        const refused = runPrescribedMaterializationCommand(repoRoot, command);
        assert.notEqual(refused.exitCode, 0, refused.outputLines.join('\n'));
        const stopped = resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes);
        assert.equal(stopped.nextGate, 'operator-maintenance', `${stopped.title} :: ${stopped.reason}`);
        assert.equal(stopped.title, 'Grouped review follow-up materialization already failed for the current inputs.');
        assert.deepEqual(stopped.commands, []);

        // The operator removes the row: the attempt fingerprint changes and the same materialization is offered again.
        fs.writeFileSync(taskPath, queue);
        const reoffered = resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes);
        assert.equal(reoffered.nextGate, 'materialize-review-follow-up-tasks', `${reoffered.title} :: ${reoffered.reason}`);
        assert.equal(reoffered.commands[0]?.command, command);
        const published = runPrescribedMaterializationCommand(repoRoot, command);
        assert.equal(published.exitCode, 0, published.outputLines.join('\n'));
        assert.ok(rowFor(repoRoot, `${TASK_ID}-F1`));
    });

    it('recovers a stuck state with exactly one pending reused lane', () => {
        const repoRoot = makeRepo();
        const { lanes } = seedMixedReuseGroupedCycleWithoutChild(repoRoot);
        // The child was created earlier without the reused api lane.
        const created = materializeReviewFindingsFollowUpTaskBatch({ repoRoot, taskId: TASK_ID, reviewTypes: ['code', 'refactor'] });
        assert.equal(created.status, 'MATERIALIZED', created.output_lines.join('\n'));
        const route = resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes);
        assert.equal(route.nextGate, 'materialize-review-follow-up-tasks');
        const command = route.commands[0]?.command || '';
        assert.match(command, /--review-types "api"/u);
        const refused = runPrescribedMaterializationCommand(repoRoot, command);
        assert.notEqual(refused.exitCode, 0);
        assert.match(refused.outputLines.join('\n'), /incomplete or inconsistent authenticated lane registry/u);

        const recoveryRoute = resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes);
        assert.equal(recoveryRoute.nextGate, 'operator-maintenance', `${recoveryRoute.title} :: ${recoveryRoute.reason}`);
        const recoveryCommand = recoveryRoute.commands[0]?.command || '';
        assert.match(recoveryCommand, /--review-types "api" --operator-confirmed-unmaterialized-lanes "api"/u);
        const recovered = runPrescribedMaterializationCommand(repoRoot, confirmedCommand(recoveryCommand, new Date().toISOString()));
        assert.equal(recovered.exitCode, 0, recovered.outputLines.join('\n'));
        const child = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(child);
        assert.deepEqual([...child.notes.matchAll(/review_follow_up_lane_binding=([a-z]+):/gu)].map((match) => match[1]),
            ['api', 'code', 'refactor']);
        assert.equal(resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, child).status, 'valid');
        const after = resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes).nextGate;
        assert.notEqual(after, 'materialize-review-follow-up-tasks');
        assert.notEqual(after, 'operator-maintenance');
    });

    it('keeps offering the correct recovery after a confirmed run with a different lane set was refused', () => {
        const repoRoot = makeRepo();
        const { lanes } = seedStuckGroupedChild(repoRoot);
        const offered = resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes).commands[0]?.command || '';
        assert.match(offered, /--operator-confirmed-unmaterialized-lanes "api,refactor"/u);
        const partial = materializeReviewFindingsFollowUpTaskBatch({
            repoRoot, taskId: TASK_ID, reviewTypes: ['api', 'refactor'], operatorConfirmedUnmaterializedLanes: ['api'],
            operatorConfirmed: 'yes', operatorConfirmedAtUtc: new Date().toISOString()
        });
        assert.equal(partial.status, 'BLOCKED', partial.output_lines.join('\n'));
        assert.equal(partial.admission_refusal_code, 'current_registry');
        const stillOffered = resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes);
        assert.equal(stillOffered.nextGate, 'operator-maintenance');
        assert.equal(stillOffered.commands[0]?.command, offered);
    });

    it('binds the blocked-attempt fingerprint to the running Garda version', () => {
        const repoRoot = makeRepo();
        seedStuckGroupedChild(repoRoot);
        const reviewsRoot = path.join(repoRoot, 'garda-agent-orchestrator', 'runtime', 'reviews');
        const input = { repoRoot, reviewsRoot, taskId: TASK_ID, reviewTypes: ['api', 'refactor'] };
        assert.notEqual(resolveGardaRuntimeVersion(), 'unknown');
        assert.equal(buildReviewFollowUpAttemptInputSha256(input),
            buildReviewFollowUpAttemptInputSha256({ ...input, runtimeVersion: resolveGardaRuntimeVersion() }));
        assert.notEqual(buildReviewFollowUpAttemptInputSha256(input),
            buildReviewFollowUpAttemptInputSha256({ ...input, runtimeVersion: '99.0.0' }));
        assert.ok(readMatchingReviewFollowUpBlockedAttempt(input));
        // After an upgrade the old refusal no longer matches, so the batch is prescribed again.
        assert.equal(readMatchingReviewFollowUpBlockedAttempt({ ...input, runtimeVersion: '99.0.0' }), null);
    });

    it('does not offer the same operator-confirmed recovery again after it was refused', () => {
        const repoRoot = makeRepo();
        const { lanes, artifacts } = seedStuckGroupedChild(repoRoot);
        const recoveryCommand = resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes).commands[0]?.command || '';
        assert.match(recoveryCommand, /--operator-confirmed-unmaterialized-lanes "api,refactor"/u);
        fs.writeFileSync(followUpArtifactPathFor(artifacts.api), '{invalid');

        const refused = runPrescribedMaterializationCommand(repoRoot, confirmedCommand(recoveryCommand, new Date().toISOString()));

        assert.notEqual(refused.exitCode, 0);
        assert.match(refused.outputLines.join('\n'), /has a follow-up artifact entry/u);
        const stopped = resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes);
        assert.equal(stopped.nextGate, 'operator-maintenance', `${stopped.title} :: ${stopped.reason}`);
        assert.deepEqual(stopped.commands, []);
        assert.match(stopped.reason, /has a follow-up artifact entry/u);
        assert.match(stopped.reason, /Operator recovery required; do not edit evidence or TASK\.md registries\./u);
    });

    it('rejects confirmation for a lane bound to any grouped child or linked from the parent', () => {
        const repoRoot = makeRepo();
        const { artifacts, taskPath, queue } = seedStuckGroupedChild(repoRoot);
        const confirmation = {
            reviewTypes: ['api', 'refactor'], operatorConfirmedUnmaterializedLanes: ['api', 'refactor'],
            operatorConfirmed: 'yes', operatorConfirmedAtUtc: new Date().toISOString()
        };
        const childLine = queue.split('\n').find((line) => line.startsWith(`| ${TASK_ID}-F1 |`));
        assert.ok(childLine);
        const otherChild = `| ${TASK_ID}-F2 | TODO | P2 | workflow/review-follow-up-tasks | Older grouped follow-up | gpt-5.5 | ` +
            `2026-07-13 | balanced | Child of \`${TASK_ID}\`. review_follow_up_lane_binding=api:1:${'a'.repeat(64)}:` +
            `${'b'.repeat(64)}. |`;
        const withOtherChild = queue.replace(childLine, `${childLine}\n${otherChild}`);
        fs.writeFileSync(taskPath, withOtherChild);
        const boundElsewhere = materializeReviewFindingsFollowUpTaskBatch({ repoRoot, taskId: TASK_ID, ...confirmation });
        assert.equal(boundElsewhere.status, 'BLOCKED');
        assert.ok(boundElsewhere.violations.some((violation) => violation.includes(`lane 'api' is already bound to '${TASK_ID}-F2'`)),
            boundElsewhere.violations.join('\n'));
        assert.equal(fs.readFileSync(taskPath, 'utf8'), withOtherChild);

        const linkedQueue = queue.replace('Parent notes.', 'Parent notes. Review follow-up tasks materialized: `'
            + `${TASK_ID}-F9\`; artifact \`${normalizeForArtifact(followUpArtifactPathFor(artifacts.api))}\`.`);
        fs.writeFileSync(taskPath, linkedQueue);
        const linked = materializeReviewFindingsFollowUpTaskBatch({ repoRoot, taskId: TASK_ID, ...confirmation });
        assert.equal(linked.status, 'BLOCKED');
        assert.ok(linked.violations.some((violation) => violation.includes(`lane 'api' artifact is already linked from the parent`)),
            linked.violations.join('\n'));
        assert.equal(fs.readFileSync(taskPath, 'utf8'), linkedQueue);
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
    });

    it('rejects a reused-lane rerun when a fresh binding is tampered, off-path or from another group', () => {
        const repoRoot = makeRepo();
        const { artifacts } = seedMixedReuseGroupedCycleWithoutChild(repoRoot);
        assert.equal(materializeReviewFindingsFollowUpTaskBatch({
            repoRoot, taskId: TASK_ID, reviewTypes: ['api', 'code', 'refactor']
        }).status, 'MATERIALIZED');
        const taskPath = path.join(repoRoot, 'TASK.md');
        const queue = fs.readFileSync(taskPath, 'utf8');
        const freshPath = followUpArtifactPathFor(artifacts.refactor);
        const freshBytes = fs.readFileSync(freshPath);
        const rerunApi = () => materializeReviewFindingsFollowUpTasks({ repoRoot, taskId: TASK_ID, reviewType: 'api' });
        assert.equal(rerunApi().status, 'ALREADY_MATERIALIZED');

        const tampered = readJson(freshPath);
        (tampered.source_receipt as Record<string, unknown>).receipt_sha256 = 'f'.repeat(64);
        writeJson(freshPath, tampered);
        assert.equal(rerunApi().status, 'BLOCKED');
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
        fs.writeFileSync(freshPath, freshBytes);

        const copiedReceiptPath = path.join(path.dirname(artifacts.refactor.receiptPath), 'copied-refactor-receipt.json');
        fs.copyFileSync(artifacts.refactor.receiptPath, copiedReceiptPath);
        const offPath = readJson(freshPath);
        (offPath.source_receipt as Record<string, unknown>).receipt_path = normalizeForArtifact(copiedReceiptPath);
        writeJson(freshPath, offPath);
        assert.equal(rerunApi().status, 'BLOCKED');
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
        fs.writeFileSync(freshPath, freshBytes);

        const otherGroup = queue.replace(/review_follow_up_group_fingerprint=[0-9a-f]{64}/u,
            `review_follow_up_group_fingerprint=${'c'.repeat(64)}`);
        fs.writeFileSync(taskPath, otherGroup);
        assert.equal(rerunApi().status, 'BLOCKED');
        assert.equal(fs.readFileSync(taskPath, 'utf8'), otherGroup);
        fs.writeFileSync(taskPath, queue);
        assert.equal(rerunApi().status, 'ALREADY_MATERIALIZED');
    });

    it('keeps confirmed recovery blocked for a lane whose follow-up artifact entry exists but is corrupted', () => {
        const repoRoot = makeRepo();
        const { artifacts, taskPath, queue } = seedStuckGroupedChild(repoRoot);
        const corruptedPath = followUpArtifactPathFor(artifacts.api);
        fs.writeFileSync(corruptedPath, '{invalid');
        const eventsBefore = readTaskEventTypes(repoRoot);

        const result = materializeReviewFindingsFollowUpTaskBatch({
            repoRoot, taskId: TASK_ID, reviewTypes: ['api', 'refactor'],
            operatorConfirmedUnmaterializedLanes: ['api', 'refactor'],
            operatorConfirmed: 'yes', operatorConfirmedAtUtc: new Date().toISOString()
        });

        assert.equal(result.status, 'BLOCKED', result.output_lines.join('\n'));
        assert.ok(result.violations.some((violation) => violation.includes("lane 'api' has a follow-up artifact entry")),
            result.violations.join('\n'));
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
        assert.equal(fs.readFileSync(corruptedPath, 'utf8'), '{invalid');
        assert.deepEqual(readTaskEventTypes(repoRoot), eventsBefore);
    });

    it('rejects confirmed lanes outside the batch, without pending items or already bound', () => {
        const repoRoot = makeRepo();
        const { taskPath, queue } = seedStuckGroupedChild(repoRoot);
        const eventsBefore = readTaskEventTypes(repoRoot);
        const confirmation = { operatorConfirmed: 'yes', operatorConfirmedAtUtc: new Date().toISOString() };
        const outsideBatch = materializeReviewFindingsFollowUpTaskBatch({
            repoRoot, taskId: TASK_ID, reviewTypes: ['api', 'refactor'],
            operatorConfirmedUnmaterializedLanes: ['api', 'security'], ...confirmation
        });
        assert.equal(outsideBatch.status, 'BLOCKED');
        assert.ok(outsideBatch.violations.some((violation) => violation.includes("'security' is not part of this --review-types batch")),
            outsideBatch.violations.join('\n'));
        const notPending = materializeReviewFindingsFollowUpTaskBatch({
            repoRoot, taskId: TASK_ID, reviewTypes: ['api', 'db', 'refactor'],
            operatorConfirmedUnmaterializedLanes: ['api', 'db'], ...confirmation
        });
        assert.equal(notPending.status, 'BLOCKED');
        assert.ok(notPending.violations.some((violation) => violation.includes("lane 'db' has no authenticated pending obligations")),
            notPending.violations.join('\n'));
        const alreadyBound = materializeReviewFindingsFollowUpTaskBatch({
            repoRoot, taskId: TASK_ID, reviewTypes: ['api', 'code', 'refactor'],
            operatorConfirmedUnmaterializedLanes: ['api', 'code'], ...confirmation
        });
        assert.equal(alreadyBound.status, 'BLOCKED');
        assert.ok(alreadyBound.violations.some((violation) => violation.includes(`lane 'code' is already bound to '${TASK_ID}-F1'`)),
            alreadyBound.violations.join('\n'));
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
        assert.deepEqual(readTaskEventTypes(repoRoot), eventsBefore);
    });

    it('keeps an erased already-bound lane blocked during confirmed recovery of other lanes', () => {
        const repoRoot = makeRepo();
        const { artifacts, taskPath, queue } = seedStuckGroupedChild(repoRoot);
        fs.unlinkSync(followUpArtifactPathFor(artifacts.code));
        const eventsBefore = readTaskEventTypes(repoRoot);

        const result = materializeReviewFindingsFollowUpTaskBatch({
            repoRoot, taskId: TASK_ID, reviewTypes: ['api', 'code', 'refactor'],
            operatorConfirmedUnmaterializedLanes: ['api', 'refactor'],
            operatorConfirmed: 'yes', operatorConfirmedAtUtc: new Date().toISOString()
        });

        assert.equal(result.status, 'BLOCKED', result.output_lines.join('\n'));
        assert.ok(result.violations.some((violation) => (
            violation.includes('incomplete or inconsistent authenticated lane registry')
        )), result.violations.join('\n'));
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
        assert.equal(fs.existsSync(followUpArtifactPathFor(artifacts.api)), false);
        assert.deepEqual(readTaskEventTypes(repoRoot), eventsBefore);
    });

    it('keeps an erased reused lane blocked when the batch extends an existing grouped child', () => {
        const repoRoot = makeRepo();
        const artifacts = seedPendingGroupedFollowUpForReuse(repoRoot);
        const testArtifacts = seedReviewArtifacts(repoRoot, { reviewType: 'test', includeReuseScopeBindings: true });
        persistFollowUpReceiptEvent(repoRoot, testArtifacts, readJson(testArtifacts.receiptPath));
        assert.equal(materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: 'test', dispositionArtifactPath: testArtifacts.dispositionArtifactPath
        }).status, 'ALREADY_MATERIALIZED');
        restartGroupedCycleWithAcceptedReuse(repoRoot, [artifacts, testArtifacts]);
        assert.equal(materializeReviewFindingsFollowUpTasks({
            repoRoot, taskId: TASK_ID, reviewType: REVIEW_TYPE, dispositionArtifactPath: artifacts.dispositionArtifactPath
        }).status, 'ALREADY_MATERIALIZED');
        const erasedPath = followUpArtifactPathFor(testArtifacts);
        const erasedBytes = fs.readFileSync(erasedPath);
        fs.unlinkSync(erasedPath);
        const taskPath = path.join(repoRoot, 'TASK.md');
        const originalQueue = fs.readFileSync(taskPath, 'utf8');
        const queue = originalQueue
            .replace(/review_follow_up_lane_binding=test:[^|]+?\.\s*/u, '')
            .replace(/review_follow_up_lane_artifact=test:`[^`]+`\.\s*/u, '')
            .replace('Review follow-up tasks materialized: `' + TASK_ID + '-F1`; artifact `'
                + normalizeForArtifact(erasedPath) + '`.', '');
        fs.writeFileSync(taskPath, queue);
        const canonicalPath = followUpArtifactPathFor(artifacts);
        const canonicalBytes = fs.readFileSync(canonicalPath);

        const blocked = materializeReviewFindingsFollowUpTaskBatch({
            repoRoot, taskId: TASK_ID, reviewTypes: [REVIEW_TYPE, 'test']
        });

        assert.equal(blocked.status, 'BLOCKED', blocked.output_lines.join('\n'));
        assert.ok(blocked.violations.some((violation) => (
            violation.includes('incomplete or inconsistent authenticated lane registry')
        )), blocked.violations.join('\n'));
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
        assert.deepEqual(fs.readFileSync(canonicalPath), canonicalBytes);
        assert.equal(fs.existsSync(erasedPath), false);
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
        const child = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(child);
        assert.equal(resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, child).status, 'invalid');

        fs.writeFileSync(erasedPath, erasedBytes);
        fs.writeFileSync(taskPath, originalQueue);
        const restored = materializeReviewFindingsFollowUpTaskBatch({
            repoRoot, taskId: TASK_ID, reviewTypes: [REVIEW_TYPE, 'test']
        });
        assert.equal(restored.status, 'ALREADY_MATERIALIZED', restored.output_lines.join('\n'));
        assert.deepEqual(restored.reused_task_ids, [`${TASK_ID}-F1`]);
        const restoredChild = rowFor(repoRoot, `${TASK_ID}-F1`);
        assert.ok(restoredChild);
        assert.equal(resolveAuthenticatedGroupedReviewFollowUpScope(repoRoot, restoredChild).status, 'valid');
        assert.equal(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).length, 1);
    });

    it('publishes no lane and leaves TASK.md unchanged when one batch lane cannot be published', () => {
        const repoRoot = makeRepo();
        const { artifacts } = seedMixedReuseGroupedCycleWithoutChild(repoRoot);
        const outsideRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'garda-batch-publish-outside-'));
        tempRoots.push(outsideRoot);
        const outsidePath = path.join(outsideRoot, 'preserved.txt');
        fs.writeFileSync(outsidePath, 'preserved outside data');
        fs.linkSync(outsidePath, followUpArtifactPathFor(artifacts.refactor));
        const taskPath = path.join(repoRoot, 'TASK.md');
        const queue = fs.readFileSync(taskPath, 'utf8');

        const result = materializeReviewFindingsFollowUpTaskBatch({
            repoRoot, taskId: TASK_ID, reviewTypes: ['api', 'code', 'refactor']
        });

        assert.equal(result.status, 'BLOCKED', result.output_lines.join('\n'));
        assert.ok(result.violations.some((violation) => (
            violation.startsWith('[refactor] Review findings follow-up materialization artifact write failed')
        )), result.violations.join('\n'));
        assert.ok(result.violations.some((violation) => (
            violation.includes('TASK.md changes were rolled back after follow-up artifact write failure.')
        )), result.violations.join('\n'));
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
        assert.equal(fs.readFileSync(outsidePath, 'utf8'), 'preserved outside data');
        for (const lane of ['api', 'code']) {
            assert.equal(fs.existsSync(followUpArtifactPathFor(artifacts[lane])), false, lane);
        }
        assert.deepEqual(result.created_task_ids, []);
        // A publication failure with rollback is not an admission refusal.
        assert.equal(result.admission_refusal_code, undefined);
        assert.equal(fs.existsSync(blockedAttemptRecordPath(repoRoot)), false);
    });

    it('keeps prescribing the batch after a transient TASK.md lock failure', () => {
        const repoRoot = makeRepo();
        const { lanes } = seedMixedReuseGroupedCycleWithoutChild(repoRoot);
        const route = resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes);
        assert.equal(route.nextGate, 'materialize-review-follow-up-tasks');
        const command = route.commands[0]?.command || '';
        const taskPath = path.join(repoRoot, 'TASK.md');
        const queue = fs.readFileSync(taskPath, 'utf8');
        const lockPath = `${taskPath}.garda-status-sync.lock`;
        fs.writeFileSync(lockPath, 'held by another writer');

        const failed = runPrescribedMaterializationCommand(repoRoot, command);

        assert.notEqual(failed.exitCode, 0);
        assert.match(failed.outputLines.join('\n'), /Could not acquire TASK\.md status-sync lock/u);
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
        assert.equal(fs.existsSync(blockedAttemptRecordPath(repoRoot)), false);
        const retryRoute = resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes);
        assert.equal(retryRoute.nextGate, 'materialize-review-follow-up-tasks', `${retryRoute.title} :: ${retryRoute.reason}`);
        assert.equal(retryRoute.commands[0]?.command, command);

        fs.unlinkSync(lockPath);
        const retried = runPrescribedMaterializationCommand(repoRoot, command);
        assert.equal(retried.exitCode, 0, retried.outputLines.join('\n'));
        assert.deepEqual(taskRows(repoRoot).filter((row) => row.taskId.startsWith(`${TASK_ID}-F`)).map((row) => row.taskId),
            [`${TASK_ID}-F1`]);
        assert.notEqual(resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes).nextGate, 'materialize-review-follow-up-tasks');
    });

    it('clears a recorded deterministic refusal when a later attempt fails transiently', () => {
        const repoRoot = makeRepo();
        const { lanes } = seedMixedReuseGroupedCycleWithoutChild(repoRoot);
        assert.equal(materializeReviewFindingsFollowUpTasks({ repoRoot, taskId: TASK_ID, reviewType: 'code' }).status, 'MATERIALIZED');
        const command = resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes).commands[0]?.command || '';
        const refused = runPrescribedMaterializationCommand(repoRoot, command);
        assert.notEqual(refused.exitCode, 0);
        assert.equal(fs.existsSync(blockedAttemptRecordPath(repoRoot)), true);
        assert.equal(resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes).nextGate, 'operator-maintenance');

        const lockPath = path.join(repoRoot, 'TASK.md.garda-status-sync.lock');
        fs.writeFileSync(lockPath, 'held by another writer');
        const transient = materializeReviewFindingsFollowUpTaskBatch({ repoRoot, taskId: TASK_ID, reviewTypes: ['api', 'refactor'] });
        fs.unlinkSync(lockPath);
        assert.equal(transient.status, 'BLOCKED');
        assert.equal(transient.admission_refusal_code, undefined, transient.violations.join('\n'));
        assert.equal(fs.existsSync(blockedAttemptRecordPath(repoRoot)), false);
        assert.equal(resolveGroupedFollowUpNavigatorRoute(repoRoot, lanes).nextGate, 'materialize-review-follow-up-tasks');
    });

    it('blocks the whole batch before mutating TASK.md when one lane fails source validation', () => {
        const repoRoot = makeRepo();
        const { artifacts } = seedMixedReuseGroupedCycleWithoutChild(repoRoot);
        const receipt = readJson(artifacts.api.receiptPath);
        receipt.review_output_sha256 = 'f'.repeat(64);
        writeJson(artifacts.api.receiptPath, receipt);
        const taskPath = path.join(repoRoot, 'TASK.md');
        const queue = fs.readFileSync(taskPath, 'utf8');

        const result = materializeReviewFindingsFollowUpTaskBatch({
            repoRoot, taskId: TASK_ID, reviewTypes: ['api', 'code', 'refactor']
        });

        assert.equal(result.status, 'BLOCKED', result.output_lines.join('\n'));
        assert.ok(result.violations.length > 0);
        assert.ok(result.violations.every((violation) => violation.startsWith('[api] ')), result.violations.join('\n'));
        assert.equal(fs.readFileSync(taskPath, 'utf8'), queue);
        for (const lane of ['code', 'refactor']) {
            assert.equal(fs.existsSync(followUpArtifactPathFor(artifacts[lane])), false, lane);
        }
    });
});
