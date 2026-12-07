import { readInvocationTextFile } from '../core/invocation-file-observation';
import * as path from 'node:path';
import { sha256RedactedJsonPayload } from '../core/redaction';
import { isPlainRecord } from '../core/records';
import { BUILT_IN_REVIEW_TYPE_IDS } from '../core/review-catalog';
import { normalizePath } from '../gates/shared/helpers';
import type { ReviewRemediationDeltaCategory } from './review-remediation-rerun-policy';

export const LEGACY_REVIEW_REMEDIATION_DELTA_ELIGIBLE_REVIEW_TYPES = Object.freeze([
    'code',
    'refactor',
    'test'
] as const);

export const REVIEW_REMEDIATION_DELTA_ELIGIBLE_REVIEW_TYPES = Object.freeze([
    ...BUILT_IN_REVIEW_TYPE_IDS
].sort());

export const REVIEW_REMEDIATION_REVIEW_TYPE_ID_PATTERN =
    '^(?=.{1,48}$)[a-z][a-z0-9]*(?:-[a-z0-9]+)*$';

const REVIEW_REMEDIATION_REVIEW_TYPE_ID_REGEX = new RegExp(
    REVIEW_REMEDIATION_REVIEW_TYPE_ID_PATTERN,
    'u'
);

export const REVIEW_REMEDIATION_FORCE_FULL_CATEGORIES = Object.freeze([
    'ambiguous',
    'generated_churn',
    'global'
] as const);

export const REVIEW_REMEDIATION_PROTECTED_BOUNDARY_SIGNALS = Object.freeze([
    'api_contract',
    'auth_or_permission',
    'database',
    'dependency',
    'infrastructure',
    'lockfile',
    'protected_control_plane',
    'schema_or_migration',
    'secret',
    'security',
    'task_criteria_or_policy'
] as const);

export type ReviewRemediationProtectedBoundarySignal =
    typeof REVIEW_REMEDIATION_PROTECTED_BOUNDARY_SIGNALS[number];

/**
 * The review that owns a boundary. A fix crossing it gets that review in FULL; the other reviews it
 * reached stay in DELTA. A signal without an owner, such as changed task criteria, asks FULL of all.
 */
export const PROTECTED_BOUNDARY_SIGNAL_OWNERS: Readonly<Partial<Record<ReviewRemediationProtectedBoundarySignal, string>>> = Object.freeze({
    api_contract: 'api',
    auth_or_permission: 'security',
    database: 'db',
    dependency: 'dependency',
    infrastructure: 'infra',
    lockfile: 'dependency',
    schema_or_migration: 'db',
    secret: 'security',
    security: 'security'
});

export interface ReviewRemediationModePolicy {
    schema_version: 1 | 2;
    policy_id: 'conservative_review_remediation_mode_v1';
    initial_review_mode: 'FULL';
    delta_eligible_review_types: string[];
    force_full_categories: ReviewRemediationDeltaCategory[];
    max_delta_changed_files: number;
    max_delta_changed_lines: number;
    max_consecutive_delta_reviews: number;
}

export interface ReviewRemediationModePolicyResolution {
    policy: ReviewRemediationModePolicy;
    diagnostics: string[];
    legacy_fallback: boolean;
}

export interface ReviewRemediationModePolicyValidationOptions {
    allowedReviewTypeIds?: readonly string[];
}

export interface ReviewRemediationModePolicySummary {
    configured: boolean;
    legacy_full_only: boolean;
    policy_id: ReviewRemediationModePolicy['policy_id'];
    initial_review_mode: 'FULL';
    delta_eligible_review_types: string[];
    max_delta_changed_files: number;
    max_delta_changed_lines: number;
    max_consecutive_delta_reviews: number;
    diagnostics: string[];
}

export interface ReviewRemediationModeAssessment {
    policy_id: ReviewRemediationModePolicy['policy_id'];
    policy_sha256: string;
    legacy_fallback: boolean;
    mode: 'FULL' | 'DELTA';
    delta_chain_depth: number;
    protected_boundary_signals: ReviewRemediationProtectedBoundarySignal[];
    delta_eligible_review_types: string[];
    /** Reviews that own a boundary the fix crossed; they repeat in FULL whatever the mode. */
    full_review_types?: string[];
    /** Reviews whose scope the fix reached; null when the fix could not be classified. */
    scope_review_types?: string[] | null;
    full_review_reasons: string[];
    assessment_sha256: string;
}

/** Missing scope evidence from older versions has the same conservative meaning as null. */
export function resolveReviewRemediationScopeReviewTypes<T>(
    assessment: { scope_review_types?: T } | null | undefined
): T | null {
    return assessment?.scope_review_types ?? null;
}

const POLICY_KEYS = [
    'schema_version',
    'policy_id',
    'initial_review_mode',
    'delta_eligible_review_types',
    'force_full_categories',
    'max_delta_changed_files',
    'max_delta_changed_lines',
    'max_consecutive_delta_reviews'
] as const;

const MAX_DELTA_CHANGED_FILES_SAFETY_CEILING = 4;
const MAX_DELTA_CHANGED_LINES_SAFETY_CEILING = 240;
const MAX_CONSECUTIVE_DELTA_REVIEWS_SAFETY_CEILING = 3;

const DEFAULT_POLICY: ReviewRemediationModePolicy = {
    schema_version: 2,
    policy_id: 'conservative_review_remediation_mode_v1',
    initial_review_mode: 'FULL',
    delta_eligible_review_types: [...REVIEW_REMEDIATION_DELTA_ELIGIBLE_REVIEW_TYPES],
    force_full_categories: [...REVIEW_REMEDIATION_FORCE_FULL_CATEGORIES],
    max_delta_changed_files: 4,
    max_delta_changed_lines: 240,
    max_consecutive_delta_reviews: 3
};

const LEGACY_FALLBACK_DIAGNOSTIC =
    'Legacy task profile policy snapshot missing review_remediation_mode_policy; resolved fail-closed to FULL-only remediation.';

const LEGACY_PROFILE_FALLBACK_DIAGNOSTIC =
    'is missing review_remediation_mode_policy; remediation reviews remain FULL-only until an explicit compatible policy is configured.';

export function missingReviewRemediationModePolicyWarning(profileName: string, builtIn: boolean): string {
    const fix = builtIn ? 'Run garda update or garda init to apply the built-in defaults.'
        : 'Add a schema-2 review_remediation_mode_policy to this user profile to enable eligible DELTA reviews.';
    return `Profile '${profileName}' is FULL-only because review_remediation_mode_policy is missing. ${fix}`;
}

const LEGACY_SCHEMA_FALLBACK_DIAGNOSTIC =
    'uses review_remediation_mode_policy schema version 1; remediation reviews remain FULL-only until init migrates the policy to schema version 2.';

const DENY_ONLY_PATH_SIGNALS: ReadonlyArray<{
    signal: ReviewRemediationProtectedBoundarySignal;
    pattern: RegExp;
}> = [
    { signal: 'lockfile', pattern: /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|poetry\.lock|cargo\.lock)$/iu },
    { signal: 'auth_or_permission', pattern: /(?:^|\/)(?:auth(?:entication|orization)?|permissions?|rbac|acl|access-control)(?:[./_-]|$)/iu },
    { signal: 'schema_or_migration', pattern: /(?:^|\/)(?:schemas?|migrations?)(?:\/|$)|(?:^|[._/-])migration(?:[._/-]|$)/iu },
    { signal: 'api_contract', pattern: /(?:^|[._/-])(?:openapi|swagger|contracts?|api|routes?|controllers?|endpoints?|graphql|grpc)(?:[._/-]|$)/iu },
    { signal: 'database', pattern: /(?:^|[._/-])(?:db|databases?|persistence|repositories?|dao)(?:[._/-]|$)/iu },
    { signal: 'dependency', pattern: /(?:^|[._/-])(?:dependencies?|vendors?|third[-_]?party)(?:[._/-]|$)|(?:^|\/)package\.json$/iu },
    { signal: 'secret', pattern: /(?:^|\/)(?:\.env|secrets?|credentials?)(?:[./_-]|$)/iu },
    { signal: 'security', pattern: /(?:^|[._/-])(?:security|crypto(?:graphy)?|encryption|signing|certificates?|tls)(?:[._/-]|$)/iu },
    { signal: 'infrastructure', pattern: /(?:^|\/)(?:\.github\/workflows|k8s|kubernetes|terraform|helm|docker)(?:\/|[._-]|$)/iu },
    { signal: 'task_criteria_or_policy', pattern: /^(?:TASK\.md|garda-agent-orchestrator\/live\/config\/(?:profiles|paths|review-capabilities|workflow-config)\.json)$/iu }
];

const REVIEW_POLICY_SOURCE_PATH_PATTERNS: readonly RegExp[] = [
    /(?:^|\/)src\/policy\/(?:review-[^/]+|profile-[^/]+|task-profile-[^/]+|effective-review-[^/]+|default-path-regexes)\.ts$/iu,
    /(?:^|\/)src\/core\/review-(?:catalog|dependency-graph|execution-policy)\.ts$/iu,
    /^template\/config\/profiles\.json$/iu
];

const REVIEW_POLICY_LIVE_CONFIG_PATH_PATTERN =
    /^garda-agent-orchestrator\/live\/config\/(?:profiles|paths|review-capabilities|workflow-config)\.json$/iu;

function isGardaSourceRepository(repoRoot: string | undefined): boolean {
    if (!repoRoot) return false;
    try {
        const metadata: unknown = JSON.parse(readInvocationTextFile(path.join(repoRoot, 'package.json')));
        return isPlainRecord(metadata) && metadata.name === 'garda-agent-orchestrator';
    } catch {
        return false;
    }
}

function clonePolicy(policy: ReviewRemediationModePolicy): ReviewRemediationModePolicy {
    return {
        ...policy,
        delta_eligible_review_types: [...policy.delta_eligible_review_types],
        force_full_categories: [...policy.force_full_categories]
    };
}

function normalizedStringList(value: unknown): string[] | null {
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
        return null;
    }
    const normalized = [...new Set(value.map((entry) => entry.trim().toLowerCase()).filter(Boolean))].sort();
    return JSON.stringify(normalized) === JSON.stringify(value) ? normalized : null;
}

function canonicalStringList(value: unknown): string[] | null {
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
        return null;
    }
    const canonical = [...new Set(value.map((entry) => entry.trim()).filter(Boolean))].sort();
    return JSON.stringify(canonical) === JSON.stringify(value) ? canonical : null;
}

function isPositiveInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function resolveDefaultReviewTypeIds(
    options: ReviewRemediationModePolicyValidationOptions
): string[] {
    if (!options.allowedReviewTypeIds) {
        return [...REVIEW_REMEDIATION_DELTA_ELIGIBLE_REVIEW_TYPES];
    }
    const reviewTypeIds = [...new Set([
        ...REVIEW_REMEDIATION_DELTA_ELIGIBLE_REVIEW_TYPES,
        ...options.allowedReviewTypeIds.map((reviewType) => reviewType.trim().toLowerCase())
    ])].filter(Boolean).sort();
    const invalid = reviewTypeIds.filter((reviewType) => (
        !REVIEW_REMEDIATION_REVIEW_TYPE_ID_REGEX.test(reviewType)
    ));
    if (invalid.length > 0) {
        throw new Error(`Review catalog contains invalid review lane identifiers: ${invalid.join(', ')}.`);
    }
    return reviewTypeIds;
}

export function buildDefaultReviewRemediationModePolicy(
    options: ReviewRemediationModePolicyValidationOptions = {}
): ReviewRemediationModePolicy {
    return {
        ...clonePolicy(DEFAULT_POLICY),
        delta_eligible_review_types: resolveDefaultReviewTypeIds(options)
    };
}

export function hasReviewRemediationPolicySourceChange(
    changedFiles: readonly string[], repoRoot: string | undefined
): boolean {
    let isGardaSource: boolean | undefined;
    return changedFiles.some((rawPath) => {
        const filePath = normalizePath(rawPath);
        return REVIEW_POLICY_LIVE_CONFIG_PATH_PATTERN.test(filePath)
            || (REVIEW_POLICY_SOURCE_PATH_PATTERNS.some((pattern) => pattern.test(filePath))
                && (isGardaSource ??= isGardaSourceRepository(repoRoot)));
    });
}

export function getReviewRemediationModePolicyViolations(
    value: unknown,
    options: ReviewRemediationModePolicyValidationOptions = {}
): string[] {
    if (!isPlainRecord(value)) {
        return ['review_remediation_mode_policy must be a JSON object.'];
    }
    const violations: string[] = [];
    for (const key of POLICY_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(value, key)) {
            violations.push(`review_remediation_mode_policy.${key} is required.`);
        }
    }
    for (const key of Object.keys(value)) {
        if (!(POLICY_KEYS as readonly string[]).includes(key)) {
            violations.push(`review_remediation_mode_policy.${key} is not allowed.`);
        }
    }
    if (value.schema_version !== 1 && value.schema_version !== 2) {
        violations.push('review_remediation_mode_policy.schema_version must be 1 or 2.');
    }
    if (value.policy_id !== 'conservative_review_remediation_mode_v1') {
        violations.push(
            'review_remediation_mode_policy.policy_id must be "conservative_review_remediation_mode_v1".'
        );
    }
    if (value.initial_review_mode !== 'FULL') {
        violations.push('review_remediation_mode_policy.initial_review_mode must be FULL.');
    }
    const eligibleReviewTypes = normalizedStringList(value.delta_eligible_review_types);
    if (!eligibleReviewTypes) {
        violations.push(
            'review_remediation_mode_policy.delta_eligible_review_types must be a canonical array.'
        );
    } else {
        if (value.schema_version === 1 && eligibleReviewTypes.length === 0) {
            violations.push(
                'review_remediation_mode_policy.delta_eligible_review_types must be non-empty for schema version 1.'
            );
        }
        const structurallyUnsupported = eligibleReviewTypes.filter((reviewType) => (
            value.schema_version === 1
                ? !(LEGACY_REVIEW_REMEDIATION_DELTA_ELIGIBLE_REVIEW_TYPES as readonly string[]).includes(reviewType)
                : !REVIEW_REMEDIATION_REVIEW_TYPE_ID_REGEX.test(reviewType)
        ));
        if (structurallyUnsupported.length > 0) {
            violations.push(
                'review_remediation_mode_policy.delta_eligible_review_types contains invalid or unsupported ' +
                `schema-${String(value.schema_version)} review lane identifiers: ${structurallyUnsupported.join(', ')}.`
            );
        }
        if (value.schema_version === 2 && options.allowedReviewTypeIds) {
            const allowedReviewTypeIds = new Set(options.allowedReviewTypeIds);
            const absentFromCatalog = eligibleReviewTypes.filter((reviewType) => (
                REVIEW_REMEDIATION_REVIEW_TYPE_ID_REGEX.test(reviewType)
                && !allowedReviewTypeIds.has(reviewType)
            ));
            if (absentFromCatalog.length > 0) {
                violations.push(
                    'review_remediation_mode_policy.delta_eligible_review_types contains review lanes ' +
                    `absent from the review catalog: ${absentFromCatalog.join(', ')}.`
                );
            }
        }
    }
    const forceFullCategories = normalizedStringList(value.force_full_categories);
    if (!forceFullCategories) {
        violations.push(
            'review_remediation_mode_policy.force_full_categories must be a canonical array.'
        );
    } else {
        const missing = REVIEW_REMEDIATION_FORCE_FULL_CATEGORIES.filter((category) => (
            !forceFullCategories.includes(category)
        ));
        const unsupported = forceFullCategories.filter((category) => (
            !(REVIEW_REMEDIATION_FORCE_FULL_CATEGORIES as readonly string[]).includes(category)
        ));
        if (missing.length > 0) {
            violations.push(
                `review_remediation_mode_policy.force_full_categories cannot omit mandatory floors: ${missing.join(', ')}.`
            );
        }
        if (unsupported.length > 0) {
            violations.push(
                `review_remediation_mode_policy.force_full_categories contains unsupported categories: ${unsupported.join(', ')}.`
            );
        }
    }
    for (const [key, safetyCeiling] of [
        ['max_delta_changed_files', MAX_DELTA_CHANGED_FILES_SAFETY_CEILING],
        ['max_delta_changed_lines', MAX_DELTA_CHANGED_LINES_SAFETY_CEILING],
        ['max_consecutive_delta_reviews', MAX_CONSECUTIVE_DELTA_REVIEWS_SAFETY_CEILING]
    ] as const) {
        const candidate = value[key];
        if (!isPositiveInteger(candidate)) {
            violations.push(`review_remediation_mode_policy.${key} must be a positive integer.`);
        } else if (candidate > safetyCeiling) {
            violations.push(
                `review_remediation_mode_policy.${key} cannot exceed mandatory safety ceiling ${safetyCeiling}.`
            );
        }
    }
    return violations;
}

export function validateReviewRemediationModePolicy(
    value: unknown,
    options: ReviewRemediationModePolicyValidationOptions = {}
): ReviewRemediationModePolicy {
    const violations = getReviewRemediationModePolicyViolations(value, options);
    if (violations.length > 0) {
        throw new Error(`Review remediation mode policy is invalid: ${violations.join(' ')}`);
    }
    return clonePolicy(value as unknown as ReviewRemediationModePolicy);
}

export function migrateReviewRemediationModePolicyLaneDefaults(
    value: unknown,
    options: ReviewRemediationModePolicyValidationOptions = {}
): unknown {
    if (!isPlainRecord(value) || value.schema_version !== 1) {
        return value;
    }
    if (getReviewRemediationModePolicyViolations(value).length > 0) {
        return value;
    }
    const legacyEligibleReviewTypes = normalizedStringList(value.delta_eligible_review_types) ?? [];
    const newlyEligibleReviewTypes = resolveDefaultReviewTypeIds(options).filter((reviewType) => (
        !(LEGACY_REVIEW_REMEDIATION_DELTA_ELIGIBLE_REVIEW_TYPES as readonly string[]).includes(reviewType)
    ));
    return {
        ...value,
        schema_version: 2,
        delta_eligible_review_types: [...new Set([
            ...legacyEligibleReviewTypes,
            ...newlyEligibleReviewTypes
        ])].sort()
    };
}

export function resolveReviewRemediationModePolicyFromProfile(
    value: unknown,
    profileName: string,
    options: ReviewRemediationModePolicyValidationOptions = {}
): ReviewRemediationModePolicyResolution {
    if (value === undefined) {
        return {
            policy: buildDefaultReviewRemediationModePolicy(),
            diagnostics: [`Profile '${profileName}' ${LEGACY_PROFILE_FALLBACK_DIAGNOSTIC}`],
            legacy_fallback: true
        };
    }
    const policy = validateReviewRemediationModePolicy(value, options);
    if (policy.schema_version === 1) {
        return {
            policy,
            diagnostics: [`Profile '${profileName}' ${LEGACY_SCHEMA_FALLBACK_DIAGNOSTIC}`],
            legacy_fallback: true
        };
    }
    return {
        policy,
        diagnostics: [
            `Profile '${profileName}' explicitly enables conservative FULL/DELTA remediation ` +
            `with policy '${policy.policy_id}'.`
        ],
        legacy_fallback: false
    };
}

export function resolveReviewRemediationModePolicyFromSnapshot(
    snapshot: unknown
): ReviewRemediationModePolicyResolution {
    if (!isPlainRecord(snapshot) || snapshot.review_remediation_mode_policy === undefined) {
        return {
            policy: buildDefaultReviewRemediationModePolicy(),
            diagnostics: [LEGACY_FALLBACK_DIAGNOSTIC],
            legacy_fallback: true
        };
    }
    const diagnostics = Array.isArray(snapshot.review_remediation_mode_policy_diagnostics)
        ? snapshot.review_remediation_mode_policy_diagnostics.map((entry) => String(entry))
        : [];
    const policy = validateReviewRemediationModePolicy(snapshot.review_remediation_mode_policy);
    if (policy.schema_version === 1) {
        return {
            policy,
            diagnostics: [...diagnostics, `Task profile snapshot ${LEGACY_SCHEMA_FALLBACK_DIAGNOSTIC}`],
            legacy_fallback: true
        };
    }
    return {
        policy,
        diagnostics,
        legacy_fallback: false
    };
}

export function summarizeReviewRemediationModePolicy(
    resolution: ReviewRemediationModePolicyResolution
): ReviewRemediationModePolicySummary {
    return {
        configured: !resolution.legacy_fallback,
        legacy_full_only: resolution.legacy_fallback,
        policy_id: resolution.policy.policy_id,
        initial_review_mode: resolution.policy.initial_review_mode,
        delta_eligible_review_types: resolution.legacy_fallback
            ? []
            : [...resolution.policy.delta_eligible_review_types],
        max_delta_changed_files: resolution.policy.max_delta_changed_files,
        max_delta_changed_lines: resolution.policy.max_delta_changed_lines,
        max_consecutive_delta_reviews: resolution.policy.max_consecutive_delta_reviews,
        diagnostics: [...resolution.diagnostics]
    };
}

function booleanRecord(value: unknown): Record<string, unknown> {
    return isPlainRecord(value) ? value : {};
}

export function collectReviewRemediationProtectedBoundarySignals(options: {
    changedFiles: readonly string[];
    preflight?: unknown;
}): ReviewRemediationProtectedBoundarySignal[] {
    const signals = new Set<ReviewRemediationProtectedBoundarySignal>();
    const preflight = booleanRecord(options.preflight);
    const triggers = booleanRecord(preflight.triggers);
    const requiredReviews = booleanRecord(preflight.required_reviews);
    const signalByReviewType: Readonly<Record<string, ReviewRemediationProtectedBoundarySignal>> = {
        api: 'api_contract',
        db: 'database',
        dependency: 'dependency',
        infra: 'infrastructure',
        security: 'security'
    };
    for (const [reviewType, signal] of Object.entries(signalByReviewType)) {
        if (triggers[reviewType] === true || requiredReviews[reviewType] === true) {
            signals.add(signal);
        }
    }
    for (const rawPath of options.changedFiles) {
        const filePath = normalizePath(rawPath);
        for (const entry of DENY_ONLY_PATH_SIGNALS) {
            if (entry.pattern.test(filePath)) {
                signals.add(entry.signal);
            }
        }
    }
    return [...signals].sort();
}

/**
 * FULL reasons that belong to the review the fix is measured from rather than to the fix itself: that review's DELTA
 * chain, the size of the fix since that review and its lane eligibility. Every other review measures the fix from its
 * own last review, so these reasons never make another review FULL. Anything else stays shared and keeps every review FULL.
 */
const LANE_OWN_FULL_REVIEW_REASON_PATTERNS: readonly RegExp[] = [
    /^periodic FULL review is due after \d+ consecutive DELTA reviews$/u,
    /^remediation delta changes \d+ (?:files|lines), above bound \d+$/u,
    /^review lane '[^']+' is not DELTA-eligible$/u
];

export function hasOnlyLaneOwnFullReviewReasons(delta: {
    full_review_required: boolean;
    full_review_reasons: readonly string[];
    mode_policy_assessment?: { scope_review_types?: readonly string[] | null } | null;
}): boolean {
    return delta.full_review_required && delta.full_review_reasons.length > 0
        && resolveReviewRemediationScopeReviewTypes(delta.mode_policy_assessment) !== null
        && delta.full_review_reasons.every((reason) => LANE_OWN_FULL_REVIEW_REASON_PATTERNS.some((pattern) => pattern.test(reason)));
}

export function evaluateReviewRemediationMode(options: {
    policy: ReviewRemediationModePolicy;
    legacyFallback?: boolean;
    reviewType: string;
    category: ReviewRemediationDeltaCategory;
    changedFilesCount: number;
    changedLinesTotal: number | null;
    consecutiveDeltaReviews: number;
    protectedBoundarySignals?: readonly ReviewRemediationProtectedBoundarySignal[];
    scopeReviewTypes?: readonly string[] | null;
    initialReview?: boolean;
    taskCriteriaChanged?: boolean;
    policyChanged?: boolean;
    scopeMembershipChanged?: boolean;
    uncertainCrossFileImpact?: boolean;
    existingFullReviewReasons?: readonly string[];
}): ReviewRemediationModeAssessment {
    const policy = validateReviewRemediationModePolicy(options.policy);
    const reviewType = String(options.reviewType || '').trim().toLowerCase();
    const fullReviewReasons = new Set<string>(options.existingFullReviewReasons ?? []);
    const deltaChainDepth = Number.isInteger(options.consecutiveDeltaReviews)
        && options.consecutiveDeltaReviews >= 0
        ? options.consecutiveDeltaReviews
        : 0;
    const protectedBoundarySignals = [...new Set(
        (options.protectedBoundarySignals ?? []).filter((signal) => (
            (REVIEW_REMEDIATION_PROTECTED_BOUNDARY_SIGNALS as readonly string[]).includes(signal)
        ))
    )].sort();
    if (options.legacyFallback === true) {
        fullReviewReasons.add('legacy profile snapshot has no immutable remediation mode policy');
    }
    if (options.initialReview === true) {
        fullReviewReasons.add('initial review must use FULL mode');
    }
    if (!policy.delta_eligible_review_types.includes(reviewType)) {
        fullReviewReasons.add(`review lane '${reviewType || 'unknown'}' is not DELTA-eligible`);
    }
    if (policy.force_full_categories.includes(options.category)) {
        fullReviewReasons.add(`remediation category '${options.category}' requires FULL mode`);
    }
    if (!Number.isInteger(options.changedFilesCount) || options.changedFilesCount < 1) {
        fullReviewReasons.add('remediation delta must contain at least one changed file');
    } else if (options.changedFilesCount > policy.max_delta_changed_files) {
        fullReviewReasons.add(
            `remediation delta changes ${options.changedFilesCount} files, above bound ${policy.max_delta_changed_files}`
        );
    }
    if (options.changedLinesTotal === null) {
        fullReviewReasons.add('remediation changed-line impact is unavailable');
    } else if (options.changedLinesTotal > policy.max_delta_changed_lines) {
        fullReviewReasons.add(
            `remediation delta changes ${options.changedLinesTotal} lines, above bound ${policy.max_delta_changed_lines}`
        );
    }
    if (deltaChainDepth >= policy.max_consecutive_delta_reviews) {
        fullReviewReasons.add(
            `periodic FULL review is due after ${policy.max_consecutive_delta_reviews} consecutive DELTA reviews`
        );
    }
    const fullReviewTypes = new Set<string>();
    for (const signal of protectedBoundarySignals) {
        const owner = PROTECTED_BOUNDARY_SIGNAL_OWNERS[signal];
        if (owner) fullReviewTypes.add(owner);
        else fullReviewReasons.add(`protected boundary signal '${signal}' requires FULL mode`);
    }
    if (options.taskCriteriaChanged === true) {
        fullReviewReasons.add('task criteria changed after the authenticated review baseline');
    }
    if (options.policyChanged === true) {
        fullReviewReasons.add('review policy changed after the authenticated review baseline');
    }
    if (options.scopeMembershipChanged === true) {
        fullReviewReasons.add('full review scope membership changed after the authenticated review baseline');
    }
    if (options.uncertainCrossFileImpact === true) {
        fullReviewReasons.add('cross-file remediation impact is uncertain');
    }
    if (options.scopeReviewTypes === null) {
        fullReviewReasons.add('remediation review scopes cannot be classified');
    }
    const normalizedReasons = [...fullReviewReasons].filter(Boolean).sort();
    const mode = normalizedReasons.length > 0 ? 'FULL' as const : 'DELTA' as const;
    const policySha256 = sha256RedactedJsonPayload(policy);
    const assessmentWithoutHash: Omit<ReviewRemediationModeAssessment, 'assessment_sha256'> = {
        policy_id: policy.policy_id,
        policy_sha256: policySha256,
        legacy_fallback: options.legacyFallback === true,
        mode,
        delta_chain_depth: deltaChainDepth,
        protected_boundary_signals: protectedBoundarySignals,
        delta_eligible_review_types: mode === 'DELTA'
            ? policy.delta_eligible_review_types.filter((entry) => !fullReviewTypes.has(entry))
            : [],
        full_review_types: [...fullReviewTypes].sort(),
        scope_review_types: options.scopeReviewTypes === null
            ? null
            : [...new Set([...options.scopeReviewTypes ?? [], ...fullReviewTypes])].sort(),
        full_review_reasons: normalizedReasons
    };
    return {
        ...assessmentWithoutHash,
        assessment_sha256: sha256RedactedJsonPayload(assessmentWithoutHash)
    };
}

export function getReviewRemediationModeAssessmentViolations(options: {
    assessment: unknown;
    /** Read authenticated historical assessments without changing their hashed payload. */
    allowLegacyScope?: boolean;
    policy: ReviewRemediationModePolicy;
    legacyFallback: boolean;
    expectedProtectedBoundarySignals?: readonly ReviewRemediationProtectedBoundarySignal[];
    reviewType?: string;
    category?: ReviewRemediationDeltaCategory;
    changedFilesCount?: number;
    changedLinesTotal?: number | null;
}): string[] {
    if (!isPlainRecord(options.assessment)) {
        return ['remediation delta mode_policy_assessment is missing.'];
    }
    const violations: string[] = [];
    const policy = validateReviewRemediationModePolicy(options.policy);
    const assessment = options.assessment;
    if (assessment.policy_id !== policy.policy_id) {
        violations.push('remediation delta mode policy id does not match the frozen profile policy.');
    }
    if (assessment.policy_sha256 !== sha256RedactedJsonPayload(policy)) {
        violations.push('remediation delta mode policy hash does not match the frozen profile policy.');
    }
    if (assessment.legacy_fallback !== options.legacyFallback) {
        violations.push('remediation delta legacy mode-policy fallback binding is inconsistent.');
    }
    if (options.legacyFallback && assessment.mode !== 'FULL') {
        violations.push('legacy remediation mode-policy fallback requires FULL mode.');
    }
    if (!['FULL', 'DELTA'].includes(String(assessment.mode || ''))) {
        violations.push('remediation delta mode policy assessment mode must be FULL or DELTA.');
    }
    const reasons = canonicalStringList(assessment.full_review_reasons);
    const eligibleReviewTypes = normalizedStringList(assessment.delta_eligible_review_types);
    const protectedSignals = normalizedStringList(assessment.protected_boundary_signals);
    const fullReviewTypes = normalizedStringList(assessment.full_review_types ?? []);
    const recordedScopeReviewTypes = resolveReviewRemediationScopeReviewTypes(assessment);
    const scopeReviewTypes = recordedScopeReviewTypes === null ? null
        : normalizedStringList(recordedScopeReviewTypes);
    const legacyScope = options.allowLegacyScope === true
        && assessment.scope_review_types === undefined && assessment.full_review_types === undefined;
    if (assessment.scope_review_types === undefined && !legacyScope) {
        violations.push('remediation scope lane assessment is missing.');
    }
    if (assessment.full_review_types === undefined && !legacyScope) {
        violations.push('remediation FULL owner lane assessment is missing.');
    }
    if (recordedScopeReviewTypes === null && assessment.mode !== 'FULL' && !legacyScope) {
        violations.push('unclassified remediation review scopes require FULL mode.');
    }
    const expectedOwners = [...new Set((protectedSignals ?? []).flatMap((signal) => {
        const owner = PROTECTED_BOUNDARY_SIGNAL_OWNERS[signal as ReviewRemediationProtectedBoundarySignal];
        return owner ? [owner] : [];
    }))].sort();
    if (!legacyScope && (!fullReviewTypes || JSON.stringify(fullReviewTypes) !== JSON.stringify(expectedOwners))) {
        violations.push('remediation FULL owner lanes do not match the protected boundary signals.');
    }
    if (recordedScopeReviewTypes !== null && (!scopeReviewTypes
        || expectedOwners.some((owner) => !scopeReviewTypes.includes(owner)))) {
        violations.push('remediation scope lanes must be canonical and include every protected owner.');
    }
    const expectedProtectedSignals = [...new Set(
        options.expectedProtectedBoundarySignals ?? []
    )].sort();
    if (!reasons || !eligibleReviewTypes || !protectedSignals) {
        violations.push('remediation delta mode policy assessment arrays must be canonical.');
    } else {
        if ((assessment.mode === 'FULL') !== (reasons.length > 0)) {
            violations.push('remediation delta mode must agree with full_review_reasons.');
        }
        if (assessment.mode === 'DELTA' && eligibleReviewTypes.some((entry) => !policy.delta_eligible_review_types.includes(entry))) {
            violations.push('remediation delta mode policy assessment weakens frozen lane eligibility.');
        }
        const reviewType = String(options.reviewType || '').trim().toLowerCase();
        if (
            assessment.mode === 'DELTA'
            && reviewType
            && !fullReviewTypes?.includes(reviewType)
            && (!policy.delta_eligible_review_types.includes(reviewType) || !eligibleReviewTypes.includes(reviewType))
        ) {
            violations.push('remediation DELTA origin lane is not eligible under the frozen mode policy.');
        }
        if (
            assessment.mode === 'DELTA'
            && options.category
            && policy.force_full_categories.includes(options.category)
        ) {
            violations.push('remediation DELTA category requires FULL under the frozen mode policy.');
        }
        if (
            assessment.mode === 'DELTA'
            && options.changedFilesCount !== undefined
            && (
                !Number.isInteger(options.changedFilesCount)
                || options.changedFilesCount < 1
                || options.changedFilesCount > policy.max_delta_changed_files
            )
        ) {
            violations.push('remediation DELTA changed-file count exceeds the frozen mode-policy bound.');
        }
        if (
            assessment.mode === 'DELTA'
            && options.changedLinesTotal !== undefined
            && (
                options.changedLinesTotal === null
                || !Number.isInteger(options.changedLinesTotal)
                || options.changedLinesTotal < 0
                || options.changedLinesTotal > policy.max_delta_changed_lines
            )
        ) {
            violations.push('remediation DELTA changed-line count exceeds the frozen mode-policy bound.');
        }
        if (
            assessment.mode === 'DELTA'
            && Number(assessment.delta_chain_depth) >= policy.max_consecutive_delta_reviews
        ) {
            violations.push('remediation DELTA exceeds the frozen periodic-FULL chain bound.');
        }
        const unownedSignals = protectedSignals.filter((signal) => !(
            signal in PROTECTED_BOUNDARY_SIGNAL_OWNERS));
        if (assessment.mode === 'DELTA' && unownedSignals.length > 0) {
            violations.push('remediation DELTA cannot carry protected boundary signals without an owning review.');
        }
        const omittedProtectedSignals = expectedProtectedSignals.filter((signal) => (
            !protectedSignals.includes(signal)
        ));
        if (omittedProtectedSignals.length > 0) {
            violations.push(
                `remediation mode policy assessment omits expected protected boundary signals: ${omittedProtectedSignals.join(', ')}.`
            );
        }
        if (assessment.mode === 'FULL' && eligibleReviewTypes.length > 0) {
            violations.push('FULL remediation mode must not expose DELTA-eligible lanes.');
        }
        if (protectedSignals.some((entry) => (
            !(REVIEW_REMEDIATION_PROTECTED_BOUNDARY_SIGNALS as readonly string[]).includes(entry)
        ))) {
            violations.push('remediation delta mode policy assessment contains an unknown protected signal.');
        }
    }
    if (!Number.isInteger(assessment.delta_chain_depth) || Number(assessment.delta_chain_depth) < 0) {
        violations.push('remediation delta mode policy assessment delta_chain_depth is invalid.');
    }
    const assessmentWithoutHash = { ...assessment };
    delete assessmentWithoutHash.assessment_sha256;
    if (assessment.assessment_sha256 !== sha256RedactedJsonPayload(assessmentWithoutHash)) {
        violations.push('remediation delta mode policy assessment hash is invalid.');
    }
    return violations;
}
