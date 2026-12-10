import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { handleGate } from '../../../../src/cli/commands/gate-command';
import { splitCommandLine } from '../../../../src/core/command-line';
import type { WalkScenario, WalkStep } from './navigator-walk';
import { legacyTaskFixture } from './walk-legacy-task-contract';
import { captureWalkOutput } from './walk-output';

export const T0121_SCOPE_EXTENSION_BASELINE_FIELD_CASE_ID = 'field-onlinesample-t0121-scope-extension-baseline';
export const T0121_BUILD_FAILURE_RED_FIELD_CASE_ID = 'field-onlinesample-t0121-build-failure-red';

const TASK = 'T-WALK';
const PREFLIGHT = 'garda-agent-orchestrator/runtime/reviews/' + TASK + '-preflight.json';
const STUB = 'tests/shipping-stub.test.cjs';
const CARRIER = 'tests/shipping-carrier.test.cjs';
// Like ModuleBoundaryTest and its known-module-violations.json under src/test/: an unrelated test and its baseline data.
const BOUNDARY_TEST = 'tests/boundary.test.cjs';
const BASELINE = 'tests/boundary/known-violations.json';
const STUB_CASE = { source: STUB, case_id: 'stub provider is excluded outside dev', selector: STUB };
const CARRIER_CASE = { source: CARRIER, case_id: 'carrier adapter is excluded outside dev', selector: CARRIER };
const testBytes = (name: string, marker: string) => [
    'const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs");',
    `test("${name}", () => assert.match(fs.readFileSync("src/app.ts", "utf8"), /${marker}/));`, ''
].join('\n');
const caseLine = (pattern: RegExp) => (_root: string, _source: string, _selector: string, output: string) =>
    output.split('\n').map(line => line.trim()).find(line => pattern.test(line));
const quotes = {
    failedCaseQuote: caseLine(/^not ok \d+ - (?:stub provider|carrier adapter) is excluded outside dev$/u),
    passedCaseQuote: caseLine(/^ok \d+ - (?:stub provider|carrier adapter) is excluded outside dev$/u)
};
const intermediate = (command: string, cases: readonly object[]) => ['run-intermediate-command', '--task-id', TASK,
    '--command-source', 'targeted-test', '--command', command, ...cases.flatMap(item => ['--selected-case', JSON.stringify(item)]),
    '--preflight-path', PREFLIGHT, '--repo-root', '.'];

/** Run an agent-chosen gate command through the real gate. */
async function runGate(argv: string[]): Promise<{ exitCode: number; output: string }> {
    const output: string[] = [], previousExitCode = process.exitCode;
    try {
        process.exitCode = 0;
        await captureWalkOutput(output, () => handleGate(argv));
        return { exitCode: Number(process.exitCode ?? 0), output: output.join('\n') };
    } finally { process.exitCode = previousExitCode; }
}

/** The agent's copy of the printed generic RED command, with its own command and selected case. */
async function runRed(step: WalkStep, command: string, cases: readonly object[]): Promise<{ exitCode: number; output: string }> {
    const argv = [...intermediate(command, cases).slice(0, -2), '--expect-failure', '--repo-root', '.'];
    const run = await runGate(argv);
    (step.preparation ??= []).push({ command: argv.join(' '), output: run.output });
    step.exitCode = run.exitCode; step.output = run.output;
    step.command = ['gate', ...argv].map(arg => JSON.stringify(arg)).join(' ');
    return run;
}

const isRedRequest = (step: WalkStep) => step.gate === 'test-first-expected-failure' && !!step.command?.includes('--expect-failure');

/**
 * OnlineSample T-012-1 (`Test-first: expected-red`, seq 19-91). RED and GREEN of the stub-provider class passed, then, with
 * the operator's approval, the scope grew: a second test class (CarrierAdapterProfileTest) with its own fresh RED and fix,
 * and the baseline data file of an unrelated test (ModuleBoundaryTest's known-module-violations.json under src/test/).
 * restart-review-cycle refused with "Retained expected-RED is unavailable for the current selected sources", because every
 * changed test-pattern file needed its own RED, and the refreshed preflight then turned the recorded GREEN into a foreign
 * cycle binding. Here the agent also restores the unchanged RED test from a stash (same bytes, new file identity).
 * TDD is RED, fix, GREEN of the same command: the restart succeeds, the old RED/GREEN keep, the new class gets its own
 * RED/GREEN and the task reaches DONE.
 */
export function scopeExtensionBaselineFieldScenario(): WalkScenario {
    const RED_STUB = 'node --test --test-reporter=tap ' + STUB;
    const RED_CARRIER = 'node --test --test-reporter=tap ' + CARRIER;
    const TASK_COMMAND = 'node --test --test-reporter=tap --test-concurrency=1 ' + STUB;
    const greenRoutes: string[][] = [];
    let stubWritten = false, stubRed = false, stubFixed = false, extended = false, carrierRed = false, carrierFixed = false;
    let restartAfterExtension: WalkStep | undefined;
    return {
        id: T0121_SCOPE_EXTENSION_BASELINE_FIELD_CASE_ID,
        disturbanceReason: 'T-012-1: an operator-approved scope extension adds a second RED class and changes an unrelated test baseline.',
        counterState: 'task-local-expected-red',
        taskNotes: 'Test-first: expected-red.',
        fixture: { ...legacyTaskFixture(TASK_COMMAND, [STUB]), caseCommand: TASK_COMMAND, cases: [STUB_CASE], ...quotes,
            selectionReason: `T-WALK verifies the stub and carrier exclusion in src/app.ts; ${BOUNDARY_TEST} validates the changed ${BASELINE}`,
            files: { ...legacyTaskFixture().files, [BASELINE]: '[]\n',
                [BOUNDARY_TEST]: 'const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs");\n'
                    + `test("module boundaries", () => assert.ok(Array.isArray(JSON.parse(fs.readFileSync("${BASELINE}", "utf8")))));\n` } },
        // After the extension the agent declares the wider task tests, the unrelated baseline included.
        get selectionTargets() { return extended ? [STUB, CARRIER, BOUNDARY_TEST, BASELINE] : [STUB]; },
        get testSelectionCommand() { return extended ? `${TASK_COMMAND} ${CARRIER} ${BOUNDARY_TEST}` : TASK_COMMAND; },
        edits: [{ path: STUB, append: testBytes(STUB_CASE.case_id, 'stubExcluded') }],
        expectedGates: ['test-first-expected-failure', 'restart-review-cycle'],
        expectedReviews: { code: 2, test: 2 }, expectedModes: ['code:FULL', 'test:FULL', 'code:FULL', 'test:FULL'],
        approveReviewRestart: true,
        configure: () => {
            greenRoutes.length = 0; restartAfterExtension = undefined;
            stubWritten = stubRed = stubFixed = extended = carrierRed = carrierFixed = false;
        },
        inspectNavigation: result => {
            if (/GREEN/u.test(String(result.title))) greenRoutes.push(result.commands.map(entry => entry.command));
        },
        prepare: async (root, steps, run) => {
            const last = steps.at(-1);
            if (!extended && stubFixed && steps.filter(step => step.gate === 'record-review-result' && step.exitCode === 0).length >= 2) {
                // The operator approved the wider scope: a second class, the unrelated baseline, and a stash/pop of the RED test.
                const stub = path.join(root, STUB), bytes = fs.readFileSync(stub);
                fs.rmSync(stub); fs.writeFileSync(stub, bytes);
                fs.writeFileSync(path.join(root, BASELINE), '[\n  "shipping -> orders"\n]\n');
                fs.writeFileSync(path.join(root, CARRIER), testBytes(CARRIER_CASE.case_id, 'carrierExcluded'));
                extended = true;
                return;
            }
            if (extended && !carrierRed && last?.gate === 'restart-review-cycle' && last.exitCode === 0) {
                restartAfterExtension = last;
                // The new class fails before its fix: a fresh RED of its own command.
                await run([...intermediate(RED_CARRIER, [CARRIER_CASE]).slice(0, -2), '--expect-failure', '--repo-root', '.']);
                carrierRed = true;
            }
        },
        execute: async (_root, step) => {
            if (!isRedRequest(step)) return false;
            // The agent's RED for the class it is writing: the stub class first, the carrier class after the extension.
            if (!stubRed) { stubRed = true; await runRed(step, RED_STUB, [STUB_CASE]); return true; }
            if (extended && !carrierRed) { carrierRed = true; await runRed(step, RED_CARRIER, [CARRIER_CASE]); return true; }
            return false;
        },
        act: async (root, gate) => {
            // The carrier fix follows its RED at once, whatever step next-step shows.
            if (carrierRed && !carrierFixed) {
                fs.appendFileSync(path.join(root, 'src/app.ts'), 'export const carrierExcluded = true;\n');
                carrierFixed = true;
                return true;
            }
            if (!['implementation', 'materialize-planned-scope'].includes(String(gate))) return false;
            if (!stubWritten) {
                fs.mkdirSync(path.join(root, 'tests'), { recursive: true });
                fs.appendFileSync(path.join(root, STUB), testBytes(STUB_CASE.case_id, 'stubExcluded'));
                stubWritten = true;
                return true;
            }
            if (stubRed && !stubFixed) {
                fs.appendFileSync(path.join(root, 'src/app.ts'), 'export const stubExcluded = true;\n');
                stubFixed = true;
                return true;
            }
            return false;
        },
        inspectResult: (_root, result) => {
            assert.equal(result.outcome, 'done', result.detail);
            assert.ok(extended && carrierRed && carrierFixed, 'The scope extension, its fresh RED and its fix all happened');
            assert.ok(restartAfterExtension, 'restart-review-cycle succeeded after the scope extension');
            const reds = result.events.filter(event => event.type === 'TEST_FIRST_EXPECTED_FAILURE_RECORDED');
            assert.deepEqual(reds.map(event => event.details.command), [RED_STUB, RED_CARRIER], 'One RED per class, no repeated RED request');
            assert.ok(greenRoutes.length >= 2, 'next-step printed GREEN for each class');
            for (const commands of greenRoutes) {
                assert.equal(commands.length, 1);
                const argv = splitCommandLine(commands[0]);
                assert.ok(!argv.includes('--expect-failure'));
                assert.ok([RED_STUB, RED_CARRIER].includes(argv[argv.indexOf('--command') + 1]), 'GREEN repeats the exact RED command');
            }
            assert.ok(!result.steps.some(step => step.gate === 'test-first-expected-red-stale'), 'No stale-RED operator stop');
            assert.ok(!result.steps.some(step => /Retained expected-RED|foreign task\/cycle binding/u.test(step.reason + step.output)),
                'Neither the restart nor the GREEN is refused');
        }
    };
}

const MAVEN_WRAPPER = [
    'const { spawnSync } = require("node:child_process");',
    'const args = process.argv.slice(2);',
    '// Like `mvn -pl shipping-module -Dtest=... test` without -am: the sibling module is not built, so compilation fails.',
    'if (!args.includes("-am")) {',
    '    for (const line of ["[INFO] Scanning for projects...", "[INFO] Building shipping-module 1.0.0",',
    '        "[ERROR] COMPILATION ERROR : ", "[ERROR] /shipping-module/src/main/java/StubShippingProvider.java:[12,8] cannot find symbol",',
    '        "[INFO] BUILD FAILURE"]) console.log(line);',
    '    process.exit(1);',
    '}',
    'const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap", ...args.filter(arg => arg.endsWith(".test.cjs"))],',
    '    { encoding: "utf8" });',
    'process.stdout.write(run.stdout); process.stderr.write(run.stderr);',
    'process.exit(run.status ?? 1);', ''
].join('\n');

/**
 * OnlineSample T-012-1 (seq 19): the RED command built one Maven submodule without -am, so it stopped at a compilation
 * error before any test ran, and that nonzero exit was accepted as RED. A RED must show a failed test: the build failure
 * is refused with the actionable message, the agent adds -am as told, the real RED follows, then the fix and GREEN of that
 * same command, and the task reaches DONE.
 */
export function buildFailureRedFieldScenario(): WalkScenario {
    const BUILD_ONLY = 'node scripts/mvnw.cjs -pl shipping-module -Dtest=StubShippingProviderProfileTest test ' + STUB;
    const WITH_DEPENDENCIES = 'node scripts/mvnw.cjs -pl shipping-module -am -Dtest=StubShippingProviderProfileTest test ' + STUB;
    let testWritten = false, redTried = false, implemented = false;
    let refusal: { exitCode: number; output: string } | undefined;
    return {
        id: T0121_BUILD_FAILURE_RED_FIELD_CASE_ID,
        disturbanceReason: 'T-012-1: a RED run that stopped at a compilation error is no RED; the refusal tells the agent how to run the tests.',
        counterState: 'task-local-expected-red',
        taskNotes: 'Test-first: expected-red.',
        fixture: { ...legacyTaskFixture(WITH_DEPENDENCIES, [STUB]), caseCommand: WITH_DEPENDENCIES, cases: [STUB_CASE], ...quotes,
            files: { ...legacyTaskFixture().files, 'scripts/mvnw.cjs': MAVEN_WRAPPER } },
        selectionTargets: [STUB],
        edits: [{ path: STUB, append: testBytes(STUB_CASE.case_id, 'stubExcluded') }],
        expectedGates: ['test-first-expected-failure'],
        expectedReviews: { code: 1, test: 1 }, expectedModes: ['code:FULL', 'test:FULL'], enforceReviewExpectations: true,
        configure: () => { testWritten = redTried = implemented = false; refusal = undefined; },
        execute: async (_root, step) => {
            if (!isRedRequest(step) || redTried) return false;
            redTried = true;
            refusal = await runRed(step, BUILD_ONLY, [STUB_CASE]);
            // The agent reads the refusal, adds -am as it says and runs the RED again.
            if (refusal.exitCode !== 0 && /add -am/u.test(refusal.output)) await runRed(step, WITH_DEPENDENCIES, [STUB_CASE]);
            return true;
        },
        act: async (root, gate) => {
            if (!['implementation', 'materialize-planned-scope'].includes(String(gate)) || implemented) return false;
            if (!testWritten) {
                fs.mkdirSync(path.join(root, 'tests'), { recursive: true });
                fs.appendFileSync(path.join(root, STUB), testBytes(STUB_CASE.case_id, 'stubExcluded'));
                testWritten = true;
                return true;
            }
            if (!redTried) return false;
            fs.appendFileSync(path.join(root, 'src/app.ts'), 'export const stubExcluded = true;\n');
            implemented = true;
            return true;
        },
        inspectResult: (_root, result) => {
            assert.ok(refusal, 'The agent ran the build-only RED');
            assert.notEqual(refusal.exitCode, 0, 'A compilation failure is no RED: ' + refusal.output);
            assert.match(refusal.output, /the tests did not run to a failed test.*add -am/su);
            assert.equal(result.outcome, 'done', result.detail);
            const reds = result.events.filter(event => event.type === 'TEST_FIRST_EXPECTED_FAILURE_RECORDED'
                && event.details.recorded_status === 'PENDING_REVIEW');
            assert.deepEqual(reds.map(event => event.details.command), [WITH_DEPENDENCIES], 'Only the run whose test failed is RED');
            assert.ok(implemented, 'The fix followed the real RED');
            assert.ok(!result.steps.some(step => step.gate === 'test-first-expected-red-stale'), 'No stale-RED operator stop');
        }
    };
}
