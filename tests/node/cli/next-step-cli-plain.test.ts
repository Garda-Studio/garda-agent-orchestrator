import test, { after, before, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as path from 'node:path';
import { getRepoRoot } from '../../../scripts/node-foundation/build';
import { compareWalk, createWalkTemplate, walkTask, WALK_TASK_ID } from '../synthetic/engine/navigator-walk';
import { removeWalkDirectory } from '../synthetic/engine/walk-checkpoint';
import { WALK_SCENARIOS } from '../synthetic/engine/walk-scenarios';

// Only instrument process creation. Using runMain keeps the native CommonJS
// loader intact and includes the launcher and any receipt verifier it starts.
const probe = `
const child = require('node:child_process');
const { writeSync } = require('node:fs');
const children = [];
for (const name of ['spawnSync', 'execFileSync', 'execSync']) {
    const original = child[name];
    child[name] = function(command, ...args) {
        children.push(command);
        return Reflect.apply(original, this, [command, ...args]);
    };
}
const spawn = child.ChildProcess.prototype.spawn;
child.ChildProcess.prototype.spawn = function(options) {
    children.push(options.file);
    return Reflect.apply(spawn, this, [options]);
};
process.once('exit', () => writeSync(2, 'GARDA_CLI_PLAIN ' + JSON.stringify({
    codeFiles: Object.keys(require.cache).length, children
}) + '\\n'));
const [launcher, ...args] = process.argv.slice(1);
process.argv = [process.execPath, launcher, ...args];
require('node:module').runMain(launcher);
`;

let template: string;
before(async () => {
    for (const name of Object.keys(process.env)) {
        if (/^GIT_CONFIG(?:_|$)/iu.test(name)) delete process.env[name];
    }
    process.env.GARDA_UPDATE_CHECK = '0';
    template = await createWalkTemplate(getRepoRoot());
});
after(() => { if (template) removeWalkDirectory(template); });

function readPlainNextStep(root: string, expectedRoute: string | null, expectedStatus?: string) {
    const launcher = process.env.GARDA_CLI_PLAIN_TEST_LAUNCHER
        || path.join(root, 'garda-agent-orchestrator', 'bin', 'garda.js');
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    delete env.GARDA_NEXT_STEP_TIMING;
    const run = spawnSync(process.execPath, ['-e', probe, launcher, 'next-step', WALK_TASK_ID,
        '--repo-root', root, '--as-json'], { cwd: root, env, windowsHide: true, encoding: 'utf8' });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stderr + run.stdout);
    const result = JSON.parse(run.stdout) as { task_id: string; next_gate: string | null; status: string };
    assert.equal(result.task_id, WALK_TASK_ID);
    assert.equal(result.next_gate, expectedRoute);
    if (expectedStatus) assert.equal(result.status, expectedStatus);
    const marker = 'GARDA_CLI_PLAIN ';
    const lines = run.stderr.split(/\r?\n/u).filter(line => line.startsWith(marker));
    assert.equal(lines.length, 1, run.stderr);
    return JSON.parse(lines[0].slice(marker.length)) as { codeFiles: number; children: string[] };
}

function assertBudget(t: TestContext, counts: ReturnType<typeof readPlainNextStep>, codeFiles: number, children: number): void {
    const details = `Loaded code files ${counts.codeFiles}/${codeFiles}. Child processes ${counts.children.length}/${children} ${JSON.stringify(counts.children)}`;
    t.diagnostic(details);
    assert.ok(counts.codeFiles <= codeFiles && counts.children.length <= children, details);
}

test('cli-plain keeps the startup checkpoint within its whole-process budgets', t => {
    assertBudget(t, readPlainNextStep(template, 'enter-task-mode'), 928, 0);
});

test('cli-plain keeps the DONE checkpoint within its whole-process budgets', async t => {
    const scenario = WALK_SCENARIOS.find(candidate => candidate.id === 'document-only');
    assert.ok(scenario);
    let counts: ReturnType<typeof readPlainNextStep> | undefined;
    const result = await walkTask(template, {
        ...scenario,
        inspectResult: root => { counts = readPlainNextStep(root, null, 'DONE'); }
    });
    assert.equal(result.outcome, 'done', result.detail);
    assert.deepEqual(compareWalk(scenario, result), []);
    assert.ok(counts);
    // The measured DONE checkpoint used ten Git reads and seven Windows ACL
    // reads. The ceilings allow for platform-specific process acquisition.
    assertBudget(t, counts, 928, process.platform === 'win32' ? 18 : 12);
});
