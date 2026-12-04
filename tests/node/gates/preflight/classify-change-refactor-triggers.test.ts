import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { classifyChange } from '../../../../src/gates/preflight/classify-change';
import { DEFAULT_REFACTOR_PATH_REGEXES, DEFAULT_TEST_REFACTOR_STRUCTURAL_PATH_REGEXES } from '../../../../src/policy/default-path-regexes';
import { defaultCapabilities, makeConfig } from './classify-change-test-support';

describe('gates/classify-change refactor triggers', () => {
    it('triggers refactor review from task intent', () => {
        const result = classifyChange({
            normalizedFiles: ['src/utils.ts'],
            taskIntent: 'Refactor utility functions',
            changedLinesTotal: 30,
            additionsTotal: 20,
            deletionsTotal: 10,
            renameCount: 0,
            detectionSource: 'git_auto',
            classificationConfig: makeConfig(),
            reviewCapabilities: defaultCapabilities
        });
        assert.equal(result.triggers.refactor_intent, true);
        assert.equal(result.triggers.refactor, true);
        assert.equal(result.required_reviews.refactor, true);
    });

    it('merges the configured refactor path trigger and reports the exact matched files', () => {
        const result = classifyChange({
            normalizedFiles: ['src/special.ts'],
            taskIntent: 'Update special runtime behavior',
            changedLinesTotal: 5,
            additionsTotal: 5,
            deletionsTotal: 0,
            renameCount: 0,
            detectionSource: 'git_auto',
            classificationConfig: makeConfig({
                refactor_trigger_regexes: ['(^|/)src/special\\.ts$']
            }),
            reviewCapabilities: defaultCapabilities
        });

        assert.equal(result.triggers.refactor_path, true);
        assert.deepEqual(result.triggers.refactor_path_changed_files, ['src/special.ts']);
        assert.equal(result.required_reviews.refactor, true);
    });

    it('rejects refactor intent for docs-only scope', () => {
        const result = classifyChange({
            normalizedFiles: ['docs/refactor-plan.md'],
            taskIntent: 'Refactor utility functions later',
            changedLinesTotal: 5,
            additionsTotal: 5,
            deletionsTotal: 0,
            renameCount: 0,
            detectionSource: 'git_auto',
            classificationConfig: makeConfig({ refactor_trigger_regexes: [] }),
            reviewCapabilities: defaultCapabilities
        });

        assert.equal(result.triggers.refactor_intent, false);
        assert.equal(result.required_reviews.refactor, false);
    });

    it('keeps explicit refactor intent review-eligible for test-only scope', () => {
        const result = classifyChange({
            normalizedFiles: ['tests/node/fixtures/refactor-harness.test.ts'],
            taskIntent: 'Refactor the test harness without changing runtime behavior',
            changedLinesTotal: 12,
            additionsTotal: 8,
            deletionsTotal: 4,
            renameCount: 0,
            detectionSource: 'explicit_changed_files',
            classificationConfig: makeConfig(),
            reviewCapabilities: defaultCapabilities
        });

        assert.equal(result.scope_category, 'test-only');
        assert.equal(result.triggers.runtime_code_changed, false);
        assert.equal(result.triggers.refactor_intent, true);
        assert.equal(result.required_reviews.refactor, true);
        assert.equal(result.required_reviews.test, true);
    });

    it('triggers refactor review for decomposition and split task intents', () => {
        const decomposeResult = classifyChange({
            normalizedFiles: ['src/ui-dashboard-html.ts'],
            taskIntent: 'Decompose ui-dashboard-html into focused modules',
            changedLinesTotal: 30,
            additionsTotal: 20,
            deletionsTotal: 10,
            renameCount: 0,
            detectionSource: 'git_auto',
            classificationConfig: makeConfig(),
            reviewCapabilities: defaultCapabilities
        });
        const splitResult = classifyChange({
            normalizedFiles: ['src/ui-dashboard-html.ts'],
            taskIntent: 'Split tab renderers out of ui-dashboard-html.ts',
            changedLinesTotal: 30,
            additionsTotal: 20,
            deletionsTotal: 10,
            renameCount: 0,
            detectionSource: 'git_auto',
            classificationConfig: makeConfig(),
            reviewCapabilities: defaultCapabilities
        });
        const splitIntoModulesResult = classifyChange({
            normalizedFiles: ['src/ui-dashboard-html.ts'],
            taskIntent: 'Split ui-dashboard-html into focused modules',
            changedLinesTotal: 30,
            additionsTotal: 20,
            deletionsTotal: 10,
            renameCount: 0,
            detectionSource: 'git_auto',
            classificationConfig: makeConfig(),
            reviewCapabilities: defaultCapabilities
        });
        const modularizeResult = classifyChange({
            normalizedFiles: ['src/ui-dashboard-html.ts'],
            taskIntent: 'Modularize dashboard rendering helpers',
            changedLinesTotal: 30,
            additionsTotal: 20,
            deletionsTotal: 10,
            renameCount: 0,
            detectionSource: 'git_auto',
            classificationConfig: makeConfig(),
            reviewCapabilities: defaultCapabilities
        });

        for (const result of [decomposeResult, splitResult, splitIntoModulesResult, modularizeResult]) {
            assert.equal(result.triggers.refactor_intent, true);
            assert.equal(result.triggers.refactor, true);
            assert.equal(result.required_reviews.refactor, true);
        }
    });

    it('does not trigger refactor review for unrelated split wording', () => {
        const result = classifyChange({
            normalizedFiles: ['tests/node/fixtures/split-data.test.ts'],
            taskIntent: 'Split test data fixtures across scenarios',
            changedLinesTotal: 30,
            additionsTotal: 20,
            deletionsTotal: 10,
            renameCount: 0,
            detectionSource: 'git_auto',
            classificationConfig: makeConfig(),
            reviewCapabilities: defaultCapabilities
        });

        assert.equal(result.triggers.refactor_intent, false);
        assert.equal(result.triggers.refactor, false);
        assert.equal(result.required_reviews.refactor, false);
    });

    it('requires refactor review for test refactors only when the change includes code', () => {
        const fixture = 'packages/orders/tests/fixtures/orders.csv';
        for (const [files, expected] of [
            [[fixture], false],
            [['tests/helpers/orders.ts'], true],
            [[fixture, 'tests/helpers/orders.ts'], true],
            [['packages/orders/tests/fixtures/orders.json', 'tests/helpers/orders.ts'], true],
            [[fixture, 'src/orders.ts'], true],
            // Runner XML is not data; declared test data is exempt anywhere in test scope.
            [['samples/orders.XML'], true],
            [['samples/orders.tsv'], false],
            [['tests/fixtures/orders.py'], true]
        ] as const) {
            const result = classifyChange({
                normalizedFiles: [...files],
                declaredTestPaths: ['samples/orders.tsv'],
                taskIntent: 'Refactor the order tests',
                classificationConfig: makeConfig({ file_roles: { 'samples/orders.XML': 'test' } }),
                reviewCapabilities: defaultCapabilities
            });
            assert.equal(result.required_reviews.refactor, expected, files.join(', '));
        }
        // Declared test files: plain fixtures are exempt, harness configuration keeps the refactor review.
        for (const [file, expected] of [
            ['tests/fixtures/order.json', false], ['tests/data/users.csv', false], ['src/test/resources/sample.yaml', false],
            ['tests/expected/x.json', false], ['tests/test_data/x.csv', false],
            ...['tests/test-config.json', 'tests/jestconfig.json', 'tests/myconfig.yaml', 'tests/karma.conf.json',
                'tests/wdio.conf.json', 'src/test/resources/test-config.yml', 'tests/testng.xml', 'tests/phpunit.xml',
                'tests/e2e/cypress.json', 'tests/fixtures/jest.config.json'].map(entry => [entry, true] as const)
        ] as const) {
            const result = classifyChange({ normalizedFiles: [file], declaredTestPaths: [file],
                taskIntent: 'Refactor the order tests', classificationConfig: makeConfig(),
                reviewCapabilities: defaultCapabilities });
            assert.equal(result.required_reviews.refactor, expected, file);
        }
    });

    it('keeps refactor review for fixture data matched by a project structural test pattern', () => {
        const file = 'tests/fixtures/shared/orders.json';
        const classify = (structural: string[]) => classifyChange({
            normalizedFiles: [file],
            declaredTestPaths: [file],
            taskIntent: 'Refactor the order tests',
            classificationConfig: makeConfig({ test_refactor_structural_trigger_regexes: structural }),
            reviewCapabilities: defaultCapabilities
        }).required_reviews.refactor;
        assert.equal(classify([...DEFAULT_TEST_REFACTOR_STRUCTURAL_PATH_REGEXES]), false);
        assert.equal(classify([...DEFAULT_TEST_REFACTOR_STRUCTURAL_PATH_REGEXES, '(^|/)tests/fixtures/shared/']), true);
    });

    it('keeps refactor review for data a project refactor pattern names and for renames into data', () => {
        const classify = (file: string, options: { refactor?: string[]; renameCount?: number } = {}) => classifyChange({
            normalizedFiles: [file],
            declaredTestPaths: [file],
            taskIntent: 'Refactor the order tests',
            renameCount: options.renameCount,
            classificationConfig: makeConfig({ refactor_trigger_regexes: options.refactor ?? [...DEFAULT_REFACTOR_PATH_REGEXES] }),
            reviewCapabilities: defaultCapabilities
        }).required_reviews.refactor;
        // A project's own refactor pattern wins over the test data exemption; the default patterns do not.
        for (const [file, pattern] of [['tests/fixtures/contracts/order.json', '(^|/)tests/fixtures/contracts/'],
            ['samples/orders.tsv', '(^|/)samples/']] as const) {
            assert.equal(classify(file), false, file);
            assert.equal(classify(file, { refactor: [...DEFAULT_REFACTOR_PATH_REGEXES, pattern] }), true, file);
        }
        // Changed files list only the new side of a rename: code renamed into a data path keeps the review.
        assert.equal(classify('tests/fixtures/orders.txt'), false);
        assert.equal(classify('tests/fixtures/orders.txt', { renameCount: 1 }), true);
        // Data renamed into code is judged by its code side.
        assert.equal(classify('tests/helpers/orders.py', { renameCount: 1 }), true);
    });

    it('keeps script content reviewable under a fixture data extension', () => {
        const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'garda-refactor-fixture-'));
        try {
            const file = 'tests/fixtures/example.txt';
            fs.mkdirSync(path.join(repoRoot, 'tests/fixtures'), { recursive: true });
            const classify = (content: string) => {
                fs.writeFileSync(path.join(repoRoot, file), content);
                return classifyChange({ repoRoot, normalizedFiles: [file], taskIntent: 'Refactor the order tests',
                    classificationConfig: makeConfig({ file_roles: { [file]: 'test' } }),
                    reviewCapabilities: defaultCapabilities }).required_reviews.refactor;
            };
            assert.equal(classify('example data\n'), false);
            assert.equal(classify('#!/bin/sh\nexit 0\n'), true);
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('does not trigger refactor review for split data into scenarios wording', () => {
        const result = classifyChange({
            normalizedFiles: ['tests/node/fixtures/split-data.test.ts'],
            taskIntent: 'Split test data into scenarios',
            changedLinesTotal: 30,
            additionsTotal: 20,
            deletionsTotal: 10,
            renameCount: 0,
            detectionSource: 'git_auto',
            classificationConfig: makeConfig(),
            reviewCapabilities: defaultCapabilities
        });

        assert.equal(result.triggers.refactor_intent, false);
        assert.equal(result.triggers.refactor, false);
        assert.equal(result.required_reviews.refactor, false);
    });

    it('detects balanced structural churn as refactor heuristic', () => {
        const result = classifyChange({
            normalizedFiles: [
                'src/A.ts', 'src/B.ts', 'src/C.ts', 'src/D.ts'
            ],
            taskIntent: '',
            changedLinesTotal: 100,
            additionsTotal: 50,
            deletionsTotal: 50,
            renameCount: 0,
            detectionSource: 'git_auto',
            classificationConfig: makeConfig(),
            reviewCapabilities: defaultCapabilities
        });
        assert.equal(result.triggers.refactor_heuristic, true);
        assert.ok(result.triggers.refactor_heuristic_reasons.includes('balanced_structural_churn'));
    });

    it('does not trigger refactor heuristic for pure test-only churn under runtime roots', () => {
        const result = classifyChange({
            normalizedFiles: [
                'src/test/cart.test.ts',
                'src/test/order.test.ts',
                'packages/orders/tests/order-flow.test.ts'
            ],
            taskIntent: 'Update test fixtures',
            changedLinesTotal: 100,
            additionsTotal: 50,
            deletionsTotal: 50,
            renameCount: 0,
            detectionSource: 'explicit_changed_files',
            classificationConfig: makeConfig({
                runtime_roots: ['src/', 'packages/']
            }),
            reviewCapabilities: { ...defaultCapabilities, test: true }
        });

        assert.equal(result.scope_category, 'test-only');
        assert.equal(result.triggers.refactor, false);
        assert.equal(result.triggers.refactor_heuristic, false);
        assert.equal(result.required_reviews.refactor, false);
        assert.equal(result.required_reviews.test, true);
    });
});
