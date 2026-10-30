import { REVIEW_LANES, type FileRole, type ReviewLane } from './model';

/**
 * Independent expectations of the stand. They restate the documented review
 * contract (docs/configuration.md, the review-chain token-economy notes and the
 * shipped profile defaults) and must never import a production predicate.
 */

export const REMEDIATION_CATEGORIES = Object.freeze([
    'leaf_test', 'structural_test', 'shared_test_helper_or_harness', 'production', 'global', 'generated_churn', 'ambiguous'
] as const);

export type RemediationCategory = typeof REMEDIATION_CATEGORIES[number];

/** How many reviews a remediation of one failed lane re-opens, from narrowest to broadest. */
export const RERUN_EFFECTS = Object.freeze(['current_lane', 'refactor_test', 'code_refactor_test', 'all_required'] as const);

export type RerunEffect = typeof RERUN_EFFECTS[number];

export const CATEGORY_EFFECT: Readonly<Record<RemediationCategory, RerunEffect>> = Object.freeze({
    leaf_test: 'current_lane',
    production: 'current_lane',
    structural_test: 'refactor_test',
    shared_test_helper_or_harness: 'code_refactor_test',
    global: 'all_required',
    generated_churn: 'all_required',
    ambiguous: 'all_required'
});

export const DOMAIN_LANES = Object.freeze(['api', 'db', 'security', 'infra', 'dependency'] as const satisfies readonly ReviewLane[]);

export type DomainLane = typeof DOMAIN_LANES[number];

/** Test-refactor threshold and FULL/DELTA bounds of the shipped balanced profile. */
export const CONTRACT = Object.freeze({
    testRefactorChangedLinesThreshold: 50,
    deltaEligibleLanes: REVIEW_LANES,
    forceFullCategories: ['ambiguous', 'generated_churn', 'global'] as readonly RemediationCategory[],
    maxDeltaChangedFiles: 4,
    maxDeltaChangedLines: 240,
    maxConsecutiveDeltaReviews: 3
});

export interface RoleExpectation {
    isTest: boolean;
    /** Domain review the file must raise; null when it must raise none. */
    domainLane: DomainLane | null;
    effect: RerunEffect;
}

export type FileOperation = 'modified' | 'added' | 'deleted';

export function expectedForRole(role: FileRole, operation: FileOperation, changedLines: number): RoleExpectation {
    switch (role) {
        case 'PROD':
            return { isTest: false, domainLane: null, effect: 'current_lane' };
        case 'UNIT_TEST':
            return {
                isTest: true,
                domainLane: null,
                effect: operation !== 'modified' || changedLines > CONTRACT.testRefactorChangedLinesThreshold
                    ? 'refactor_test'
                    : 'current_lane'
            };
        case 'TEST_HELPER':
        case 'TEST_FIXTURE':
            return { isTest: true, domainLane: null, effect: 'code_refactor_test' };
        case 'CONFIG':
        case 'DOCS':
        case 'GENERATED':
            return { isTest: false, domainLane: null, effect: 'all_required' };
        case 'DEP_MANIFEST':
            return { isTest: false, domainLane: 'dependency', effect: 'all_required' };
        case 'INFRA':
            return { isTest: false, domainLane: 'infra', effect: 'all_required' };
        case 'API':
            return { isTest: false, domainLane: 'api', effect: 'current_lane' };
        case 'DB_MIGRATION':
            return { isTest: false, domainLane: 'db', effect: 'current_lane' };
        case 'AUTH':
            return { isTest: false, domainLane: 'security', effect: 'current_lane' };
    }
}

/** Roles whose change crosses a protected boundary (API, database, authentication, dependencies, infrastructure). */
export const PROTECTED_ROLES: readonly FileRole[] = Object.freeze(['API', 'DB_MIGRATION', 'AUTH', 'DEP_MANIFEST', 'INFRA']);

const TEST_CATEGORY_ORDER: readonly RemediationCategory[] = ['leaf_test', 'structural_test', 'shared_test_helper_or_harness'];

/** Remediation category the contract assigns to one changed file of a role. */
export function expectedFileCategory(role: FileRole, operation: FileOperation, changedLines: number): RemediationCategory {
    if (role === 'GENERATED') return 'generated_churn';
    switch (expectedForRole(role, operation, changedLines).effect) {
        case 'current_lane':
            return role === 'UNIT_TEST' ? 'leaf_test' : 'production';
        case 'refactor_test':
            return 'structural_test';
        case 'code_refactor_test':
            return 'shared_test_helper_or_harness';
        case 'all_required':
            return 'global';
    }
}

/**
 * Category of a whole remediation delta: compatible test classes combine into the
 * most structural one and keep their constituents; any other mix is ambiguous.
 */
export function aggregateCategories(fileCategories: readonly RemediationCategory[]): {
    category: RemediationCategory;
    constituents: RemediationCategory[];
} {
    const unique = [...new Set(fileCategories)];
    if (unique.length > 0 && unique.every((category) => TEST_CATEGORY_ORDER.includes(category))) {
        const category = [...TEST_CATEGORY_ORDER].reverse().find((entry) => unique.includes(entry)) as RemediationCategory;
        return { category, constituents: TEST_CATEGORY_ORDER.filter((entry) => unique.includes(entry)) };
    }
    return { category: unique.length === 1 ? unique[0] : 'ambiguous', constituents: [] };
}

export interface ModeCase {
    lane: ReviewLane;
    category: RemediationCategory;
    changedFiles: number;
    changedLines: number | null;
    consecutiveDeltaReviews: number;
    protectedSignal: boolean;
    initialReview: boolean;
    taskCriteriaChanged: boolean;
    policyChanged: boolean;
    scopeMembershipChanged: boolean;
    uncertainCrossFileImpact: boolean;
}

export function expectedMode(input: ModeCase): 'FULL' | 'DELTA' {
    const deltaAllowed = !input.initialReview
        && CONTRACT.deltaEligibleLanes.includes(input.lane)
        && !CONTRACT.forceFullCategories.includes(input.category)
        && input.changedFiles >= 1
        && input.changedFiles <= CONTRACT.maxDeltaChangedFiles
        && input.changedLines !== null
        && input.changedLines <= CONTRACT.maxDeltaChangedLines
        && input.consecutiveDeltaReviews < CONTRACT.maxConsecutiveDeltaReviews
        && !input.protectedSignal
        && !input.taskCriteriaChanged
        && !input.policyChanged
        && !input.scopeMembershipChanged
        && !input.uncertainCrossFileImpact;
    return deltaAllowed ? 'DELTA' : 'FULL';
}

export interface RerunCase {
    failedLane: ReviewLane;
    category: RemediationCategory;
    requiredLanes: readonly ReviewLane[];
    /** Per-file categories of a compatible test remediation; their rules combine (1.4.4 contract). */
    constituentCategories: readonly RemediationCategory[];
}

function lanesForCategory(category: RemediationCategory, failedLane: ReviewLane, required: readonly ReviewLane[]): ReviewLane[] {
    // Only a failed lane that is no longer required falls back to every required lane.
    const keepOrFallBack = (lanes: readonly ReviewLane[]): ReviewLane[] => {
        const selected = required.filter((lane) => lanes.includes(lane));
        return selected.length > 0 || required.includes(failedLane) ? selected : [...required];
    };
    switch (CATEGORY_EFFECT[category]) {
        case 'current_lane':
            return keepOrFallBack([failedLane]);
        case 'refactor_test':
            return keepOrFallBack(['refactor', 'test']);
        case 'code_refactor_test':
            return keepOrFallBack(['code', 'refactor', 'test']);
        case 'all_required':
            return [...required];
    }
}

/** Lanes the category rules of the fix re-open, in strict sequential order. */
export function categoryRerunLanes(input: RerunCase): ReviewLane[] {
    const required = REVIEW_LANES.filter((lane) => input.requiredLanes.includes(lane));
    const selected = new Set<ReviewLane>();
    for (const category of new Set([input.category, ...input.constituentCategories])) {
        for (const lane of lanesForCategory(category, input.failedLane, required)) selected.add(lane);
    }
    return required.filter((lane) => selected.has(lane));
}

/** Lanes re-opened after the remediation: the category lanes plus the failed lane, whose verdict is never reusable. */
export function expectedRerunLanes(input: RerunCase): ReviewLane[] {
    const selected = new Set<ReviewLane>([...categoryRerunLanes(input), input.failedLane]);
    return REVIEW_LANES.filter((lane) => input.requiredLanes.includes(lane) && selected.has(lane));
}
