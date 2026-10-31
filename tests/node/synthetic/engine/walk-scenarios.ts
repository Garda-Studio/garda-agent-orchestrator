import type { WalkEdit, WalkScenario } from './navigator-walk';

const SOURCE_EDIT: WalkEdit = { path: 'src/app.ts', append: 'export const changed = true;\n' };
const TEST_EDIT: WalkEdit = { path: 'tests/app.test.ts', append: '// covered\n' };
const BASE_EDITS = [SOURCE_EDIT, TEST_EDIT];
const SOURCE_FIX: WalkEdit = { path: 'src/app.ts', append: '// fixed\n' };
const TEST_FIX: WalkEdit = { path: 'tests/app.test.ts', append: '// fixed\n' };
const LARGE_SOURCE_FIX: WalkEdit = { path: 'src/app.ts', append: '// fixed\n'.repeat(260) };
const SECURITY_EDIT: WalkEdit = { path: 'src/auth/session.ts', append: 'export const session = "s";\n' };
const SECURITY_FIX: WalkEdit = { path: 'src/auth/session.ts', append: '// fixed\n' };
const NEW_TEST_FIX: WalkEdit = { path: 'tests/extra.test.ts', append: '// new coverage\n' };
const DOCUMENT_FIX: WalkEdit = { path: 'docs/guide.md', append: 'Fixed wording.\n' };
const FOUR_LANE_EDITS: WalkEdit[] = [
    SOURCE_EDIT,
    { path: 'src/db/orders.sql', append: 'select 1;\n' },
    SECURITY_EDIT,
    { path: 'src/cache/CacheStore.ts', append: 'export const store = new Map();\n' },
    TEST_EDIT
];

// Hand-written from the operator's review rules: a review repeats when it failed or when the fix reached its scope,
// a small fix without a protected signal repeats in DELTA, a larger one restarts from the first review in FULL,
// reviews the fix did not reach stay accepted, and documents never trigger a review.
export const WALK_SCENARIOS: readonly WalkScenario[] = [
    ...(['parallel_all', 'test_after_code', 'code_first_optional'] as const).flatMap((mode): WalkScenario[] => [
        { id: mode + '-test-failed-fixed-in-test', mode, edits: BASE_EDITS, failures: { test: 1 }, fix: [TEST_FIX],
            expectedReviews: { code: 1, test: 2 }, expectedModes: ['code:FULL', 'test:FULL', 'test:DELTA'] },
        { id: mode + '-test-failed-document-fix', mode, edits: BASE_EDITS, failures: { test: 1 }, fix: [DOCUMENT_FIX],
            expectedReviews: { code: 1, test: 2 }, expectedModes: ['code:FULL', 'test:FULL', 'test:FULL'] }
    ]),
    {
        id: 'test-then-code-failure-keeps-performance', edits: BASE_EDITS, requiredLanes: ['performance'],
        failureAttempts: { test: [1], code: [2] }, fix: [SOURCE_FIX],
        expectedReviews: { code: 3, performance: 1, test: 2 },
        expectedModes: ['code:FULL', 'performance:FULL', 'test:FULL', 'code:DELTA', 'code:DELTA', 'test:FULL']
    },
    {
        id: 'custom-trigger-reopens-passed-lane', edits: BASE_EDITS, customLane: true,
        requiredLanes: ['custom-quality'],
        reviewOrder: ['code', 'db', 'security', 'refactor', 'api', 'performance', 'infra', 'dependency', 'custom-quality', 'test'],
        failures: { test: 1 }, fix: [SOURCE_FIX], expectedReviews: { code: 2, 'custom-quality': 2, test: 2 },
        expectedModes: ['code:FULL', 'custom-quality:FULL', 'test:FULL', 'code:DELTA', 'custom-quality:DELTA', 'test:DELTA']
    },
    ...['db', 'security', 'refactor', 'api', 'performance', 'infra', 'dependency'].map((lane): WalkScenario => ({
        id: lane + '-failed-small-production-fix', edits: BASE_EDITS, requiredLanes: [lane],
        failures: { [lane]: 1 }, fix: [SOURCE_FIX],
        expectedReviews: { code: 2, [lane]: 2, test: 1 },
        expectedModes: ['code:FULL', lane + ':FULL', 'code:DELTA', lane + ':DELTA', 'test:FULL']
    })),
    {
        id: 'parallel-test-passed-before-production-fix', mode: 'parallel_all', requiredLanes: ['performance'],
        reviewOrder: ['code', 'test', 'db', 'security', 'refactor', 'api', 'performance', 'infra', 'dependency'],
        edits: BASE_EDITS, failures: { performance: 1 }, fix: [SOURCE_FIX],
        expectedReviews: { code: 2, test: 2, performance: 2 },
        expectedModes: ['code:FULL', 'test:FULL', 'performance:FULL', 'code:DELTA', 'test:DELTA', 'performance:DELTA']
    },
    {
        id: 'parallel-test-failed-production-fix', mode: 'parallel_all', edits: BASE_EDITS,
        failures: { test: 1 }, fix: [SOURCE_FIX], expectedReviews: { code: 2, test: 2 },
        expectedModes: ['code:FULL', 'test:FULL', 'code:DELTA', 'test:DELTA']
    },
    ...(['test_after_code', 'code_first_optional'] as const).map((mode): WalkScenario => ({
        id: mode + '-test-failed-production-fix', mode, edits: BASE_EDITS,
        failures: { test: 1 }, fix: [SOURCE_FIX], expectedReviews: { code: 2, test: 2 },
        expectedModes: ['code:FULL', 'test:FULL', 'code:DELTA', 'test:DELTA']
    })),
    {
        id: 'security-word-adds-owner', edits: BASE_EDITS, failures: { test: 1 },
        fix: [{ path: 'src/app.ts', append: '// permission boundary fixed\n' }],
        expectedReviews: { code: 2, test: 2 },
        expectedModes: ['code:FULL', 'test:FULL', 'code:DELTA', 'test:DELTA']
    },
    ...[
        { id: 'security-word-across-diff-pages', append: '// ' + 'x'.repeat(16377) + ' permission boundary fixed\n' },
        { id: 'redacted-secret-adds-owner', append: 'export const apiKey = "password_abcdefghijklmnop";\n' }
    ].map((fix): WalkScenario => ({
        id: fix.id, edits: BASE_EDITS, failures: { test: 1 }, fix: [{ path: 'src/app.ts', append: fix.append }],
        expectedReviews: { code: 2, ...(fix.id === 'redacted-secret-adds-owner' ? { security: 1 } : {}), test: 2 },
        expectedModes: ['code:FULL', 'test:FULL', 'code:DELTA',
            ...(fix.id === 'redacted-secret-adds-owner' ? ['security:FULL'] : []), 'test:DELTA']
    })),
    ...(['code_first_optional', 'test_after_code'] as const).map((mode): WalkScenario => ({
        id: mode + '-source-fix-keeps-performance', mode, edits: BASE_EDITS, requiredLanes: ['performance'],
        failures: { test: 1 }, fix: [SOURCE_FIX], expectedReviews: { code: 2, performance: 1, test: 2 },
        expectedModes: ['code:FULL', 'performance:FULL', 'test:FULL', 'code:DELTA', 'test:DELTA']
    })),
    {
        id: 'security-word-repeats-passed-security', edits: BASE_EDITS, requiredLanes: ['security'],
        failures: { test: 1 }, fix: [{ path: 'src/app.ts', append: '// permission boundary fixed\n' }],
        expectedReviews: { code: 2, security: 2, test: 2 },
        expectedModes: ['code:FULL', 'security:FULL', 'test:FULL', 'code:DELTA', 'security:DELTA', 'test:DELTA']
    },
    {
        id: 'parallel-infra-fix-keeps-test', mode: 'parallel_all', requiredLanes: ['infra'],
        reviewOrder: ['code', 'test', 'db', 'security', 'refactor', 'api', 'performance', 'infra', 'dependency'],
        edits: [...BASE_EDITS, { path: 'Dockerfile', append: '# initial edit\n' }],
        failures: { infra: 1 }, fix: [{ path: 'Dockerfile', append: '# fixed\n' }],
        expectedReviews: { code: 1, test: 1, infra: 2 },
        expectedModes: ['code:FULL', 'test:FULL', 'infra:FULL', 'infra:FULL']
    },
    {
        id: 'second-failure-keeps-unaffected-lanes', edits: FOUR_LANE_EDITS,
        failures: { performance: 2 }, fix: [SOURCE_FIX],
        expectedModes: ['code:FULL', 'db:FULL', 'security:FULL', 'performance:FULL', 'code:DELTA', 'performance:DELTA', 'code:DELTA', 'performance:DELTA', 'test:FULL'], expectedReviews: { code: 3, db: 1, security: 1, performance: 3, test: 1 }
    },
    {
        id: 'long-production-remediation', edits: BASE_EDITS, failures: { test: 6 }, fix: [SOURCE_FIX],
        expectedReviews: { code: 7, test: 7 },
        expectedModes: ['code:FULL', 'test:FULL', ...Array.from({ length: 6 }, (_, index) =>
            index === 3 ? ['code:FULL', 'test:FULL'] : ['code:DELTA', 'test:DELTA']).flat()]
    },
    { id: 'clean-pass', edits: BASE_EDITS, expectedModes: ['code:FULL', 'test:FULL'], expectedReviews: { code: 1, test: 1 } },
    {
        id: 'test-failed-fixed-in-test', edits: BASE_EDITS, failures: { test: 1 }, fix: [TEST_FIX],
        expectedModes: ['code:FULL', 'test:FULL', 'test:DELTA'], expectedReviews: { code: 1, test: 2 }
    },
    {
        id: 'test-failed-fixed-in-source', edits: BASE_EDITS, failures: { test: 1 }, fix: [SOURCE_FIX],
        expectedReviews: { code: 2, test: 2 }, expectedModes: ['code:FULL', 'test:FULL', 'code:DELTA', 'test:DELTA']
    },
    {
        id: 'performance-failed-small-fix', edits: FOUR_LANE_EDITS, failures: { performance: 1 }, fix: [SOURCE_FIX],
        expectedReviews: { code: 2, db: 1, security: 1, performance: 2, test: 1 },
        expectedModes: ['code:FULL', 'db:FULL', 'security:FULL', 'performance:FULL', 'code:DELTA', 'performance:DELTA', 'test:FULL']
    },
    {
        id: 'performance-failed-large-fix', edits: FOUR_LANE_EDITS, failures: { performance: 1 }, fix: [LARGE_SOURCE_FIX],
        expectedReviews: { code: 2, db: 1, security: 1, performance: 2, test: 1 },
        expectedModes: ['code:FULL', 'db:FULL', 'security:FULL', 'performance:FULL', 'code:FULL', 'performance:FULL', 'test:FULL']
    },
    {
        id: 'test-failed-new-test-file', edits: BASE_EDITS, failures: { test: 1 }, fix: [NEW_TEST_FIX],
        expectedReviews: { code: 1, test: 2 }, expectedModes: ['code:FULL', 'test:FULL', 'test:DELTA']
    },
    {
        id: 'test-failed-production-scope-expansion', edits: BASE_EDITS, failures: { test: 1 },
        fix: [{ path: 'src/extra.ts', append: 'export const extra = true;\n' }],
        expectedReviews: { code: 2, test: 2 }, expectedModes: ['code:FULL', 'test:FULL', 'code:FULL', 'test:FULL']
    },
    {
        id: 'test-failed-manifest-under-tests', edits: BASE_EDITS, failures: { test: 1 },
        fix: [{ path: 'tests/package.json', append: '{"private":true}\n' }],
        expectedReviews: { code: 2, dependency: 1, test: 2 },
        expectedModes: ['code:FULL', 'test:FULL', 'code:FULL', 'dependency:FULL', 'test:FULL']
    },
    {
        id: 'control-plane-source-is-ordinary-code',
        edits: [{ path: 'src/gates/check.ts', append: 'export const check = true;\n' }, TEST_EDIT],
        failures: { test: 1 }, fix: [{ path: 'src/gates/check.ts', append: '// fixed\n' }],
        expectedReviews: { code: 2, test: 2 }, expectedModes: ['code:FULL', 'test:FULL', 'code:DELTA', 'test:DELTA']
    },
    {
        id: 'test-failed-document-fix', edits: BASE_EDITS, failures: { test: 1 }, fix: [DOCUMENT_FIX],
        expectedModes: ['code:FULL', 'test:FULL', 'test:FULL'], expectedReviews: { code: 1, test: 2 }
    },
    {
        id: 'code-failed-source-and-document-fix', edits: BASE_EDITS, failures: { code: 1 },
        fix: [SOURCE_FIX, { ...DOCUMENT_FIX, append: DOCUMENT_FIX.append.repeat(450) }],
        expectedReviews: { code: 2, test: 1 }, expectedModes: ['code:FULL', 'code:DELTA', 'test:FULL']
    },
    {
        id: 'code-failed-source-and-test-document-fix', edits: BASE_EDITS, failures: { code: 1 },
        fix: [SOURCE_FIX, { path: 'tests/README.md', append: DOCUMENT_FIX.append.repeat(450) }],
        expectedReviews: { code: 2, test: 1 }, expectedModes: ['code:FULL', 'code:DELTA', 'test:FULL']
    },
    {
        id: 'test-failed-twice-fixed-in-source', edits: BASE_EDITS, failures: { test: 2 }, fix: [SOURCE_FIX],
        expectedModes: ['code:FULL', 'test:FULL', 'code:DELTA', 'test:DELTA', 'code:DELTA', 'test:DELTA'], expectedReviews: { code: 3, test: 3 }
    },
    {
        id: 'test-failed-large-fix-in-source', edits: BASE_EDITS, failures: { test: 1 }, fix: [LARGE_SOURCE_FIX],
        expectedReviews: { code: 2, test: 2 }, expectedModes: ['code:FULL', 'test:FULL', 'code:FULL', 'test:FULL']
    },
    {
        id: 'test-failed-fixed-in-security-file', edits: [SECURITY_EDIT, TEST_EDIT], failures: { test: 1 }, fix: [SECURITY_FIX],
        expectedReviews: { code: 2, security: 2, test: 2 },
        expectedModes: ['code:FULL', 'security:FULL', 'test:FULL', 'code:DELTA', 'security:FULL', 'test:DELTA']
    },
    {
        id: 'code-failed-fixed-in-source', edits: BASE_EDITS, failures: { code: 1 }, fix: [SOURCE_FIX],
        expectedModes: ['code:FULL', 'code:DELTA', 'test:FULL'], expectedReviews: { code: 2, test: 1 }
    },
    {
        id: 'test-failed-twice', edits: BASE_EDITS, failures: { test: 2 }, fix: [TEST_FIX],
        expectedModes: ['code:FULL', 'test:FULL', 'test:DELTA', 'test:DELTA'], expectedReviews: { code: 1, test: 3 }
    },
    {
        id: 'security-failed-fixed-in-source',
        edits: [SECURITY_EDIT, TEST_EDIT], failures: { security: 1 }, fix: [SECURITY_FIX],
        expectedReviews: { code: 2, security: 2, test: 1 },
        expectedModes: ['code:FULL', 'security:FULL', 'code:DELTA', 'security:FULL', 'test:FULL']
    },
    {
        id: 'compile-fails-once', edits: BASE_EDITS, disturbances: [{ kind: 'fail-compile' }],
        expectedModes: ['code:FULL', 'test:FULL'], expectedReviews: { code: 1, test: 1 }, expectedFailingGates: ['compile-gate']
    },
    {
        id: 'full-suite-fails-once', edits: BASE_EDITS, disturbances: [{ kind: 'fail-full-suite' }],
        expectedModes: ['code:FULL', 'test:FULL'], expectedReviews: { code: 1, test: 1 }, expectedFailingGates: ['full-suite-validation']
    },
    {
        id: 'finished-commands-repeat', edits: BASE_EDITS,
        disturbances: [{ kind: 'repeat-command', gate: 'compile-gate' }, { kind: 'repeat-command', gate: 'record-review-result' }],
        expectedModes: ['code:FULL', 'test:FULL'], expectedReviews: { code: 1, test: 1 }
    },
    {
        id: 'source-edit-after-reviews', edits: BASE_EDITS,
        disturbances: [{ kind: 'late-edit', gate: 'required-reviews-check', edit: SOURCE_FIX }],
        expectedModes: ['code:FULL', 'test:FULL', 'code:FULL', 'test:FULL'], expectedReviews: { code: 2, test: 2 }
    },
    {
        id: 'source-edit-before-completion', edits: BASE_EDITS,
        disturbances: [{ kind: 'late-edit', gate: 'completion-gate', edit: SOURCE_FIX }],
        expectedModes: ['code:FULL', 'test:FULL', 'code:FULL', 'test:FULL'], expectedReviews: { code: 2, test: 2 }
    },
    {
        id: 'reviewer-report-broken', edits: BASE_EDITS, disturbances: [{ kind: 'broken-report', lane: 'test' }],
        expectedModes: ['code:FULL', 'test:FULL'], expectedReviews: { code: 1, test: 1 }, expectedFailingGates: ['record-review-result']
    },
    {
        id: 'reviewer-too-fast', edits: BASE_EDITS, disturbances: [{ kind: 'fast-reviewer', lane: 'test' }],
        expectedModes: ['code:FULL', 'test:FULL', 'test:FULL'], expectedReviews: { code: 1, test: 2 }, expectedFailingGates: ['record-review-result', 'complete-reviewer-launch']
    }
];
