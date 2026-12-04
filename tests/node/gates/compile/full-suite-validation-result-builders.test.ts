import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
    buildDocsOnlyNotRequiredResult,
    buildFullSuiteValidationOutputTelemetry,
    buildSkippedResult,
    buildValidationResult,
    detectOutOfScopeFailures,
    formatFullSuiteValidationResult,
    isFullSuiteNotRequiredForDocsOnlyScope,
    loadFullSuiteValidationConfig} from '../../../../src/gates/full-suite/full-suite-validation';
import { shouldOmitSuccessfulFullSuiteOutput } from '../../../../src/cli/commands/gate-flows/full-suite/full-suite-validation-flow';
import { countTextChars } from '../../../../src/gate-runtime/text-utils';





describe('gates/full-suite-validation', () => {
    describe('detectOutOfScopeFailures', () => {
        it('blocks mixed TAP failures when the in-scope test has no hyphenated name', () => {
            const config = { ...loadFullSuiteValidationConfig('/nonexistent'), enabled: true,
                out_of_scope_failure_policy: 'AUDIT_AND_WARN' as const };
            const result = buildValidationResult(config, 1, false, [
                'not ok 1 Some current regression', '  ---', "  location: 'tests/current.test.js:1:1'", '  ...',
                'not ok 2 - unrelated module', '  ---', "  location: 'tests/module-debt.test.js:4:9'", '  ...'
            ], null, ['tests/current.test.js']);
            assert.equal(result.out_of_scope_failure_detected, true);
            assert.equal(result.status, 'FAILED');
            const ambiguous = buildValidationResult(config, 1, false, [
                'TAP version 13', 'not ok 1 Unknown failure', '  ---', '  ...',
                'not ok 2 - unrelated module', '  ---', "  location: 'tests/module-debt.test.js:4:9'", '  ...'
            ], null, ['tests/current.test.js']);
            assert.equal(ambiguous.out_of_scope_failure_detected, true);
            assert.equal(ambiguous.status, 'FAILED');
        });

        it('requires attribution of every TAP leaf before warning about outside failures', () => {
            const config = { ...loadFullSuiteValidationConfig('/nonexistent'), enabled: true,
                out_of_scope_failure_policy: 'AUDIT_AND_WARN' as const };
            const outside = ['    not ok 1 - outside', '      ---', "      location: 'tests/module-debt.test.js:4:9'", '      ...'];
            const aggregate = ['not ok 2 - suite', '  ---', "  failureType: 'subtestsFailed'", "  location: 'tests/current.test.js:1:1'", '  ...'];
            const build = (lines: string[]) => buildValidationResult(config, 1, false, ['TAP version 13', ...lines],
                null, ['tests/current.test.js']);
            assert.equal(build(['not ok 1 bare failure', ...outside, ...aggregate]).status, 'FAILED');
            assert.equal(build([...outside, ...aggregate]).status, 'WARNED');
            assert.equal(build([...outside, ...aggregate, 'not ok 3 bare failure']).status, 'FAILED');
            assert.equal(build([...outside, ...aggregate, 'not ok - unnumbered failure']).status, 'FAILED');
            assert.equal(build(['not ok 1 - test in tests/module-debt.test.js', ...outside]).status, 'FAILED');
            assert.equal(build([outside[0] + ' in tests/current.test.js:1', ...outside.slice(1)]).status, 'FAILED');
            assert.equal(build(['not ok 1 bare failure', 'An unrelated error at tests/module-debt.test.js:5']).status, 'FAILED');
        });

        it('attributes inline TAP failure locations to the failed leaf', () => {
            const config = { ...loadFullSuiteValidationConfig('/nonexistent'), enabled: true,
                out_of_scope_failure_policy: 'AUDIT_AND_WARN' as const };
            const build = (...lines: string[]) => buildValidationResult(config, 1, false,
                ['TAP version 13', ...lines], null, ['src/app.ts']);
            const outside = 'not ok 1 - unrelated at tests/unrelated.test.js:4';
            const warned = build(outside);
            assert.equal(warned.status, 'WARNED');
            assert.deepEqual(warned.out_of_scope_failure_refs, ['tests/unrelated.test.js']);
            assert.equal(build(outside, '  ---', "  error: 'boom'", '  ...').status, 'WARNED');
            assert.equal(build('not ok 1 - regression at src/app.ts:4', 'not ok 2 - unrelated at tests/unrelated.test.js:4').status,
                'FAILED');
        });

        it('blocks outside TAP tests whose diagnostics reference changed source', () => {
            const config = { ...loadFullSuiteValidationConfig('/nonexistent'), enabled: true,
                out_of_scope_failure_policy: 'AUDIT_AND_WARN' as const };
            const build = (diagnostics: string[], location = true) => buildValidationResult(config, 1, false, [
                'TAP version 13', 'not ok 1 - unrelated module', '  ---',
                ...(location ? ["  location: 'tests/unrelated.test.js:1:1'"] : []), ...diagnostics, '  ...'
            ], null, ['src/app.ts']);
            assert.equal(build(["  error: 'Unrelated assertion'"]).status, 'WARNED');
            for (const diagnostic of [
                "  error: 'TSError: Unable to compile TypeScript: src/app.ts(3,5): error TS2322'",
                "  error: 'Error in src/app.ts:3'"
            ]) assert.equal(build([diagnostic]).status, 'FAILED', diagnostic);
            assert.equal(build(['  stack: |-', '    at Object.run (src/app.ts:3:5)']).status, 'FAILED');
            assert.equal(build(["  error: 'Error in tests/unrelated.test.js:3'"], false).status, 'FAILED');
        });

        it('recognizes ESM file URLs in TAP stack frames as diagnostic paths', context => {
            const config = { ...loadFullSuiteValidationConfig('/nonexistent'), enabled: true,
                out_of_scope_failure_policy: 'AUDIT_AND_WARN' as const };
            const repoRoot = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'esm diagnostic fixture-'));
            context.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
            fs.mkdirSync(path.join(repoRoot, 'tests'));
            fs.writeFileSync(path.join(repoRoot, 'tests/unrelated.test.js'), '// outside test\n');
            const changed = 'src/app file.ts';
            const build = (file: string) => buildValidationResult(config, 1, false, [
                'TAP version 13', 'not ok 1 - unrelated module', '  ---',
                "  location: 'tests/unrelated.test.js:1:1'", '  stack: |-',
                `    at ${pathToFileURL(path.join(repoRoot, file)).href}:3:5`, '  ...'
            ], null, [changed], undefined, repoRoot);
            assert.equal(build(changed).status, 'FAILED');
            const outside = build('src/other.ts');
            assert.equal(outside.status, 'WARNED');
            assert.deepEqual(outside.out_of_scope_failure_refs, ['tests/unrelated.test.js']);
        });

        it('attributes a real native TAP failure to its owning test file', context => {
            const scratchRoot = fs.realpathSync.native(os.tmpdir());
            const repoRoot = fs.mkdtempSync(path.join(scratchRoot, 'garda-tap-scope-'));
            context.after(() => {
                assert.equal(path.dirname(repoRoot), scratchRoot);
                fs.rmSync(repoRoot, { recursive: true, force: true });
            });
            const target = 'tests/module-debt.test.cjs';
            fs.mkdirSync(path.join(repoRoot, 'tests'));
            fs.writeFileSync(path.join(repoRoot, target),
                "require('node:test').test('ModuleBoundaryTest', () => { throw new Error('module debt'); });\n");
            const childEnv = { ...process.env };
            delete childEnv.NODE_TEST_CONTEXT;
            const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', target], {
                cwd: repoRoot, env: childEnv, encoding: 'utf8', windowsHide: true, timeout: 10000
            });
            assert.equal(result.status, 1, result.stderr);
            const output = result.stdout.split(/\r?\n/u);
            assert.equal(detectOutOfScopeFailures(output, ['tests/current.test.cjs'], repoRoot), true);
            assert.equal(detectOutOfScopeFailures(output, [target], repoRoot), false);
        });

        it('attributes Node 22 TAP failures to their location without counting successful tests', () => {
            const output = [
                'ok 1 - current task test',
                "  location: 'tests/current.test.js:1:1'",
                'not ok 2 - unrelated module',
                '  ---',
                "  location: 'tests/module-debt.test.js:4:9'",
                "  error: 'module debt'",
                '  ...'
            ];
            assert.equal(detectOutOfScopeFailures(output, ['tests/current.test.js']), true);
            assert.equal(detectOutOfScopeFailures(output, ['tests/module-debt.test.js']), false);
        });

        it('attributes Maven surefire failures to their test class file and ignores log noise', context => {
            const scratchRoot = fs.realpathSync.native(os.tmpdir());
            const repoRoot = fs.mkdtempSync(path.join(scratchRoot, 'garda-maven-scope-'));
            context.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
            const boundaryTest = 'backend/application/src/test/java/com/onlinesample/architecture/ModuleBoundaryTest.java';
            const taskTest = 'backend/partners-module/src/test/java/com/onlinesample/partners/PartnerTest.java';
            for (const file of [boundaryTest, taskTest]) {
                fs.mkdirSync(path.dirname(path.join(repoRoot, file)), { recursive: true });
                fs.writeFileSync(path.join(repoRoot, file), 'class Test {}\n');
            }
            assert.equal(spawnSync('git', ['init', '-q'], { cwd: repoRoot }).status, 0);
            const output = [
                '[INFO] T E S T S',
                '14:19:54.151 [main] WARN com.onlinesample.common.event.ConsumerInbox -- Consumer inbox processing failed: reason=PROCESSING_FAILED',
                '2026-11-06T14:20:14.207+01:00  WARN 61072 --- [main] c.o.common.event.OutboxPublisher : publication failed: status=FAILED',
                'org.hibernate.tool.schema.spi.CommandAcceptanceException: Error executing DDL',
                '[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.350 s -- in com.onlinesample.partners.PartnerTest',
                '[ERROR] Tests run: 3, Failures: 1, Errors: 0, Skipped: 0, Time elapsed: 5.317 s <<< FAILURE! -- in com.onlinesample.architecture.ModuleBoundaryTest',
                '[ERROR] com.onlinesample.architecture.ModuleBoundaryTest.productionModulesHaveOnlyTheExplicitCurrentDebt -- Time elapsed: 3.034 s <<< FAILURE!',
                '[ERROR] Failed to execute goal org.apache.maven.plugins:maven-surefire-plugin:3.5.2:test (default-test) on project application',
                '[INFO] BUILD FAILURE'
            ];
            const config = { ...loadFullSuiteValidationConfig('/nonexistent'), enabled: true };
            const outside = buildValidationResult(config, 1, false, output, null, [taskTest], undefined, repoRoot);
            assert.equal(outside.out_of_scope_failure_detected, true);
            assert.deepEqual(outside.out_of_scope_failure_refs, [boundaryTest]);
            // The same failure inside the task scope is never attributed outside it.
            assert.equal(detectOutOfScopeFailures(output, [boundaryTest], repoRoot), false);
            // An unresolvable class attributes nothing. Selection narrowing preserves the whole failure independently.
            const unknown = [...output, '[ERROR] com.onlinesample.missing.GoneTest.case -- Time elapsed: 0.1 s <<< ERROR!'];
            const unresolved = buildValidationResult(config, 1, false, unknown, null, [taskTest], undefined, repoRoot);
            assert.equal(unresolved.out_of_scope_failure_detected, false);
            assert.deepEqual(unresolved.out_of_scope_failure_refs, []);
        });

        it('keeps a failing Go task test in scope when its package line names a module path, not a file', context => {
            const repoRoot = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'garda-go-scope-'));
            context.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
            const taskTest = 'orders/total_test.go';
            fs.mkdirSync(path.join(repoRoot, 'orders'));
            fs.writeFileSync(path.join(repoRoot, taskTest), 'package orders\n');
            const output = ['--- FAIL: TestDoubleTask (0.00s)', 'FAIL', 'FAIL\texample.org/orders/orders\t0.460s'];
            assert.equal(detectOutOfScopeFailures(output, [taskTest], repoRoot), false);
            const config = { ...loadFullSuiteValidationConfig('/nonexistent'), enabled: true,
                out_of_scope_failure_policy: 'AUDIT_AND_BLOCK' as const };
            const result = buildValidationResult(config, 1, false, output, null, [taskTest], undefined, repoRoot);
            assert.equal(result.status, 'FAILED');
            assert.equal(result.out_of_scope_audit_verdict, 'NOT_APPLICABLE');
            assert.deepEqual(result.out_of_scope_failure_refs, []);
            // The same reference to an existing, unchanged repository file stays an outside failure.
            fs.mkdirSync(path.join(repoRoot, 'example.org/orders'), { recursive: true });
            fs.writeFileSync(path.join(repoRoot, 'example.org/orders/orders'), 'outside\n');
            assert.equal(detectOutOfScopeFailures(output, [taskTest], repoRoot), true);
            assert.equal(detectOutOfScopeFailures(['FAIL at billing/invoice_test.go:12'], [taskTest], repoRoot), false);
            fs.mkdirSync(path.join(repoRoot, 'billing'));
            fs.writeFileSync(path.join(repoRoot, 'billing/invoice_test.go'), 'package billing\n');
            assert.equal(detectOutOfScopeFailures(['FAIL at billing/invoice_test.go:12'], [taskTest], repoRoot), true);
            assert.equal(detectOutOfScopeFailures(['FAIL at ../outside/invoice_test.go:12'], [taskTest], repoRoot), false);
        });

        it('never warns past a task failure named only by a module path beside an outside failure', context => {
            const repoRoot = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'garda-go-mixed-'));
            context.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
            const taskTest = 'orders/total_test.go';
            fs.mkdirSync(path.join(repoRoot, 'orders'));
            fs.writeFileSync(path.join(repoRoot, taskTest), 'package orders\n');
            fs.mkdirSync(path.join(repoRoot, 'billing'));
            fs.writeFileSync(path.join(repoRoot, 'billing/invoice_test.go'), 'package billing\n');
            const config = { ...loadFullSuiteValidationConfig('/nonexistent'), enabled: true,
                out_of_scope_failure_policy: 'AUDIT_AND_WARN' as const };
            const outside = 'FAIL at billing/invoice_test.go:12';
            const mixed = buildValidationResult(config, 1, false,
                ['--- FAIL: TestDoubleTask (0.00s)', 'FAIL', 'FAIL\texample.com/mod/pkg\t0.01s', outside],
                null, [taskTest], undefined, repoRoot);
            assert.equal(mixed.out_of_scope_failure_detected, true);
            assert.deepEqual(mixed.out_of_scope_failure_refs, ['billing/invoice_test.go']);
            assert.equal(mixed.status, 'FAILED');
            // Paths outside the repository (absolute or `../`, e.g. toolchain stdlib frames) do not hide the outside failure.
            const stdlib = path.join(path.dirname(repoRoot), 'go', 'src', 'testing', 'testing.go');
            const warned = buildValidationResult(config, 1, false,
                [outside, `FAIL at ${stdlib}:1595`, 'FAIL at ../go/src/testing/testing.go:1595'],
                null, [taskTest], undefined, repoRoot);
            assert.equal(warned.status, 'WARNED');
            assert.deepEqual(warned.out_of_scope_failure_refs, ['billing/invoice_test.go']);
        });

        it('attributes a failed Go package of the root module to its package directory', context => {
            const repoRoot = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'garda-go-packages-'));
            context.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
            const taskTest = 'orders/total_test.go';
            fs.writeFileSync(path.join(repoRoot, 'go.mod'), 'module example.org/orders\n\ngo 1.22\n');
            for (const file of [taskTest, 'billing/invoice_test.go']) {
                fs.mkdirSync(path.join(repoRoot, path.dirname(file)), { recursive: true });
                fs.writeFileSync(path.join(repoRoot, file), 'package x\n');
            }
            const config = { ...loadFullSuiteValidationConfig('/nonexistent'), enabled: true,
                out_of_scope_failure_policy: 'AUDIT_AND_WARN' as const };
            const billing = ['--- FAIL: TestInvoice (0.00s)', '    invoice_test.go:10: Total() = 1, want 2',
                'FAIL', 'FAIL\texample.org/orders/billing\t0.355s'];
            const orders = ['--- FAIL: TestDoubleTask (0.00s)', '    total_test.go:13: Double(2) = 2, want 4', 'FAIL',
                'FAIL\texample.org/orders/orders\t0.340s', 'FAIL'];
            const run = (output: string[], changed = [taskTest]) =>
                buildValidationResult(config, 1, false, output, null, changed, undefined, repoRoot);
            // Only another package failed: an outside failure with its package directory as evidence.
            const outside = run(billing);
            assert.equal(outside.status, 'WARNED');
            assert.deepEqual(outside.out_of_scope_failure_refs, ['billing']);
            // The task package failed too: never warned past.
            const mixed = run([...billing, ...orders]);
            assert.equal(mixed.status, 'FAILED');
            assert.equal(mixed.out_of_scope_failure_detected, true);
            assert.deepEqual(mixed.out_of_scope_failure_refs, ['billing']);
            // A changed file below the package directory (test data too) keeps the package failure the task's own.
            assert.equal(run(billing, ['billing/testdata/invoice.json']).status, 'FAILED');
            assert.equal(run(billing, ['billing/testdata/invoice.json']).out_of_scope_failure_detected, false);
            // Build failures and packages of another module stay unresolved, never outside.
            for (const line of ['FAIL\texample.org/orders/billing [build failed]', 'FAIL\texample.org/other/billing\t0.1s']) {
                const unresolved = run(['--- FAIL: TestInvoice (0.00s)', line]);
                assert.equal(unresolved.status, 'FAILED', line);
                assert.equal(unresolved.out_of_scope_failure_detected, false, line);
            }
            fs.rmSync(path.join(repoRoot, 'go.mod'));
            assert.equal(run(billing).status, 'FAILED');
            assert.equal(run(billing).out_of_scope_failure_detected, false);
        });

        it('does not treat log timestamps or dotted identifiers as failure files', () => {
            assert.equal(detectOutOfScopeFailures([
                '14:19:54.151 [main] WARN Consumer inbox processing failed',
                'java.lang.RuntimeException: failed'
            ], ['src/changed.ts']), false);
        });

        it('returns true when failure references unrelated file', () => {
            assert.equal(
                detectOutOfScopeFailures(['error at src/unrelated/bar.ts:5 something'], ['src/gates/foo.ts']),
                true
            );
        });

        it('returns false when failure matches changed file', () => {
            assert.equal(
                detectOutOfScopeFailures(['error at src/gates/foo.ts:10'], ['src/gates/foo.ts']),
                false
            );
        });
    });

    describe('result builders', () => {
        it('omits raw output only for clean PASSED full-suite results', () => {
            assert.equal(shouldOmitSuccessfulFullSuiteOutput({
                status: 'PASSED',
                warnings: []
            }), true);
            assert.equal(shouldOmitSuccessfulFullSuiteOutput({
                status: 'PASSED',
                warnings: ['warning']
            }), false);
            assert.equal(shouldOmitSuccessfulFullSuiteOutput({
                status: 'WARNED',
                warnings: []
            }), false);
        });

        it('buildSkippedResult keeps cycle binding', () => {
            const config = loadFullSuiteValidationConfig('/nonexistent');
            const result = buildSkippedResult(config, {
                task_id: 'T-123',
                preflight_path: 'runtime/reviews/T-123-preflight.json',
                preflight_sha256: 'abc123',
                compile_gate_timestamp: '2026-04-20T12:00:00.000Z'
            });
            assert.equal(result.status, 'SKIPPED');
            assert.equal(result.cycle_binding?.task_id, 'T-123');
        });

        it('detects docs-only scopes where full-suite validation is not required', () => {
            assert.equal(isFullSuiteNotRequiredForDocsOnlyScope({
                scope_category: 'docs-only',
                changed_files: ['docs/runbook.md'],
                triggers: {
                    runtime_code_changed: false,
                    test: false
                },
                required_reviews: {}
            }), true);

            assert.equal(isFullSuiteNotRequiredForDocsOnlyScope({
                scope_category: 'docs-only',
                changed_files: ['tests/README.md'],
                triggers: {
                    test: true
                },
                required_reviews: { test: true }
            }), false);

            assert.equal(isFullSuiteNotRequiredForDocsOnlyScope({
                scope_category: 'docs-only',
                changed_files: ['docs/security.md'],
                triggers: {
                    runtime_code_changed: false,
                    security: true,
                    test: false
                },
                required_reviews: { security: true }
            }), true);
        });

        it('buildDocsOnlyNotRequiredResult records an explicit skip reason', () => {
            const config = { ...loadFullSuiteValidationConfig('/nonexistent'), enabled: true, command: 'npm test' };
            const result = buildDocsOnlyNotRequiredResult(config, {
                task_id: 'T-123',
                preflight_path: 'runtime/reviews/T-123-preflight.json',
                preflight_sha256: 'abc123',
                compile_gate_timestamp: null
            });

            assert.equal(result.status, 'SKIPPED');
            assert.equal(result.enabled, true);
            assert.equal(result.required, false);
            assert.equal(result.skip_reason, 'DOCS_ONLY_SCOPE_NOT_REQUIRED');
            assert.ok(formatFullSuiteValidationResult(result).includes('SkipReason: DOCS_ONLY_SCOPE_NOT_REQUIRED'));
        });

        it('buildValidationResult returns WARNED for AUDIT_AND_WARN out-of-scope failures', () => {
            const config = loadFullSuiteValidationConfig('/nonexistent');
            const result = buildValidationResult(
                { ...config, enabled: true, out_of_scope_failure_policy: 'AUDIT_AND_WARN' },
                1,
                false,
                ['FAIL at src/unrelated.ts:10 something'],
                null,
                ['src/changed.ts'],
                {
                    task_id: 'T-123',
                    preflight_path: 'runtime/reviews/T-123-preflight.json',
                    preflight_sha256: 'abc123',
                    compile_gate_timestamp: null
                }
            );
            assert.equal(result.status, 'WARNED');
            assert.equal(result.out_of_scope_audit_verdict, 'WARNED');
            assert.equal(result.violations.length, 0);
            assert.ok(result.warnings.length > 0);
        });

        it('buildValidationResult records out-of-scope harness timeouts as WARNED', () => {
            const config = loadFullSuiteValidationConfig('/nonexistent');
            const result = buildValidationResult(
                { ...config, enabled: true, out_of_scope_failure_policy: 'AUDIT_AND_BLOCK' },
                1,
                true,
                [
                    'not ok 1 - failed harness test', '  ---',
                    "  location: 'tests/node/cli/commands/gates.test.ts:10:1'", '  ...',
                    'WARNING: task-event append failed: Timed out acquiring file lock: runtime/task-events/.T-001.lock;',
                    'Process timed out after 600000 ms.'
                ],
                null,
                ['src/gates/full-suite-validation.ts'],
                {
                    task_id: 'T-123',
                    preflight_path: 'runtime/reviews/T-123-preflight.json',
                    preflight_sha256: 'abc123',
                    compile_gate_timestamp: null
                }
            );

            assert.equal(result.status, 'WARNED');
            assert.equal(result.out_of_scope_audit_verdict, 'WARNED');
            assert.equal(result.harness_failure_detected, true);
            assert.equal(result.harness_failure_audit_verdict, 'WARNED');
            assert.equal(result.violations.length, 0);
            assert.ok(result.warnings.some((line) => line.includes('out-of-scope test harness or lock surface')));
        });

        it('buildValidationResult keeps in-scope harness timeouts blocking', () => {
            const config = loadFullSuiteValidationConfig('/nonexistent');
            const result = buildValidationResult(
                { ...config, enabled: true, out_of_scope_failure_policy: 'AUDIT_AND_BLOCK' },
                1,
                true,
                [
                    'not ok 1 - failed harness test', '  ---',
                    "  location: 'tests/node/cli/commands/gates.test.ts:10:1'", '  ...',
                    'WARNING: task-event append failed: Timed out acquiring file lock: runtime/task-events/.T-001.lock;',
                    'Process timed out after 600000 ms.'
                ],
                null,
                ['tests/node/cli/commands/gates.test.ts'],
                {
                    task_id: 'T-123',
                    preflight_path: 'runtime/reviews/T-123-preflight.json',
                    preflight_sha256: 'abc123',
                    compile_gate_timestamp: null
                }
            );

            assert.equal(result.status, 'FAILED');
            assert.equal(result.harness_failure_detected, false);
            assert.ok(result.violations.some((line) => line.includes('timed out')));
        });

        it('buildValidationResult records in-scope timeouts as WARNED when timeout blocker is disabled', () => {
            const config = loadFullSuiteValidationConfig('/nonexistent');
            const result = buildValidationResult(
                { ...config, enabled: true, timeout_blocker: false },
                1,
                true,
                [
                    'not ok 1 - failed harness test', '  ---',
                    "  location: 'tests/node/cli/commands/gates.test.ts:10:1'", '  ...',
                    'Process timed out after 600000 ms.'
                ],
                null,
                ['tests/node/cli/commands/gates.test.ts'],
                {
                    task_id: 'T-123',
                    preflight_path: 'runtime/reviews/T-123-preflight.json',
                    preflight_sha256: 'abc123',
                    compile_gate_timestamp: null
                }
            );

            assert.equal(result.status, 'WARNED');
            assert.equal(result.violations.length, 0);
            assert.ok(result.warnings.some((line) => line.includes('timeout_blocker=false')));
        });

        it('formatFullSuiteValidationResult includes cycle binding', () => {
            const config = loadFullSuiteValidationConfig('/nonexistent');
            const result = buildSkippedResult(config, {
                task_id: 'T-123',
                preflight_path: 'runtime/reviews/T-123-preflight.json',
                preflight_sha256: 'abc123',
                compile_gate_timestamp: null
            });
            const text = formatFullSuiteValidationResult(result);
            assert.ok(text.includes('FULL_SUITE_VALIDATION_SKIPPED'));
            assert.ok(text.includes('CycleBinding: task_id=T-123;'));
        });

        it('formatFullSuiteValidationResult labels optimized sharded full-suite commands as mandatory evidence', () => {
            const config = {
                ...loadFullSuiteValidationConfig('/nonexistent'),
                enabled: true,
                command: 'npm run test:sharded'
            };
            const result = buildValidationResult(config, 0, false, ['# pass 1'], null, ['src/changed.ts'], {
                task_id: 'T-123',
                preflight_path: 'runtime/reviews/T-123-preflight.json',
                preflight_sha256: 'abc123',
                compile_gate_timestamp: null
            });
            const text = formatFullSuiteValidationResult(result);

            assert.ok(text.includes('PerformanceMode: mode=optimized_sharded; optimized=true; boundary=mandatory_full_suite_not_smoke_or_fast; optimized_command="npm run test:sharded"'));

            assert.doesNotMatch(text, /fallback_command=/u);
        });

        it('formatFullSuiteValidationResult includes duration history comparison evidence', () => {
            const config = {
                ...loadFullSuiteValidationConfig('/nonexistent'),
                enabled: true,
                command: 'npm run test:sharded'
            };
            const result = buildValidationResult(config, 0, false, ['# pass 1'], null, ['src/changed.ts'], {
                task_id: 'T-123',
                preflight_path: 'runtime/reviews/T-123-preflight.json',
                preflight_sha256: 'abc123',
                compile_gate_timestamp: null
            });
            result.duration_ms = 90_000;
            result.duration_history_comparison = {
                history_path: 'runtime/metrics/full-suite-validation-duration-history.json',
                previous_sample_count: 3,
                previous_average_duration_ms: 100_000,
                previous_best_duration_ms: 80_000,
                previous_latest_duration_ms: 95_000,
                current_duration_ms: 90_000,
                delta_vs_previous_average_ms: -10_000,
                delta_vs_previous_best_ms: 10_000,
                delta_vs_previous_latest_ms: -5_000
            };

            const text = formatFullSuiteValidationResult(result);

            assert.ok(text.includes('DurationHistoryComparison: current_duration_ms=90000; previous_sample_count=3; previous_average_duration_ms=100000; delta_vs_previous_average_ms=-10000;'));
            assert.ok(text.includes('delta_vs_previous_best_ms=10000; previous_latest_duration_ms=95000; delta_vs_previous_latest_ms=-5000;'));
        });

        it('formatFullSuiteValidationResult surfaces top failure diagnostics', () => {
            const config = {
                ...loadFullSuiteValidationConfig('/nonexistent'),
                enabled: true,
                command: 'npm run test:sharded'
            };
            const result = {
                ...buildValidationResult(config, 1, false, ['not ok 1 - failing test'], null, ['src/changed.ts'], {
                    task_id: 'T-123',
                    preflight_path: 'runtime/reviews/T-123-preflight.json',
                    preflight_sha256: 'abc123',
                    compile_gate_timestamp: null
                }),
                failure_evidence: {
                    schema_version: 1 as const,
                    task_id: 'T-123',
                    status: 'FAILED' as const,
                    command: 'npm run test:sharded',
                    exit_code: 1,
                    timed_out: false,
                    output_artifact_path: 'runtime/reviews/T-123-full-suite-output.log',
                    summary_artifact_path: 'runtime/reviews/T-123-full-suite-failure-evidence/summary.json',
                    copied_logs: [],
                    copied_logs_count: 0,
                    max_copied_logs: 6,
                    max_log_chars: 200000,
                    failure_kind: 'assertion' as const,
                    top_failures: [{
                        kind: 'assertion' as const,
                        summary: 'AssertionError [ERR_ASSERTION]: expected true',
                        source: 'copied_log' as const,
                        source_path: '.node-build/test-shard-logs/run-1/shard-01-of-02.log',
                        artifact_path: 'runtime/reviews/T-123-full-suite-failure-evidence/shard-log-01.log',
                        test_name: 'fails usefully',
                        file_path: 'tests/node/failing.test.ts',
                        line: 12
                    }],
                    failure_chunks: [],
                    compact_summary: [],
                    last_output_lines: [],
                    shard_diagnostics: [],
                    timeout_diagnostics: []
                }
            };
            const text = formatFullSuiteValidationResult(result);

            assert.ok(text.includes('FailureEvidence: summary=runtime/reviews/T-123-full-suite-failure-evidence/summary.json; copied_logs=0; kind=assertion; top_failures=1'));
            assert.ok(text.includes('TopFailures:'));
            assert.ok(text.includes('kind=assertion; test=fails usefully; file=tests/node/failing.test.ts:12; artifact=runtime/reviews/T-123-full-suite-failure-evidence/shard-log-01.log; source=.node-build/test-shard-logs/run-1/shard-01-of-02.log; summary=AssertionError [ERR_ASSERTION]: expected true'));
        });

        it('formatFullSuiteValidationResult labels reuse-aware full-suite commands as mandatory evidence', () => {
            const config = {
                ...loadFullSuiteValidationConfig('/nonexistent'),
                enabled: true,
                command: 'npm run build-prep && npm test'
            };
            const result = buildValidationResult(config, 0, false, ['# pass 1'], null, ['src/changed.ts'], {
                task_id: 'T-123',
                preflight_path: 'runtime/reviews/T-123-preflight.json',
                preflight_sha256: 'abc123',
                compile_gate_timestamp: null
            });
            const text = formatFullSuiteValidationResult(result);

            assert.ok(text.includes('PerformanceMode: mode=optimized_reuse_aware; optimized=true; boundary=mandatory_full_suite_not_smoke_or_fast; optimized_command="npm run build-prep && npm test"'));

            assert.doesNotMatch(text, /fallback_command=/u);
        });

        it('formatFullSuiteValidationResult labels sharded reuse-aware full-suite commands as mandatory evidence', () => {
            const config = {
                ...loadFullSuiteValidationConfig('/nonexistent'),
                enabled: true,
                command: 'npm run build-prep && npm run test:sharded'
            };
            const result = buildValidationResult(config, 0, false, ['# pass 1'], null, ['src/changed.ts'], {
                task_id: 'T-123',
                preflight_path: 'runtime/reviews/T-123-preflight.json',
                preflight_sha256: 'abc123',
                compile_gate_timestamp: null
            });
            const text = formatFullSuiteValidationResult(result);

            assert.ok(text.includes('PerformanceMode: mode=optimized_sharded_reuse_aware; optimized=true; boundary=mandatory_full_suite_not_smoke_or_fast; optimized_command="npm run build-prep && npm run test:sharded"'));

            assert.doesNotMatch(text, /fallback_command=/u);
        });

        it('formatFullSuiteValidationResult surfaces slowest known tests from sharded runner output', () => {
            const config = {
                ...loadFullSuiteValidationConfig('/nonexistent'),
                enabled: true,
                command: 'npm run test:sharded',
                green_summary_max_lines: 7
            };
            const result = buildValidationResult(config, 0, false, [
                'NODE_FOUNDATION_TEST_SHARD_PLAN source=duration duration_known=2/2',
                'NODE_FOUNDATION_TEST_SHARD_RUNTIME timeout_ms=600000 heartbeat_ms=60000 concurrency=2 node_test_concurrency=inherit grouped_shards=12 max_grouped_files=32 isolated_files=2 serial_files=6',
                'NODE_FOUNDATION_TEST_SHARD_COMPARISON source=pre_run_telemetry current_threshold_ms=60000 baseline_threshold_ms=60000 current_estimated_wall_ms=541552 baseline_estimated_wall_ms=541552 estimated_wall_delta_ms=0 current_isolated_files=2 baseline_isolated_files=2 current_scheduled_shards=14 baseline_scheduled_shards=14 current_grouped_shards=12 baseline_grouped_shards=12 max_worker_processes=2 baseline_max_worker_processes=2 serial_files=6 telemetry_known=120/376',
                'NODE_FOUNDATION_TEST_SLOWEST tests/node/slow-a.test.ts duration_ms=42000',
                'NODE_FOUNDATION_TEST_SLOWEST tests/node/slow-b.test.ts duration_ms=39000',
                '# tests 20',
                '# pass 20',
                '# fail 0',
                '# duration_ms 120000',
                'NODE_FOUNDATION_TEST_SHARD_RUNTIME timeout_ms=600000 heartbeat_ms=60000 concurrency=1',
                'NODE_FOUNDATION_TEST_SHARD_COMPARISON current_threshold_ms=60000 baseline_threshold_ms=60000 current_estimated_wall_ms=0 baseline_estimated_wall_ms=0 estimated_wall_delta_ms=0 current_isolated_files=0 baseline_isolated_files=0 current_scheduled_shards=9 baseline_scheduled_shards=9 current_grouped_shards=9 baseline_grouped_shards=9 max_worker_processes=2 baseline_max_worker_processes=2 serial_files=0 telemetry_known=0/262',
                'NODE_FOUNDATION_TEST_SHARD_COMPARISON source=post_run_telemetry current_threshold_ms=60000 baseline_threshold_ms=60000 current_estimated_wall_ms=512000 baseline_estimated_wall_ms=512000 estimated_wall_delta_ms=0 current_isolated_files=2 baseline_isolated_files=2 current_scheduled_shards=14 baseline_scheduled_shards=14 current_grouped_shards=12 baseline_grouped_shards=12 max_worker_processes=2 baseline_max_worker_processes=2 serial_files=6 telemetry_known=132/376'
            ], null, ['src/changed.ts'], {
                task_id: 'T-123',
                preflight_path: 'runtime/reviews/T-123-preflight.json',
                preflight_sha256: 'abc123',
                compile_gate_timestamp: null
            });
            const text = formatFullSuiteValidationResult(result);

            assert.ok(text.includes('NODE_FOUNDATION_TEST_SLOWEST tests/node/slow-a.test.ts duration_ms=42000'));
            assert.ok(text.includes('NODE_FOUNDATION_TEST_SLOWEST tests/node/slow-b.test.ts duration_ms=39000'));
            assert.ok(text.includes('NODE_FOUNDATION_TEST_SHARD_RUNTIME timeout_ms=600000 heartbeat_ms=60000 concurrency=2'));
            assert.ok(text.includes('NODE_FOUNDATION_TEST_SHARD_COMPARISON source=post_run_telemetry current_threshold_ms=60000 baseline_threshold_ms=60000'));
            assert.ok(text.includes('estimated_wall_delta_ms=0'));
            assert.ok(text.includes('telemetry_known=132/376'));
            assert.ok(!text.includes('telemetry_known=0/262'));
            assert.ok(!text.includes('telemetry_known=120/376'));
        });

        it('formatFullSuiteValidationResult redacts secrets from configured command output', () => {
            const config = {
                ...loadFullSuiteValidationConfig('/nonexistent'),
                enabled: true,
                command: 'npm test -- ACCESS_TOKEN=full-suite-command-secret'
            };
            const result = buildValidationResult(config, 0, false, ['# pass 1'], null, ['src/changed.ts'], {
                task_id: 'T-123',
                preflight_path: 'runtime/reviews/T-123-preflight.json',
                preflight_sha256: 'abc123',
                compile_gate_timestamp: null
            });
            const text = formatFullSuiteValidationResult(result);

            assert.ok(!text.includes('full-suite-command-secret'));
            assert.ok(text.includes('Command: npm test -- ACCESS_TOKEN=<redacted>'));
        });

        it('buildFullSuiteValidationOutputTelemetry measures savings against compacted visible output', () => {
            const config = loadFullSuiteValidationConfig('/nonexistent');
            const rawOutputLines = [
                'detail line 1 with verbose raw output that should not survive compaction',
                'detail line 2 with verbose raw output that should not survive compaction',
                'detail line 3 with verbose raw output that should not survive compaction',
                'detail line 4 with verbose raw output that should not survive compaction',
                'detail line 5 with verbose raw output that should not survive compaction',
                'detail line 6 with verbose raw output that should not survive compaction',
                'detail line 7 with verbose raw output that should not survive compaction',
                'detail line 8 with verbose raw output that should not survive compaction',
                'detail line 9 with verbose raw output that should not survive compaction',
                'detail line 10 with verbose raw output that should not survive compaction',
                'detail line 11 with verbose raw output that should not survive compaction',
                'detail line 12 with verbose raw output that should not survive compaction',
                '# tests 20',
                '# pass 20',
                '# fail 0',
                '# duration_ms 1234'
            ];
            const result = buildValidationResult(
                { ...config, enabled: true, command: 'npm test' },
                0,
                false,
                rawOutputLines,
                'garda-agent-orchestrator/runtime/reviews/T-123-full-suite-output.log',
                ['src/changed.ts'],
                {
                    task_id: 'T-123',
                    preflight_path: 'runtime/reviews/T-123-preflight.json',
                    preflight_sha256: 'abc123',
                    compile_gate_timestamp: null
                }
            );
            const telemetry = buildFullSuiteValidationOutputTelemetry(
                rawOutputLines,
                result
            );

            assert.ok(telemetry);
            assert.equal((telemetry as Record<string, unknown>).filter_mode, 'full_suite_validation_compaction');
            assert.ok(Number((telemetry as Record<string, unknown>).estimated_saved_chars) > 0);
            assert.ok(Number((telemetry as Record<string, unknown>).estimated_saved_tokens) > 0);

            const formatted = formatFullSuiteValidationResult({
                ...result,
                output_telemetry: telemetry
            });
            assert.match(formatted, /\[full-suite-validation\] suppressed ~\d+ chars/);
            assert.equal(
                Number((telemetry as Record<string, unknown>).filtered_char_count),
                countTextChars(formatted.split('\n'))
            );
        });

        it('buildFullSuiteValidationOutputTelemetry measures savings for failure_chunks output', () => {
            const config = loadFullSuiteValidationConfig('/nonexistent');
            const rawOutputLines = [
                'not ok 1 - full suite telemetry branch failed at src/changed.ts:5',
                ...Array.from(
                    { length: 60 },
                    (_, index) => `verbose failure detail line ${index + 1} that should be compacted away`
                )
            ];
            const result = buildValidationResult(
                { ...config, enabled: true, command: 'npm test', red_failure_chunk_lines: 10 },
                1,
                false,
                rawOutputLines,
                'garda-agent-orchestrator/runtime/reviews/T-123-full-suite-output.log',
                ['src/changed.ts'],
                {
                    task_id: 'T-123',
                    preflight_path: 'runtime/reviews/T-123-preflight.json',
                    preflight_sha256: 'abc123',
                    compile_gate_timestamp: null
                }
            );
            const telemetry = buildFullSuiteValidationOutputTelemetry(rawOutputLines, result);

            assert.equal(result.status, 'FAILED');
            assert.ok(result.failure_chunks.length > 0);
            assert.ok(telemetry);
            assert.equal((telemetry as Record<string, unknown>).parser_strategy, 'failure_chunks');
            assert.ok(Number((telemetry as Record<string, unknown>).estimated_saved_chars) > 0);
            assert.ok(Number((telemetry as Record<string, unknown>).estimated_saved_tokens) > 0);
            const formatted = formatFullSuiteValidationResult({
                ...result,
                output_telemetry: telemetry
            });
            assert.equal(
                Number((telemetry as Record<string, unknown>).filtered_char_count),
                countTextChars(formatted.split('\n'))
            );
        });
    });
});
