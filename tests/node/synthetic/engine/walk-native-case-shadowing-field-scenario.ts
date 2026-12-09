import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { readValidationEventSnapshot } from '../../../../src/gates/project-validation/attempt-evidence';
import { readExpectedRedReviewObligations } from '../../../../src/gates/test-first/expected-red-evidence';
import { inspectQualityValidationPhases } from '../../../../src/gates/quality-checklist/quality-checklist-validation-phases';
import type { WalkScenario } from './navigator-walk';
import { executeLegacyRed, legacyTaskFixture } from './walk-legacy-task-contract';

export const T033_NATIVE_CASE_SHADOWING_FIELD_CASE_ID = 'field-onlinesample-t033-native-case-shadowing';

const TASK = 'T-WALK';
const SOURCE = 'tests/status.test.cjs';
// Like `mvn -Dtest=BotPropertiesValidationTests`, the glob names the class without making its source a file operand.
const CLASS_SELECTOR = 'tests/status*.test.cjs';
const CLASS_COMMAND = 'node --test --test-reporter=tap ' + CLASS_SELECTOR;
const METHOD_COMMAND = 'node --test --test-reporter=tap --test-timeout=60000 ' + CLASS_SELECTOR;
const TWO_CLASS_COMMAND = 'node --test --test-reporter=tap --test-concurrency=1 ' + CLASS_SELECTOR;
const CLASS_CASE = { source: SOURCE, case_id: 'StatusSuite', selector: CLASS_SELECTOR };
const METHODS = ['rejectsHttpOnNonLoopbackHost', 'rejectsRelativeUrl', 'rejectsBlankUrl', 'acceptsLoopbackHttp'];
const METHOD_CASES = METHODS.map(case_id => ({ source: SOURCE, case_id, selector: CLASS_SELECTOR }));
const TEST_BYTES = [
    'const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs");',
    'test("StatusSuite", async t => {',
    ...METHODS.map(method => `    await t.test("${method}", () => assert.ok(true));`),
    '    assert.match(fs.readFileSync("src/app.ts", "utf8"), /improved/);',
    '});', ''
].join('\n');
const MATRIX = [{ boundary_id: 'TB-T033-BASE-URL', boundary: 'Configured base URL to the outbound status client',
    authority_source: 'The task test and configuration source', mutable_inputs: ['base URL'], integrity_evidence: ['source sha256'],
    canonical_reconstruction: 'Rebuild the validated base URL from the current configuration.',
    toctou_replay: 'Reject a replaced or unvalidated base URL.',
    negative_paths: METHODS.map(method => ({ kind: 'other', scenario: method,
        expected_behavior: 'Validate the base URL at startup.', evidence_files: [SOURCE + '#' + method] })) }];
const caseLine = (pattern: RegExp) => (_root: string, _source: string, _selector: string, output: string) =>
    output.split('\n').map(line => line.trim()).find(line => pattern.test(line));
const PREFLIGHT = 'garda-agent-orchestrator/runtime/reviews/' + TASK + '-preflight.json';
const intermediate = (command: string, cases: readonly object[]) => ['run-intermediate-command', '--task-id', TASK,
    '--command-source', 'targeted-test', '--command', command, ...cases.flatMap(item => ['--selected-case', JSON.stringify(item)]),
    '--preflight-path', PREFLIGHT, '--repo-root', '.'];
/** OnlineSample T-033 seq 65-79, then 81-87, in the agent's order; every run passes after the fix. */
const BATCHES = [
    [intermediate(CLASS_COMMAND, METHOD_CASES), intermediate(CLASS_COMMAND, [CLASS_CASE]), intermediate(CLASS_COMMAND, METHOD_CASES),
        intermediate(TWO_CLASS_COMMAND, [CLASS_CASE]), intermediate(CLASS_COMMAND, [])],
    [intermediate(METHOD_COMMAND, METHOD_CASES), intermediate(CLASS_COMMAND, [CLASS_CASE]), intermediate(TWO_CLASS_COMMAND, [CLASS_CASE])]
];
const POST_PREFLIGHT_GATES = ['compile-gate', 'run-intermediate-command', 'project-validation-evidence', 'quality-checklist', 'full-suite-validation'];

/**
 * OnlineSample T-033 (`Test-first: expected-red`): one class-level command ran the RED/GREEN class case and, in other
 * runs, the four checklist method cases of the same file. A later passing run of that command which did not bind a case
 * (no --selected-case, or only the other cases) hid that case's own GREEN: the class GREEN got the stale-RED route and the
 * checklist phases were rejected as "source/start binding is missing or foreign". Such a run neither proves nor refutes
 * the case, so each case keeps its own latest passing run and the task reaches DONE.
 */
export function nativeCaseShadowingFieldScenario(): WalkScenario {
    let testWritten = false, implemented = false, ready = false, batches = 0;
    const oracle: string[] = [];
    const inspectEvidence = (root: string, label: string) => {
        const snapshot = readValidationEventSnapshot(root, TASK);
        try {
            const obligations = readExpectedRedReviewObligations({ repoRoot: root, taskId: TASK,
                preflightPath: snapshot.preflight_path, preflightSha256: snapshot.preflight_sha256 });
            if (obligations.filter(item => item.target_id === CLASS_CASE.case_id).length !== 2)
                oracle.push(`${label}: expected one RED and one GREEN for the class case`);
        } catch (error) { oracle.push(`${label}: expected-RED/GREEN rejected: ${String(error)}`); }
        const phases = inspectQualityValidationPhases({ repoRoot: root, taskId: TASK, preflightSha256: snapshot.preflight_sha256,
            preflight: JSON.parse(fs.readFileSync(path.resolve(root, snapshot.preflight_path), 'utf8')), matrixRequired: true, matrix: MATRIX });
        if (phases?.phases.execution !== 'OBSERVED' || phases.phases.obligations.length !== METHODS.length)
            oracle.push(`${label}: checklist phases ${phases?.phases.execution}: ${JSON.stringify(phases?.phases.execution_diagnostics)}`);
    };
    return {
        id: T033_NATIVE_CASE_SHADOWING_FIELD_CASE_ID,
        disturbanceReason: 'T-033: a passing run of the class command that did not bind a case must not hide that case\'s own GREEN.',
        counterState: 'task-local-expected-red',
        taskNotes: 'Test-first: expected-red.',
        fixture: { ...legacyTaskFixture(CLASS_COMMAND, [SOURCE]), caseCommand: CLASS_COMMAND, cases: [CLASS_CASE, ...METHOD_CASES],
            trustBoundaryMatrix: MATRIX,
            failedCaseQuote: caseLine(/^not ok \d+ - StatusSuite$/u), passedCaseQuote: caseLine(/^ok \d+ - StatusSuite$/u) },
        selectionTargets: [SOURCE],
        edits: [{ path: SOURCE, append: TEST_BYTES }],
        expectedGates: ['test-first-expected-failure'],
        expectedReviews: { code: 1, test: 1 }, expectedModes: ['code:FULL', 'test:FULL'], enforceReviewExpectations: true,
        configure: () => { testWritten = false; implemented = false; ready = false; batches = 0; oracle.length = 0; },
        inspectNavigation: result => {
            if (implemented && POST_PREFLIGHT_GATES.includes(String(result.next_gate))) ready = true;
        },
        prepare: async (root, _steps, run) => {
            if (!ready || batches >= BATCHES.length) return;
            for (const argv of BATCHES[batches]) await run(argv);
            batches += 1;
            inspectEvidence(root, 'after batch ' + batches);
        },
        execute: async (_root, step) => executeLegacyRed(step, [CLASS_CASE]),
        act: async (root, gate, steps, run) => {
            if (gate === 'test-first-expected-failure') {
                await run([...intermediate(CLASS_COMMAND, [CLASS_CASE]), '--expect-failure']);
                return true;
            }
            if (!['implementation', 'materialize-planned-scope'].includes(String(gate)) || implemented) return false;
            if (steps.some(step => step.gate === 'test-first-expected-failure')) {
                fs.appendFileSync(path.join(root, 'src/app.ts'), 'export const improved = true;\n');
                implemented = true;
                return true;
            }
            if (testWritten) return false;
            fs.mkdirSync(path.join(root, 'tests'), { recursive: true });
            fs.appendFileSync(path.join(root, SOURCE), TEST_BYTES);
            testWritten = true;
            return true;
        },
        inspectResult: (_root, result) => {
            assert.equal(result.outcome, 'done', result.detail);
            assert.equal(batches, BATCHES.length, 'Both field run batches were executed');
            assert.deepEqual(oracle, []);
            assert.ok(result.steps.some(step => step.gate === 'test-first-expected-failure'), 'RED was recorded');
            assert.ok(!result.steps.some(step => step.gate === 'test-first-expected-red-stale'), 'No stale-RED operator stop');
            assert.ok(!result.steps.some(step => /missing or foreign|not captured before execution/u.test(step.reason)),
                'No checklist or GREEN rejection for a run that did not bind the case');
        }
    };
}
