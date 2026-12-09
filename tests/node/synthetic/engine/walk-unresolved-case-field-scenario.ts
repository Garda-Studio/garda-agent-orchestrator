import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { splitCommandLine } from '../../../../src/core/command-line';
import type { WalkScenario } from './navigator-walk';

export const T032_UNRESOLVED_CASE_FIELD_CASE_ID = 'field-onlinesample-t032-unresolved-case';

const GATE_MESSAGE = 'selected case remains UNRESOLVED; source coverage is not result closure.';

/**
 * OnlineSample T-032 (GitHub Copilot): the test reviewer left its selected native cases UNRESOLVED (it cited the test
 * source, not the retained result). Self-check and record-review-result accepted that report, required-reviews-check
 * refused it, and next-step looped on rebuilding the upstream code context. The record refuses the report for its own
 * content with the gate's message, before any gate sees it; only the test reviewer corrects it, other lanes are untouched.
 */
export function unresolvedCaseFieldScenario(): WalkScenario {
    const { scenario } = plantUnresolvedCases();
    return scenario;
}

/**
 * Honest negative control: the same UNRESOLVED case together with the reviewer's own blocking finding. The review
 * already fails by its findings, so it is recorded as FAIL and goes to remediation as before, with no correction.
 */
export function unresolvedCaseWithBlockingFindingScenario(): WalkScenario {
    const { scenario, plantedAt } = plantUnresolvedCases();
    return { ...scenario, id: T032_UNRESOLVED_CASE_FIELD_CASE_ID + '-with-blocking-finding',
        disturbanceReason: 'OnlineSample T-032 control: the failing test reviewer leaves each selected native case UNRESOLVED.',
        failures: { test: 1 }, findingSeverity: 'high', fix: [{ path: 'tests/app.test.ts', append: '// covers the reported case\n' }],
        expectedFailingGates: [], enforceReviewExpectations: false,
        inspectResult: (_root, result) => {
            assert.equal(result.outcome, 'done', result.detail);
            const planted = plantedAt();
            assert.ok(planted !== undefined, 'The failing test reviewer output carried selected native cases');
            const recorded = result.steps.find(entry => entry.index > planted && entry.gate === 'record-review-result'
                && entry.command?.includes('--review-type "test"'));
            assert.ok(recorded && recorded.exitCode === 0 && !recorded.output.includes(GATE_MESSAGE),
                'The honest negative report records as FAIL.\n' + (recorded?.output ?? ''));
            assert.ok(!result.events.some(event => event.type === 'REVIEW_OUTPUT_CORRECTION_REQUIRED'), 'No report correction');
            assert.ok(result.events.filter(event => event.type === 'REVIEW_RECORDED' && event.details.review_type === 'test').length >= 2,
                'The failed test review goes to remediation and a fresh test review follows');
        } };
}

function plantUnresolvedCases(): { scenario: WalkScenario; plantedAt: () => number | undefined } {
    let planted: number | undefined, cases = 0;
    const scenario: WalkScenario = {
        id: T032_UNRESOLVED_CASE_FIELD_CASE_ID,
        disturbanceReason: 'OnlineSample T-032: the test reviewer leaves each selected native case UNRESOLVED.',
        // The trust-boundary change binds the fixture's selected native case to the terminal test review.
        edits: [{ path: 'src/auth/session.ts', append: 'export const session = "s";\n' }, { path: 'tests/app.test.ts', append: '// covered\n' }],
        // The refused report is corrected by its own reviewer through the authenticated correction route.
        expectedModes: ['code:FULL', 'security:FULL', 'test:FULL'],
        expectedReviews: { code: 1, security: 1, test: 1 }, enforceReviewExpectations: true,
        expectedFailingGates: ['record-review-result'],
        configure: () => { planted = undefined; cases = 0; },
        execute: (root, step) => {
            if (planted !== undefined || step.gate !== 'complete-reviewer-launch' || !step.command?.includes('--review-type "test"'))
                return Promise.resolve(false);
            const argv = splitCommandLine(String(step.command));
            const launchPath = path.resolve(root, argv[argv.indexOf('--reviewer-launch-artifact-path') + 1]);
            const output = (JSON.parse(fs.readFileSync(launchPath, 'utf8')) as { review_output_path: string }).review_output_path;
            const report = JSON.parse(fs.readFileSync(output, 'utf8')) as {
                coverage_ledger: { entries: Array<{ case_resolution?: { outcome: string } }> } };
            for (const entry of report.coverage_ledger.entries) {
                if (!entry.case_resolution) continue;
                entry.case_resolution.outcome = 'UNRESOLVED';
                cases += 1;
            }
            // The reviewer wrote this report; keep its write time so only the content differs.
            const written = fs.statSync(output).mtime;
            fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
            fs.utimesSync(output, written, written);
            if (cases > 0) planted = step.index;
            return Promise.resolve(false);
        },
        inspectResult: (_root, result) => {
            assert.equal(result.outcome, 'done', result.detail);
            assert.ok(planted !== undefined && cases > 0, 'The test reviewer output carried selected native cases');
            const refused = result.steps.find(entry => entry.index > planted! && entry.gate === 'record-review-result'
                && entry.command?.includes('--review-type "test"'));
            assert.ok(refused && refused.exitCode !== 0 && refused.output.includes(GATE_MESSAGE),
                'The record refuses the UNRESOLVED terminal case with the gate message.\n' + (refused?.output ?? ''));
            assert.ok(!result.events.some(event => event.type === 'REVIEW_GATE_FAILED'), 'required-reviews-check never sees the report');
            for (const lane of ['code', 'security']) {
                assert.ok(!result.steps.some(entry => entry.index > planted! && entry.gate === 'build-review-context'
                    && entry.command?.includes(`--review-type "${lane}"`)), `The ${lane} context is never rebuilt`);
                assert.equal(result.events.filter(event => event.type === 'REVIEWER_LAUNCH_COMPLETED' && event.details.review_type === lane).length, 1,
                    `No ${lane} relaunch`);
            }
            assert.ok(result.events.some(event => event.type === 'REVIEW_OUTPUT_CORRECTION_ACCEPTED' && event.details.review_type === 'test'),
                'The test reviewer corrects its own report');
            assert.ok(result.events.some(event => event.type === 'REVIEW_GATE_PASSED'), 'The corrected report passes required-reviews-check');
        }
    };
    return { scenario, plantedAt: () => planted };
}
