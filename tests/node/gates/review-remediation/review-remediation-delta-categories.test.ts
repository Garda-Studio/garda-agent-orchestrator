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
        'mix.exs', 'Package.swift', 'build.gradle.kts', 'setup.py', 'Cargo.toml', 'karma.conf.js', 'jest.config.js',
        'config/setup.yml', '.github/workflows/setup.yml', 'packages/test-helpers/package.json',
        'apps/shop/config/environments/production.rb', 'src/config/database.ts', 'project/settings/production.py',
        'cypress/package.json', 'tests/package.json', '.github/workflows/test.yml'
    ]) {
        assert.equal(categoryOf(file), 'global', file);
    }
});

test('documentation re-opens every review wherever it lives, including under source roots', () => {
    for (const file of [
        'src/README.md', 'src/docs/guide.md', 'CONTRIBUTING.md', 'docs/setup.md', 'docs/support/faq.md', 'LICENSE',
        'docs/test-setup.md', 'docs/test_helpers.md', 'docs/jest.setup.md', 'docs/tests/guide.md',
        'src/docs/index.html', 'packages/ui/docs/example.ts', 'doc/guide.rb'
    ]) {
        assert.equal(categoryOf(file), 'global', file);
    }
    assert.equal(categoryOf('tests/README.md'), 'leaf_test');
});

test('generated files and build output re-open every review even with source extensions', () => {
    for (const file of [
        'internal/gen/invoice.pb.go', 'service/obj/Debug/App.g.cs', 'orders/invoice_pb2.py', 'web/client_pb.js',
        'src/Orders/Invoice.Designer.cs', 'lib/models.freezed.dart', 'api/zz_generated.deepcopy.go', 'api/schema.gen.ts',
        'target/generated-sources/Invoice.java', 'build/generated/Invoice.kt', '_build/dev/lib/invoice.ex',
        'vendor/acme/Invoice.php', 'node_modules/left-pad/index.js', 'Pods/Orders/Invoice.swift', 'web/app.min.js'
    ]) {
        assert.equal(categoryOf(file), 'generated_churn', file);
    }
    assert.equal(categoryOf('tests/build/invoice_test.go'), 'leaf_test');
    assert.equal(categoryOf('src/generator/invoice.ts'), 'production');
    assert.equal(categoryOf('src/oxygen.ts'), 'production');
});

test('configuration inside test paths configures the test harness', () => {
    for (const file of ['cypress/tsconfig.json', 'src/test/resources/application.yml', 'tests/config/env.ts']) {
        assert.equal(categoryOf(file), 'shared_test_helper_or_harness', file);
    }
});

test('non-configuration files under src, bin and scripts stay production and unknown files elsewhere stay ambiguous', () => {
    for (const file of ['src/reports/ui/lang-packs/en.json', 'src/assets/logo.svg', 'bin/garda']) {
        assert.equal(categoryOf(file), 'production', file);
    }
    for (const file of ['Dockerfile', 'assets/logo.svg']) {
        assert.equal(categoryOf(file), 'ambiguous', file);
    }
    assert.equal(categoryOf('docs/examples/invoice.ts'), 'global');
    assert.equal(categoryOf('tests/fixtures/workspace/package.json'), 'shared_test_helper_or_harness');
});

test('helper-named production folders stay production while test helpers keep re-opening code, refactor and test', () => {
    for (const file of [
        'app/helpers/invoices_helper.rb', 'src/helpers/format.ts', 'lib/support/retry.ex', 'src/setup.ts',
        'app/helpers/special_offers_helper.rb', 'app/helpers/latest_posts_helper.rb', 'app/helpers/inspection_helper.rb',
        'engines/shop/app/helpers/format_helper.rb', 'packages/ui/src/support/format.ts'
    ]) {
        assert.equal(categoryOf(file), 'production', file);
    }
    for (const file of [
        'tests/helpers/render.ts', 'spec/support/money_helpers.rb', 'src/__mocks__/fs.js', 'src/setupTests.ts',
        'fixtures/seed.ts', 'fixtures/invoice.json', 'cypress/support/commands.js', 'features/support/env.rb',
        'jest.setup.js', 'src/jest.setup.ts', 'vitest.setup.ts', 'spec/rails_helper.rb', 'spec/shared_examples/payable.rb',
        'spec/shared_contexts/logged_in.rb', 'orders/helpers/format.py', 'features/step_definitions/invoice_steps.rb',
        'cypress/plugins/index.js'
    ]) {
        assert.equal(categoryOf(file), 'shared_test_helper_or_harness', file);
    }
});

test('shared test helper patterns a project adds itself apply to source files under source roots too', () => {
    const custom = reviewRemediationDeltaInternals.compilePatterns(
        [...DEFAULT_REVIEW_TRIGGER_POLICY.test_refactor_structural_path_regexes, '(^|/)src/qa/'], 'structural test path regexes'
    );
    const categoryWith = (filePath: string): string => reviewRemediationDeltaInternals.categorizeFile({
        filePath,
        operation: 'modified',
        changedLines: 10,
        lineDeltaUnavailableReason: null,
        baselineStatus: 'text',
        currentStatus: 'text',
        testPathRegexes: DEFAULT_REVIEW_TRIGGER_POLICY.test_path_regexes,
        structuralPatterns: custom,
        structuralThreshold: DEFAULT_REVIEW_TRIGGER_POLICY.test_refactor_changed_lines_threshold
    }).category;
    assert.equal(categoryWith('src/qa/driver.ts'), 'shared_test_helper_or_harness');
    assert.equal(categoryWith('src/helpers/format.ts'), 'production');
});
