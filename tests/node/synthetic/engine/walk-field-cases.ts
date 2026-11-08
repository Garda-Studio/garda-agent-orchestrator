import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { buildRuntime, command, type Runtime } from '../../migration/p4-fixtures';
import { handleSet } from '../../../../src/cli/commands/workflow/workflow-command-set';
import { captureWalkOutput } from './walk-output';
import type { WalkScenario } from './navigator-walk';
import { STACK_MANIFESTS, readStackExecutions, stackInvocations } from './walk-stack-fixtures';
import { stackScenario } from './walk-stack-scenarios';
import { readRecordedOutOfScopeFailures } from '../../../../src/gates/full-suite/recorded-out-of-scope-failures';
import { atomicWalkJson } from './walk-run-store';
import { FIELD_CASE_IDS } from './walk-field-case-ids';
export { FIELD_CASE_IDS } from './walk-field-case-ids';

/** Pin the producer bytes too: moving a tag must not change a resumed scenario. */
export const FIELD_LEGACY_GARDA_COMMIT = '2f58d7a01cebcdf9e5d203bc2956756a0b87a6e9';
/** Tree of FIELD_LEGACY_GARDA_COMMIT: CI receives only this tree, never the history. */
export const FIELD_LEGACY_GARDA_TREE = '3e2453f21c84541be9f6f546423cfbdd98720cbb';

/** The fixture is a Spring reactor with an external parent and unrelated JaCoCo excludes. */
export function fieldSpringScenario(id: string): WalkScenario {
    const manifest = structuredClone(STACK_MANIFESTS.find(item => item.id === 'spring-maven')!);
    const rename = (text: string) => text.replaceAll('application', 'a').replaceAll('partners-module', 'b')
        .replaceAll('OrderServiceTest', 'A').replaceAll('PartnerServiceTest', 'B');
    for (const suite of manifest.suites) { suite.source = rename(suite.source); suite.target = rename(suite.target); }
    for (const technology of manifest.technologies) for (const key of ['compileArgv', 'firstArgv', 'allArgv', 'secondArgv', 'broadArgv'] as const)
        technology[key] = technology[key].map(rename);
    if (id === 'field-cmd-call-argv') manifest.technologies[0].allArgv.splice(-1, 0, '-Dstand.literal=left^&right');
    const base = stackScenario(manifest, 6, 'generic', false, stackInvocations(manifest, 3));
    base.id = id;
    base.fixture!.files = Object.fromEntries(Object.entries(base.fixture!.files).map(([file, bytes]) => [rename(file), rename(bytes)]));
    // A6 always selects both own tests, even though this is one technology.
    base.reselectAfterFailure = true;
    return base;
}

function fieldCase(id: typeof FIELD_CASE_IDS[number]): WalkScenario {
    const base = fieldSpringScenario(id);
    let old: Runtime | undefined, oldRoot: string | undefined, legacySelected = false, legacyFailed = false, checkedRefusal = false, offered = false;
    let retained: Buffer | undefined;
    const timeline = (root: string) => path.join(root, 'garda-agent-orchestrator/runtime/task-events/T-WALK.jsonl');
    return { ...base,
        // Spreading a scenario must preserve its stateful broad -> own selection getter.
        get testSelectionCommand() {
            return id === 'field-onlinesample-t006-6' && legacyFailed ? base.fixture!.taskTestCommand : base.testSelectionCommand;
        },
        inspectNavigation: (result, steps) => {
            if (id !== 'field-project-command-reselection' || result.next_gate !== 'full-suite-validation'
                || steps.some(step => step.gate === 'full-suite-validation')) return;
            assert.match(result.reason, /Selected task test command/iu);
            assert.ok(result.commands.some(item => /workflow.*set/u.test(item.command)
                && /--(?:task-test-command|full-suite-command)/u.test(item.command)),
            'A recorded project command must offer own-test reselection before execution');
            offered = true;
        },
        execute: async (root, step) => {
            if (id === 'field-misleading-in-scope-refusal' && step.gate === 'task-test-selection' && !checkedRefusal) {
                checkedRefusal = true;
                const output: string[] = [];
                let refused = '';
                try {
                    await captureWalkOutput(output, async () => handleSet({ targetRoot: root, taskId: 'T-WALK',
                        fullSuiteCommand: base.fixture!.taskTestCommand.replace('-Dtest=A,B', '-Dtest=A'),
                        focusedRequiredTestPath: base.selectionTargets!,
                        taskTestSelectionReason: 'T-WALK selection verifies the changed task modules with ' + base.selectionTargets!.join(', '), json: true }));
                } catch (error) { refused = String(error); }
                assert.match(refused, /b\/src\/test\/java\/example\/B\.java|exact argv association|explicit mapping/iu, output.join('\n'));
                assert.doesNotMatch(refused, /unresolved in-scope failing test cannot be dropped/iu);
            }
            if (id !== 'field-onlinesample-t006-6' || step.gate !== 'task-test-selection' || legacyFailed) return false;
            if (!old) {
                oldRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'garda-field-old-'));
                old = buildRuntime(oldRoot, FIELD_LEGACY_GARDA_TREE);
            }
            const selectedArgv = ['workflow', 'set', '--task-id', 'T-WALK', '--full-suite-command', base.fixture!.projectTestCommand,
                    ...base.selectionTargets!.flatMap(target => ['--focused-required-test-path', target]),
                    '--reason', 'T-WALK selection verifies the changed task modules with ' + base.selectionTargets!.join(', '), '--target-root', root, '--json'];
            const selected = command(process.execPath, [old.readerCli, ...selectedArgv], root);
            assert.equal(selected.code, 0, selected.output); legacySelected = true;
            step.command = [process.execPath, old.readerCli, ...selectedArgv].map(arg => JSON.stringify(arg)).join(' ');
            step.exitCode = selected.code; step.output = selected.output;
            // Finish the real historical producer phase before handing the repository to the new reader.
            // A new-version navigator must never be asked to approve or run the legacy broad selection.
            const argv = ['gate', 'full-suite-validation', '--task-id', 'T-WALK', '--preflight-path',
                'garda-agent-orchestrator/runtime/reviews/T-WALK-preflight.json', '--repo-root', root];
            const result = command(process.execPath, [old.readerCli, ...argv], root);
            (step.preparation ??= []).push({ command: [process.execPath, old.readerCli, ...argv].map(arg => JSON.stringify(arg)).join(' '),
                output: 'Historical producer exit=' + result.code + '\n' + result.output });
            assert.notEqual(result.code, 0, result.output);
            assert.equal(readStackExecutions(root).filter(item => item.purpose === 'broad').length, 1,
                'The older Garda must actually execute the broad failure');
            retained = fs.readFileSync(timeline(root)); legacyFailed = true;
            const output = process.env.GARDA_SYNTHETIC_WALK_REPORT;
            if (output) {
                const directory = path.join(output, 'field-legacy-evidence');
                fs.mkdirSync(directory, { recursive: true });
                fs.writeFileSync(path.join(directory, 'before-update.jsonl'), retained);
                fs.cpSync(path.join(root, 'garda-agent-orchestrator/runtime/reviews'), path.join(directory, 'reviews'), { recursive: true });
                fs.copyFileSync(path.join(old.root, 'p4-provenance.json'), path.join(directory, 'producer.json'));
                atomicWalkJson(path.join(directory, 'broad-command.json'), { argv, ...result });
            }
            return true;
        },
        inspectResult: (root, result) => {
            base.inspectResult?.(root, result);
            if (result.outcome !== 'done') return;
            if (id === 'field-onlinesample-t006-6') {
                assert.ok(legacySelected && legacyFailed && retained);
                assert.ok(fs.readFileSync(timeline(root)).subarray(0, retained.length).equals(retained), 'Old events stay byte-identical');
            }
            if (id === 'field-project-command-reselection') assert.ok(offered);
            if (id === 'field-misleading-in-scope-refusal') assert.ok(checkedRefusal);
            const failures = readRecordedOutOfScopeFailures(root, 'T-WALK');
            assert.equal(failures.length, 1); assert.equal(failures[0].attribution, 'not attributed');
            const own = readStackExecutions(root).filter(item => item.purpose === 'own');
            assert.ok(own.length); assert.ok(own.every(item => item.argv.includes('a,b') && item.argv.includes('-Dtest=A,B')),
                'CALL/.cmd and native execution must preserve comma-list argv exactly');
            assert.ok(own.every(item => item.targets.length === 2));
            if (id === 'field-cmd-call-argv') assert.ok(own.every(item => item.argv.includes('-Dstand.literal=left^&right')),
                'CALL must not add an expansion pass or double the quoted caret');
        },
        cleanup: async () => { if (oldRoot) fs.rmSync(oldRoot, { recursive: true, force: true }); }
    };
}

export const FIELD_CASE_SCENARIOS: readonly WalkScenario[] = FIELD_CASE_IDS.map(fieldCase);
