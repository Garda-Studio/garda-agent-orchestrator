import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { handleGate } from '../../../../src/cli/commands/gate-command';
import { splitCommandLine } from '../../../../src/core/command-line';
import type { WalkScenario, WalkStep } from './navigator-walk';
import { executeLegacyRed, legacyTaskFixture } from './walk-legacy-task-contract';
import { captureWalkOutput } from './walk-output';

export const T032_EXPECTED_RED_FIRST_FIELD_CASE_ID = 'field-onlinesample-t032-expected-red-test-first';
export const T032_EXPECTED_RED_PLANNED_FIELD_CASE_ID = 'field-onlinesample-t032-expected-red-planned-scope';

const TASK = 'T-WALK';
const COMMAND = 'node --test --test-reporter=tap tests/status.test.cjs';
const CASE = { source: 'tests/status.test.cjs', case_id: 'status implementation', selector: 'tests/status.test.cjs' };
const PLANNED = [CASE.source, 'src/app.ts'];
const TEST_BYTES = [
    'const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs");',
    'test("status implementation", () => assert.match(fs.readFileSync("src/app.ts", "utf8"), /improved/));', ''
].join('\n');
const GUIDANCE = /write only the failing test first, with no implementation/u;
const caseLine = (pattern: RegExp) => (_root: string, _source: string, _selector: string, output: string) =>
    output.split('\n').map(line => line.trim()).find(line => pattern.test(line));

/** Run the agent's adjusted copy of the printed gate command through the real gate. */
async function runGate(step: WalkStep, argv: string[]): Promise<boolean> {
    const output: string[] = [], previousExitCode = process.exitCode;
    try {
        process.exitCode = 0;
        await captureWalkOutput(output, () => handleGate(argv.slice(argv.indexOf('gate') + 1)));
        step.exitCode = Number(process.exitCode ?? 0);
        step.output = output.join('\n');
        step.command = argv.map(arg => JSON.stringify(arg)).join(' ');
    } finally { process.exitCode = previousExitCode; }
    return true;
}

/**
 * OnlineSample T-032 (GitHub Copilot): at the clean BASELINE_ONLY preflight the pre-implementation route said only
 * "implement the planned files", so the agent wrote the test and the fix together and could no longer record RED.
 * The modeled agent does what the route says: given the expected-red guidance it writes only the failing test,
 * otherwise it writes the test and the fix together as in the field. With planned files (entered with
 * --planned-changed-file) a refreshed preflight would include the planned product file, so the route gives the
 * test-only classify-change command. Either way RED is recorded, the fix follows and the task reaches DONE without
 * the stale-RED operator stop.
 */
export function expectedRedTestFirstFieldScenario(planned = false): WalkScenario {
    const guidance: Array<{ gate: string; title: string; reason: string; commands: string[] }> = [];
    let entered = false, testWritten = false, testOnlyClassified = false, implemented = false;
    const redRecorded = (steps: readonly WalkStep[]) => steps.some(step => step.gate === 'test-first-expected-failure');
    const writeTest = (root: string) => { fs.appendFileSync(path.join(root, CASE.source), TEST_BYTES); testWritten = true; };
    const writeFix = (root: string) => { fs.appendFileSync(path.join(root, 'src/app.ts'), 'export const improved = true;\n'); implemented = true; };
    return {
        id: planned ? T032_EXPECTED_RED_PLANNED_FIELD_CASE_ID : T032_EXPECTED_RED_FIRST_FIELD_CASE_ID,
        disturbanceReason: planned
            ? 'T-032: an expected-red task entered with planned test and product files must classify only its failing test first.'
            : 'T-032: at the clean pre-implementation baseline an expected-red task must be told to write only the failing test first.',
        counterState: 'task-local-expected-red',
        taskNotes: 'Test-first: expected-red.',
        // The modeled reviewer quotes the retained TAP line of the case for RED and for GREEN.
        fixture: { ...legacyTaskFixture(COMMAND, [CASE.source]), caseCommand: COMMAND, cases: [CASE],
            failedCaseQuote: caseLine(/^not ok \d+ - status implementation$/u), passedCaseQuote: caseLine(/^ok \d+ - status implementation$/u) },
        selectionTargets: [CASE.source],
        // The agent writes these bytes itself, following the route; they declare the task-owned test for the walk.
        edits: [{ path: CASE.source, append: TEST_BYTES }],
        expectedGates: ['test-first-expected-failure'],
        expectedReviews: { code: 1, test: 1 }, expectedModes: ['code:FULL', 'test:FULL'], enforceReviewExpectations: true,
        configure: () => { guidance.length = 0; entered = false; testWritten = false; testOnlyClassified = false; implemented = false; },
        inspectNavigation: (result, steps) => {
            if (['implementation', 'materialize-planned-scope'].includes(String(result.next_gate)) && !redRecorded(steps))
                guidance.push({ gate: String(result.next_gate), title: String(result.title), reason: String(result.reason),
                    commands: result.commands.map(entry => entry.command) });
        },
        execute: async (root, step) => {
            if (!step.command) return false;
            const argv = splitCommandLine(step.command);
            if (planned && !entered && step.gate === 'enter-task-mode') {
                entered = true;
                return runGate(step, [...argv, ...PLANNED.flatMap(file => ['--planned-changed-file', file])]);
            }
            if (argv.includes('<task-test-source>') && !testWritten) {
                // The route asks for the failing test alone and its test-only classification.
                writeTest(root);
                testOnlyClassified = true;
                return runGate(step, argv.map(arg => arg === '<task-test-source>' ? CASE.source : arg));
            }
            return executeLegacyRed(step, [CASE]);
        },
        act: async (root, gate, steps, run) => {
            if (gate === 'test-first-expected-failure') {
                await run(['run-intermediate-command', '--task-id', TASK, '--command-source', 'targeted-test',
                    '--command', COMMAND, '--expect-failure', '--selected-case', JSON.stringify(CASE),
                    '--preflight-path', 'garda-agent-orchestrator/runtime/reviews/' + TASK + '-preflight.json', '--repo-root', '.']);
                return true;
            }
            if (!['implementation', 'materialize-planned-scope'].includes(String(gate)) || implemented) return false;
            if (redRecorded(steps)) { writeFix(root); return true; }
            if (testWritten) return false;
            // Without the expected-red guidance the agent writes the test and the fix together, as in the field.
            writeTest(root);
            if (!GUIDANCE.test(guidance.at(-1)?.reason ?? '')) writeFix(root);
            return true;
        },
        inspectResult: (_root, result) => {
            assert.equal(result.outcome, 'done', result.detail);
            const first = guidance[0];
            assert.ok(first, 'The clean baseline routed the expected-red task to implementation first');
            assert.equal(first.title, 'Write the failing test first for this expected-red task.');
            assert.match(first.reason, /write only the failing test first, with no implementation.*--expect-failure.*only then implement the fix/u);
            assert.doesNotMatch(first.reason, /Implement or create the planned files first/u);
            if (planned) {
                assert.equal(first.gate, 'materialize-planned-scope');
                assert.ok(first.commands.some(command => command.includes('gate classify-change') && command.includes('--changed-files "<task-test-source>"')),
                    'The planned route offers the test-only classification');
                assert.ok(testOnlyClassified, 'The agent classified only its failing test');
            } else {
                assert.equal(first.gate, 'implementation');
                assert.deepEqual(first.commands, []);
            }
            assert.ok(implemented, 'The fix was written after RED');
            assert.ok(result.steps.some(step => step.gate === 'test-first-expected-failure'), 'RED was recorded through the test-first route');
            assert.ok(!result.steps.some(step => step.gate === 'test-first-expected-red-stale'), 'No stale-RED operator stop');
        }
    };
}
