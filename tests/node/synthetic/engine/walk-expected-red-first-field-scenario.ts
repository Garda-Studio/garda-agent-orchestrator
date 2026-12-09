import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { WalkScenario } from './navigator-walk';
import { executeLegacyRed, legacyTaskFixture } from './walk-legacy-task-contract';

export const T032_EXPECTED_RED_FIRST_FIELD_CASE_ID = 'field-onlinesample-t032-expected-red-test-first';

const TASK = 'T-WALK';
const COMMAND = 'node --test --test-reporter=tap tests/status.test.cjs';
const CASE = { source: 'tests/status.test.cjs', case_id: 'status implementation', selector: 'tests/status.test.cjs' };
const caseLine = (pattern: RegExp) => (_root: string, _source: string, _selector: string, output: string) =>
    output.split('\n').map(line => line.trim()).find(line => pattern.test(line));

/**
 * OnlineSample T-032 (GitHub Copilot): at the clean BASELINE_ONLY preflight the pre-implementation route said only
 * "implement the planned files", so the agent wrote the test and the fix together and could no longer record RED.
 * The route now tells an expected-red task to write only the failing test first; the agent follows it, next-step
 * binds a test-only preflight and offers the --expect-failure command, RED is recorded, the fix follows and the
 * task reaches DONE without the stale-RED operator stop.
 */
export function expectedRedTestFirstFieldScenario(): WalkScenario {
    const guidance: Array<{ title: string; reason: string }> = [];
    let implemented = false;
    return {
        id: T032_EXPECTED_RED_FIRST_FIELD_CASE_ID,
        disturbanceReason: 'T-032: at the clean pre-implementation baseline an expected-red task must be told to write only the failing test first.',
        counterState: 'task-local-expected-red',
        taskNotes: 'Test-first: expected-red.',
        // The modeled reviewer quotes the retained TAP line of the case for RED and for GREEN.
        fixture: { ...legacyTaskFixture(COMMAND, [CASE.source]), caseCommand: COMMAND, cases: [CASE],
            failedCaseQuote: caseLine(/^not ok \d+ - status implementation$/u), passedCaseQuote: caseLine(/^ok \d+ - status implementation$/u) },
        selectionTargets: [CASE.source],
        // The agent writes only the failing test, as the pre-implementation route asks.
        edits: [{ path: CASE.source, append: [
            'const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs");',
            'test("status implementation", () => assert.match(fs.readFileSync("src/app.ts", "utf8"), /improved/));', ''
        ].join('\n') }],
        expectedGates: ['test-first-expected-failure'],
        expectedReviews: { code: 1, test: 1 }, expectedModes: ['code:FULL', 'test:FULL'], enforceReviewExpectations: true,
        configure: () => { guidance.length = 0; implemented = false; },
        inspectNavigation: (result, steps) => {
            if (result.next_gate === 'implementation' && !steps.some(step => step.gate === 'test-first-expected-failure'))
                guidance.push({ title: String(result.title), reason: String(result.reason) });
        },
        execute: async (_root, step) => executeLegacyRed(step, [CASE]),
        act: async (root, gate, steps, run) => {
            if (gate === 'test-first-expected-failure') {
                await run(['run-intermediate-command', '--task-id', TASK, '--command-source', 'targeted-test',
                    '--command', COMMAND, '--expect-failure', '--selected-case', JSON.stringify(CASE),
                    '--preflight-path', 'garda-agent-orchestrator/runtime/reviews/' + TASK + '-preflight.json', '--repo-root', '.']);
                return true;
            }
            if (!implemented && gate === 'implementation' && steps.some(step => step.gate === 'test-first-expected-failure')) {
                fs.appendFileSync(path.join(root, 'src/app.ts'), 'export const improved = true;\n');
                implemented = true;
                return true;
            }
            return false;
        },
        inspectResult: (_root, result) => {
            assert.equal(result.outcome, 'done', result.detail);
            assert.ok(guidance.length > 0, 'The clean baseline routed the expected-red task to implementation first');
            assert.equal(guidance[0].title, 'Write the failing test first for this expected-red task.');
            assert.match(guidance[0].reason, /write only the failing test first, with no implementation.*--expect-failure.*only then implement the fix/u);
            assert.doesNotMatch(guidance[0].reason, /Implement or create the planned files first/u);
            assert.ok(implemented, 'The fix was written after RED');
            assert.ok(result.steps.some(step => step.gate === 'test-first-expected-failure'), 'RED was recorded through the test-first route');
            assert.ok(!result.steps.some(step => step.gate === 'test-first-expected-red-stale'), 'No stale-RED operator stop');
        }
    };
}
