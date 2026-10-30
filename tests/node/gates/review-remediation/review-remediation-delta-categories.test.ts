import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewRemediationDeltaInternals } from '../../../../src/gates/review-remediation/review-remediation-delta';
import { DEFAULT_REVIEW_TRIGGER_POLICY } from '../../../../src/policy/review-trigger-policy';

const structuralPatterns = reviewRemediationDeltaInternals.compilePatterns(
    DEFAULT_REVIEW_TRIGGER_POLICY.test_refactor_structural_path_regexes, 'structural test path regexes'
);

function categoryOf(filePath: string): string {
    return reviewRemediationDeltaInternals.categorizeFile({
        filePath,
        operation: 'modified',
        changedLines: 10,
        lineDeltaUnavailableReason: null,
        baselineStatus: 'text',
        currentStatus: 'text',
        testPathRegexes: DEFAULT_REVIEW_TRIGGER_POLICY.test_path_regexes,
        structuralPatterns,
        structuralThreshold: DEFAULT_REVIEW_TRIGGER_POLICY.test_refactor_changed_lines_threshold
    }).category;
}

test('source files outside src, bin and scripts are production code on every stack', () => {
    for (const file of [
        'app/models/invoice.rb', 'lib/orders/invoice.ex', 'internal/invoice/invoice.go', 'cmd/orders/main.go',
        'orders/invoice.py', 'Sources/Orders/Invoice.swift', 'crates/orders/src/invoice.rs',
        'migrations/0001_init.sql', 'db/migrate/20240101000000_create_invoices.rb', 'web/index.html',
        'src/infrastructure/invoice-repository.ts'
    ]) {
        assert.equal(categoryOf(file), 'production', file);
    }
});

test('configuration and dependency manifests re-open every review even under source roots or with source extensions', () => {
    for (const file of [
        'src/Orders/appsettings.json', 'src/Orders/Orders.csproj', 'src/Orders/web.config',
        'src/main/resources/application.yml', 'src/main/resources/application.conf', 'config/config.exs',
        'config/orders.php', 'orders/settings.py', 'vite.config.ts', '.eslintrc.js', '.env.production',
        'mix.exs', 'Package.swift', 'build.gradle.kts', 'setup.py', 'Cargo.toml'
    ]) {
        assert.equal(categoryOf(file), 'global', file);
    }
});

test('non-configuration files under src, bin and scripts stay production and unknown files elsewhere stay ambiguous', () => {
    for (const file of ['src/reports/ui/lang-packs/en.json', 'src/assets/logo.svg', 'bin/garda']) {
        assert.equal(categoryOf(file), 'production', file);
    }
    for (const file of ['Dockerfile', 'assets/logo.svg', 'CONTRIBUTING.md']) {
        assert.equal(categoryOf(file), 'ambiguous', file);
    }
    assert.equal(categoryOf('docs/examples/invoice.ts'), 'global');
    assert.equal(categoryOf('tests/fixtures/workspace/package.json'), 'shared_test_helper_or_harness');
});

test('helper-named production folders stay production while test helpers keep re-opening code, refactor and test', () => {
    for (const file of ['app/helpers/invoices_helper.rb', 'src/helpers/format.ts', 'lib/support/retry.ex', 'src/setup.ts']) {
        assert.equal(categoryOf(file), 'production', file);
    }
    for (const file of [
        'tests/helpers/render.ts', 'spec/support/money_helpers.rb', 'src/__mocks__/fs.js', 'src/setupTests.ts',
        'fixtures/seed.ts', 'fixtures/invoice.json'
    ]) {
        assert.equal(categoryOf(file), 'shared_test_helper_or_harness', file);
    }
});
