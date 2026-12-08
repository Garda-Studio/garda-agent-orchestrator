import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { splitCommandLine } from '../../../../src/core/command-line';
import type { WalkScenario } from './navigator-walk';

export const T016F1_BLOCKING_LAUNCH_FIELD_CASE_ID = 'field-exampleapp-t016f1-blocking-launch';

/**
 * ExampleApp T-016-F1 (GitHub Copilot): the main agent launched the code reviewer blocking, so the reviewer wrote its
 * output before the delegation start recorded after it returned. The output is measured from the attempt's launch
 * preparation: it records on the first attempt, with no relaunch. Negative: the test reviewer's output is older than
 * its launch preparation; that output is still refused and only the test review is relaunched.
 */
export function blockingLaunchFieldScenario(): WalkScenario {
    const planted: Record<string, number> = {};
    return {
        id: T016F1_BLOCKING_LAUNCH_FIELD_CASE_ID,
        disturbanceReason: 'T-016-F1: the code reviewer output predates the delegation start recorded after a blocking launch; the test output predates its launch preparation.',
        edits: [{ path: 'src/app.ts', append: 'export const changed = true;\n' }, { path: 'tests/app.test.ts', append: '// covered\n' }],
        expectedModes: ['code:FULL', 'test:FULL', 'test:FULL'],
        expectedReviews: { code: 1, test: 2 }, enforceReviewExpectations: true,
        configure: () => { for (const lane of Object.keys(planted)) delete planted[lane]; },
        execute: (root, step) => {
            const lane = ['code', 'test'].find(item => step.command?.includes(`--review-type "${item}"`));
            if (!lane || planted[lane] !== undefined || step.gate !== 'complete-reviewer-launch') return Promise.resolve(false);
            const argv = splitCommandLine(String(step.command));
            const launchPath = path.resolve(root, argv[argv.indexOf('--reviewer-launch-artifact-path') + 1]);
            const launch = JSON.parse(fs.readFileSync(launchPath, 'utf8')) as {
                review_output_path: string; launch_prepared_at_utc: string; delegation_started_at_utc: string };
            const preparedMs = Date.parse(launch.launch_prepared_at_utc);
            const startedMs = Date.parse(launch.delegation_started_at_utc);
            assert.ok(startedMs - preparedMs >= 2, 'The delegation start must follow the launch preparation');
            const written = new Date(lane === 'code' ? Math.floor((preparedMs + startedMs) / 2) : preparedMs - 7000);
            fs.utimesSync(launch.review_output_path, written, written);
            planted[lane] = step.index;
            return Promise.resolve(false);
        },
        inspectResult: (_root, result) => {
            assert.equal(result.outcome, 'done', result.detail);
            assert.ok(planted.code !== undefined && planted.test !== undefined, 'Both reviewer outputs were planted');
            const recorded = (lane: string) => result.steps.filter(entry => entry.gate === 'record-review-result'
                && entry.command?.includes(`--review-type "${lane}"`));
            assert.ok(recorded('code').length > 0 && recorded('code').every(entry => entry.exitCode === 0),
                'The blocking-launch code output records on its first attempt');
            assert.equal(result.events.filter(event => event.type === 'REVIEWER_LAUNCH_COMPLETED' && event.details.review_type === 'code').length, 1,
                'No code relaunch');
            assert.ok(result.steps.some(entry => entry.index > planted.test && entry.gate === 'prepare-reviewer-launch'
                && entry.command?.includes('--review-type "test"')), 'The test output older than its preparation routes a fresh test launch');
            assert.equal(result.events.filter(event => event.type === 'REVIEWER_LAUNCH_COMPLETED' && event.details.review_type === 'test').length, 2,
                'Exactly one test relaunch');
            assert.ok(!result.events.some(event => event.type === 'REVIEW_CYCLE_RESTARTED'), 'No restart-review-cycle');
        }
    };
}
