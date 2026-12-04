import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { compareWalk, createWalkTemplate, walkTask, type WalkEdit, type WalkResult, type WalkScenario, type WalkStep } from './engine/navigator-walk';
import { removeWalkDirectory } from './engine/walk-checkpoint';
import type { WalkFixtureDescriptor } from './engine/walk-fixture';

// The stand's navigator walk with the real compilers and test runners instead of the toolchain simulator.
// A missing toolchain is SKIPPED locally; GARDA_REAL_TOOLCHAINS_REQUIRED=1 (CI) makes it a failure.
const ROOT = path.resolve('tests/fixtures/stacks/real');
const REQUIRED = process.env.GARDA_REAL_TOOLCHAINS_REQUIRED === '1';
const ONLY = (process.env.GARDA_REAL_TOOLCHAINS_ONLY ?? '').split(',').map(id => id.trim()).filter(Boolean);
const IGNORED = '\ntarget/\nbin/\nobj/\nbuild/\n.gradle/\n__pycache__/\n.pytest_cache/\nnode_modules/\nvendor/\nTestResults/\n.phpunit.cache/\n.phpunit.result.cache\nCargo.lock\n';
const TOOL_TIMEOUT_MS = 15 * 60 * 1000;

interface RealStack {
    id: string; title: string;
    /** Version probes; a probe that cannot start means the toolchain is missing. */
    tools: string[][];
    /** Project dependency installation in each disposable repository, before the walk. */
    prepare?: string[][];
    compile: string; task: string; full: string;
    source: string; test: string; case: string; selector: string;
    /** Literal output fragments that quote the selected case result. */
    passed: string; failed: string;
}

const STACKS: RealStack[] = fs.readdirSync(ROOT, { withFileTypes: true }).filter(entry => entry.isDirectory())
    .map(entry => JSON.parse(fs.readFileSync(path.join(ROOT, entry.name, 'fixture.json'), 'utf8')) as RealStack)
    .filter(stack => !ONLY.length || ONLY.includes(stack.id));

function filesBelow(root: string): Record<string, string> {
    const files: Record<string, string> = {};
    const visit = (directory: string) => {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            const file = path.join(directory, entry.name);
            if (entry.isDirectory()) visit(file);
            else files[path.relative(root, file).replace(/\\/gu, '/')] = fs.readFileSync(file, 'utf8');
        }
    };
    visit(root);
    return files;
}

/** Windows toolchains ship .cmd/.bat launchers (mvn, npm, gradle, rspec, phpunit), so the probe resolves through the shell. */
function runTool(argv: string[], cwd: string) {
    const options = { cwd, encoding: 'utf8' as const, windowsHide: true, timeout: TOOL_TIMEOUT_MS };
    // Fixture argv values are plain words, so the joined Windows command line needs no quoting.
    return process.platform === 'win32' ? spawnSync(argv.join(' '), { ...options, shell: true })
        : spawnSync(argv[0], argv.slice(1), options);
}

function probe(argv: string[]): string | null {
    const result = runTool(argv, ROOT);
    if (result.error || result.status !== 0) return null;
    return (result.stdout + result.stderr).split(/\r?\n/u).find(line => line.trim())?.trim() ?? argv[0];
}

function quote(fragment: string) {
    return (_root: string, _source: string, _selector: string, output: string) =>
        output.split(/\r?\n/u).find(line => line.includes(fragment));
}

function realFixture(stack: RealStack): WalkFixtureDescriptor {
    const files = filesBelow(path.join(ROOT, stack.id, 'project'));
    files['.gitignore'] = (files['.gitignore'] ?? '') + IGNORED;
    const evidence = stack.test + '#' + stack.case;
    return {
        id: 'real-' + stack.id, files, compileCommand: stack.compile, projectTestCommand: stack.full, taskTestCommand: stack.task,
        taskTestInvocations: [{ command: stack.task, targets: [stack.test] }],
        primarySource: stack.source, primaryTest: stack.test, taskTitle: stack.title + ' order total doubles the value',
        caseCommand: stack.task, cases: [{ source: stack.test, case_id: stack.case, selector: stack.selector }],
        caseReasoning: 'The real ' + stack.title + ' test runner output names the selected case result.',
        trustBoundaryMatrix: [{ boundary_id: 'TB-REAL-001', boundary: 'Order value to the doubled total',
            authority_source: stack.source, mutable_inputs: ['order value'], integrity_evidence: ['source sha256'],
            canonical_reconstruction: 'Recompute the total from the task source.', toctou_replay: 'Reject a replaced order value.',
            negative_paths: [{ kind: 'replaced', scenario: stack.case, expected_behavior: 'Return twice the order value.',
                evidence_files: [evidence] }] }],
        passedCaseQuote: quote(stack.passed), failedCaseQuote: quote(stack.failed)
    };
}

function taskEdit(stack: RealStack, file: string): WalkEdit {
    return { path: file, append: '', replace: { before: fs.readFileSync(path.join(ROOT, stack.id, 'project', file), 'utf8'),
        after: fs.readFileSync(path.join(ROOT, stack.id, 'task', file), 'utf8') } };
}

function applyEdit(root: string, edit: WalkEdit): void {
    const file = path.join(root, edit.path);
    const content = fs.readFileSync(file, 'utf8');
    if (!edit.replace || !content.includes(edit.replace.before)) throw new Error('Missing task edit input: ' + edit.path);
    fs.writeFileSync(file, content.replace(edit.replace.before, edit.replace.after), 'utf8');
}

/**
 * GREEN: the task test and its implementation arrive together; every gate passes.
 * RED: only the task test arrives, so the real runner fails the selected case; the agent repairs the source after
 * the failed task test validation and the walk must still finish (no environment block, no dead end).
 */
function realScenario(stack: RealStack, red: boolean): WalkScenario {
    const fix = taskEdit(stack, stack.source), addTest = taskEdit(stack, stack.test);
    let repaired = false;
    const failedValidation = (steps: readonly WalkStep[]) => steps.some(step => step.gate === 'full-suite-validation' && step.exitCode);
    return {
        id: 'real-' + stack.id + (red ? '-red' : '-green'), fixture: realFixture(stack),
        taskNotes: 'Acceptance: the order total returns twice the order value.',
        edits: red ? [addTest] : [fix, addTest], profile: 'balanced',
        selectionTargets: [stack.test], testSelectionCommand: stack.task, fullSuitePlacement: 'after_compile_before_reviews',
        expectedGates: ['task-test-selection', 'full-suite-validation'],
        expectedReviews: { code: 1, test: 1 }, expectedModes: ['code:FULL', 'test:FULL'],
        ...(red ? { expectedFailingGates: ['full-suite-validation'] } : {}),
        setup: root => {
            for (const argv of stack.prepare ?? []) {
                const result = runTool(argv, root);
                if (result.error || result.status !== 0) throw new Error('Project preparation failed: ' + argv.join(' ')
                    + '\n' + String(result.error ?? '') + result.stdout + result.stderr);
            }
        },
        act: async (root, gate, steps) => {
            if (!red || repaired || gate !== 'implementation' || !failedValidation(steps)) return false;
            applyEdit(root, fix); repaired = true; return true;
        },
        execute: async (root, step) => {
            if (!red || repaired || step.gate !== 'implementation') return false;
            applyEdit(root, fix); repaired = true;
            step.exitCode = 0; step.output = 'Agent repaired the task implementation after the failed task test validation.';
            return true;
        }
    };
}

function excerpt(output: string, lines = 6): string {
    return output.split(/\r?\n/u).map(line => line.trimEnd()).filter(Boolean).slice(-lines).join('\n      ');
}

function gateSummary(result: WalkResult): string {
    return result.steps.filter(step => ['compile-gate', 'full-suite-validation', 'task-test-selection'].includes(String(step.gate)))
        .map(step => '    ' + step.gate + ' exit=' + step.exitCode + '\n      ' + excerpt(step.output)).join('\n');
}

// A required run must walk every requested stack: an empty or partial selection never passes with zero walks.
if (REQUIRED) test('real toolchain: stack selection', () =>
    assert.equal(STACKS.length, ONLY.length || 9, 'real toolchain stacks: ' + STACKS.map(stack => stack.id).join(', ')));

const report: string[] = [];
test.after(() => { if (report.length) console.log('\nREAL TOOLCHAIN SUMMARY\n' + report.join('\n')); });

for (const stack of STACKS) {
    test('real toolchain: ' + stack.title, async t => {
        const versions = stack.tools.map(argv => ({ argv, version: probe(argv) }));
        const missing = versions.filter(item => item.version === null).map(item => item.argv[0]);
        if (missing.length) {
            report.push(stack.id + ': ' + (REQUIRED ? 'FAIL' : 'SKIPPED') + ' (missing ' + missing.join(', ') + ')');
            if (REQUIRED) assert.fail(stack.title + ' toolchain is required but missing: ' + missing.join(', '));
            t.skip('missing toolchain: ' + missing.join(', '));
            return;
        }
        const template = await createWalkTemplate(path.resolve('.'), realFixture(stack));
        const lines = [stack.id + ': ' + versions.map(item => item.version).join(' | ')];
        try {
            for (const red of [false, true]) {
                const scenario = realScenario(stack, red);
                const result = await walkTask(template, scenario);
                lines.push('  ' + scenario.id + ': ' + result.outcome + '\n' + gateSummary(result));
                assert.ok(result.steps.some(step => step.gate === 'compile-gate' && step.exitCode === 0), scenario.id + ': compile gate passes');
                const validations = result.steps.filter(step => step.gate === 'full-suite-validation');
                const failed = validations.filter(step => step.exitCode);
                if (red) {
                    assert.ok(failed.length, scenario.id + ': the real runner fails the selected task test before the repair');
                    for (const step of failed) assert.doesNotMatch(step.output, /OutOfScopeAuditVerdict: BLOCKED/u,
                        scenario.id + ': a failure of the changed task test is classified out of scope\n' + excerpt(step.output, 40));
                } else assert.equal(failed.length, 0, scenario.id + ': green task test validation never fails');
                assert.equal(result.outcome, 'done', scenario.id + ' ' + result.detail + '\n' + gateSummary(result));
                assert.equal(validations.at(-1)?.exitCode, 0, scenario.id + ': the final task test validation passes');
                assert.deepEqual(compareWalk(scenario, result).map(finding => finding.id + ': ' + finding.summary), [], scenario.id);
            }
            lines[0] += ' -> PASS';
        } catch (error) {
            lines[0] += ' -> FAIL';
            throw error;
        } finally {
            report.push(...lines);
            removeWalkDirectory(template);
        }
    });
}
