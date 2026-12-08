import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { splitCommandLine } from '../../../../src/core/command-line';
import type { WalkScenario } from './navigator-walk';
import { runOperatorApprovedCommand } from './walk-operator-approval';

export const T030F1_OUTPUT_RESTORE_FIELD_CASE_ID = 'field-exampleapp-t030f1-output-restore';

/**
 * ExampleApp T-030-F1 (GitHub Copilot): the main agent recorded the completed code reviewer's report from another file
 * whose bytes gained a trailing CRLF in transport. The completed launch still authenticates the reviewer's own bytes,
 * so they are recorded; no correction package and no second full reviewer.
 */
export function outputRestoreFieldScenario(): WalkScenario {
    let submitted = -1;
    return {
        id: T030F1_OUTPUT_RESTORE_FIELD_CASE_ID,
        disturbanceReason: 'T-030-F1: the code report is recorded from another path whose bytes gained a trailing CRLF in transport.',
        edits: [{ path: 'src/app.ts', append: 'export const changed = true;\n' }, { path: 'tests/app.test.ts', append: '// covered\n' }],
        expectedModes: ['code:FULL', 'test:FULL'],
        expectedReviews: { code: 1, test: 1 }, enforceReviewExpectations: true,
        configure: () => { submitted = -1; },
        execute: async (root, step) => {
            if (submitted >= 0 || step.gate !== 'record-review-result' || !step.command?.includes('--review-type "code"')) return false;
            const argv = splitCommandLine(step.command);
            const bound = argv[argv.indexOf('--review-output-path') + 1];
            const copy = path.join(root, '.git', 'stand-transport-review-output.md');
            fs.writeFileSync(copy, fs.readFileSync(bound, 'utf8').trimEnd() + '\r\n\r\n');
            assert.notDeepEqual(fs.readFileSync(copy), fs.readFileSync(bound), 'The planted copy must differ from the bound output');
            await runOperatorApprovedCommand(step, [[/--review-output-path\s+(?:"[^"]*"|\S+)/u, '--review-output-path ' + JSON.stringify(copy)]]);
            submitted = step.index;
            return true;
        },
        inspectResult: (_root, result) => {
            assert.equal(result.outcome, 'done', result.detail);
            const step = result.steps.find(entry => entry.index === submitted);
            assert.equal(step?.exitCode, 0, 'The transport-changed copy records the authenticated report: ' + (step?.output ?? ''));
            assert.ok(!result.events.some(event => event.type.startsWith('REVIEW_OUTPUT_CORRECTION')), 'No correction package');
            assert.equal(result.events.filter(event => event.type === 'REVIEWER_LAUNCH_COMPLETED' && event.details.review_type === 'code').length, 1,
                'No second full code reviewer');
        }
    };
}
