import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

const { referenceStandMatrix } = require(path.resolve('scripts/ci/reference-stand-matrix.cjs')) as {
    referenceStandMatrix: (env: NodeJS.ProcessEnv) => { shards: { include: Array<{ os: string; runner: string; shard: number; total: number }> };
        systems: { include: Array<{ os: string; runner: string }> } };
};
const env = { STAND_LEVEL: 'full', STAND_SHARDS: '16', STAND_SEED: '1785881697', STAND_OS: 'both', STAND_REVIEW_STACKS: 'all', STAND_PROVIDER: 'Codex' };
test('reference stand dispatch validates and bounds the OS/shard matrix and permits one exact failed shard', () => {
    const matrix = referenceStandMatrix(env);
    assert.equal(matrix.shards.include.length, 32); assert.equal(matrix.systems.include.length, 2);
    for (const os of ['linux', 'windows']) assert.deepEqual(matrix.shards.include.filter(row => row.os === os).map(row => row.shard),
        Array.from({ length: 16 }, (_, index) => index + 1));
    assert.deepEqual(referenceStandMatrix({ ...env, STAND_OS: 'windows', STAND_ONLY_SHARD: '7' }).shards.include,
        [{ os: 'windows', runner: 'windows-latest', shard: 7, total: 16 }]);
    for (const invalid of [{ STAND_SHARDS: '129' }, { STAND_SHARDS: '1.5' }, { STAND_OS: 'macos' }, { STAND_SEED: '-1' },
        { STAND_SEED: '4294967296' }, { STAND_PROVIDER: 'injected' }, { STAND_REVIEW_STACKS: 'none' }, { STAND_ONLY_SHARD: '17' }])
        assert.throws(() => referenceStandMatrix({ ...env, ...invalid }));
});
test('reference stand is manual only, immutable, bounded, least privilege and uploads partial and merged evidence on failure', () => {
    const workflow = fs.readFileSync(path.resolve('.github/workflows/reference-stand.yml'), 'utf8');
    assert.match(workflow, /^ {2}workflow_dispatch:/mu);
    assert.doesNotMatch(workflow, /^ {2}(?:push|pull_request|schedule|workflow_call|release):/mu);
    assert.match(workflow, /^ {2}contents: read$/mu);
    assert.doesNotMatch(workflow, /(?:contents|actions|id-token): write|secrets: inherit/u);
    assert.ok(workflow.includes('group: ${{ github.workflow }}-${{ github.ref }}'));
    assert.equal((workflow.match(/fail-fast: false/gu) ?? []).length, 2);
    assert.equal((workflow.match(/ref: \$\{\{ github.sha \}\}/gu) ?? []).length, 3);
    assert.equal((workflow.match(/cache: npm/gu) ?? []).length, 2);
    assert.match(workflow, /shell: bash/u); assert.match(workflow, /command -v icacls/u);
    for (const timeout of workflow.matchAll(/timeout-minutes: (\d+)/gu)) assert.ok(Number(timeout[1]) < 360);
    assert.match(workflow, /name: Upload partial evidence even on failure\n {8}if: always\(\)/u);
    assert.match(workflow, /name: Upload combined verdict and evidence\n {8}if: always\(\)/u);
    assert.match(workflow, /GITHUB_STEP_SUMMARY/u);
    assert.doesNotMatch(workflow, /run:.*\$\{\{ inputs\./u);
});
