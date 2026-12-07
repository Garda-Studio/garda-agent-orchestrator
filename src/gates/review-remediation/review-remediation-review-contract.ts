import { countNextStepWork } from '../../core/next-step-measurement';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { sha256RedactedJsonPayload } from '../../core/redaction';
import { isPlainRecord } from '../../core/records';
import { inspectTaskEventFile } from '../../gate-runtime/task-events';
import { readRestartReviewClassification } from './review-remediation-classification-evidence';
import { collectReviewRemediationProtectedBoundarySignals, hasOnlyLaneOwnFullReviewReasons, getReviewRemediationModeAssessmentViolations,
    hasReviewRemediationPolicySourceChange, PROTECTED_BOUNDARY_SIGNAL_OWNERS,
    resolveReviewRemediationModePolicyFromSnapshot, resolveReviewRemediationScopeReviewTypes } from '../../policy/review-remediation-mode-policy';
import { normalizePath } from '../shared/helpers';
import {
    buildReviewRemediationFindingScope,
    getReviewRemediationFindingPaths
} from './review-remediation-finding-scope';
import {
    validateReviewRemediationBaselineArtifact,
    type ReviewRemediationBaselineArtifact
} from './review-remediation-baseline';
import type { ReviewRemediationDeltaClassification } from './review-remediation-delta';
import {
    getAuthoritativeReviewRemediationDecisionViolations,
    resolvePersistedReviewRemediationLaneDecision,
    resolveProfilePolicySnapshotSha256,
    type AuthoritativeReviewRemediationDecision,
    type ReviewRemediationDecisionClassification
} from './review-remediation-recovery-routing';
import { getReviewRemediationDeltaClassificationViolations } from './review-remediation-validation-evidence';
import { getReviewRemediationDeltaHistoryViolations, getReviewRemediationScopeReviewTypesViolations, resolveRemediationRepositoryRoot } from './review-remediation-scope-review-types';

function getScopeBindingViolations(classification: ReviewRemediationDecisionClassification,
    decision?: AuthoritativeReviewRemediationDecision): string[] {
    if (classification.source !== 'delta') return [];
    if (!classification.delta.mode_policy_assessment) return [];
    if (!fs.existsSync(classification.delta.baseline.artifact_path)) {
        return ['authenticated remediation baseline is unavailable.'];
    }
    const baseline = readAuthenticatedBaseline(classification.delta);
    if (resolveProfilePolicySnapshotSha256(classification.profilePolicySnapshot)
        !== baseline.bindings.policy.profile_policy_snapshot_sha256) {
        return ['remediation scope policy snapshot differs from the authenticated baseline.'];
    }
    const resolution = resolveReviewRemediationModePolicyFromSnapshot(classification.profilePolicySnapshot);
    const assessment = classification.delta.mode_policy_assessment;
    const repoRoot = resolveRemediationRepositoryRoot(classification.delta.baseline.artifact_path);
    const globalSignals = [...assessment.protected_boundary_signals, ...collectReviewRemediationProtectedBoundarySignals({
        changedFiles: classification.delta.documents_only ? [] : classification.delta.changed_files
    })].some((signal) => !(signal in PROTECTED_BOUNDARY_SIGNAL_OWNERS));
    const requiresEveryLaneFull = resolveReviewRemediationScopeReviewTypes(assessment) === null || !classification.delta.scope.membership_unchanged
        || resolution.policy.force_full_categories.includes(classification.delta.category)
        || hasReviewRemediationPolicySourceChange(classification.delta.changed_files, repoRoot) || globalSignals
        || assessment.full_review_reasons.some((reason) => reason === 'task criteria changed after the authenticated review baseline'
            || reason === 'review policy changed after the authenticated review baseline');
    const globalScopeViolations = requiresEveryLaneFull
        && (!decision || decision.lane_decisions.some((recordedLane) => {
            const lane = resolvePersistedReviewRemediationLaneDecision(classification, recordedLane);
            return !lane.invalidated || lane.mode !== 'FULL' || lane.reuse_eligible;
        }))
        ? ['remediation requires every lane to be invalidated in FULL.'] : [];
    return [...globalScopeViolations, ...getReviewRemediationModeAssessmentViolations({
        assessment: classification.delta.mode_policy_assessment, allowLegacyScope: true,
        policy: resolution.policy, legacyFallback: resolution.legacy_fallback,
        reviewType: classification.delta.review_type, category: classification.delta.category,
        changedFilesCount: classification.delta.changed_files.length, changedLinesTotal: classification.delta.changed_lines_total
    }), ...getReviewRemediationScopeReviewTypesViolations({
        repoRoot,
        delta: classification.delta, profilePolicySnapshot: classification.profilePolicySnapshot,
        authenticatedPreflightSha256: decision && 'preflight_sha256' in decision
            && typeof decision.preflight_sha256 === 'string' ? decision.preflight_sha256 : undefined
    })];
}

/**
 * Authenticate a lane's cumulative fix against that lane's own last review, passed or failed. A failed review's
 * fix-now findings are reconciled from that lane's own baseline, as for the review that started the restart.
 */
function getLaneDelta(classification: Extract<ReviewRemediationDecisionClassification, { source: 'delta' }>,
    decision: AuthoritativeReviewRemediationDecision, reviewType: string): ReviewRemediationDeltaClassification {
    const parent = classification.delta;
    const candidate = parent.lane_deltas?.[reviewType];
    if (!candidate) return parent;
    const lane = decision.lane_decisions.find((entry) => entry.review_type === reviewType);
    const candidateScope = resolveReviewRemediationScopeReviewTypes(candidate.mode_policy_assessment);
    // FULL reasons that belong only to the review that started the restart leave the other reviews to their own measure.
    const parentAllowsLane = parent.full_review_required
        ? hasOnlyLaneOwnFullReviewReasons(parent) && reviewType !== parent.review_type
            && !parent.mode_policy_assessment?.full_review_types?.includes(reviewType)
        : parent.mode_policy_assessment?.delta_eligible_review_types.includes(reviewType) === true;
    if (!parentAllowsLane || candidate.full_review_required || lane?.mode !== 'DELTA'
        || candidate.task_id !== parent.task_id || candidate.review_type !== reviewType
        || !candidate.mode_policy_assessment?.delta_eligible_review_types.includes(reviewType)
        || !candidateScope?.includes(reviewType)
        || JSON.stringify(candidate.scope.full_review_scope) !== JSON.stringify(parent.scope.full_review_scope)
        || getReviewRemediationDeltaClassificationViolations(candidate).length) {
        throw new Error(`Carried DELTA for '${reviewType}' has invalid classification or scope.`);
    }
    readAuthenticatedBaseline(candidate);
    const childClassification = { ...classification, delta: candidate };
    const scopeViolations = getScopeBindingViolations(childClassification, decision);
    const historyViolations = getReviewRemediationDeltaHistoryViolations({
        repoRoot: resolveRemediationRepositoryRoot(candidate.baseline.artifact_path), delta: candidate, reviewType,
        profilePolicySnapshot: classification.profilePolicySnapshot,
        timelineBoundaryClassificationSha256: parent.classification_sha256
    });
    if (scopeViolations.length || historyViolations.length) {
        throw new Error(`Carried DELTA for '${reviewType}' is not authenticated: ${[...scopeViolations, ...historyViolations].join(' ')}`);
    }
    return candidate;
}

export const REVIEW_REMEDIATION_REVIEW_CONTRACT_SCHEMA_VERSION = 1 as const;
export type ReviewRemediationReviewMode = 'FULL' | 'DELTA';

export interface ReviewRemediationReviewContractBase {
    baseline_artifact_path: string;
    baseline_artifact_sha256: string;
    review_receipt_sha256: string;
    review_receipt_snapshot_sha256: string;
    review_context_sha256: string;
    review_tree_state_sha256: string;
    review_scope_sha256: string;
    scope_sha256: string;
    delta_base_snapshot_sha256: string;
}

export interface ReviewRemediationReviewContractDelta {
    origin_review_type: string;
    classification_sha256: string;
    current_snapshot_sha256: string;
    required_delta_targets: string[];
    required_delta_targets_sha256: string;
    context_files: string[];
    context_files_sha256: string;
}

export interface ReviewRemediationFindingReconciliationContract {
    baseline_finding_ids: string[];
    baseline_finding_ids_sha256: string;
    resolvable_finding_ids: string[];
    resolvable_finding_ids_sha256: string;
    protected_open_finding_ids: string[];
    protected_open_finding_ids_sha256: string;
    protected_fix_now_finding_ids: string[];
    protected_fix_now_finding_ids_sha256: string;
}

export interface ReviewRemediationReviewContract {
    schema_version: typeof REVIEW_REMEDIATION_REVIEW_CONTRACT_SCHEMA_VERSION;
    task_id: string;
    review_type: string;
    mode: ReviewRemediationReviewMode;
    source: 'initial_full' | 'remediation_full' | 'remediation_delta';
    preflight_sha256: string;
    authoritative_decision_sha256: string | null;
    classification_sha256: string | null;
    full_review_scope: string[];
    full_review_scope_sha256: string;
    base: ReviewRemediationReviewContractBase | null;
    delta: ReviewRemediationReviewContractDelta | null;
    finding_reconciliation: ReviewRemediationFindingReconciliationContract;
    complete_scope_lineage_sha256: string;
    contract_sha256: string;
}

export interface ReviewRemediationReviewContractValidationAuthority {
    taskId: string;
    reviewType: string;
    preflightSha256: string;
    mode: ReviewRemediationReviewMode;
    fullReviewScope: readonly string[];
    persistedDecisionSha256: string | null;
    authoritativeDecisionSha256: string | null;
    authoritativeClassificationSha256: string | null;
    authoritativeDecision: ReviewRemediationAuthoritativeDecisionBinding | null;
    authoritativeClassification: ReviewRemediationDecisionClassification | null;
    acceptedCurrentPassReplacement?: boolean;
    /** Native preservation authority for unchanged reviewed work. The execution contract keeps its original preflight. */
    preserved_current_scope?: {
        current_preflight_sha256: string;
        preserving_decision_sha256: string;
        preserving_classification_sha256: string;
    };
}

/**
 * Receipt trees kept through the current fix and consecutive authenticated decisions whose trees link up.
 */
export function resolveFixPreservedTreeStateSha256s(
    authority: Pick<ReviewRemediationReviewContractValidationAuthority,
        'taskId' | 'reviewType' | 'authoritativeDecision' | 'authoritativeClassification'> | null
): string[] {
    const decision = authority?.authoritativeDecision;
    const classification = authority?.authoritativeClassification;
    if (!decision || classification?.source !== 'delta') return [];
    if (decision.status !== 'READY' || getAuthoritativeReviewRemediationDecisionViolations(decision, { expectedTaskId: authority.taskId }).length
        || decision.classification_sha256 !== classification.delta.classification_sha256
        || getReviewRemediationDeltaClassificationViolations(classification.delta).length) return [];
    const scopeReviewTypes = resolveReviewRemediationScopeReviewTypes(classification.delta.mode_policy_assessment);
    if (!Array.isArray(scopeReviewTypes) || scopeReviewTypes.includes(authority.reviewType)) return [];
    if (getScopeBindingViolations(classification, decision).length) return [];
    const lane = decision.lane_decisions.find((entry) => entry.review_type === authority?.reviewType);
    if (!lane || lane.invalidated || !lane.reuse_eligible) return [];
    const baselineTree = normalizeHash(readAuthenticatedBaseline(classification.delta).bindings.tree.review_tree_state_sha256);
    const reviewsRoot = path.dirname(classification.delta.baseline.artifact_path);
    const restarts: Record<string, unknown>[] = [];
    const integrity = inspectTaskEventFile(path.resolve(reviewsRoot, '../task-events', authority.taskId + '.jsonl'), authority.taskId, {
        onIntegrityEvent: (event) => {
            if (event.event_type === 'REVIEW_CYCLE_RESTARTED') restarts.push(isPlainRecord(event.details) ? event.details : {});
        }
    });
    if (integrity.status !== 'PASS') return [baselineTree];
    let tree = baselineTree;
    const trees = [tree];
    for (const details of restarts.reverse()) {
        const previousDecision = details.authoritative_review_decision;
        if (isPlainRecord(previousDecision) && previousDecision.decision_sha256 === decision.decision_sha256) continue;
        if (details.task_id !== authority.taskId || details.status !== 'PASSED'
            || details.event_type !== 'REVIEW_CYCLE_RESTARTED'
            || details.review_tree_state_sha256 !== tree
            || getAuthoritativeReviewRemediationDecisionViolations(previousDecision, { expectedTaskId: authority.taskId }).length
            || !isPlainRecord(previousDecision) || previousDecision.status !== 'READY'
            || previousDecision.preflight_sha256 !== details.preflight_sha256) break;
        try {
            const previous = readRestartReviewClassification({ reviewsRoot, taskId: authority.taskId, details }) as ReviewRemediationDecisionClassification;
            if (previous?.source !== 'delta') break;
            const typedDecision = previousDecision as unknown as ReviewRemediationAuthoritativeDecisionBinding;
            buildReviewRemediationReviewContract({ taskId: authority.taskId, reviewType: typedDecision.current_review_type,
                preflightSha256: typedDecision.preflight_sha256, fullReviewScope: previous.delta.scope.full_review_scope,
                authoritativeDecision: typedDecision, classification: previous });
            const previousLane = typedDecision.lane_decisions.find((entry) => entry.review_type === authority.reviewType);
            const previousScopeReviewTypes = resolveReviewRemediationScopeReviewTypes(previous.delta.mode_policy_assessment);
            if (!previousLane || previousLane.invalidated || !previousLane.reuse_eligible
                || previousScopeReviewTypes === null || previousScopeReviewTypes.includes(authority.reviewType)) break;
            tree = normalizeHash(readAuthenticatedBaseline(previous.delta).bindings.tree.review_tree_state_sha256);
            trees.push(tree);
        } catch {
            break;
        }
    }
    return [...new Set(trees)];
}

export interface ReviewerRemediationCoverageDeclaration {
    mode: ReviewRemediationReviewMode;
    contract_sha256: string;
    covered_delta_targets: string[];
    inspected_prior_finding_ids: string[];
}

export interface ReviewRemediationAuthoritativeDecisionBinding
    extends AuthoritativeReviewRemediationDecision {
    preflight_sha256: string;
}

export function reviewEvidenceRequiresFindingsValidation(
    receipt: Readonly<Record<string, unknown>>,
    reviewContext: Readonly<Record<string, unknown>>
): boolean {
    const hasOwn = (record: Readonly<Record<string, unknown>>, key: string): boolean => (
        Object.prototype.hasOwnProperty.call(record, key)
    );
    const hasMalformedOutputContract = hasOwn(receipt, 'review_output_contract')
        && !isPlainRecord(receipt.review_output_contract);
    const outputContract = isPlainRecord(receipt.review_output_contract)
        ? receipt.review_output_contract
        : null;
    const rawFormats = [
        ...(hasOwn(receipt, 'review_output_format') ? [receipt.review_output_format] : []),
        ...(outputContract && hasOwn(outputContract, 'format') ? [outputContract.format] : [])
    ];
    const hasMissingOutputContractFormat = outputContract !== null && !hasOwn(outputContract, 'format');
    const formats = rawFormats
        .filter((value): value is string => typeof value === 'string')
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean);
    const hasBlankFormat = rawFormats.some((value) => typeof value === 'string' && !value.trim());
    const hasMalformedFormat = rawFormats.some((value) => typeof value !== 'string');
    const hasUnknownFormat = formats.some((format) => !['findings_json', 'verdict_token'].includes(format));
    const hasFindingsValidationMarker = hasOwn(receipt, 'review_findings_validation');
    const hasSchemaVersion = hasOwn(reviewContext, 'schema_version');
    const schemaVersion = Number(reviewContext.schema_version);
    const hasMalformedSchemaVersion = hasSchemaVersion && (
        !['number', 'string'].includes(typeof reviewContext.schema_version)
        || !Number.isInteger(schemaVersion)
        || schemaVersion < 1
    );
    return schemaVersion >= 3
        || hasMalformedOutputContract
        || hasMissingOutputContractFormat
        || hasBlankFormat
        || hasMalformedFormat
        || hasUnknownFormat
        || hasMalformedSchemaVersion
        || formats.includes('findings_json')
        || hasFindingsValidationMarker;
}

const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const REVIEW_CONTRACT_KEYS = [
    'authoritative_decision_sha256',
    'base',
    'classification_sha256',
    'complete_scope_lineage_sha256',
    'contract_sha256',
    'delta',
    'finding_reconciliation',
    'full_review_scope',
    'full_review_scope_sha256',
    'mode',
    'preflight_sha256',
    'review_type',
    'schema_version',
    'source',
    'task_id'
] as const;
const REVIEW_CONTRACT_BASE_KEYS = [
    'baseline_artifact_path',
    'baseline_artifact_sha256',
    'delta_base_snapshot_sha256',
    'review_context_sha256',
    'review_receipt_sha256',
    'review_receipt_snapshot_sha256',
    'review_scope_sha256',
    'review_tree_state_sha256',
    'scope_sha256'
] as const;
const REVIEW_CONTRACT_DELTA_KEYS = [
    'classification_sha256',
    'context_files',
    'context_files_sha256',
    'current_snapshot_sha256',
    'origin_review_type',
    'required_delta_targets',
    'required_delta_targets_sha256'
] as const;
const REVIEW_CONTRACT_RECONCILIATION_KEYS = [
    'baseline_finding_ids',
    'baseline_finding_ids_sha256',
    'protected_fix_now_finding_ids',
    'protected_fix_now_finding_ids_sha256',
    'protected_open_finding_ids',
    'protected_open_finding_ids_sha256',
    'resolvable_finding_ids',
    'resolvable_finding_ids_sha256'
] as const;

function hasExactKeys(value: Record<string, unknown>, expectedKeys: readonly string[]): boolean {
    return JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...expectedKeys].sort());
}

function normalizeHash(value: unknown): string {
    const normalized = String(value || '').trim().toLowerCase();
    if (!SHA256_PATTERN.test(normalized)) {
        throw new Error('Review remediation review contract requires lowercase SHA-256 bindings.');
    }
    return normalized;
}

function normalizeCanonicalPaths(values: readonly string[]): string[] {
    return [...new Set(values
        .map((entry) => normalizePath(String(entry || '').trim()).replace(/^\.\//u, ''))
        .filter(Boolean))].sort();
}

function normalizeCanonicalIds(values: readonly string[]): string[] {
    return [...new Set(values.map((entry) => String(entry || '').trim()).filter(Boolean))].sort();
}

function hashList(values: readonly string[]): string {
    return sha256RedactedJsonPayload([...values]);
}

function getClassificationBaselineBindingViolation(
    base: ReviewRemediationReviewContractBase | null,
    baseline: unknown
): string | null {
    if (!isPlainRecord(base) || !isPlainRecord(baseline)) {
        return 'DELTA review_execution base does not match the authenticated classification baseline identity.';
    }
    const expected = {
        baseline_artifact_path: normalizePath(String(baseline.artifact_path || '')),
        baseline_artifact_sha256: String(baseline.artifact_sha256 || '').trim().toLowerCase(),
        review_tree_state_sha256: String(baseline.review_tree_state_sha256 || '').trim().toLowerCase(),
        delta_base_snapshot_sha256: String(baseline.delta_base_snapshot_sha256 || '').trim().toLowerCase()
    };
    const actual = {
        baseline_artifact_path: normalizePath(String(base.baseline_artifact_path || '')),
        baseline_artifact_sha256: String(base.baseline_artifact_sha256 || ''),
        review_tree_state_sha256: String(base.review_tree_state_sha256 || ''),
        delta_base_snapshot_sha256: String(base.delta_base_snapshot_sha256 || '')
    };
    return JSON.stringify(actual) === JSON.stringify(expected)
        ? null
        : 'DELTA review_execution base does not match the authenticated classification baseline identity.';
}

function stringList(value: unknown): string[] {
    return Array.isArray(value) ? value.map(String) : [];
}

function buildCompleteScopeLineageSha256(
    contract: Pick<ReviewRemediationReviewContract,
        'task_id'
        | 'review_type'
        | 'mode'
        | 'preflight_sha256'
        | 'full_review_scope_sha256'
        | 'authoritative_decision_sha256'
        | 'classification_sha256'
        | 'base'
        | 'delta'
        | 'finding_reconciliation'>
): string {
    return sha256RedactedJsonPayload({
        task_id: contract.task_id,
        review_type: contract.review_type,
        mode: contract.mode,
        preflight_sha256: contract.preflight_sha256,
        full_review_scope_sha256: contract.full_review_scope_sha256,
        authoritative_decision_sha256: contract.authoritative_decision_sha256,
        classification_sha256: contract.classification_sha256,
        base: contract.base,
        delta: contract.delta,
        finding_reconciliation: contract.finding_reconciliation
    });
}

function requireLaneDecision(
    decision: ReviewRemediationAuthoritativeDecisionBinding,
    taskId: string,
    reviewType: string,
    preflightSha256: string
) {
    const violations = getAuthoritativeReviewRemediationDecisionViolations(decision, { expectedTaskId: taskId });
    if (normalizeHash(decision.preflight_sha256) !== preflightSha256) {
        violations.push('authoritative remediation decision preflight_sha256 is stale.');
    }
    if (violations.length > 0 || decision.status !== 'READY') {
        throw new Error(`Authoritative remediation decision is invalid: ${violations.join(' ')}`);
    }
    const lane = decision.lane_decisions.find((entry) => entry.review_type === reviewType);
    if (!lane) {
        throw new Error(`Authoritative remediation decision has no lane '${reviewType}'.`);
    }
    return lane;
}

function readAuthenticatedBaseline(
    delta: ReviewRemediationDeltaClassification
): ReviewRemediationBaselineArtifact {
    const validation = validateReviewRemediationBaselineArtifact({
        artifactPath: delta.baseline.artifact_path,
        expectedArtifactSha256: delta.baseline.artifact_sha256,
        expectedTaskId: delta.task_id,
        expectedReviewType: delta.review_type,
        expectedReviewTreeStateSha256: delta.baseline.review_tree_state_sha256
    });
    if (!validation.valid || !validation.artifact) {
        throw new Error(
            `Review remediation DELTA baseline is invalid: ${validation.violations.join(' ')}`
        );
    }
    return validation.artifact;
}

export function buildReviewRemediationFindingReconciliation(
    baseline: ReviewRemediationBaselineArtifact | null,
    deltaTargets: readonly string[]
): ReviewRemediationFindingReconciliationContract {
    const baselineFindingIds = normalizeCanonicalIds(
        baseline?.accepted_findings.map((finding) => finding.id) ?? []
    );
    const targetSet = new Set(deltaTargets);
    const resolvableFindingIds = normalizeCanonicalIds(
        baseline?.accepted_findings
            .filter((finding) => {
                const paths = getReviewRemediationFindingPaths(baseline!, finding);
                return paths !== null && paths.every((filePath) => targetSet.has(filePath));
            })
            .map((finding) => finding.id) ?? []
    );
    const resolvableSet = new Set(resolvableFindingIds);
    const protectedOpenFindingIds = baselineFindingIds.filter((findingId) => !resolvableSet.has(findingId));
    const protectedOpenSet = new Set(protectedOpenFindingIds);
    const protectedFixNowFindingIds = normalizeCanonicalIds(
        baseline?.fix_now_items
            .filter((item) => item.kind === 'finding' && protectedOpenSet.has(item.id))
            .map((item) => item.id) ?? []
    );
    return {
        baseline_finding_ids: baselineFindingIds,
        baseline_finding_ids_sha256: hashList(baselineFindingIds),
        resolvable_finding_ids: resolvableFindingIds,
        resolvable_finding_ids_sha256: hashList(resolvableFindingIds),
        protected_open_finding_ids: protectedOpenFindingIds,
        protected_open_finding_ids_sha256: hashList(protectedOpenFindingIds),
        protected_fix_now_finding_ids: protectedFixNowFindingIds,
        protected_fix_now_finding_ids_sha256: hashList(protectedFixNowFindingIds)
    };
}

export function getReviewRemediationFindingReconciliationViolations(
    value: unknown,
    baseline: ReviewRemediationBaselineArtifact | null,
    deltaTargets: readonly string[]
): string[] {
    if (!isPlainRecord(value)) {
        return ['review_execution finding reconciliation contract is missing.'];
    }
    const expected = buildReviewRemediationFindingReconciliation(baseline, deltaTargets);
    return JSON.stringify(value) === JSON.stringify(expected)
        ? []
        : [
            'review_execution finding reconciliation does not match the authenticated baseline and exact DELTA targets.'
        ];
}

export function getAuthenticatedBaselineReviewScopeViolation(
    base: ReviewRemediationReviewContractBase,
    baseline: ReviewRemediationBaselineArtifact
): string | null {
    return base.review_scope_sha256 === baseline.bindings.scope.review_scope_sha256
        ? null
        : 'DELTA review_execution base review_scope_sha256 does not match the authenticated baseline.';
}

export function getRemediationContractDecisionBindingViolation(
    contract: Pick<ReviewRemediationReviewContract,
        'authoritative_decision_sha256' | 'classification_sha256'>,
    persistedDecisionSha256: unknown,
    authoritativeDecisionSha256: unknown,
    authoritativeClassificationSha256: string
): string | null {
    const persisted = String(persistedDecisionSha256 || '').trim().toLowerCase();
    const authoritative = String(authoritativeDecisionSha256 || '').trim().toLowerCase();
    const classification = String(authoritativeClassificationSha256 || '').trim().toLowerCase();
    return SHA256_PATTERN.test(persisted)
        && SHA256_PATTERN.test(authoritative)
        && SHA256_PATTERN.test(classification)
        && persisted === authoritative
        && contract.authoritative_decision_sha256 === authoritative
        && contract.classification_sha256 === classification
        ? null
        : 'persisted remediation review execution contract is not bound to the final authoritative lane decision and classification';
}

export function getRemediationContractClassificationBindingViolations(
    contract: ReviewRemediationReviewContract,
    decision: AuthoritativeReviewRemediationDecision,
    classification: unknown,
    options: { allowSupersededBaseline?: boolean } = {}
): string[] {
    if (!isPlainRecord(classification)) {
        return ['persisted remediation review execution classification is missing.'];
    }
    const violations: string[] = [];
    const source = String(classification.source || '');
    if (source !== decision.classification_source) {
        violations.push('persisted remediation classification source does not match the authoritative decision.');
    }
    if (contract.classification_sha256 !== decision.classification_sha256) {
        violations.push('review_execution classification_sha256 does not match the authoritative decision.');
    }
    if (source === 'delta') {
        if (!isPlainRecord(classification.delta)) {
            violations.push('persisted authoritative DELTA classification payload is missing.');
            return violations;
        }
        const parentDelta = classification.delta as unknown as ReviewRemediationDeltaClassification;
        const deltaViolations = getReviewRemediationDeltaClassificationViolations(parentDelta);
        if (deltaViolations.length > 0) {
            violations.push(
                `persisted authoritative DELTA classification is invalid: ${deltaViolations.join(' ')}`
            );
        }
        if (parentDelta.classification_sha256 !== decision.classification_sha256) {
            violations.push('persisted DELTA classification hash does not match the authoritative decision.');
        }
        let delta = parentDelta;
        try {
            violations.push(...getScopeBindingViolations(classification as unknown as ReviewRemediationDecisionClassification, decision));
            if (contract.mode === 'DELTA') {
                delta = getLaneDelta(classification as unknown as Extract<ReviewRemediationDecisionClassification, { source: 'delta' }>,
                    decision, contract.review_type);
                if (delta.mode_policy_assessment
                    && resolveReviewRemediationScopeReviewTypes(delta.mode_policy_assessment) === null) {
                    violations.push('unclassified remediation review scopes require FULL mode.');
                }
                violations.push(...getReviewRemediationDeltaHistoryViolations({
                    repoRoot: resolveRemediationRepositoryRoot(delta.baseline.artifact_path), delta,
                    reviewType: contract.review_type, profilePolicySnapshot: classification.profilePolicySnapshot,
                    ...(delta !== parentDelta ? { timelineBoundaryClassificationSha256: parentDelta.classification_sha256 } : {})
                }));
                if (delta.mode_policy_assessment && !delta.mode_policy_assessment.delta_eligible_review_types.includes(contract.review_type)) {
                    violations.push('DELTA review lane is not eligible under the authenticated mode assessment.');
                }
            }
        } catch (error) {
            violations.push(error instanceof Error ? error.message : String(error));
        }
        if (parentDelta.task_id !== decision.task_id || parentDelta.review_type !== decision.current_review_type) {
            violations.push(
                'persisted DELTA classification does not match the authoritative task and review lane (failed review origin).'
            );
        }
        const deltaScope = isPlainRecord(delta.scope)
            && Array.isArray(delta.scope.full_review_scope)
            && Array.isArray(delta.scope.required_delta_targets)
            && Array.isArray(delta.scope.optional_context_files)
            ? delta.scope
            : null;
        // A DELTA review reads targets inside the classification's scope, so its contract carries that scope.
        // A lane in FULL reviews its own current preflight scope, which the caller checks against the
        // authenticated preflight; the origin lane's DELTA union (the baseline files too) does not bound it.
        if (contract.mode === 'DELTA' && deltaScope) {
            const expectedFullScope = normalizeCanonicalPaths(deltaScope.full_review_scope);
            if (JSON.stringify(contract.full_review_scope) !== JSON.stringify(expectedFullScope)) {
                violations.push(
                    'review_execution full scope does not match the authenticated DELTA classification.'
                );
            }
        }
        if (contract.mode === 'DELTA' && deltaScope) {
            const baselineBindingViolation = getClassificationBaselineBindingViolation(
                contract.base,
                delta.baseline
            );
            if (baselineBindingViolation) {
                violations.push(baselineBindingViolation);
            }
            let expectedTargets = normalizeCanonicalPaths(deltaScope.required_delta_targets);
            let expectedContextFiles = normalizeCanonicalPaths(deltaScope.optional_context_files);
            if (options.allowSupersededBaseline === true && contract.delta) {
                expectedTargets = normalizeCanonicalPaths(contract.delta.required_delta_targets);
                expectedContextFiles = normalizeCanonicalPaths(contract.delta.context_files);
            } else if (delta.review_type === contract.review_type) {
                let findingScope;
                try {
                    findingScope = buildReviewRemediationFindingScope(
                        readAuthenticatedBaseline(delta),
                        deltaScope.required_delta_targets,
                        deltaScope.full_review_scope
                    );
                } catch (error: unknown) {
                    violations.push(error instanceof Error ? error.message : String(error));
                    return violations;
                }
                violations.push(...findingScope.fullReviewReasons);
                expectedTargets = normalizeCanonicalPaths(findingScope.requiredTargets);
                expectedContextFiles = normalizeCanonicalPaths(findingScope.contextFiles);
            }
            const expectedDelta = {
                origin_review_type: delta.review_type,
                classification_sha256: delta.classification_sha256,
                current_snapshot_sha256: delta.current_snapshot_sha256,
                required_delta_targets: expectedTargets,
                required_delta_targets_sha256: hashList(expectedTargets),
                context_files: expectedContextFiles,
                context_files_sha256: hashList(expectedContextFiles)
            };
            if (JSON.stringify(contract.delta) !== JSON.stringify(expectedDelta)) {
                violations.push(
                    'DELTA review_execution targets, context files, or snapshot do not match the authenticated classification.'
                );
            }
        } else if (contract.mode === 'DELTA') {
            violations.push('persisted authoritative DELTA classification scope is missing.');
        }
    } else if (source === 'runtime_fix') {
        if (!isPlainRecord(classification.classification)) {
            violations.push('persisted authoritative runtime-fix classification payload is missing.');
            return violations;
        }
        const classificationSha256 = sha256RedactedJsonPayload(
            classification.classification
        );
        if (classificationSha256 !== decision.classification_sha256) {
            violations.push('persisted runtime-fix classification hash does not match the authoritative decision.');
        }
    } else {
        violations.push(`persisted remediation classification source '${source || 'missing'}' is invalid.`);
    }
    return violations;
}

export function buildReviewRemediationReviewContract(options: {
    taskId: string;
    reviewType: string;
    preflightSha256: string;
    fullReviewScope: readonly string[];
    authoritativeDecision?: ReviewRemediationAuthoritativeDecisionBinding | null;
    classification?: ReviewRemediationDecisionClassification | null;
}): ReviewRemediationReviewContract {
    const taskId = String(options.taskId || '').trim();
    const reviewType = String(options.reviewType || '').trim().toLowerCase();
    const preflightSha256 = normalizeHash(options.preflightSha256);
    const fullReviewScope = normalizeCanonicalPaths(options.fullReviewScope);
    if (!taskId) {
        throw new Error('Review remediation review contract requires a non-empty task id.');
    }
    if (!/^[a-z][a-z0-9-]*$/u.test(reviewType)) {
        throw new Error('Review remediation review contract requires a canonical review type.');
    }
    const decision = options.authoritativeDecision ?? null;
    const classification = options.classification ?? null;
    const lane = decision ? resolvePersistedReviewRemediationLaneDecision(classification,
        requireLaneDecision(decision, taskId, reviewType, preflightSha256)) : null;
    if (lane && !['FULL', 'DELTA'].includes(lane.mode)) {
        throw new Error(
            `Review remediation review contract cannot be built for lane mode '${lane.mode}'.`
        );
    }
    if ((decision === null) !== (classification === null)) {
        throw new Error(
            'Review remediation review contract requires decision and classification authority together.'
        );
    }
    if (decision && classification?.source !== decision.classification_source) {
        throw new Error(
            'Review remediation classification source does not match the authoritative decision.'
        );
    }
    if (decision && classification?.source === 'runtime_fix') {
        if (
            !isPlainRecord(classification.classification)
            || sha256RedactedJsonPayload(classification.classification) !== decision.classification_sha256
        ) {
            throw new Error(
                'Review remediation runtime-fix classification does not match the authoritative decision.'
            );
        }
    }
    const parentDelta = classification?.source === 'delta' ? classification.delta : null;
    const mode: ReviewRemediationReviewMode = lane?.mode === 'DELTA' ? 'DELTA' : 'FULL';
    if (parentDelta && (parentDelta.task_id !== taskId || !decision || parentDelta.review_type !== decision.current_review_type
        || decision.classification_sha256 !== parentDelta.classification_sha256)) {
        throw new Error('Remediation delta does not match the current task, review lane, or authoritative decision.');
    }
    const delta = parentDelta && classification?.source === 'delta' && decision && mode === 'DELTA'
        ? getLaneDelta(classification, decision, reviewType) : parentDelta;
    if (mode === 'DELTA' && (!delta || delta.full_review_required)) {
        throw new Error('DELTA review mode requires an authenticated non-FULL remediation delta classification.');
    }
    if (mode === 'DELTA' && delta?.mode_policy_assessment
        && !delta.mode_policy_assessment.delta_eligible_review_types.includes(reviewType)) {
        throw new Error('DELTA review lane is not eligible under the authenticated mode assessment.');
    }
    if (delta) {
        const deltaViolations = getReviewRemediationDeltaClassificationViolations(parentDelta!);
        if (deltaViolations.length > 0) {
            throw new Error(`Remediation delta classification is invalid: ${deltaViolations.join(' ')}`);
        }
        const scopeViolations = getScopeBindingViolations(classification!, decision ?? undefined);
        if (scopeViolations.length) throw new Error(scopeViolations.join(' '));
        if (mode === 'DELTA') {
            const historyViolations = getReviewRemediationDeltaHistoryViolations({
                repoRoot: resolveRemediationRepositoryRoot(delta.baseline.artifact_path), delta, reviewType,
                profilePolicySnapshot: classification?.source === 'delta' ? classification.profilePolicySnapshot : null,
                ...(delta !== parentDelta ? { timelineBoundaryClassificationSha256: parentDelta!.classification_sha256 } : {})
            });
            if (historyViolations.length) throw new Error(historyViolations.join(' '));
        }
    }
    const baseline = mode === 'DELTA' ? readAuthenticatedBaseline(delta!) : null;
    // Only the failed review owes its findings; another review that repeats reads the fix alone.
    const findingBaseline = delta?.review_type === reviewType ? baseline : null;
    const findingScope = findingBaseline && delta ? buildReviewRemediationFindingScope(
        findingBaseline, delta.scope.required_delta_targets, delta.scope.full_review_scope
    ) : null;
    if (findingScope?.fullReviewReasons.length) {
        throw new Error(`DELTA review cannot cover the blocking baseline: ${findingScope.fullReviewReasons.join(' ')}`);
    }
    const requiredDeltaTargets = normalizeCanonicalPaths(
        findingScope?.requiredTargets ?? (mode === 'DELTA' ? delta!.scope.required_delta_targets : [])
    );
    const contextFiles = normalizeCanonicalPaths(
        findingScope?.contextFiles ?? (mode === 'DELTA' ? delta!.scope.optional_context_files : [])
    );
    if (mode === 'DELTA') {
        const deltaFullReviewScope = normalizeCanonicalPaths(delta!.scope.full_review_scope);
        const fullScopeSet = new Set(fullReviewScope);
        const foreignTargets = requiredDeltaTargets.filter((entry) => !fullScopeSet.has(entry));
        const foreignContextFiles = contextFiles.filter((entry) => !fullScopeSet.has(entry));
        if (requiredDeltaTargets.length === 0 || foreignTargets.length > 0) {
            throw new Error(
                `DELTA review targets must be a non-empty subset of the authenticated full review scope: `
                + `${foreignTargets.join(', ') || 'no targets'}.`
            );
        }
        if (JSON.stringify(deltaFullReviewScope) !== JSON.stringify(fullReviewScope)) {
            throw new Error('DELTA classification full review scope does not match the current preflight scope.');
        }
        if (foreignContextFiles.length > 0) {
            throw new Error(
                'DELTA review context files must be a subset of the authenticated full review scope: '
                + `${foreignContextFiles.join(', ')}.`
            );
        }
    }
    const base: ReviewRemediationReviewContractBase | null = baseline && delta
        ? {
            baseline_artifact_path: normalizePath(delta.baseline.artifact_path),
            baseline_artifact_sha256: normalizeHash(delta.baseline.artifact_sha256),
            review_receipt_sha256: normalizeHash(baseline.bindings.receipt.artifact_sha256),
            review_receipt_snapshot_sha256: normalizeHash(baseline.bindings.receipt.snapshot_sha256),
            review_context_sha256: normalizeHash(baseline.bindings.context.review_context_sha256),
            review_tree_state_sha256: normalizeHash(baseline.bindings.tree.review_tree_state_sha256),
            review_scope_sha256: normalizeHash(baseline.bindings.scope.review_scope_sha256),
            scope_sha256: normalizeHash(baseline.bindings.scope.scope_sha256),
            delta_base_snapshot_sha256: normalizeHash(delta.baseline.delta_base_snapshot_sha256)
        }
        : null;
    const deltaContract: ReviewRemediationReviewContractDelta | null = delta && mode === 'DELTA'
        ? {
            origin_review_type: delta.review_type,
            classification_sha256: normalizeHash(delta.classification_sha256),
            current_snapshot_sha256: normalizeHash(delta.current_snapshot_sha256),
            required_delta_targets: requiredDeltaTargets,
            required_delta_targets_sha256: hashList(requiredDeltaTargets),
            context_files: contextFiles,
            context_files_sha256: hashList(contextFiles)
        }
        : null;
    const findingReconciliation = buildReviewRemediationFindingReconciliation(findingBaseline, requiredDeltaTargets);
    if (mode === 'DELTA' && findingReconciliation.protected_fix_now_finding_ids.length > 0) {
        throw new Error(
            'DELTA review cannot resolve the complete blocking baseline because fix-now findings remain outside '
            + `the covered targets: ${findingReconciliation.protected_fix_now_finding_ids.join(', ')}.`
        );
    }
    const fullReviewScopeSha256 = hashList(fullReviewScope);
    const completeScopeLineageSha256 = buildCompleteScopeLineageSha256({
        task_id: taskId,
        review_type: reviewType,
        mode,
        preflight_sha256: preflightSha256,
        full_review_scope_sha256: fullReviewScopeSha256,
        authoritative_decision_sha256: decision?.decision_sha256 ?? null,
        classification_sha256: decision?.classification_sha256 ?? null,
        base,
        delta: deltaContract,
        finding_reconciliation: findingReconciliation
    });
    const withoutHash: Omit<ReviewRemediationReviewContract, 'contract_sha256'> = {
        schema_version: REVIEW_REMEDIATION_REVIEW_CONTRACT_SCHEMA_VERSION,
        task_id: taskId,
        review_type: reviewType,
        mode,
        source: mode === 'DELTA'
            ? 'remediation_delta'
            : decision
                ? 'remediation_full'
                : 'initial_full',
        preflight_sha256: preflightSha256,
        authoritative_decision_sha256: decision?.decision_sha256 ?? null,
        classification_sha256: decision?.classification_sha256 ?? null,
        full_review_scope: fullReviewScope,
        full_review_scope_sha256: fullReviewScopeSha256,
        base,
        delta: deltaContract,
        finding_reconciliation: findingReconciliation,
        complete_scope_lineage_sha256: completeScopeLineageSha256
    };
    return {
        ...withoutHash,
        contract_sha256: sha256RedactedJsonPayload(withoutHash as unknown as Record<string, unknown>)
    };
}

export function getReviewRemediationReviewContractViolations(
    value: unknown,
    expected: ReviewRemediationReviewContractValidationAuthority
): string[] {
    if (!isPlainRecord(value)) {
        return ['review_execution contract must be an object.'];
    }
    if (
        !isPlainRecord(expected)
        || !String(expected.taskId || '').trim()
        || expected.taskId !== String(expected.taskId).trim()
        || !/^[a-z][a-z0-9-]*$/u.test(String(expected.reviewType || ''))
        || !SHA256_PATTERN.test(String(expected.preflightSha256 || ''))
        || !['FULL', 'DELTA'].includes(String(expected.mode || ''))
        || !Array.isArray(expected.fullReviewScope)
        || expected.fullReviewScope.some((entry) => typeof entry !== 'string')
        || ![
            'persistedDecisionSha256',
            'authoritativeDecisionSha256',
            'authoritativeClassificationSha256',
            'authoritativeDecision',
            'authoritativeClassification'
        ]
            .every((key) => Object.prototype.hasOwnProperty.call(expected, key))
    ) {
        return [
            'review_execution validation requires complete current task, lane, preflight, mode, full-scope, '
            + 'and remediation-decision authority.'
        ];
    }
    const expectsInitialFull = expected.mode === 'FULL'
        && expected.persistedDecisionSha256 === null
        && expected.authoritativeDecisionSha256 === null
        && expected.authoritativeClassificationSha256 === null
        && expected.authoritativeDecision === null
        && expected.authoritativeClassification === null;
    const expectsRemediation = SHA256_PATTERN.test(String(expected.persistedDecisionSha256 || ''))
        && SHA256_PATTERN.test(String(expected.authoritativeDecisionSha256 || ''))
        && SHA256_PATTERN.test(String(expected.authoritativeClassificationSha256 || ''))
        && isPlainRecord(expected.authoritativeDecision)
        && isPlainRecord(expected.authoritativeClassification);
    if (!expectsInitialFull && !expectsRemediation) {
        return [
            'review_execution validation requires complete current task, lane, preflight, mode, full-scope, '
            + 'and remediation-decision authority.'
        ];
    }
    const violations: string[] = [];
    let authenticatedBaseline: ReviewRemediationBaselineArtifact | null = null;
    const contract = value as unknown as ReviewRemediationReviewContract;
    const acceptsSupersededDeltaBaseline = expected.acceptedCurrentPassReplacement === true
        && contract.mode === 'DELTA';
    if (!hasExactKeys(value, REVIEW_CONTRACT_KEYS)) {
        violations.push('review_execution contract must contain exactly the canonical top-level fields.');
    }
    if (contract.schema_version !== REVIEW_REMEDIATION_REVIEW_CONTRACT_SCHEMA_VERSION) {
        violations.push('review_execution schema_version must be 1.');
    }
    if (!String(contract.task_id || '').trim() || contract.task_id !== String(contract.task_id).trim()) {
        violations.push('review_execution task_id must be non-empty canonical text.');
    }
    if (!/^[a-z][a-z0-9-]*$/u.test(String(contract.review_type || ''))) {
        violations.push('review_execution review_type must be non-empty canonical text.');
    }
    if (!['FULL', 'DELTA'].includes(contract.mode)) {
        violations.push('review_execution mode must be FULL or DELTA.');
    }
    const expectedSource = expected.mode === 'DELTA'
        ? 'remediation_delta'
        : expectsRemediation
            ? 'remediation_full'
            : 'initial_full';
    if (contract.source !== expectedSource) {
        violations.push(`review_execution source must be '${expectedSource}'.`);
    }
    if (!SHA256_PATTERN.test(String(contract.preflight_sha256 || ''))) {
        violations.push('review_execution preflight_sha256 is invalid.');
    }
    if (
        contract.authoritative_decision_sha256 !== null
        && !SHA256_PATTERN.test(String(contract.authoritative_decision_sha256 || ''))
    ) {
        violations.push('review_execution authoritative_decision_sha256 is invalid.');
    }
    if (
        contract.classification_sha256 !== null
        && !SHA256_PATTERN.test(String(contract.classification_sha256 || ''))
    ) {
        violations.push('review_execution classification_sha256 is invalid.');
    }
    if (expectedSource === 'initial_full') {
        if (contract.authoritative_decision_sha256 !== null || contract.classification_sha256 !== null) {
            violations.push('initial FULL review_execution must not carry remediation decision or classification lineage.');
        }
    } else {
        if (!SHA256_PATTERN.test(String(contract.authoritative_decision_sha256 || ''))) {
            violations.push('remediation review_execution authoritative_decision_sha256 is required.');
        }
        if (!SHA256_PATTERN.test(String(contract.classification_sha256 || ''))) {
            violations.push('remediation review_execution classification_sha256 is required.');
        }
        const decisionBindingViolation = getRemediationContractDecisionBindingViolation(
            contract,
            expected.persistedDecisionSha256,
            expected.authoritativeDecisionSha256,
            String(expected.authoritativeClassificationSha256 || '')
        );
        if (decisionBindingViolation) {
            violations.push(decisionBindingViolation);
        }
    }
    const authorityDecision = expectsRemediation
        ? expected.authoritativeDecision as ReviewRemediationAuthoritativeDecisionBinding
        : null;
    const authorityDecisionViolations = authorityDecision
        ? getAuthoritativeReviewRemediationDecisionViolations(authorityDecision, {
            expectedTaskId: expected.taskId
        })
        : [];
    if (
        authorityDecision
        && (
            authorityDecision.decision_sha256 !== expected.authoritativeDecisionSha256
            || authorityDecision.classification_sha256 !== expected.authoritativeClassificationSha256
        )
    ) {
        authorityDecisionViolations.push(
            'current remediation validation authority does not match its decision or classification hashes.'
        );
    }
    if (authorityDecision) {
        if (authorityDecision.status !== 'READY') {
            authorityDecisionViolations.push(
                'current remediation validation authority decision must be READY.'
            );
        }
        if (
            !SHA256_PATTERN.test(String(authorityDecision.preflight_sha256 || ''))
            || authorityDecision.preflight_sha256 !== expected.preflightSha256
        ) {
            authorityDecisionViolations.push(
                'current remediation validation authority has a stale decision preflight_sha256.'
            );
        }
        const recordedAuthorityLane = Array.isArray(authorityDecision.lane_decisions)
            ? authorityDecision.lane_decisions.find((entry) => (
                isPlainRecord(entry) && entry.review_type === expected.reviewType
            ))
            : null;
        const authorityLane = recordedAuthorityLane
            ? resolvePersistedReviewRemediationLaneDecision(expected.authoritativeClassification, recordedAuthorityLane) : null;
        if (!authorityLane) {
            authorityDecisionViolations.push(
                `current remediation validation authority has no lane '${expected.reviewType}'.`
            );
        } else if (authorityLane.mode !== expected.mode) {
            authorityDecisionViolations.push(
                `current remediation validation authority lane mode '${authorityLane.mode}' does not match `
                + `expected '${expected.mode}'.`
            );
        }
    }
    violations.push(...authorityDecisionViolations);
    const classificationBindingViolations = authorityDecision
        ? getRemediationContractClassificationBindingViolations(
            contract,
            authorityDecision,
            expected.authoritativeClassification,
            { allowSupersededBaseline: acceptsSupersededDeltaBaseline }
        )
        : [];
    violations.push(...classificationBindingViolations);
    if (contract.task_id !== expected.taskId) {
        violations.push('review_execution task_id does not match the current task.');
    }
    if (contract.review_type !== expected.reviewType) {
        violations.push('review_execution review_type does not match the current review lane.');
    }
    if (contract.preflight_sha256 !== expected.preflightSha256) {
        violations.push('review_execution preflight_sha256 is stale.');
    }
    if (contract.mode !== expected.mode) {
        violations.push(`review_execution mode '${contract.mode}' does not match expected '${expected.mode}'.`);
    }
    if (contract.full_review_scope_sha256 !== hashList(normalizeCanonicalPaths(stringList(contract.full_review_scope)))) {
        violations.push('review_execution full review scope hash is invalid.');
    }
    if (JSON.stringify(stringList(contract.full_review_scope))
        !== JSON.stringify(normalizeCanonicalPaths(stringList(contract.full_review_scope)))) {
        violations.push('review_execution full review scope must be canonical and duplicate-free.');
    }
    const expectedFullReviewScope = normalizeCanonicalPaths(expected.fullReviewScope);
    if (JSON.stringify(contract.full_review_scope) !== JSON.stringify(expectedFullReviewScope)) {
        violations.push('review_execution full review scope does not match the authoritative current preflight scope.');
    }
    if (contract.mode === 'DELTA') {
        if (!contract.base || !contract.delta) {
            violations.push('DELTA review_execution requires base and delta lineage.');
        } else {
            if (!isPlainRecord(contract.base) || !hasExactKeys(
                contract.base as unknown as Record<string, unknown>,
                REVIEW_CONTRACT_BASE_KEYS
            )) {
                violations.push('DELTA review_execution base must contain exactly the canonical fields.');
            }
            if (!isPlainRecord(contract.delta) || !hasExactKeys(
                contract.delta as unknown as Record<string, unknown>,
                REVIEW_CONTRACT_DELTA_KEYS
            )) {
                violations.push('DELTA review_execution delta must contain exactly the canonical fields.');
            }
            const targets = normalizeCanonicalPaths(stringList(contract.delta.required_delta_targets));
            const contextFiles = normalizeCanonicalPaths(stringList(contract.delta.context_files));
            if (targets.length === 0 || contract.delta.required_delta_targets_sha256 !== hashList(targets)) {
                violations.push('DELTA review_execution target coverage hash is invalid.');
            }
            if (JSON.stringify(stringList(contract.delta.required_delta_targets)) !== JSON.stringify(targets)) {
                violations.push('DELTA review_execution targets must be canonical and duplicate-free.');
            }
            if (contract.delta.context_files_sha256 !== hashList(contextFiles)) {
                violations.push('DELTA review_execution context file hash is invalid.');
            }
            if (JSON.stringify(stringList(contract.delta.context_files)) !== JSON.stringify(contextFiles)) {
                violations.push('DELTA review_execution context files must be canonical and duplicate-free.');
            }
            const fullScope = new Set(normalizeCanonicalPaths(stringList(contract.full_review_scope)));
            if (targets.some((target) => !fullScope.has(target))) {
                violations.push('DELTA review_execution contains an out-of-scope target.');
            }
            if (contextFiles.some((contextFile) => !fullScope.has(contextFile))) {
                violations.push('DELTA review_execution contains an out-of-scope context file.');
            }
            if (
                (expected.authoritativeClassification?.source === 'delta'
                    ? expected.authoritativeClassification.delta.lane_deltas?.[contract.review_type]?.classification_sha256
                        ?? contract.classification_sha256 : contract.classification_sha256) !== contract.delta.classification_sha256
                || !SHA256_PATTERN.test(String(contract.delta.classification_sha256 || ''))
            ) {
                violations.push('DELTA review_execution classification lineage is invalid.');
            }
            for (const [label, hash] of Object.entries({
                baseline_artifact_sha256: contract.base.baseline_artifact_sha256,
                review_receipt_sha256: contract.base.review_receipt_sha256,
                review_receipt_snapshot_sha256: contract.base.review_receipt_snapshot_sha256,
                review_context_sha256: contract.base.review_context_sha256,
                review_tree_state_sha256: contract.base.review_tree_state_sha256,
                review_scope_sha256: contract.base.review_scope_sha256,
                scope_sha256: contract.base.scope_sha256,
                delta_base_snapshot_sha256: contract.base.delta_base_snapshot_sha256,
                current_snapshot_sha256: contract.delta.current_snapshot_sha256
            })) {
                countNextStepWork('visit:review-remediation-review-contract:event:922');
                if (!SHA256_PATTERN.test(String(hash || ''))) {
                    violations.push(`DELTA review_execution ${label} is invalid.`);
                }
            }
            if (
                !acceptsSupersededDeltaBaseline
                && authorityDecisionViolations.length === 0
                && classificationBindingViolations.length === 0
            ) {
                const baselineValidation = validateReviewRemediationBaselineArtifact({
                    artifactPath: contract.base.baseline_artifact_path,
                    expectedArtifactSha256: contract.base.baseline_artifact_sha256,
                    expectedTaskId: contract.task_id,
                    expectedReviewType: contract.delta.origin_review_type,
                    expectedReceiptSha256: contract.base.review_receipt_sha256,
                    expectedReviewContextSha256: contract.base.review_context_sha256,
                    expectedReviewTreeStateSha256: contract.base.review_tree_state_sha256,
                    expectedScopeSha256: contract.base.scope_sha256
                });
                if (!baselineValidation.valid || !baselineValidation.artifact) {
                    violations.push(
                        `DELTA review_execution base lineage is invalid: ${baselineValidation.violations.join(' ')}`
                    );
                } else if (
                    baselineValidation.artifact.bindings.receipt.snapshot_sha256
                        !== contract.base.review_receipt_snapshot_sha256
                    || baselineValidation.artifact.delta_base?.snapshot_sha256
                        !== contract.base.delta_base_snapshot_sha256
                ) {
                    violations.push(
                        'DELTA review_execution base snapshot lineage does not match the authenticated baseline.'
                    );
                } else {
                    authenticatedBaseline = baselineValidation.artifact;
                    const baselineReviewScopeViolation = getAuthenticatedBaselineReviewScopeViolation(
                        contract.base,
                        authenticatedBaseline
                    );
                    if (baselineReviewScopeViolation) {
                        violations.push(baselineReviewScopeViolation);
                    }
                }
            }
        }
    } else if (contract.base !== null || contract.delta !== null) {
        violations.push('FULL review_execution must not carry DELTA base or target lineage.');
    }
    const reconciliation = contract.finding_reconciliation;
    if (!isPlainRecord(reconciliation)) {
        violations.push('review_execution finding reconciliation contract is missing.');
    } else {
        if (!hasExactKeys(reconciliation, REVIEW_CONTRACT_RECONCILIATION_KEYS)) {
            violations.push('review_execution finding reconciliation must contain exactly the canonical fields.');
        }
        const baselineIds = normalizeCanonicalIds(stringList(reconciliation.baseline_finding_ids));
        const resolvableIds = normalizeCanonicalIds(stringList(reconciliation.resolvable_finding_ids));
        const protectedIds = normalizeCanonicalIds(stringList(reconciliation.protected_open_finding_ids));
        const protectedFixNowIds = normalizeCanonicalIds(stringList(reconciliation.protected_fix_now_finding_ids));
        if (reconciliation.baseline_finding_ids_sha256 !== hashList(baselineIds)
            || reconciliation.resolvable_finding_ids_sha256 !== hashList(resolvableIds)
            || reconciliation.protected_open_finding_ids_sha256 !== hashList(protectedIds)
            || reconciliation.protected_fix_now_finding_ids_sha256 !== hashList(protectedFixNowIds)) {
            violations.push('review_execution finding reconciliation hashes are invalid.');
        }
        if (JSON.stringify(stringList(reconciliation.baseline_finding_ids)) !== JSON.stringify(baselineIds)
            || JSON.stringify(stringList(reconciliation.resolvable_finding_ids)) !== JSON.stringify(resolvableIds)
            || JSON.stringify(stringList(reconciliation.protected_open_finding_ids)) !== JSON.stringify(protectedIds)
            || JSON.stringify(stringList(reconciliation.protected_fix_now_finding_ids))
                !== JSON.stringify(protectedFixNowIds)) {
            violations.push('review_execution finding reconciliation ids must be canonical and duplicate-free.');
        }
        const partition = normalizeCanonicalIds([...resolvableIds, ...protectedIds]);
        if (partition.length !== baselineIds.length || partition.some((entry, index) => entry !== baselineIds[index])) {
            violations.push('review_execution finding reconciliation is not a complete disjoint baseline partition.');
        }
        if (protectedFixNowIds.some((findingId) => !protectedIds.includes(findingId))) {
            violations.push('review_execution protected fix-now findings must remain in the protected-open partition.');
        }
        if (contract.mode === 'DELTA' && protectedFixNowIds.length > 0) {
            violations.push('DELTA review_execution cannot close protected fix-now findings outside covered targets.');
        }
        if (!acceptsSupersededDeltaBaseline) {
            violations.push(...getReviewRemediationFindingReconciliationViolations(
                reconciliation,
                contract.mode === 'DELTA' && contract.delta?.origin_review_type === contract.review_type
                    ? authenticatedBaseline
                    : null,
                contract.mode === 'DELTA' && contract.delta
                    ? normalizeCanonicalPaths(stringList(contract.delta.required_delta_targets))
                    : []
            ));
        }
    }
    if (contract.complete_scope_lineage_sha256 !== buildCompleteScopeLineageSha256(contract)) {
        violations.push('review_execution complete-scope lineage hash is invalid.');
    }
    const withoutHash = { ...contract } as Record<string, unknown>;
    delete withoutHash.contract_sha256;
    if (contract.contract_sha256 !== sha256RedactedJsonPayload(withoutHash)) {
        violations.push('review_execution contract hash is invalid.');
    }
    return violations;
}

export function buildReviewerRemediationCoverageDeclaration(
    contract: ReviewRemediationReviewContract
): ReviewerRemediationCoverageDeclaration {
    return {
        mode: contract.mode,
        contract_sha256: contract.contract_sha256,
        covered_delta_targets: contract.delta?.required_delta_targets ?? [],
        inspected_prior_finding_ids: contract.finding_reconciliation.resolvable_finding_ids
    };
}

export function getReviewerRemediationCoverageViolations(
    declaration: unknown,
    contract: ReviewRemediationReviewContract
): string[] {
    if (!isPlainRecord(declaration)) {
        return ['review_execution evidence declaration is required.'];
    }
    const violations: string[] = [];
    const expected = buildReviewerRemediationCoverageDeclaration(contract);
    if (!hasExactKeys(declaration, Object.keys(expected))) {
        violations.push(
            'review_execution evidence declaration must contain exactly the canonical fields.'
        );
    }
    if (declaration.mode !== expected.mode) {
        violations.push(`review_execution evidence mode must be '${expected.mode}'.`);
    }
    if (declaration.contract_sha256 !== expected.contract_sha256) {
        violations.push('review_execution evidence contract_sha256 does not match the launch contract.');
    }
    const rawCoveredTargets = Array.isArray(declaration.covered_delta_targets)
        && declaration.covered_delta_targets.every((entry) => typeof entry === 'string')
        ? declaration.covered_delta_targets
        : null;
    const coveredTargets = normalizeCanonicalPaths(rawCoveredTargets ?? []);
    if (!rawCoveredTargets || JSON.stringify(rawCoveredTargets) !== JSON.stringify(coveredTargets)) {
        violations.push(
            'review_execution evidence covered_delta_targets must be a present, canonical, duplicate-free string array.'
        );
    }
    if (JSON.stringify(coveredTargets) !== JSON.stringify(expected.covered_delta_targets)) {
        violations.push('review_execution evidence must exhaust every assigned delta target exactly once.');
    }
    const rawInspectedFindingIds = Array.isArray(declaration.inspected_prior_finding_ids)
        && declaration.inspected_prior_finding_ids.every((entry) => typeof entry === 'string')
        ? declaration.inspected_prior_finding_ids
        : null;
    const inspectedFindingIds = normalizeCanonicalIds(rawInspectedFindingIds ?? []);
    if (
        !rawInspectedFindingIds
        || JSON.stringify(rawInspectedFindingIds) !== JSON.stringify(inspectedFindingIds)
    ) {
        violations.push(
            'review_execution evidence inspected_prior_finding_ids must be a present, canonical, duplicate-free string array.'
        );
    }
    if (JSON.stringify(inspectedFindingIds) !== JSON.stringify(expected.inspected_prior_finding_ids)) {
        violations.push(
            'review_execution evidence may inspect only, and must exhaust, prior findings covered by the current delta.'
        );
    }
    return violations;
}
