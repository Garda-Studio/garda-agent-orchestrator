import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { handleGate } from '../../../../src/cli/commands/gate-command';
import { splitCommandLine } from '../../../../src/core/command-line';
import type { WalkScenario, WalkStep } from './navigator-walk';
import { legacyTaskFixture } from './walk-legacy-task-contract';
import { captureWalkOutput } from './walk-output';

export const T0121_EXACT_GREEN_COMMAND_FIELD_CASE_ID = 'field-onlinesample-t0121-exact-green-command';

const SOURCE = 'tests/shipping.test.cjs';
// Like `mvn -pl shipping-module -Dtest=StubShippingProviderProfileTest test`: the RED names the test class only.
const RED_COMMAND = 'node --test --test-reporter=tap ' + SOURCE;
// Like the task's full-suite command `mvn -pl shipping-module -am -Dtest=... test`: another invocation of the same tests.
const TASK_COMMAND = 'node --test --test-reporter=tap --test-concurrency=1 ' + SOURCE;
const CASE = { source: SOURCE, case_id: 'stub provider is excluded outside dev', selector: SOURCE };
const TEST_BYTES = [
    'const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs");',
    'test("stub provider is excluded outside dev", () => assert.match(fs.readFileSync("src/app.ts", "utf8"), /improved/));', ''
].join('\n');
const PLACEHOLDER = /<task-test-command>/u;
const caseLine = (pattern: RegExp) => (_root: string, _source: string, _selector: string, output: string) =>
    output.split('\n').map(line => line.trim()).find(line => pattern.test(line));

/** Run the agent's copy of the printed RED gate command, with the narrower RED invocation the field agent chose. */
async function runRed(step: WalkStep): Promise<boolean> {
    const argv = splitCommandLine(step.command);
    argv[argv.indexOf('--command') + 1] = RED_COMMAND;
    for (let i = argv.length - 2; i >= 0; i--) if (argv[i] === '--selected-case') argv.splice(i, 2);
    argv.splice(argv.indexOf('--repo-root'), 0, '--selected-case', JSON.stringify(CASE));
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
 * OnlineSample T-012-1 (`Test-first: expected-red`, seq 19 RED, seq 35-52 GREEN attempts): the RED ran
 * `mvn ... -Dtest=StubShippingProviderProfileTest test`, while every GREEN request printed `--command "<task-test-command>"`.
 * GREEN is accepted only from the RED's own command identity with its selected case, so the agent's guesses (the task's
 * `-am` full-suite command, extra classes, #method selectors, no --selected-case) passed but never counted, and it looped.
 * The modeled agent runs exactly what next-step prints and fills a placeholder with its task command, as in the field.
 * With the exact recorded command printed the task reaches DONE; with the placeholder it cannot proceed.
 */
export function exactGreenCommandFieldScenario(): WalkScenario {
    const greenRoutes: Array<{ gate: string; commands: string[]; reason: string }> = [];
    let testWritten = false, redRecorded = false, implemented = false;
    return {
        id: T0121_EXACT_GREEN_COMMAND_FIELD_CASE_ID,
        disturbanceReason: 'T-012-1: GREEN of a retained RED must be offered as the RED\'s exact command with its selected cases.',
        counterState: 'task-local-expected-red',
        taskNotes: 'Test-first: expected-red.',
        fixture: { ...legacyTaskFixture(TASK_COMMAND, [SOURCE]), caseCommand: TASK_COMMAND, cases: [CASE],
            failedCaseQuote: caseLine(/^not ok \d+ - stub provider is excluded outside dev$/u),
            passedCaseQuote: caseLine(/^ok \d+ - stub provider is excluded outside dev$/u) },
        selectionTargets: [SOURCE],
        edits: [{ path: SOURCE, append: TEST_BYTES }],
        expectedGates: ['test-first-expected-failure'],
        expectedReviews: { code: 1, test: 1 }, expectedModes: ['code:FULL', 'test:FULL'], enforceReviewExpectations: true,
        configure: () => { greenRoutes.length = 0; testWritten = false; redRecorded = false; implemented = false; },
        inspectNavigation: result => {
            if (/GREEN/u.test(String(result.title))) greenRoutes.push({ gate: String(result.next_gate), reason: String(result.reason),
                commands: result.commands.map(entry => entry.command) });
        },
        execute: async (_root, step) => {
            if (step.gate !== 'test-first-expected-failure' || !step.command?.includes('--expect-failure') || redRecorded) return false;
            redRecorded = true;
            return runRed(step);
        },
        act: async (root, gate) => {
            if (!['implementation', 'materialize-planned-scope'].includes(String(gate)) || implemented) return false;
            if (!redRecorded) {
                // The expected-red guidance: write only the failing test first.
                if (testWritten) return false;
                fs.mkdirSync(path.join(root, 'tests'), { recursive: true });
                fs.appendFileSync(path.join(root, SOURCE), TEST_BYTES);
                testWritten = true;
                return true;
            }
            fs.appendFileSync(path.join(root, 'src/app.ts'), 'export const improved = true;\n');
            implemented = true;
            return true;
        },
        inspectResult: (_root, result) => {
            assert.equal(result.outcome, 'done', result.detail);
            assert.ok(redRecorded && implemented, 'RED was recorded before the fix');
            assert.ok(greenRoutes.length > 0, 'next-step asked for GREEN of the retained RED');
            for (const route of greenRoutes) {
                assert.match(route.reason, /Run exactly this command/u);
                assert.equal(route.commands.length, 1);
                const argv = splitCommandLine(route.commands[0]);
                assert.doesNotMatch(route.commands[0], PLACEHOLDER);
                assert.ok(!argv.includes('--expect-failure'), 'GREEN is not another RED');
                assert.equal(argv[argv.indexOf('--command') + 1], RED_COMMAND);
                assert.equal(argv[argv.indexOf('--command-source') + 1], 'targeted-test');
                assert.deepEqual(argv.flatMap((arg, index) => arg === '--selected-case' ? [JSON.parse(argv[index + 1])] : []), [CASE]);
            }
            const green = result.steps.map(step => splitCommandLine(step.command ?? ''))
                .filter(argv => argv.includes('run-intermediate-command') && !argv.includes('--expect-failure'));
            assert.ok(green.some(argv => argv[argv.indexOf('--command') + 1] === RED_COMMAND), 'The agent ran exactly the printed GREEN');
            assert.ok(!result.steps.some(step => step.gate === 'test-first-expected-red-stale'), 'No stale-RED operator stop');
        }
    };
}
